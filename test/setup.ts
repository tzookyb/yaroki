import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach } from 'vitest'

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)

// Storage is shared by the tests in a file, so each test starts from empty tables.
beforeEach(async () => {
  await env.DB.batch(
    [
      'task_skips',
      'task_skip_log',
      'water_interval_changes',
      'misting_alerts',
      'diagnosis_messages',
      'diagnosis_cases',
      'events',
      'plants',
      'home_location',
      'room_readings',
      'home_readings',
      'room_sensors',
      'rooms',
      'sessions',
      'push_subscriptions',
      'reminder_schedule',
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  )
})
