// Database using sql.js — pure JavaScript SQLite, no native compilation needed
const initSqlJs = require("sql.js");
const path = require("path");
const fs = require("fs");

const DATA_DIR = path.join(__dirname, "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, "accountable.db");

let db;

async function initDb() {
  const SQL = await initSqlJs();

  // Load existing DB from disk, or create new
  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  // Create schema
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT,
      email TEXT,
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
      timestamp INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_activity_user_ts ON activity(user_id, timestamp);

    CREATE TABLE IF NOT EXISTS screenshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      path TEXT NOT NULL,
      timestamp INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS blocklist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT,
      domain TEXT NOT NULL UNIQUE,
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

  // Seed default blocklist
  const defaults = [
    ["pornhub.com","adult"],["xvideos.com","adult"],["xnxx.com","adult"],
    ["redtube.com","adult"],["youporn.com","adult"],["brazzers.com","adult"],
    ["livejasmin.com","adult"],["chaturbate.com","adult"],["onlyfans.com","adult"],
    ["fanduel.com","gambling"],["draftkings.com","gambling"],["bovada.lv","gambling"]
  ];
  for (const [domain, category] of defaults) {
    try {
      db.run("INSERT OR IGNORE INTO blocklist(user_id, domain, category) VALUES(NULL, ?, ?)", [domain, category]);
    } catch {}
  }

  save();
  console.log("[DB] Initialized");
}

// Save DB to disk after every write
function save() {
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

// Helper: run a write statement and save
function run(sql, params = []) {
  db.run(sql, params);
  save();
}

// Helper: get one row
function get(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  if (stmt.step()) {
    const row = stmt.getAsObject();
    stmt.free();
    return row;
  }
  stmt.free();
  return null;
}

// Helper: get all rows
function all(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

// Helper: run multiple writes in a batch (simulate transaction)
function batch(fn) {
  db.run("BEGIN");
  try {
    fn();
    db.run("COMMIT");
    save();
  } catch (e) {
    db.run("ROLLBACK");
    throw e;
  }
}

module.exports = { initDb, run, get, all, batch, save };
