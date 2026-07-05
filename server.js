// Interactive Life Planner — zero-dependency local server
// Time-block planner with a did-you-do-it loop, mood tracking, and an
// AI brain-dump that builds your ideal week via headless Claude.
// Localhost only — http://127.0.0.1:4321 — never exposed to the internet.

const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const PORT = 4321;
const PUBLIC = path.join(__dirname, "public");
const DATA_DIR = path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "planner.json");

// ---------- store ----------
// Single-user local app: the whole state lives in one JSON document.
// Writes are atomic (tmp file + rename) so a crash can't corrupt it.

const EMPTY_STATE = { blocks: [], moods: {}, meta: { createdAt: null } };

function loadState() {
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    const j = JSON.parse(raw);
    return {
      blocks: Array.isArray(j.blocks) ? j.blocks : [],
      moods: j.moods && typeof j.moods === "object" ? j.moods : {},
      meta: j.meta && typeof j.meta === "object" ? j.meta : { createdAt: null },
    };
  } catch {
    return JSON.parse(JSON.stringify(EMPTY_STATE));
  }
}

function saveState(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

function validBlock(b) {
  return (
    b &&
    typeof b.id === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(b.date || "") &&
    /^\d{2}:\d{2}$/.test(b.start || "") &&
    /^\d{2}:\d{2}$/.test(b.end || "") &&
    typeof b.title === "string" &&
    b.title.trim().length > 0 &&
    ["planned", "done", "skipped"].includes(b.status)
  );
}

function sanitizeState(j) {
  const state = JSON.parse(JSON.stringify(EMPTY_STATE));
  if (j && Array.isArray(j.blocks)) state.blocks = j.blocks.filter(validBlock);
  if (j && j.moods && typeof j.moods === "object") {
    for (const [date, m] of Object.entries(j.moods)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && m && Number.isInteger(m.score) && m.score >= 1 && m.score <= 5) {
        state.moods[date] = { score: m.score, note: typeof m.note === "string" ? m.note.slice(0, 500) : "" };
      }
    }
  }
  state.meta = { createdAt: (j && j.meta && j.meta.createdAt) || new Date().toISOString() };
  return state;
}

// ---------- AI: brain-dump -> ideal week ----------
// Spawns `claude -p` headless (same pattern as Brain Dashboard). The prompt
// demands strict JSON; we parse defensively and always answer the browser.

function planWeek(dump, weekStart, res) {
  const prompt = [
    "You are a weekly planning engine. Turn the user's messy brain-dump into an ideal week of time blocks.",
    "",
    "Rules:",
    `- The week starts Monday ${weekStart}. Use dates ${weekStart} through the following Sunday.`,
    "- Blocks live between 06:00 and 23:00, in HH:MM 24h format, 30 min to 3 h long, no overlaps within a day.",
    "- Cover what the user actually said: commitments, goals, gym, study, work, rest. Add meals/sleep-adjacent routines only if the user hints at them.",
    "- 3 to 7 blocks per day is the sweet spot. Leave breathing room; do not tile every hour.",
    '- Category must be one of: "deep-work", "admin", "health", "social", "rest", "learning".',
    "",
    "Answer with ONLY a JSON object, no markdown fence, no commentary, exactly this shape:",
    '{"blocks":[{"date":"YYYY-MM-DD","start":"HH:MM","end":"HH:MM","title":"...","category":"deep-work"}],"summary":"one sentence on the shape of the week","misaligned":["short flags where the dump conflicts with the plan or itself"]}',
    "",
    "Brain-dump:",
    dump,
  ].join("\n");

  const child = spawn("claude", ["-p", "--output-format", "json"], { cwd: __dirname, shell: true });
  let out = "", err = "";
  const timer = setTimeout(() => { try { child.kill(); } catch {} }, 180000);
  child.stdout.on("data", (d) => (out += d.toString()));
  child.stderr.on("data", (d) => (err += d.toString()));
  child.on("close", () => {
    clearTimeout(timer);
    let payload = { ok: false, error: "Claude gave no usable plan." };
    try {
      const j = JSON.parse(out);
      const text = (j.result || "").trim();
      const match = text.match(/\{[\s\S]*\}/); // tolerate stray prose around the JSON
      const plan = JSON.parse(match ? match[0] : text);
      const blocks = (Array.isArray(plan.blocks) ? plan.blocks : [])
        .filter(
          (b) =>
            /^\d{4}-\d{2}-\d{2}$/.test(b.date || "") &&
            /^\d{2}:\d{2}$/.test(b.start || "") &&
            /^\d{2}:\d{2}$/.test(b.end || "") &&
            typeof b.title === "string" &&
            b.title.trim()
        )
        .map((b) => ({
          date: b.date,
          start: b.start,
          end: b.end,
          title: b.title.trim().slice(0, 120),
          category: ["deep-work", "admin", "health", "social", "rest", "learning"].includes(b.category) ? b.category : "admin",
        }));
      if (blocks.length) {
        payload = {
          ok: true,
          blocks,
          summary: typeof plan.summary === "string" ? plan.summary : "",
          misaligned: Array.isArray(plan.misaligned) ? plan.misaligned.filter((s) => typeof s === "string") : [],
          costUsd: j.total_cost_usd || 0,
        };
      }
    } catch {
      payload = { ok: false, error: (err.trim() || "Could not parse Claude's response.").slice(0, 400) };
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  });
  child.on("error", (e) => {
    clearTimeout(timer);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "Could not start Claude: " + e.message }));
  });
  child.stdin.write(prompt);
  child.stdin.end();
}

// ---------- static serving ----------
const MIME = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png" };
function serveStatic(res, file) {
  const full = path.normalize(path.join(PUBLIC, file));
  if (!full.startsWith(PUBLIC)) return res.writeHead(403).end();
  fs.readFile(full, (e, data) => {
    if (e) return res.writeHead(404).end("Not found");
    res.writeHead(200, { "Content-Type": MIME[path.extname(full)] || "text/plain" });
    res.end(data);
  });
}

function readBody(req, cb) {
  let body = "";
  req.on("data", (c) => {
    body += c;
    if (body.length > 2_000_000) req.destroy();
  });
  req.on("end", () => cb(body));
}

// ---------- server ----------
const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];

  if (url === "/api/state" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(loadState()));
  }

  if (url === "/api/state" && req.method === "POST") {
    return readBody(req, (body) => {
      try {
        const state = sanitizeState(JSON.parse(body));
        saveState(state);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, blocks: state.blocks.length }));
      } catch (e) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Bad state payload" }));
      }
    });
  }

  if (url === "/api/plan" && req.method === "POST") {
    return readBody(req, (body) => {
      let dump = "", weekStart = "";
      try { const j = JSON.parse(body); dump = (j.dump || "").trim(); weekStart = j.weekStart || ""; } catch {}
      if (!dump || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ok: false, error: "Need a brain-dump and a weekStart date." }));
      }
      planWeek(dump.slice(0, 8000), weekStart, res);
    });
  }

  serveStatic(res, url === "/" ? "index.html" : url.slice(1));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`\n  Interactive Life Planner -> http://127.0.0.1:${PORT}\n`);
});
