// Interactive Life Planner — frontend
// State lives on the server (data/planner.json); this file renders the week,
// runs the did-you-do-it loop, mood check-ins, XP/streaks, and the brain-dump flow.

"use strict";

const START_HOUR = 6;
const END_HOUR = 23; // grid covers 06:00–23:00
const HOUR_H = 44; // must match --hour-h in styles.css
const CATEGORIES = ["deep-work", "learning", "health", "admin", "social", "rest"];

const $ = (s) => document.querySelector(s);

let state = { blocks: [], moods: {}, meta: {} };
let weekStart = mondayOf(new Date()); // Date of the Monday shown
let editingId = null; // block id in the editor, or null for new
let pendingPlan = null; // last AI plan preview

// ---------- date helpers (all local time) ----------

function pad(n) { return String(n).padStart(2, "0"); }
function iso(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function todayIso() { return iso(new Date()); }
function mondayOf(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const shift = (x.getDay() + 6) % 7; // Mon=0 ... Sun=6
  x.setDate(x.getDate() - shift);
  return x;
}
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function minutes(hhmm) { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; }
function fmtTime(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  const ap = h < 12 ? "am" : "pm";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12}${ap}` : `${h12}:${pad(m)}${ap}`;
}
function blockEndPassed(b) {
  return new Date(`${b.date}T${b.end}`) < new Date();
}

// ---------- persistence ----------

async function loadState() {
  try {
    const r = await fetch("/api/state");
    state = await r.json();
  } catch {
    toast("Could not reach the server — is it running?");
  }
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await fetch("/api/state", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(state) });
    } catch {
      toast("Save failed — server offline?");
    }
  }, 400);
}

// ---------- scoring: follow-through, XP, streak ----------

function dayBlocks(dateIso) { return state.blocks.filter((b) => b.date === dateIso); }

function dayScore(dateIso) {
  const blocks = dayBlocks(dateIso);
  if (!blocks.length) return null;
  const done = blocks.filter((b) => b.status === "done").length;
  return { done, total: blocks.length, pct: Math.round((100 * done) / blocks.length) };
}

function totalXp() {
  let xp = 0;
  const byDay = {};
  for (const b of state.blocks) {
    if (b.status === "done") {
      xp += 10;
      (byDay[b.date] = byDay[b.date] || []).push(b);
    }
  }
  // full-day clear bonus: every planned block that day resolved done
  for (const [date, doneBlocks] of Object.entries(byDay)) {
    if (doneBlocks.length === dayBlocks(date).length && doneBlocks.length >= 3) xp += 25;
  }
  return xp;
}

function levelFromXp(xp) {
  const lvl = Math.floor(Math.sqrt(xp / 50)) + 1;
  const floor = 50 * (lvl - 1) ** 2;
  const next = 50 * lvl ** 2;
  return { lvl, pct: Math.min(100, Math.round((100 * (xp - floor)) / (next - floor))) };
}

function streak() {
  // consecutive days ending today (or yesterday if today isn't scored yet)
  // where the day had blocks and >=80% of them were done
  let n = 0;
  let d = new Date();
  const todayS = dayScore(todayIso());
  if (!todayS || todayS.pct < 80) d = addDays(d, -1); // today still in play
  for (;;) {
    const s = dayScore(iso(d));
    if (!s || s.pct < 80) break;
    n++;
    d = addDays(d, -1);
    if (n > 3650) break;
  }
  return n;
}

// ---------- header / stats rendering ----------

function renderHeader() {
  const h = new Date().getHours();
  $("#greeting").textContent = h < 12 ? "Good morning, Alex" : h < 18 ? "Good afternoon, Alex" : "Good evening, Alex";
  $("#todayLabel").textContent = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

  const wEnd = addDays(weekStart, 6);
  const sameMonth = weekStart.getMonth() === wEnd.getMonth();
  const fmt = (d, m) => d.toLocaleDateString(undefined, m ? { month: "short", day: "numeric" } : { day: "numeric" });
  $("#weekLabel").textContent = `${fmt(weekStart, true)} – ${fmt(wEnd, !sameMonth)}`;

  const st = streak();
  const el = $("#streak");
  el.textContent = `🔥 ${st}`;
  el.classList.toggle("cold", st === 0);

  const xp = totalXp();
  const { lvl, pct } = levelFromXp(xp);
  $("#levelBadge").textContent = `Lv ${lvl} · ${xp} XP`;
  $("#xpFill").style.width = pct + "%";
}

function renderMood() {
  const today = todayIso();
  const m = state.moods[today];
  const btns = $("#moodBtns");
  btns.innerHTML = "";
  const faces = ["😖", "😕", "😐", "🙂", "😄"];
  faces.forEach((f, i) => {
    const b = document.createElement("button");
    b.textContent = f;
    b.title = `${i + 1}/5`;
    if (m && m.score === i + 1) b.classList.add("picked");
    b.onclick = () => {
      state.moods[today] = { score: i + 1, note: "" };
      save();
      renderMood();
      renderStats();
      toast(`Mood logged: ${f}`);
    };
    btns.appendChild(b);
  });
  $("#moodDone").hidden = !m;
  if (m) $("#moodDone").textContent = "logged ✓ (tap to change)";
}

function renderStats() {
  const wrap = $("#stats");
  wrap.innerHTML = "";
  const today = todayIso();
  const ts = dayScore(today);

  // week follow-through
  let done = 0, total = 0;
  for (let i = 0; i < 7; i++) {
    const s = dayScore(iso(addDays(weekStart, i)));
    if (s) { done += s.done; total += s.total; }
  }

  const cards = [
    { k: ts ? `${ts.pct}%` : "—", l: "today's follow-through", good: ts && ts.pct >= 80 },
    { k: total ? `${Math.round((100 * done) / total)}%` : "—", l: "this week", good: total && done / total >= 0.8 },
    { k: `${done}/${total || 0}`, l: "blocks done this week", good: false },
  ];
  for (const c of cards) {
    const d = document.createElement("div");
    d.className = "stat-card";
    d.innerHTML = `<div class="k${c.good ? " good" : ""}"></div><div class="l"></div>`;
    d.querySelector(".k").textContent = c.k;
    d.querySelector(".l").textContent = c.l;
    wrap.appendChild(d);
  }

  // category legend
  const legend = el("div", "legend");
  const names = { "deep-work": "Deep work", learning: "Learning", health: "Health", admin: "Admin", social: "Social", rest: "Rest" };
  for (const c of CATEGORIES) {
    const chip = el("span", "chip");
    chip.innerHTML = `<span class="dot"></span>`;
    chip.querySelector(".dot").style.setProperty("--cat", `var(--c-${c})`);
    chip.appendChild(document.createTextNode(names[c]));
    legend.appendChild(chip);
  }
  wrap.appendChild(legend);

  // mini week: bar = follow-through, emoji = mood
  const mini = document.createElement("div");
  mini.className = "mini-week";
  const faces = ["😖", "😕", "😐", "🙂", "😄"];
  for (let i = 0; i < 7; i++) {
    const d = addDays(weekStart, i);
    const dIso = iso(d);
    const s = dayScore(dIso);
    const m = state.moods[dIso];
    const el = document.createElement("div");
    el.className = "mini-day";
    el.innerHTML = `<span class="m"></span><div class="mini-bar-wrap"><div class="mini-bar"></div></div><span class="d"></span>`;
    el.querySelector(".m").textContent = m ? faces[m.score - 1] : "";
    el.querySelector(".mini-bar").style.height = (s ? s.pct : 0) + "%";
    el.querySelector(".d").textContent = d.toLocaleDateString(undefined, { weekday: "narrow" });
    el.title = `${dIso}: ${s ? s.pct + "% done" : "no blocks"}${m ? ", mood " + m.score + "/5" : ""}`;
    mini.appendChild(el);
  }
  wrap.appendChild(mini);
}

// ---------- grid rendering ----------

function renderGrid() {
  const grid = $("#grid");
  grid.innerHTML = "";
  const today = todayIso();

  // header row
  grid.appendChild(el("div", "corner"));
  for (let i = 0; i < 7; i++) {
    const d = addDays(weekStart, i);
    const dIso = iso(d);
    const head = el("div", "day-head" + (dIso === today ? " today" : ""));
    const s = dayScore(dIso);
    head.innerHTML = `<div class="dow"></div><div class="dom"></div><div class="day-score"></div>`;
    head.querySelector(".dow").textContent = d.toLocaleDateString(undefined, { weekday: "short" });
    head.querySelector(".dom").textContent = d.getDate();
    const sc = head.querySelector(".day-score");
    if (s) {
      sc.textContent = `${s.done}/${s.total}`;
      if (s.done === s.total) sc.classList.add("full");
    }
    grid.appendChild(head);
  }

  // time labels
  const timeCol = el("div", "time-col");
  for (let h = START_HOUR; h <= END_HOUR; h++) {
    const t = el("div", "time-label");
    const s = document.createElement("span");
    s.textContent = fmtTime(`${pad(h)}:00`);
    t.appendChild(s);
    timeCol.appendChild(t);
  }
  grid.appendChild(timeCol);

  // empty-week nudge
  const weekHasBlocks = Array.from({ length: 7 }, (_, i) => iso(addDays(weekStart, i))).some((d) => dayBlocks(d).length);
  document.querySelectorAll(".empty-week").forEach((n) => n.remove());
  if (!weekHasBlocks) {
    const hint = el("div", "empty-week");
    hint.innerHTML = `<div class="big">🗓️</div>Nothing planned this week yet.<br/>Click any slot to add a block, or hit <b>🧠 Brain-dump</b> and let Claude lay the week out.`;
    document.body.appendChild(hint);
  }

  // day columns
  const colH = (END_HOUR - START_HOUR + 1) * HOUR_H;
  for (let i = 0; i < 7; i++) {
    const d = addDays(weekStart, i);
    const dIso = iso(d);
    const col = el("div", "day-col" + (dIso === today ? " today" : "") + (i >= 5 ? " weekend" : ""));
    col.style.height = colH + "px";
    col.dataset.date = dIso;

    col.addEventListener("click", (e) => {
      if (e.target !== col) return; // block clicks handled separately
      const y = e.offsetY;
      const mins = START_HOUR * 60 + Math.floor(y / HOUR_H) * 60 + (y % HOUR_H >= HOUR_H / 2 ? 30 : 0);
      openBlockModal(null, dIso, `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`);
    });

    for (const b of dayBlocks(dIso)) col.appendChild(renderBlock(b));

    if (dIso === today) {
      const now = new Date();
      const mins = now.getHours() * 60 + now.getMinutes();
      if (mins >= START_HOUR * 60 && mins <= (END_HOUR + 1) * 60) {
        const line = el("div", "now-line");
        line.style.top = ((mins - START_HOUR * 60) / 60) * HOUR_H + "px";
        col.appendChild(line);
      }
    }
    grid.appendChild(col);
  }
}

function renderBlock(b) {
  const startM = Math.max(minutes(b.start), START_HOUR * 60);
  const endM = Math.min(Math.max(minutes(b.end), startM + 20), (END_HOUR + 1) * 60);
  const div = el("div", "block " + b.status + (b.status === "planned" && blockEndPassed(b) ? " overdue" : ""));
  div.style.setProperty("--cat", `var(--c-${b.category || "admin"})`);
  div.style.top = ((startM - START_HOUR * 60) / 60) * HOUR_H + "px";
  div.style.height = Math.max(22, ((endM - startM) / 60) * HOUR_H - 3) + "px";
  div.innerHTML = `<div class="bt"></div><div class="bh"></div>`;
  div.querySelector(".bt").textContent = b.title;
  div.querySelector(".bh").textContent = `${fmtTime(b.start)}–${fmtTime(b.end)}`;
  div.onclick = (e) => { e.stopPropagation(); openBlockModal(b.id); };
  return div;
}

function el(tag, cls) { const d = document.createElement(tag); if (cls) d.className = cls; return d; }

function renderAll() {
  renderHeader();
  renderMood();
  renderGrid();
  renderStats();
}

// ---------- block modal ----------

function openBlockModal(id, dateIso, startHint) {
  editingId = id;
  const b = id ? state.blocks.find((x) => x.id === id) : null;
  $("#blockModalTitle").textContent = b ? "Edit block" : "New block";
  $("#bTitle").value = b ? b.title : "";
  $("#bDate").value = b ? b.date : dateIso || todayIso();
  $("#bCategory").value = b ? b.category : "deep-work";
  $("#bStart").value = b ? b.start : startHint || "09:00";
  $("#bEnd").value = b ? b.end : startHint ? addHour(startHint) : "10:00";
  $("#bDelete").hidden = !b;
  // did-you-do-it: offer resolution when the block exists and its start has passed
  const showResolve = b && new Date(`${b.date}T${b.start}`) < new Date();
  $("#resolveActions").hidden = !showResolve;
  $("#blockOverlay").hidden = false;
  $("#bTitle").focus();
}

function addHour(hhmm) {
  const m = Math.min(minutes(hhmm) + 60, (END_HOUR + 1) * 60 - 30);
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

function closeBlockModal() { $("#blockOverlay").hidden = true; editingId = null; }

$("#blockForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = $("#bTitle").value.trim();
  const date = $("#bDate").value;
  const start = $("#bStart").value;
  const end = $("#bEnd").value;
  if (!title || !date || !start || !end) return;
  if (minutes(end) <= minutes(start)) { toast("End must be after start"); return; }
  if (editingId) {
    const b = state.blocks.find((x) => x.id === editingId);
    Object.assign(b, { title, date, start, end, category: $("#bCategory").value });
  } else {
    state.blocks.push({
      id: String(Date.now()) + Math.random().toString(36).slice(2, 6),
      title, date, start, end,
      category: $("#bCategory").value,
      status: "planned",
    });
  }
  save();
  closeBlockModal();
  renderAll();
});

$("#bCancel").onclick = closeBlockModal;
$("#bDelete").onclick = () => {
  state.blocks = state.blocks.filter((x) => x.id !== editingId);
  save();
  closeBlockModal();
  renderAll();
};
$("#blockOverlay").addEventListener("click", (e) => { if (e.target === $("#blockOverlay")) closeBlockModal(); });

function resolve(status) {
  const b = state.blocks.find((x) => x.id === editingId);
  if (!b) return;
  b.status = status;
  save();
  closeBlockModal();
  renderAll();
  if (status === "done") {
    toast("+10 XP ✓");
    const s = dayScore(b.date);
    if (s && s.done === s.total && s.total >= 2) {
      confetti();
      toast(`Day cleared — ${s.total}/${s.total} 🎉`);
    }
  }
}
$("#bDone").onclick = () => resolve("done");
$("#bSkip").onclick = () => resolve("skipped");
$("#bReplan").onclick = () => resolve("planned");

// ---------- brain-dump flow ----------

$("#openDump").onclick = () => {
  $("#dumpOverlay").hidden = false;
  $("#planPreview").hidden = true;
  $("#planStatus").textContent = "";
  $("#dumpText").focus();
};
$("#dumpCancel").onclick = () => { $("#dumpOverlay").hidden = true; };
$("#dumpOverlay").addEventListener("click", (e) => { if (e.target === $("#dumpOverlay")) $("#dumpOverlay").hidden = true; });

$("#dumpGo").onclick = async () => {
  const dump = $("#dumpText").value.trim();
  if (!dump) { toast("Write the dump first"); return; }
  $("#dumpGo").disabled = true;
  $("#planStatus").textContent = "Claude is planning your week… (can take a minute)";
  try {
    const r = await fetch("/api/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dump, weekStart: iso(weekStart) }),
    });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || "planning failed");
    pendingPlan = j;
    $("#planStatus").textContent = "";
    $("#planSummary").textContent = j.summary || "";
    const flags = $("#planFlags");
    flags.innerHTML = "";
    for (const f of j.misaligned || []) {
      const li = document.createElement("li");
      li.textContent = f;
      flags.appendChild(li);
    }
    const list = $("#planBlocks");
    list.innerHTML = "";
    for (const b of j.blocks) {
      const item = el("div", "preview-item");
      item.style.setProperty("--cat", `var(--c-${b.category})`);
      item.innerHTML = `<span class="pd"></span><span class="pt"></span>`;
      item.querySelector(".pd").textContent = `${b.date.slice(5)} ${b.start}–${b.end}`;
      item.querySelector(".pt").textContent = b.title;
      list.appendChild(item);
    }
    $("#planPreview").hidden = false;
  } catch (e) {
    $("#planStatus").textContent = "✗ " + e.message;
  } finally {
    $("#dumpGo").disabled = false;
  }
};

$("#planDiscard").onclick = () => { pendingPlan = null; $("#planPreview").hidden = true; };
$("#planApply").onclick = () => {
  if (!pendingPlan) return;
  for (const b of pendingPlan.blocks) {
    state.blocks.push({
      id: String(Date.now()) + Math.random().toString(36).slice(2, 6),
      ...b,
      status: "planned",
    });
  }
  save();
  pendingPlan = null;
  $("#dumpOverlay").hidden = true;
  renderAll();
  confetti();
  toast("Week built — review and tweak the blocks ✓");
};

// ---------- week nav ----------

$("#prevWeek").onclick = () => { weekStart = addDays(weekStart, -7); renderAll(); };
$("#nextWeek").onclick = () => { weekStart = addDays(weekStart, 7); renderAll(); };
$("#jumpToday").onclick = () => { weekStart = mondayOf(new Date()); renderAll(); };

// ---------- confetti + toast ----------

function confetti() {
  const cv = $("#confetti");
  cv.width = innerWidth;
  cv.height = innerHeight;
  const ctx = cv.getContext("2d");
  const colors = ["#6c8cff", "#34d3a6", "#ffb84d", "#ff7eb6", "#4dd0e1", "#b39dfb"];
  const parts = Array.from({ length: 140 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 240,
    y: innerHeight * 0.55,
    vx: (Math.random() - 0.5) * 13,
    vy: -6 - Math.random() * 9,
    r: 3 + Math.random() * 4,
    c: colors[(Math.random() * colors.length) | 0],
    a: 1,
    spin: Math.random() * Math.PI,
  }));
  let t = 0;
  (function tick() {
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (const p of parts) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.32;
      p.a -= 0.011;
      p.spin += 0.1;
      if (p.a <= 0) continue;
      ctx.globalAlpha = Math.max(0, p.a);
      ctx.fillStyle = p.c;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.spin);
      ctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    if (++t < 110) requestAnimationFrame(tick);
    else ctx.clearRect(0, 0, cv.width, cv.height);
  })();
}

let toastTimer = null;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

// ---------- boot ----------

(async function boot() {
  await loadState();
  renderAll();
  setInterval(renderAll, 60_000); // keep now-line, overdue pulses, greeting fresh
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closeBlockModal(); $("#dumpOverlay").hidden = true; }
  });
})();
