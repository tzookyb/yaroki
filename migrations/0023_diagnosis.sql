-- A problem with a plant, discussed with the AI in a chat. It stays open until the owner ends it,
-- and then keeps a summary that later cases of the same plant are given.
CREATE TABLE diagnosis_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plant_id INTEGER NOT NULL REFERENCES plants (id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  -- 1 once the owner asked to end the case but the AI still needed information to summarize it.
  finishing INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT
);
CREATE INDEX idx_diagnosis_cases_plant ON diagnosis_cases (plant_id);
CREATE UNIQUE INDEX idx_diagnosis_cases_open ON diagnosis_cases (plant_id) WHERE status = 'open';

-- Each row is a text or a photo. options holds the AI's quick replies as a JSON array.
CREATE TABLE diagnosis_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL REFERENCES diagnosis_cases (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'ai')),
  text TEXT,
  photo_key TEXT,
  options TEXT NOT NULL DEFAULT '[]',
  request_photo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_diagnosis_messages_case ON diagnosis_messages (case_id);
