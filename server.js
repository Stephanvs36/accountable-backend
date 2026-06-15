// Accountable Backend — Express + SQLite
// Self-hostable on any $5/mo VPS (Railway, Render, Fly.io free tier)
require("dotenv").config();
const express = require("express");
const cors = require("cors");
const cron = require("node-cron");
const { v4: uuidv4 } = require("uuid");
const path = require("path");
const fs = require("fs");
const db = require("./db");
const { sendReport } = require("./mailer");

const app = express();
const PORT = process.env.PORT || 3000;
const SCREENSHOT_DIR = path.join(__dirname, "data", "screenshots");
if (!fs.existsSync(SCREENSHOT_DIR)) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

app.use(cors());
app.use(express.json({ limit: "10mb" }));

// ─── Auth middleware (simple API key) ────────────────────────────────────────

function requireApiKey(req, res, next) {
  const key = req.headers["x-api-key"];
  if (!process.env.API_KEY || key === process.env.API_KEY) return next();
  res.status(401).json({ error: "Unauthorized" });
}

// ─── User Routes ─────────────────────────────────────────────────────────────

// Register a new user (called once during setup)
app.post("/api/users", (req, res) => {
  const { name, partnerEmail } = req.body;
  if (!partnerEmail) return res.status(400).json({ error: "partnerEmail required" });

  const id = uuidv4();
  db.prepare(
    "INSERT INTO users(id, name, partner_email) VALUES(?, ?, ?)"
  ).run(id, name || "", partnerEmail);

  res.json({ userId: id });
});

// Update user settings
app.patch("/api/users/:id", (req, res) => {
  const { name, partnerEmail, filterEnabled } = req.body;
  const updates = [];
  const values = [];

  if (name !== undefined) { updates.push("name = ?"); values.push(name); }
  if (partnerEmail !== undefined) { updates.push("partner_email = ?"); values.push(partnerEmail); }
  if (filterEnabled !== undefined) { updates.push("filter_enabled = ?"); values.push(filterEnabled ? 1 : 0); }

  if (updates.length === 0) return res.json({ ok: true });
  values.push(req.params.id);
  db.prepare(`UPDATE users SET ${updates.join(", ")} WHERE id = ?`).run(...values);
  res.json({ ok: true });
});

// ─── Activity Routes ──────────────────────────────────────────────────────────

// Receive batched activity from the extension
app.post("/api/activity", (req, res) => {
  const { userId, entries } = req.body;
  if (!userId || !Array.isArray(entries)) return res.status(400).json({ error: "Invalid payload" });

  const user = db.prepare("SELECT id FROM users WHERE id = ?").get(userId);
  if (!user) return res.status(404).json({ error: "User not found" });

  const insert = db.prepare(
    "INSERT INTO activity(user_id, url, title, flagged, timestamp) VALUES(?, ?, ?, ?, ?)"
  );
  const insertMany = db.transaction((rows) => {
    for (const e of rows) {
      insert.run(userId, e.url, e.title || "", e.flagged ? 1 : 0, e.timestamp);
    }
  });
  insertMany(entries);

  res.json({ ok: true, inserted: entries.length });
});

// Get activity for a user (partner dashboard)
app.get("/api/activity/:userId", requireApiKey, (req, res) => {
  const { userId } = req.params;
  const { from, to, flaggedOnly } = req.query;
  const fromTs = parseInt(from) || Date.now() - 7 * 86400 * 1000;
  const toTs = parseInt(to) || Date.now();

  let sql = "SELECT * FROM activity WHERE user_id = ? AND timestamp BETWEEN ? AND ?";
  const args = [userId, fromTs, toTs];
  if (flaggedOnly === "true") { sql += " AND flagged = 1"; }
  sql += " ORDER BY timestamp DESC LIMIT 1000";

  const rows = db.prepare(sql).all(...args);
  res.json({ entries: rows });
});

// ─── Screenshot Routes ───────────────────────────────────────────────────────

// Receive a screenshot from the desktop agent (base64 PNG)
app.post("/api/screenshots", (req, res) => {
  const { userId, imageBase64, timestamp } = req.body;
  if (!userId || !imageBase64) return res.status(400).json({ error: "Invalid payload" });

  const user = db.prepare("SELECT id FROM users WHERE id = ?").get(userId);
  if (!user) return res.status(404).json({ error: "User not found" });

  const filename = `${userId}_${timestamp || Date.now()}.png`;
  const filepath = path.join(SCREENSHOT_DIR, filename);
  fs.writeFileSync(filepath, Buffer.from(imageBase64, "base64"));

  db.prepare("INSERT INTO screenshots(user_id, path, timestamp) VALUES(?, ?, ?)").run(
    userId, filename, timestamp || Date.now()
  );

  res.json({ ok: true, filename });
});

// List screenshots for a user
app.get("/api/screenshots/:userId", requireApiKey, (req, res) => {
  const rows = db.prepare(
    "SELECT id, path, timestamp FROM screenshots WHERE user_id = ? ORDER BY timestamp DESC LIMIT 100"
  ).all(req.params.userId);
  res.json({ screenshots: rows });
});

// Serve screenshot images
app.get("/api/screenshots/image/:filename", requireApiKey, (req, res) => {
  const filepath = path.join(SCREENSHOT_DIR, req.params.filename);
  if (!fs.existsSync(filepath)) return res.status(404).send("Not found");
  res.sendFile(filepath);
});

// ─── Blocklist Route ──────────────────────────────────────────────────────────

app.get("/api/blocklist", (req, res) => {
  const { userId } = req.query;
  const rows = db.prepare(
    "SELECT domain FROM blocklist WHERE user_id IS NULL OR user_id = ?"
  ).all(userId || null);
  res.json({ domains: rows.map((r) => r.domain) });
});

// Add a custom blocked domain for a user
app.post("/api/blocklist", requireApiKey, (req, res) => {
  const { userId, domain, category } = req.body;
  if (!domain) return res.status(400).json({ error: "domain required" });
  db.prepare("INSERT OR IGNORE INTO blocklist(user_id, domain, category) VALUES(?, ?, ?)").run(
    userId || null, domain.toLowerCase(), category || null
  );
  res.json({ ok: true });
});

// ─── Report Routes ────────────────────────────────────────────────────────────

// Manually trigger a report for a user
app.post("/api/reports/send/:userId", requireApiKey, async (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.params.userId);
  if (!user) return res.status(404).json({ error: "User not found" });
  if (!user.partner_email) return res.status(400).json({ error: "No partner email set" });

  const { days = 7 } = req.body;
  const periodEnd = Date.now();
  const periodStart = periodEnd - days * 86400 * 1000;

  const entries = db.prepare(
    "SELECT * FROM activity WHERE user_id = ? AND timestamp BETWEEN ? AND ? ORDER BY timestamp"
  ).all(user.id, periodStart, periodEnd);

  await sendReport({
    userName: user.name,
    partnerEmail: user.partner_email,
    entries,
    period: { start: periodStart, end: periodEnd },
  });

  db.prepare(
    "INSERT INTO reports_sent(user_id, partner_email, period_start, period_end) VALUES(?, ?, ?, ?)"
  ).run(user.id, user.partner_email, periodStart, periodEnd);

  res.json({ ok: true, entriesCount: entries.length });
});

// ─── Scheduled Reports (every Monday at 8am) ─────────────────────────────────

cron.schedule("0 8 * * 1", async () => {
  console.log("[Accountable] Sending weekly reports...");
  const users = db.prepare("SELECT * FROM users WHERE partner_email IS NOT NULL AND partner_email != ''").all();

  for (const user of users) {
    try {
      const periodEnd = Date.now();
      const periodStart = periodEnd - 7 * 86400 * 1000;
      const entries = db.prepare(
        "SELECT * FROM activity WHERE user_id = ? AND timestamp BETWEEN ? AND ?"
      ).all(user.id, periodStart, periodEnd);

      await sendReport({
        userName: user.name,
        partnerEmail: user.partner_email,
        entries,
        period: { start: periodStart, end: periodEnd },
      });

      db.prepare(
        "INSERT INTO reports_sent(user_id, partner_email, period_start, period_end) VALUES(?, ?, ?, ?)"
      ).run(user.id, user.partner_email, periodStart, periodEnd);

      console.log(`[Accountable] Report sent for user ${user.id} → ${user.partner_email}`);
    } catch (err) {
      console.error(`[Accountable] Failed to send report for user ${user.id}:`, err.message);
    }
  }
});

// Also send daily if there are flagged items (immediate accountability)
cron.schedule("0 20 * * *", async () => {
  const since = Date.now() - 86400 * 1000;
  const flagged = db.prepare(
    "SELECT DISTINCT user_id FROM activity WHERE flagged = 1 AND timestamp > ?"
  ).all(since);

  for (const { user_id } of flagged) {
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(user_id);
    if (!user?.partner_email) continue;

    // Check we haven't already sent today
    const alreadySent = db.prepare(
      "SELECT id FROM reports_sent WHERE user_id = ? AND sent_at > ?"
    ).get(user_id, since);
    if (alreadySent) continue;

    const entries = db.prepare(
      "SELECT * FROM activity WHERE user_id = ? AND timestamp > ?"
    ).all(user_id, since);

    await sendReport({
      userName: user.name,
      partnerEmail: user.partner_email,
      entries,
      period: { start: since, end: Date.now() },
    }).catch((e) => console.error("Daily report failed:", e.message));
  }
});

// ─── Health Check ─────────────────────────────────────────────────────────────

app.get("/health", (req, res) => res.json({ ok: true, version: "1.0.0" }));

// ─── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`[Accountable] Backend running on port ${PORT}`);
});
