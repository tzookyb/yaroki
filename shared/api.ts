// Types and limits shared by the Worker (worker/) and the app (src/), so both sides agree on the API.

export const ROOM_NAME_MAX_LENGTH = 40

// Raise it when the AI starts saving new data about plants, so existing plants are filled in too.
export const ENRICH_VERSION = 1

export const WINDOW_DIRECTIONS = [
  'north',
  'east',
  'south',
  'west',
  'none',
] as const
export const ROOM_LIGHT_LEVELS = ['direct', 'bright_indirect', 'low'] as const
export const HUMIDITY_LEVELS = ['dry', 'normal', 'humid'] as const
export const LOCATION_TYPES = ['indoor', 'outside_window', 'garden'] as const
export type LocationType = (typeof LOCATION_TYPES)[number]
export const ROOM_TEMP_MIN = 0
export const ROOM_TEMP_MAX = 45

// Flags are 0 or 1, as SQLite stores them.
export type RoomProfile = {
  window_direction: (typeof WINDOW_DIRECTIONS)[number] | null
  light_level: (typeof ROOM_LIGHT_LEVELS)[number] | null
  humidity: (typeof HUMIDITY_LEVELS)[number] | null
  temp_min: number | null
  temp_max: number | null
  near_draft: 0 | 1
  near_ac: 0 | 1
  near_heater: 0 | 1
}

// Newest measurement from the last 3 days, from a sensor or the outdoor weather.
export type RoomReading = { temperature: number; humidity: number | null }

export type Room = RoomProfile & {
  id: number
  name: string
  location_type: LocationType
  plant_count: number
  latest_reading?: RoomReading | null
}

export type Plant = {
  id: number
  room_id: number | null
  name: string | null
  photo_key: string | null
  english_name: string | null
  species: string | null
  category: string | null
  light_needs: string | null
  water_every_days: number | null
  humidity_needs: (typeof HUMIDITY_LEVELS)[number] | null
  temp_min: number | null
  temp_max: number | null
  description: string | null
  reference_image_url: string | null
  // JSON array of URLs; empty for plants identified before there were several.
  reference_images: string
  identification_confirmed: number
  enriched_version: number
  care_notes: string | null
}

export const DIAGNOSIS_TEXT_MAX_LENGTH = 1000
export const MAX_DIAGNOSIS_CASE_PHOTOS = 6

export type DiagnosisMessage = {
  id: number
  role: 'owner' | 'ai'
  // A message holds either text or a photo.
  text: string | null
  photo_key: string | null
  // Quick replies to the AI's question, when it has a closed set of answers.
  options: string[]
  request_photo: boolean
}

export type DiagnosisCase = {
  id: number
  status: 'open' | 'closed'
  // The owner asked to end the case, and the AI needs one more answer to summarize it.
  finishing: boolean
  summary: string | null
  messages: DiagnosisMessage[]
}

export type PlantDetails = Plant & {
  diagnosis: {
    open: boolean
    latest: { summary: string; date: string } | null
  }
  room: RoomProfile | null
  latest_reading: RoomReading | null
  tasks: TaskList
}

export type HistoryEntry =
  | { kind: 'task_done'; type: string; date: string }
  | { kind: 'task_skipped'; type: string; date: string; reason: SkipReason }
  | {
      kind: 'interval_changed'
      date: string
      from_days: number
      to_days: number
      cause: string
    }

export type RoomDetails = Omit<Room, 'plant_count'> & {
  plants: Plant[]
}

// Why a task was skipped. How long each one postpones the task is decided in worker/tasks.ts.
export const SKIP_REASONS = ['wet_soil', 'dormant', 'away', 'other'] as const
export type SkipReason = (typeof SKIP_REASONS)[number]
// The owner only chooses between these. `other` means "didn't get to it"; the other two are kept for skips
// saved before the choice was reduced.
export const OFFERED_SKIP_REASONS = ['wet_soil', 'other'] as const

// Plants that need humid air get a misting task while their room's humidity is below this percent,
// and again every MIST_EVERY_DAYS days until the air is no longer dry.
export const MIST_DRY_BELOW = 50
export const MIST_EVERY_DAYS = 2

// How long a completed task stays in the task list, where it can be undone or swiped away.
export const DONE_TASK_VISIBLE_MS = 60 * 60 * 1000

export type Task = {
  type: string
  plant_id: number
  plant_name: string | null
  photo_key: string | null
  room_id: number | null
  room_name: string | null
  // YYYY-MM-DD in Asia/Jerusalem. For a task done today, this is the next due date.
  due_date: string
  // On the home list: done within the last hour (DONE_TASK_VISIBLE_MS). For one plant: done today.
  done_today: boolean
  // When it was done as an ISO UTC time, set together with `done_today`.
  done_at: string | null
  // Set while the task is postponed by a skip. `due_date` is then the day it comes back.
  skip_reason: SkipReason | null
  // The due date after this task is done (for one done today, after `due_date`'s).
  next_due_date: string
}

export type TaskList = {
  today: string
  tasks: Task[]
}

export type ClimateResolution = 'raw' | 'day' | 'week'

export type ClimatePoint = {
  // Unix seconds.
  t: number
  temperature: number
  humidity: number | null
}

export type RoomClimate = {
  // Sensibo devices linked to the room. Most rooms have none, and then show no readings.
  sensor_count: number
  // Name of the linked Sensibo device, shown as the source of the readings.
  sensor_name: string | null
  // An indoor room with no sensor of its own, showing the average of all the house's sensors.
  home_average: boolean
  // Means over the last 7, 30 and 90 days of whatever data exists; null with none.
  averages: {
    days: number
    temperature: number | null
    humidity: number | null
  }[]
  year: number
  // Chosen by how much data this year has: single readings, daily averages, then weekly averages.
  resolution: ClimateResolution
  current: ClimatePoint[]
  latest: {
    temperature: number
    humidity: number | null
    measured_at: string
  } | null
}

export type SensiboDevice = {
  id: string
  name: string
  room_id: number | null
}

export type HomeLocation = {
  label: string
  latitude: number
  longitude: number
}
