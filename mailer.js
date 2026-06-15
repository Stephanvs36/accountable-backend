// Email reporting via Nodemailer
// Supports any SMTP provider. Free options: Brevo (300/day), Mailjet, Gmail SMTP
const nodemailer = require("nodemailer");

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || "smtp.gmail.com",
  port: parseInt(process.env.SMTP_PORT || "587"),
  secure: false,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS, // For Gmail: use App Password
  },
});

function formatDate(ts) {
  return new Date(ts).toLocaleString("en-US", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function buildEmailHtml({ userName, partnerEmail, entries, period }) {
  const total = entries.length;
  const flagged = entries.filter((e) => e.flagged);
  const domains = {};
  for (const e of entries) {
    try {
      const host = new URL(e.url).hostname;
      domains[host] = (domains[host] || 0) + 1;
    } catch {}
  }
  const topDomains = Object.entries(domains)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  const flaggedRows = flagged
    .slice(0, 20)
    .map(
      (e) => `
    <tr style="background:#fff5f5">
      <td style="padding:6px 10px;font-size:13px;color:#dc2626">${e.url.slice(0, 70)}</td>
      <td style="padding:6px 10px;font-size:12px;color:#6b7280">${formatDate(e.timestamp)}</td>
    </tr>`
    )
    .join("");

  const topRows = topDomains
    .map(
      ([host, count]) => `
    <tr>
      <td style="padding:6px 10px;font-size:13px">${host}</td>
      <td style="padding:6px 10px;font-size:13px;text-align:center">${count}</td>
    </tr>`
    )
    .join("");

  return `
<!DOCTYPE html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f3f4f6;margin:0;padding:20px">
  <div style="max-width:600px;margin:0 auto;background:white;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.08)">
    <div style="background:#2563eb;color:white;padding:24px">
      <h1 style="margin:0;font-size:22px">Accountable — Activity Report</h1>
      <p style="margin:6px 0 0;opacity:.85;font-size:14px">
        ${formatDate(period.start)} → ${formatDate(period.end)}
      </p>
    </div>
    <div style="padding:24px">
      <p style="font-size:15px;color:#374151">
        Here is the activity report for <strong>${userName || "your partner"}</strong>.
      </p>

      <!-- Summary -->
      <div style="display:flex;gap:16px;margin:20px 0">
        <div style="flex:1;background:#eff6ff;border-radius:8px;padding:16px;text-align:center">
          <div style="font-size:32px;font-weight:700;color:#2563eb">${total}</div>
          <div style="font-size:13px;color:#6b7280;margin-top:4px">Total sites visited</div>
        </div>
        <div style="flex:1;background:${flagged.length > 0 ? "#fff5f5" : "#f0fdf4"};border-radius:8px;padding:16px;text-align:center">
          <div style="font-size:32px;font-weight:700;color:${flagged.length > 0 ? "#dc2626" : "#16a34a"}">${flagged.length}</div>
          <div style="font-size:13px;color:#6b7280;margin-top:4px">Flagged visits</div>
        </div>
      </div>

      ${
        flagged.length > 0
          ? `<h3 style="font-size:15px;font-weight:600;color:#dc2626;margin:20px 0 8px">⚠️ Flagged Sites</h3>
      <table style="width:100%;border-collapse:collapse;font-family:inherit">
        <thead>
          <tr style="background:#fee2e2">
            <th style="padding:8px 10px;text-align:left;font-size:12px;color:#991b1b">URL</th>
            <th style="padding:8px 10px;text-align:left;font-size:12px;color:#991b1b">Time</th>
          </tr>
        </thead>
        <tbody>${flaggedRows}</tbody>
      </table>`
          : `<div style="background:#f0fdf4;border-radius:8px;padding:16px;text-align:center;color:#16a34a;font-weight:600">✓ No flagged content — great week!</div>`
      }

      <h3 style="font-size:15px;font-weight:600;color:#374151;margin:24px 0 8px">Most Visited Sites</h3>
      <table style="width:100%;border-collapse:collapse;font-family:inherit">
        <thead>
          <tr style="background:#f3f4f6">
            <th style="padding:8px 10px;text-align:left;font-size:12px;color:#6b7280">Domain</th>
            <th style="padding:8px 10px;text-align:center;font-size:12px;color:#6b7280">Visits</th>
          </tr>
        </thead>
        <tbody>${topRows}</tbody>
      </table>

      <p style="font-size:12px;color:#9ca3af;margin-top:24px;border-top:1px solid #e5e7eb;padding-top:16px">
        Sent by Accountable · Self-hosted accountability software
      </p>
    </div>
  </div>
</body>
</html>`;
}

async function sendReport({ userName, partnerEmail, entries, period }) {
  const flaggedCount = entries.filter((e) => e.flagged).length;
  const subject =
    flaggedCount > 0
      ? `⚠️ Accountable Report — ${flaggedCount} flagged visit${flaggedCount > 1 ? "s" : ""}`
      : `✓ Accountable Report — Clean week`;

  await transporter.sendMail({
    from: `"Accountable" <${process.env.SMTP_USER}>`,
    to: partnerEmail,
    subject,
    html: buildEmailHtml({ userName, partnerEmail, entries, period }),
  });
}

module.exports = { sendReport };
