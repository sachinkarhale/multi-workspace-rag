// src/db.js
//
// One shared SQLite database. Every table that holds tenant data carries a
// workspace_id column. There is exactly ONE `chunks` table for ALL workspaces'
// vector data — this is the "single shared vector store" the assignment asks
// for. Isolation is enforced by always filtering on workspace_id as part of
// the query itself (see src/retrieval.js), never by fetching everything and
// filtering in application code after the fact.

const path = require("path");
const fs = require("fs");

// Node's built-in SQLite (available unflagged from Node ~22.13+/24+) — no
// native compiler, no node-gyp, no Visual Studio required. This is why we
// use this instead of better-sqlite3, which needs a C++ toolchain to build
// on machines without a prebuilt binary for their exact Node version.
let DatabaseSync;
try {
  ({ DatabaseSync } = require("node:sqlite"));
} catch (err) {
  console.error(
    "\nThis app requires Node.js 22.13+ (or 24+) for built-in SQLite support (node:sqlite).\n" +
      "Your Node version does not expose it. Please upgrade Node and try again.\n"
  );
  throw err;
}

const DB_PATH = process.env.DB_PATH || "./data/app.db";
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const raw = new DatabaseSync(DB_PATH);
raw.exec("PRAGMA journal_mode = WAL;");
raw.exec("PRAGMA foreign_keys = ON;");

// Thin wrapper so the rest of the codebase can keep using the familiar
// better-sqlite3-style `db.prepare(sql).get/all/run(...)` shape.
const db = {
  exec: (sql) => raw.exec(sql),
  prepare: (sql) => raw.prepare(sql),
  transaction: (fn) => {
    return (...args) => {
      raw.exec("BEGIN");
      try {
        const result = fn(...args);
        raw.exec("COMMIT");
        return result;
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      }
    };
  },
};

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS workspaces (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS documents (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  filename      TEXT NOT NULL,
  content_hash  TEXT NOT NULL,   -- sha256 of raw text, used for idempotent ingestion
  char_count    INTEGER NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (workspace_id, content_hash)  -- re-uploading the same doc into the same workspace is a no-op
);

-- THE single shared vector store. workspace_id is indexed and is always part
-- of the WHERE clause before any similarity ranking happens.
CREATE TABLE IF NOT EXISTS chunks (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  document_id   TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_index   INTEGER NOT NULL,
  content       TEXT NOT NULL,
  embedding     TEXT NOT NULL,  -- JSON array of floats
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_chunks_workspace ON chunks(workspace_id);

CREATE TABLE IF NOT EXISTS messages (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  role          TEXT NOT NULL,      -- 'user' | 'assistant'
  content       TEXT NOT NULL,
  citations     TEXT,               -- JSON array, assistant messages only
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_workspace ON messages(workspace_id);

CREATE TABLE IF NOT EXISTS tool_calls (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  tool_name     TEXT NOT NULL,
  arguments     TEXT NOT NULL,   -- JSON, as requested by the model
  status        TEXT NOT NULL,   -- 'ok' | 'error'
  result        TEXT,            -- JSON
  error         TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_toolcalls_workspace ON tool_calls(workspace_id);

CREATE TABLE IF NOT EXISTS tasks (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  description   TEXT,
  done          INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tasks_workspace ON tasks(workspace_id);
`);

module.exports = db;
