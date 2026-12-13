import { MAX_DIAGNOSIS_CASE_PHOTOS } from '../../shared/api'
import { createApp, validate } from '../app'
import {
  answerCase,
  closeCase,
  getCase,
  getOpenCaseId,
  openCase,
} from '../diagnosis'
import { MAX_DIAGNOSIS_PHOTOS } from '../limits'
import { readPhoto } from '../photos'
import { diagnosisMessageBody, idParam } from '../schemas'

function plantExists(db: D1Database, id: number) {
  return db.prepare('SELECT id FROM plants WHERE id = ?').bind(id).first()
}

export const diagnosisRoutes = createApp()
  .get('/:id/diagnosis', validate('param', idParam), async (c) => {
    const caseId = await getOpenCaseId(c.env.DB, c.req.valid('param').id)
    return c.json({ case: caseId && (await getCase(c.env.DB, caseId)) })
  })

  // Saving a message and asking the AI are separate requests, so an AI failure never loses the message.
  .post('/:id/diagnosis/photos', validate('param', idParam), async (c) => {
    const { id } = c.req.valid('param')
    if (!(await plantExists(c.env.DB, id))) {
      return c.json({ error: 'Plant not found' }, 404)
    }
    const counts = await c.env.DB.prepare(
      `SELECT COUNT(*) AS total,
         COUNT(*) FILTER (WHERE case_id =
           (SELECT id FROM diagnosis_cases WHERE plant_id = ? AND status = 'open')) AS in_case
       FROM diagnosis_messages WHERE photo_key IS NOT NULL`,
    )
      .bind(id)
      .first<{ total: number; in_case: number }>()
    if (counts!.total >= MAX_DIAGNOSIS_PHOTOS) {
      return c.json({ error: 'Storage limit reached' }, 507)
    }
    if (counts!.in_case >= MAX_DIAGNOSIS_CASE_PHOTOS) {
      return c.json({ error: 'Too many photos in this case' }, 409)
    }
    const photo = await readPhoto(c)
    if (photo instanceof Response) {
      return photo
    }
    const photoKey = `diagnosis/${crypto.randomUUID()}.webp`
    await c.env.PHOTOS.put(photoKey, photo, {
      httpMetadata: { contentType: 'image/webp' },
    })
    const caseId = await openCase(c.env.DB, id)
    await c.env.DB.prepare(
      "INSERT INTO diagnosis_messages (case_id, role, photo_key) VALUES (?, 'owner', ?)",
    )
      .bind(caseId, photoKey)
      .run()
    return c.json(await getCase(c.env.DB, caseId), 201)
  })

  .post(
    '/:id/diagnosis/messages',
    validate('param', idParam),
    validate('json', diagnosisMessageBody),
    async (c) => {
      // A case starts with a photo of the problem, so text alone never opens one.
      const caseId = await getOpenCaseId(c.env.DB, c.req.valid('param').id)
      if (!caseId) {
        return c.json({ error: 'No open case' }, 404)
      }
      await c.env.DB.prepare(
        "INSERT INTO diagnosis_messages (case_id, role, text) VALUES (?, 'owner', ?)",
      )
        .bind(caseId, c.req.valid('json').text)
        .run()
      return c.json(await getCase(c.env.DB, caseId), 201)
    },
  )

  .post('/:id/diagnosis/reply', validate('param', idParam), async (c) => {
    const { id } = c.req.valid('param')
    if (!c.env.GEMINI_API_KEY) {
      return c.json({ error: 'AI is not set up' }, 503)
    }
    const caseId = await getOpenCaseId(c.env.DB, id)
    if (!caseId) {
      return c.json({ error: 'No open case' }, 404)
    }
    try {
      await answerCase(c.env, id, caseId)
    } catch (error) {
      console.error('Could not answer a diagnosis', error)
      return c.json({ error: 'AI request failed' }, 502)
    }
    return c.json(await getCase(c.env.DB, caseId))
  })

  // A second press, after the AI asked for more, closes the case with what is known.
  .post('/:id/diagnosis/finish', validate('param', idParam), async (c) => {
    const { id } = c.req.valid('param')
    if (!c.env.GEMINI_API_KEY) {
      return c.json({ error: 'AI is not set up' }, 503)
    }
    const caseId = await getOpenCaseId(c.env.DB, id)
    if (!caseId) {
      return c.json({ error: 'No open case' }, 404)
    }
    const current = await getCase(c.env.DB, caseId)
    try {
      await closeCase(c.env, id, current, current.finishing)
    } catch (error) {
      console.error('Could not end a diagnosis', error)
      return c.json({ error: 'AI request failed' }, 502)
    }
    return c.json(await getCase(c.env.DB, caseId))
  })
