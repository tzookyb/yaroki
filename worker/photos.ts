import type { Context } from 'hono'
import type { AppEnv } from './app'
import { MAX_PHOTO_BYTES } from './limits'

// The request body is the photo itself. Returns the error response when it is unusable.
export async function readPhoto(
  c: Context<AppEnv>,
): Promise<ArrayBuffer | Response> {
  if (c.req.header('Content-Type') !== 'image/webp') {
    return c.json({ error: 'Photo must be image/webp' }, 415)
  }
  // Checked before reading, so an oversized upload is refused without buffering it.
  if (Number(c.req.header('Content-Length') ?? 0) > MAX_PHOTO_BYTES) {
    return c.json({ error: 'Invalid photo size' }, 413)
  }
  const photo = await c.req.arrayBuffer()
  if (photo.byteLength === 0 || photo.byteLength > MAX_PHOTO_BYTES) {
    return c.json({ error: 'Invalid photo size' }, 413)
  }
  return photo
}

// Every photo in R2 that belongs to these plants, their diagnosis photos included.
export async function plantPhotoKeys(
  db: D1Database,
  column: 'id' | 'room_id',
  value: number,
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT photo_key FROM plants WHERE ${column} = ?1 AND photo_key IS NOT NULL
       UNION ALL
       SELECT diagnosis_messages.photo_key FROM diagnosis_messages
       JOIN diagnosis_cases ON diagnosis_cases.id = diagnosis_messages.case_id
       JOIN plants ON plants.id = diagnosis_cases.plant_id
       WHERE plants.${column} = ?1 AND diagnosis_messages.photo_key IS NOT NULL`,
    )
    .bind(value)
    .all<{ photo_key: string }>()
  return results.map((row) => row.photo_key)
}
