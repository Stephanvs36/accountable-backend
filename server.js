require("dotenv").config();
const express = require("express");
const cors = require("cors");
const cron = require("node-cron");
const { v4: uuidv4 } = require("uuid");
const path = require("path");
const fs = require("fs");
const { initDb, run, get, all, batch } = require("./db");
const { sendReport } = require("./mailer");

const app = express();
const PORT = process.env.PORT || 3000;
const SCREENSHOT_DIR = path.join(__dirname, "data", "screenshots");
if (!fs.existsSync(SCREENSHOT_DIR)) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

app.use(cors());
app.use(express.json({ limit: "10mb" }));

function requireApiKey(req, res, next) {
  const key = req.headers["x-api-key"];
  if (!process.env.API_KEY || key === process.env.API_KEY) return next();
  res.status(401).json({ error: "Unauthorized" });
}

// ── Users ─────────────────────────────────────────────────────────────────────

app.post("/api/users", (req, res) => {
  const { name, email, partnerEmail } = req.body;
  if (!partnerEmail) return res.status(400).json({ error: "partnerEmail required" });
  const id = uuidv4();
  run("INSERT INTO users(id, name, email, partner_email) VALUES(?, ?, ?, ?)",
    [id, name || "", email || "", partnerEmail]);
  res.json({ userId: id });
});

app.patch("/api/users/:id", (req, res) => {
  const { name, partnerEmail, filterEnabled } = req.body;
  const updates = [], values = [];
  if (name !== undefined) { updates.push("name = ?"); values.push(name); }
  if (partnerEmail !== undefined) { updates.push("partner_email = ?"); values.push(partnerEmail); }
  if (filterEnabled !== undefined) { updates.push("filter_enabled = ?"); values.push(filterEnabled ? 1 : 0); }
  if (updates.length === 0) return res.json({ ok: true });
  values.push(req.params.id);
  run(`UPDATE users SET ${updates.join(", ")} WHERE id = ?`, values);
  res.json({ ok: true });
});

// ── Activity ──────────────────────────────────────────────────────────────────

app.post("/api/activity", (req, res) => {
  const { userId, entries } = req.body;
  if (!userId || !Array.isArray(entries)) return res.status(400).json({ error: "Invalid payload" });
  const user = get("SELECT id FROM users WHERE id = ?", [userId]);
  if (!user) return res.status(404).json({ error: "User not found" });
  batch(() => {
    for (const e of entries) {
      run("INSERT INTO activity(user_id, url, title, flagged, timestamp) VALUES(?, ?, ?, ?, ?)",
        [userId, e.url, e.title || "", e.flagged ? 1 : 0, e.timestamp]);
    }
  });
  res.json({ ok: true, inserted: entries.length });
});

app.get("/api/activity/:userId", requireApiKey, (req, res) => {
  const { userId } = req.params;
  const fromTs = parseInt(req.query.from) || Date.now() - 7 * 86400 * 1000;
  const toTs = parseInt(req.query.to) || Date.now();
  let sql = "SELECT * FROM activity WHERE user_id = ? AND timestamp BETWEEN ? AND ?";
  const args = [userId, fromTs, toTs];
  if (req.query.flaggedOnly === "true") sql += " AND flagged = 1";
  sql += " ORDER BY timestamp DESC LIMIT 1000";
  res.json({ entries: all(sql, args) });
});

// ── Screenshots ───────────────────────────────────────────────────────────────

app.post("/api/screenshots", (req, res) => {
  const { userId, imageBase64, timestamp } = req.body;
  if (!userId || !imageBase64) return res.status(400).json({ error: "Invalid payload" });
  const user = get("SELECT id FROM users WHERE id = ?", [userId]);
  if (!user) return res.status(404).json({ error: "User not found" });
  const filename = `${userId}_${timestamp || Date.now()}.png`;
  fs.writeFileSync(path.join(SCREENSHOT_DIR, filename), Buffer.from(imageBase64, "base64"));
  run("INSERT INTO screenshots(user_id, path, timestamp) VALUES(?, ?, ?)",
    [userId, filename, timestamp || Date.now()]);
  res.json({ ok: true, filename });
});

app.get("/api/screenshots/:userId", requireApiKey, (req, res) => {
  res.json({ screenshots: all(
    "SELECT id, path, timestamp FROM screenshots WHERE user_id = ? ORDER BY timestamp DESC LIMIT 100",
    [req.params.userId]
  )});
});

// ── Blocklist ─────────────────────────────────────────────────────────────────

app.get("/api/blocklist", (req, res) => {
  const rows = all("SELECT domain FROM blocklist WHERE user_id IS NULL OR user_id = ?",
    [req.query.userId || null]);
  res.json({ domains: rows.map(r => r.domain) });
});

app.post("/api/blocklist", requireApiKey, (req, res) => {
  const { userId, domain, category } = req.body;
  if (!domain) return res.status(400).json({ error: "domain required" });
  run("INSERT OR IGNORE INTO blocklist(user_id, domain, category) VALUES(?, ?, ?)",
    [userId || null, domain.toLowerCase(), category || null]);
  res.json({ ok: true });
});

// ── Reports ───────────────────────────────────────────────────────────────────

app.post("/api/reports/send/:userId", requireApiKey, async (req, res) => {
  const user = get("SELECT * FROM users WHERE id = ?", [req.params.userId]);
  if (!user) return res.status(404).json({ error: "User not found" });
  if (!user.partner_email) return res.status(400).json({ error: "No partner email set" });
  const days = req.body.days || 7;
  const periodEnd = Date.now(), periodStart = periodEnd - days * 86400 * 1000;
  const entries = all("SELECT * FROM activity WHERE user_id = ? AND timestamp BETWEEN ? AND ?",
    [user.id, periodStart, periodEnd]);
  await sendReport({ userName: user.name, partnerEmail: user.partner_email, entries, period: { start: periodStart, end: periodEnd } });
  run("INSERT INTO reports_sent(user_id, partner_email, period_start, period_end) VALUES(?, ?, ?, ?)",
    [user.id, user.partner_email, periodStart, periodEnd]);
  res.json({ ok: true, entriesCount: entries.length });
});

// ── Scheduled reports ─────────────────────────────────────────────────────────

async function sendWeeklyReports() {
  const users = all("SELECT * FROM users WHERE partner_email IS NOT NULL AND partner_email != ''");
  for (const user of users) {
    try {
      const periodEnd = Date.now(), periodStart = periodEnd - 7 * 86400 * 1000;
      const entries = all("SELECT * FROM activity WHERE user_id = ? AND timestamp BETWEEN ? AND ?",
        [user.id, periodStart, periodEnd]);
      await sendReport({ userName: user.name, partnerEmail: user.partner_email, entries, period: { start: periodStart, end: periodEnd } });
      run("INSERT INTO reports_sent(user_id, partner_email, period_start, period_end) VALUES(?, ?, ?, ?)",
        [user.id, user.partner_email, periodStart, periodEnd]);
    } catch (err) { console.error("Weekly report failed:", err.message); }
  }
}

cron.schedule("0 8 * * 1", sendWeeklyReports);

cron.schedule("0 20 * * *", async () => {
  const since = Date.now() - 86400 * 1000;
  const flagged = all("SELECT DISTINCT user_id FROM activity WHERE flagged = 1 AND timestamp > ?", [since]);
  for (const { user_id } of flagged) {
    const user = get("SELECT * FROM users WHERE id = ?", [user_id]);
    if (!user?.partner_email) continue;
    const alreadySent = get("SELECT id FROM reports_sent WHERE user_id = ? AND sent_at > ?", [user_id, since]);
    if (alreadySent) continue;
    const entries = all("SELECT * FROM activity WHERE user_id = ? AND timestamp > ?", [user_id, since]);
    await sendReport({ userName: user.name, partnerEmail: user.partner_email, entries, period: { start: since, end: Date.now() } })
      .catch(e => console.error("Daily report failed:", e.message));
  }
});

// ── Health ────────────────────────────────────────────────────────────────────

app.get("/health", (req, res) => res.json({ ok: true, version: "1.0.0" }));

// ── Start (wait for DB init) ──────────────────────────────────────────────────

initDb().then(() => {
  app.listen(PORT, () => console.log(`[Accountable] Backend running on port ${PORT}`));
}).catch(err => {
  console.error("Failed to init DB:", err);
  process.exit(1);
});
