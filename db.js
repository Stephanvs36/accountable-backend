// Database setup using SQLite (zero-cost, file-based, no server needed)
const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");

const DATA_DIR = path.join(__dirname, "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, "accountable.db"));

// Enable WAL mode for better concurrency
db.pragma("journal_mode = WAL");

// ─── Schema ──────────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT,
    partner_email TEXT,
    filter_enabled INTEGER DEFAULT 1,
    created_at INTEGER DEFAULT (strftime('%s','now'))
  );

  CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    url TEXT NOT NULL,
    title TEXT,
    flagged INTEGER DEFAULT 0,
    timestamp INTEGER NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_activity_user_ts ON activity(user_id, timestamp);
  CREATE INDEX IF NOT EXISTS idx_activity_flagged ON activity(flagged);

  CREATE TABLE IF NOT EXISTS screenshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    path TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS blocklist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,          -- NULL = global rule
    domain TEXT NOT NULL,
    category TEXT,
    created_at INTEGER DEFAULT (strftime('%s','now'))
  );

  CREATE TABLE IF NOT EXISTS reports_sent (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    partner_email TEXT NOT NULL,
    period_start INTEGER NOT NULL,
    period_end INTEGER NOT NULL,
    sent_at INTEGER DEFAULT (strftime('%s','now'))
  );
`);

// Seed a few default blocked domains
const seedDomains = [
  { domain: "pornhub.com", category: "adult" },
  { domain: "xvideos.com", category: "adult" },
  { domain: "xnxx.com", category: "adult" },
  { domain: "redtube.com", category: "adult" },
  { domain: "youporn.com", category: "adult" },
  { domain: "brazzers.com", category: "adult" },
  { domain: "livejasmin.com", category: "adult" },
  { domain: "chaturbate.com", category: "adult" },
  { domain: "onlyfans.com", category: "adult" },
  { domain: "fanduel.com", category: "gambling" },
  { domain: "draftkings.com", category: "gambling" },
  { domain: "bovada.lv", category: "gambling" },
];

const insertDomain = db.prepare(
  "INSERT OR IGNORE INTO blocklist(user_id, domain, category) VALUES(NULL, ?, ?)"
);
const seedAll = db.transaction(() => {
  for (const { domain, category } of seedDomains) {
    insertDomain.run(domain, category);
  }
});
seedAll();

module.exports = db;
