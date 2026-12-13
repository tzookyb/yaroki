// Photos are resized to ~1024px WebP on the client, so these are only safety limits.
// MAX_PHOTO_BYTES times both photo counts keeps R2 under its free 10 GB, even if every photo is the largest allowed.
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024
export const MAX_PLANTS = 4000
export const MAX_DIAGNOSIS_PHOTOS = 1000

// Each diagnosis turn sends photos to the AI again. Base64 and JSON encoding them must fit in the 10 ms CPU limit.
export const MAX_AI_PHOTO_BYTES = 2 * 1024 * 1024

export const MAX_R2_DELETE_KEYS = 1000

// One owner with a few phones; the cap only stops a runaway client from filling D1.
export const MAX_PUSH_SUBSCRIPTIONS = 20
