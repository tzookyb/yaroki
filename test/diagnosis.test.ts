import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiagnosisCase, PlantDetails } from '../shared/api'
import { addPlant, addRoom, api, json, signIn } from './helpers'

let session: string
beforeEach(async () => {
  session = (await signIn()).token
})
afterEach(() => {
  vi.restoreAllMocks()
})

type Request = {
  systemInstruction: { parts: { text: string }[] }
  contents: { role: string; parts: Record<string, unknown>[] }[]
}

// Answers each Gemini call with the next value, and keeps what was sent.
function mockGemini(...answers: unknown[]) {
  const requests: Request[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    requests.push(JSON.parse(String(init?.body)))
    const answer = answers.shift()
    return answer
      ? Response.json({
          candidates: [
            { content: { parts: [{ text: JSON.stringify(answer) }] } },
          ],
        })
      : new Response('down', { status: 503 })
  })
  return requests
}

const question = {
  reply: 'האם העלים רכים?',
  options: ['כן', 'לא'],
  request_photo: false,
}
const summary = {
  can_summarize: true,
  summary: 'עלים צהובים מהשקיית יתר. להשקות פחות.',
  question: '',
  options: [],
}

function sendPhoto(plant: number) {
  return api(
    `/plants/${plant}/diagnosis/photos`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'image/webp' },
      body: new Uint8Array([1, 2, 3]),
    },
    session,
  )
}

async function post(plant: number, path: string, body?: unknown) {
  const response = await api(
    `/plants/${plant}/diagnosis/${path}`,
    body ? json(body) : { method: 'POST' },
    session,
  )
  return { status: response.status, case: await response.json<DiagnosisCase>() }
}

async function photoKeys() {
  const { objects } = await env.PHOTOS.list({ prefix: 'diagnosis/' })
  return objects.map((object) => object.key)
}

describe('diagnosis', () => {
  it('asks a question with the plant conditions and the photo', async () => {
    const room = await addRoom('מרפסת')
    const plant = await addPlant({ room_id: room, water_every_days: 9 })
    const requests = mockGemini(question)
    expect((await sendPhoto(plant)).status).toBe(201)

    const { case: current } = await post(plant, 'reply')

    expect(current.messages.at(-1)).toMatchObject({
      role: 'ai',
      text: question.reply,
      options: question.options,
    })
    const system = requests[0].systemInstruction.parts[0].text
    expect(system).toContain('every 9 days')
    expect(system).toContain('מרפסת')
    expect(requests[0].contents[0].parts[0]).toHaveProperty('inlineData')
  })

  it('does not answer twice when nothing new was sent', async () => {
    const plant = await addPlant({})
    const requests = mockGemini(question)
    await sendPhoto(plant)
    await post(plant, 'reply')
    const { case: current } = await post(plant, 'reply')
    expect(current.messages).toHaveLength(2)
    expect(requests).toHaveLength(1)
  })

  it('keeps the messages when the AI fails', async () => {
    const plant = await addPlant({})
    mockGemini()
    await sendPhoto(plant)
    expect((await post(plant, 'reply')).status).toBe(502)
    const response = await api(`/plants/${plant}/diagnosis`, {}, session)
    const { case: current } = await response.json<{ case: DiagnosisCase }>()
    expect(current.messages).toHaveLength(1)
  })

  it('starts a case only with a photo', async () => {
    const plant = await addPlant({})
    expect((await post(plant, 'messages', { text: 'היי' })).status).toBe(404)
  })

  it('saves a summary on done and shows it on the plant', async () => {
    const plant = await addPlant({})
    mockGemini(question, summary)
    await sendPhoto(plant)
    await post(plant, 'reply')

    const { case: closed } = await post(plant, 'finish')

    expect(closed).toMatchObject({ status: 'closed', summary: summary.summary })
    const response = await api(`/plants/${plant}`, {}, session)
    const details = await response.json<PlantDetails>()
    expect(details.diagnosis).toMatchObject({
      open: false,
      latest: { summary: summary.summary },
    })
  })

  it('asks for what is missing before closing, then closes', async () => {
    const plant = await addPlant({})
    mockGemini(
      {
        can_summarize: false,
        summary: '',
        question: 'מתי זה התחיל?',
        options: [],
      },
      summary,
    )
    await sendPhoto(plant)

    const asked = await post(plant, 'finish')
    expect(asked.case).toMatchObject({ status: 'open', finishing: true })
    expect(asked.case.messages.at(-1)?.text).toBe('מתי זה התחיל?')

    await post(plant, 'messages', { text: 'אתמול' })
    const { case: closed } = await post(plant, 'reply')
    expect(closed.status).toBe('closed')
  })

  it('closes on a second press even if the AI wants more', async () => {
    const plant = await addPlant({})
    const unsure = {
      can_summarize: false,
      summary: 'לא הגענו לאבחון.',
      question: 'מתי זה התחיל?',
      options: [],
    }
    mockGemini(unsure, unsure)
    await sendPhoto(plant)
    await post(plant, 'finish')
    const { case: closed } = await post(plant, 'finish')
    expect(closed).toMatchObject({ status: 'closed', summary: unsure.summary })
  })

  it('sends the last two cases with photos and older ones as text', async () => {
    const plant = await addPlant({})
    for (const name of ['ראשון', 'שני', 'שלישי']) {
      mockGemini({ ...summary, summary: `מקרה ${name}` })
      await sendPhoto(plant)
      await post(plant, 'finish')
      vi.restoreAllMocks()
    }
    const requests = mockGemini(question)
    await sendPhoto(plant)
    await post(plant, 'reply')

    const system = requests[0].systemInstruction.parts[0].text
    expect(system).toContain('מקרה ראשון')
    expect(system).not.toContain('מקרה שלישי')
    const sent = JSON.stringify(requests[0].contents)
    expect(sent).toContain('מקרה שלישי')
    expect(sent).toContain('מקרה שני')
    expect(sent.match(/inlineData/g)).toHaveLength(3)
  })

  it('limits the photos of one case', async () => {
    const plant = await addPlant({})
    for (let i = 0; i < 6; i++) {
      expect((await sendPhoto(plant)).status).toBe(201)
    }
    expect((await sendPhoto(plant)).status).toBe(409)
  })

  it('deletes the photos with the plant', async () => {
    const plant = await addPlant({})
    await sendPhoto(plant)
    const before = await photoKeys()
    await api(`/plants/${plant}`, { method: 'DELETE' }, session)
    expect(before.length).toBeGreaterThan(0)
    expect(await photoKeys()).toHaveLength(before.length - 1)
  })

  it('deletes the photos with the room', async () => {
    const room = await addRoom()
    const plant = await addPlant({ room_id: room })
    await sendPhoto(plant)
    const before = await photoKeys()
    await api(`/rooms/${room}`, { method: 'DELETE' }, session)
    expect(await photoKeys()).toHaveLength(before.length - 1)
  })
})
