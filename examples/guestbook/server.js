import http from "node:http";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
pool.on("error", (err) => console.error("Postgres idle connection failed", err.code || err.name));
const ENV = process.env.SPUR_ENVIRONMENT || "local";
const BANNER = process.env.BANNER || "Holiday Guestbook";

await pool.query(`CREATE TABLE IF NOT EXISTS notes (
  id serial PRIMARY KEY, name text NOT NULL, body text NOT NULL, created_at timestamptz DEFAULT now())`);

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function page() {
  const { rows } = await pool.query("SELECT * FROM notes ORDER BY id DESC LIMIT 50");
  const { rows: [{ count }] } = await pool.query("SELECT count(*)::int AS count FROM notes");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(BANNER)}</title><style>
body{font-family:ui-sans-serif,system-ui;background:#0f1020;color:#eee;max-width:640px;margin:40px auto;padding:0 16px}
.env{display:inline-block;padding:2px 10px;border-radius:99px;background:${ENV === "production" ? "#16a34a" : "#a855f7"};font-size:13px}
form{display:flex;gap:8px;margin:20px 0}input{flex:1;padding:10px;border-radius:8px;border:1px solid #333;background:#1a1b30;color:#eee}
button{padding:10px 16px;border-radius:8px;border:0;background:#e11d48;color:#fff;font-weight:600}
li{list-style:none;padding:12px;margin:8px 0;background:#1a1b30;border-radius:10px}small{color:#999}</style></head><body>
<h1>🎄 ${esc(BANNER)}</h1><p><span class="env">env: ${esc(ENV)}</span> &nbsp; ${count} notes in Postgres</p>
<form method="post"><input name="name" placeholder="name" required style="max-width:120px"><input name="body" placeholder="leave a note" required><button>Sign</button></form>
<ul>${rows.map((r) => `<li><b>${esc(r.name)}</b>: ${esc(r.body)}<br><small>${new Date(r.created_at).toLocaleString()}</small></li>`).join("")}</ul>
</body></html>`;
}

let writes = 0;
setInterval(() => { writes = 0; }, 60_000).unref();
http.createServer(async (req, res) => {
  try {
    if (req.method === "POST") {
      if (++writes > 60) return res.writeHead(429).end("Try again shortly");
      const chunks = [];
      let size = 0;
      for await (const c of req) {
        if ((size += c.length) > 4096) return res.writeHead(413).end("Note too large");
        chunks.push(c);
      }
      const body = Buffer.concat(chunks).toString();
      const f = new URLSearchParams(body);
      if (!f.get("name") || !f.get("body")) return res.writeHead(400).end("Missing name or note");
      await pool.query("INSERT INTO notes (name, body) VALUES ($1, $2)", [f.get("name").slice(0, 40), f.get("body").slice(0, 280)]);
      res.writeHead(303, { location: "/" }).end();
      return;
    }
    if (req.url === "/health") return res.end("ok");
    const html = await page();
    res.writeHead(200, { "content-type": "text/html" }).end(html);
  } catch (e) {
    res.writeHead(500).end("Guestbook unavailable");
  }
}).listen(process.env.PORT || 8080, () => console.log(`guestbook (${ENV}) on :${process.env.PORT || 8080}`));
