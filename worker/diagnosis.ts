import {
  type DiagnosisCase,
  type DiagnosisMessage,
  type Plant,
  type PlantDetails,
  type Room,
} from '../shared/api'
import { generate, roomFacts, type Content } from './gemini'
import { MAX_AI_PHOTO_BYTES } from './limits'
import { latestReading } from './roomReading'
import { jerusalemDate, todayInJerusalem } from './tasks'

// The last cases are sent with their photos, older ones as their summaries only.
const CASES_WITH_PHOTOS = 2
const MAX_PAST_CASES = 12
const PHOTOS_PER_PAST_CASE = 2
const WATERINGS_SENT = 8
const MAX_REPLY_CHARS = 3000
const MAX_SUMMARY_CHARS = 1000
const MAX_OPTIONS = 4
const MAX_OPTION_CHARS = 60

const SYSTEM_PROMPT = `You diagnose a problem with a house plant in a chat with its owner, who lives in Israel.
Write in Hebrew, in plain text without markdown.
Below is what the app knows about the plant. Never ask for something that is already there.
Ask for missing information that matters for the diagnosis, exactly one question per message, for as many messages as you need. Only once you have what you need, give the diagnosis: the most likely cause, why it is likely given this plant's conditions, and numbered actions to take. Say so when you are unsure. After the diagnosis, keep answering follow-up questions.
options: when your question has a small set of answers (such as yes or no), give 2 to 4 short Hebrew answers. Otherwise leave it empty.
request_photo: true when you are asking the owner for another photo.`

const REPLY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    reply: { type: 'STRING' },
    options: { type: 'ARRAY', items: { type: 'STRING' } },
    request_photo: { type: 'BOOLEAN' },
  },
  required: ['reply', 'options', 'request_photo'],
}

const CLOSING_PROMPT = `The owner asked to end this case. Summarize it for the next time this plant has a problem: what the problem was, the diagnosis, the actions recommended, and anything the owner said about the outcome. Two to five short sentences in Hebrew, plain text.
If information that is essential for any useful summary is still missing, set can_summarize to false and ask for it in question, as one question in Hebrew (with options as above).`

const FORCE_CLOSING_PROMPT = `${CLOSING_PROMPT}
The owner insists on ending now: set can_summarize to true and summarize what is known, saying that no diagnosis was reached if so.`

const CLOSING_SCHEMA = {
  type: 'OBJECT',
  properties: {
    can_summarize: { type: 'BOOLEAN' },
    summary: { type: 'STRING' },
    question: { type: 'STRING' },
    options: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['can_summarize', 'summary', 'question', 'options'],
}

type CaseRow = {
  id: number
  status: 'open' | 'closed'
  finishing: number
  summary: string | null
}

type MessageRow = {
  id: number
  role: 'owner' | 'ai'
  text: string | null
  photo_key: string | null
  options: string
  request_photo: number
}

export function getOpenCaseId(db: D1Database, plantId: number) {
  return db
    .prepare(
      "SELECT id FROM diagnosis_cases WHERE plant_id = ? AND status = 'open'",
    )
    .bind(plantId)
    .first<number>('id')
}

// Creates the case on the owner's first message, so opening the page saves nothing.
export async function openCase(db: D1Database, plantId: number) {
  await db
    .prepare('INSERT OR IGNORE INTO diagnosis_cases (plant_id) VALUES (?)')
    .bind(plantId)
    .run()
  return (await getOpenCaseId(db, plantId))!
}

export async function getCase(
  db: D1Database,
  caseId: number,
): Promise<DiagnosisCase> {
  const [cases, messages] = await db.batch([
    db
      .prepare(
        'SELECT id, status, finishing, summary FROM diagnosis_cases WHERE id = ?',
      )
      .bind(caseId),
    db
      .prepare(
        'SELECT * FROM diagnosis_messages WHERE case_id = ? ORDER BY id ASC',
      )
      .bind(caseId),
  ])
  const row = cases.results[0] as CaseRow
  return {
    ...row,
    finishing: row.finishing === 1,
    messages: (messages.results as MessageRow[]).map(
      (message): DiagnosisMessage => ({
        id: message.id,
        role: message.role,
        text: message.text,
        photo_key: message.photo_key,
        options: JSON.parse(message.options),
        request_photo: message.request_photo === 1,
      }),
    ),
  }
}

export async function diagnosisOverview(
  db: D1Database,
  plantId: number,
): Promise<PlantDetails['diagnosis']> {
  const latest = await db
    .prepare(
      `SELECT summary, closed_at FROM diagnosis_cases
       WHERE plant_id = ? AND status = 'closed' ORDER BY id DESC LIMIT 1`,
    )
    .bind(plantId)
    .first<{ summary: string; closed_at: string }>()
  return {
    open: (await getOpenCaseId(db, plantId)) !== null,
    latest: latest && {
      summary: latest.summary,
      date: jerusalemDate(latest.closed_at),
    },
  }
}

// Answers the owner's newest message. A case being ended is closed instead, once it can be summarized.
// Throws when the AI fails; the owner's messages are already saved, so it can be retried.
export async function answerCase(env: Env, plantId: number, caseId: number) {
  const current = await getCase(env.DB, caseId)
  const last = current.messages.at(-1)
  if (!last || last.role === 'ai') {
    return
  }
  if (current.finishing) {
    await closeCase(env, plantId, current, false)
    return
  }
  const answer = await generate(
    await chatRequest(env, plantId, current),
    REPLY_SCHEMA,
    env.GEMINI_API_KEY,
  )
  const reply = cleanText(answer.reply, MAX_REPLY_CHARS)
  if (!reply) {
    throw new Error('Gemini returned no reply')
  }
  await addAiMessage(
    env.DB,
    caseId,
    last.id,
    reply,
    cleanOptions(answer.options),
    answer.request_photo === true,
  )
}

// The owner pressed "done". With force, it closes even if the AI would rather ask more.
export async function closeCase(
  env: Env,
  plantId: number,
  current: DiagnosisCase,
  force: boolean,
) {
  const request = await chatRequest(env, plantId, current)
  request.contents.push({
    role: 'user',
    parts: [{ text: force ? FORCE_CLOSING_PROMPT : CLOSING_PROMPT }],
  })
  const answer = await generate(request, CLOSING_SCHEMA, env.GEMINI_API_KEY)
  const summary = cleanText(answer.summary, MAX_SUMMARY_CHARS)
  const question = cleanText(answer.question, MAX_REPLY_CHARS)
  if (!force && answer.can_summarize === false && question) {
    const last = current.messages.at(-1)!
    await env.DB.prepare(
      'UPDATE diagnosis_cases SET finishing = 1 WHERE id = ?',
    )
      .bind(current.id)
      .run()
    await addAiMessage(
      env.DB,
      current.id,
      last.id,
      question,
      cleanOptions(answer.options),
      false,
    )
    return
  }
  if (!summary) {
    throw new Error('Gemini returned no summary')
  }
  await env.DB.prepare(
    `UPDATE diagnosis_cases SET status = 'closed', finishing = 0, summary = ?, closed_at = datetime('now')
     WHERE id = ? AND status = 'open'`,
  )
    .bind(summary, current.id)
    .run()
}

// Skipped when another request already answered, so a double send doesn't answer twice.
function addAiMessage(
  db: D1Database,
  caseId: number,
  answeredId: number,
  text: string,
  options: string[],
  requestPhoto: boolean,
) {
  return db
    .prepare(
      `INSERT INTO diagnosis_messages (case_id, role, text, options, request_photo)
       SELECT ?1, 'ai', ?2, ?3, ?4
       WHERE (SELECT MAX(id) FROM diagnosis_messages WHERE case_id = ?1) <= ?5`,
    )
    .bind(
      caseId,
      text,
      JSON.stringify(options),
      requestPhoto ? 1 : 0,
      answeredId,
    )
    .run()
}

async function chatRequest(env: Env, plantId: number, current: DiagnosisCase) {
  const { results: past } = await env.DB.prepare(
    `SELECT id, summary, closed_at FROM diagnosis_cases
     WHERE plant_id = ? AND status = 'closed' ORDER BY id DESC LIMIT ?`,
  )
    .bind(plantId, MAX_PAST_CASES)
    .all<{ id: number; summary: string; closed_at: string }>()

  // The current photos get the byte budget first, newest first, then the past ones.
  let budget = MAX_AI_PHOTO_BYTES
  async function photoPart(key: string) {
    const photo = await env.PHOTOS.get(key)
    if (!photo || photo.size > budget) {
      return { text: '[a photo that is not included]' }
    }
    budget -= photo.size
    return {
      inlineData: {
        mimeType: 'image/webp',
        data: new Uint8Array(await photo.arrayBuffer()).toBase64(),
      },
    }
  }

  const photos = new Map<number, unknown>()
  for (const message of current.messages.toReversed()) {
    if (message.photo_key) {
      photos.set(message.id, await photoPart(message.photo_key))
    }
  }

  const earlier: unknown[] = []
  for (const old of past.slice(0, CASES_WITH_PHOTOS)) {
    const { results } = await env.DB.prepare(
      `SELECT photo_key FROM diagnosis_messages
       WHERE case_id = ? AND photo_key IS NOT NULL ORDER BY id LIMIT ?`,
    )
      .bind(old.id, PHOTOS_PER_PAST_CASE)
      .all<{ photo_key: string }>()
    earlier.push({
      text: `An earlier case of this plant, closed on ${jerusalemDate(old.closed_at)}: ${old.summary}\nPhotos from that case:`,
    })
    for (const { photo_key } of results) {
      earlier.push(await photoPart(photo_key))
    }
  }
  if (earlier.length > 0) {
    earlier.push({ text: 'The current case starts here.' })
  }

  // Messages of one side in a row are one turn, as the API expects the sides to alternate.
  const contents: Content[] = []
  if (earlier.length > 0) {
    contents.push({ role: 'user', parts: earlier })
  }
  for (const message of current.messages) {
    const role = message.role === 'ai' ? 'model' : 'user'
    const part = message.photo_key
      ? photos.get(message.id)
      : { text: message.text }
    const previous = contents.at(-1)
    if (previous?.role === role) {
      previous.parts.push(part)
    } else {
      contents.push({ role, parts: [part] })
    }
  }

  const older = past
    .slice(CASES_WITH_PHOTOS)
    .map((old) => `- ${jerusalemDate(old.closed_at)}: ${old.summary}`)
  const system = [
    SYSTEM_PROMPT,
    await describePlantState(env.DB, plantId),
    older.length > 0 && `Older cases of this plant:\n${older.join('\n')}`,
  ]
  return {
    systemInstruction: {
      parts: [{ text: system.filter(Boolean).join('\n\n') }],
    },
    contents,
  }
}

// Everything the app knows that could explain a problem, so the AI doesn't have to ask for it.
async function describePlantState(db: D1Database, plantId: number) {
  const plant = (await db
    .prepare('SELECT * FROM plants WHERE id = ?')
    .bind(plantId)
    .first<Plant & { last_watered: string | null }>())!
  const room = plant.room_id
    ? await db
        .prepare('SELECT * FROM rooms WHERE id = ?')
        .bind(plant.room_id)
        .first<Room>()
    : null
  const reading = plant.room_id ? await latestReading(db, plant.room_id) : null
  const month = plant.room_id
    ? await db
        .prepare(
          `SELECT ROUND(AVG(temperature), 1) AS temperature, ROUND(AVG(humidity)) AS humidity
           FROM room_readings WHERE room_id = ? AND measured_at >= date('now', '-30 days')`,
        )
        .bind(plant.room_id)
        .first<{ temperature: number | null; humidity: number | null }>()
    : null
  const [waterings, skips, mistings] = await db.batch<{ date: string }>([
    db
      .prepare(
        `SELECT created_at AS date FROM events WHERE plant_id = ? AND type = 'watered'
         ORDER BY id DESC LIMIT ?`,
      )
      .bind(plantId, WATERINGS_SENT),
    db
      .prepare(
        `SELECT skipped_on AS date FROM task_skip_log
         WHERE plant_id = ? AND reason = 'wet_soil' AND skipped_on >= date('now', '-60 days')
         ORDER BY skipped_on DESC`,
      )
      .bind(plantId),
    db
      .prepare(
        `SELECT created_at AS date FROM events WHERE plant_id = ? AND type = 'misted'
         ORDER BY id DESC LIMIT 3`,
      )
      .bind(plantId),
  ])
  const dates = (rows: { date: string }[]) =>
    rows.map((row) => jerusalemDate(row.date)).join(', ')

  const facts = [
    `Today is ${todayInJerusalem()}.`,
    `Plant: ${plant.species ?? 'species unknown'}${plant.name ? `, called "${plant.name}"` : ''}.`,
    plant.light_needs && `It needs this light: ${plant.light_needs}.`,
    plant.humidity_needs && `It likes ${plant.humidity_needs} air.`,
    plant.temp_min !== null &&
      plant.temp_max !== null &&
      `It is comfortable at ${plant.temp_min} to ${plant.temp_max} °C.`,
    plant.water_every_days &&
      `The app has it watered every ${plant.water_every_days} days.`,
    plant.last_watered && `Last watered on ${plant.last_watered}.`,
    waterings.results.length > 0 &&
      `Latest waterings: ${dates(waterings.results)}.`,
    skips.results.length > 0 &&
      `Watering was postponed because the soil was still wet on: ${skips.results.map((row) => row.date).join(', ')}.`,
    mistings.results.length > 0 &&
      `Latest mistings: ${dates(mistings.results)}.`,
    room
      ? `It stands in the room "${room.name}" (${room.location_type}).`
      : 'Its room is not known.',
    ...(room ? roomFacts(room, reading ?? undefined) : []),
    month?.temperature != null &&
      `Average over the last 30 days: ${month.temperature} °C${month.humidity === null ? '' : `, ${month.humidity}% relative humidity`}.`,
  ]
  return `About the plant:\n${facts.filter(Boolean).join('\n')}`
}

function cleanText(value: unknown, max: number) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function cleanOptions(value: unknown) {
  if (!Array.isArray(value)) {
    return []
  }
  return value
    .map((option) => cleanText(option, MAX_OPTION_CHARS))
    .filter(Boolean)
    .slice(0, MAX_OPTIONS)
}
