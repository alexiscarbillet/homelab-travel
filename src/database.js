import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function defaultDatabasePath() {
  return process.env.DB_PATH || join(process.cwd(), "data", "travel.sqlite");
}

export const PEOPLE = ["user1", "user2"];
export const TRAVELLERS = ["both", "user1", "user2"];
export const KINDS = ["visit", "activity", "food", "transport", "other"];

// Trips are shared: both people plan and change all of them. Every row says who changed it last.
export function createDatabase(dbPath = defaultDatabasePath()) {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  }
  const database = new DatabaseSync(dbPath);
  database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY CHECK (id IN ('user1', 'user2')),
      name TEXT NOT NULL
    ) STRICT;
    INSERT OR IGNORE INTO people (id, name) VALUES ('user1', 'User 1'), ('user2', 'User 2');

    -- A trip without dates is an idea: somewhere we would like to go.
    CREATE TABLE IF NOT EXISTS trips (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      start_date TEXT,
      end_date TEXT,
      travellers TEXT NOT NULL DEFAULT 'both' CHECK (travellers IN ('both', 'user1', 'user2')),
      currency TEXT NOT NULL DEFAULT 'CAD',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT,
      CHECK ((start_date IS NULL) = (end_date IS NULL)),
      CHECK (end_date >= start_date)
    ) STRICT;

    -- Where we want to go during the trip, in the order of the route.
    CREATE TABLE IF NOT EXISTS places (
      id INTEGER PRIMARY KEY,
      trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      country TEXT,
      lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
      lon REAL NOT NULL CHECK (lon BETWEEN -180 AND 180),
      notes TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      updated_by TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS places_trip ON places (trip_id, position);

    -- Where we sleep: from the check-in day to the check-out day (that night not included).
    CREATE TABLE IF NOT EXISTS stays (
      id INTEGER PRIMARY KEY,
      trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT '',
      check_in TEXT,
      check_out TEXT,
      lat REAL CHECK (lat BETWEEN -90 AND 90),
      lon REAL CHECK (lon BETWEEN -180 AND 180),
      link TEXT,
      booking TEXT NOT NULL DEFAULT '',
      cost REAL CHECK (cost >= 0),
      notes TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      updated_by TEXT,
      CHECK (check_out IS NULL OR check_in IS NULL OR check_out >= check_in)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS stays_trip ON stays (trip_id, check_in);

    -- What we do. day NULL: an idea not put on a day yet. links: a JSON array of http(s) addresses.
    CREATE TABLE IF NOT EXISTS activities (
      id INTEGER PRIMARY KEY,
      trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      day TEXT,
      time TEXT,
      end_time TEXT,
      kind TEXT NOT NULL DEFAULT 'activity' CHECK (kind IN ('visit', 'activity', 'food', 'transport', 'other')),
      title TEXT NOT NULL,
      place TEXT NOT NULL DEFAULT '',
      lat REAL CHECK (lat BETWEEN -90 AND 90),
      lon REAL CHECK (lon BETWEEN -180 AND 180),
      links TEXT NOT NULL DEFAULT '[]',
      cost REAL CHECK (cost >= 0),
      done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
      notes TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS activities_trip ON activities (trip_id, day, time);

    -- Tickets and bookings: PDF or image files of up to 10 MB, kept in ATTACHMENTS_DIR/<id>.
    -- Attached to the trip, or to one stay or one activity of it.
    CREATE TABLE IF NOT EXISTS attachments (
      id INTEGER PRIMARY KEY,
      trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      stay_id INTEGER REFERENCES stays(id) ON DELETE SET NULL,
      activity_id INTEGER REFERENCES activities(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
      size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_by TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS attachments_trip ON attachments (trip_id);
  `);
  return database;
}

export function listPeople(database) {
  return database.prepare("SELECT id, name FROM people ORDER BY id").all().map((row) => ({ ...row }));
}

export function renamePerson(database, id, name) {
  database.prepare("UPDATE people SET name = ? WHERE id = ?").run(name, id);
}
