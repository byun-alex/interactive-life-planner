# Interactive Life Planner

A weekly time-block planner that closes the loop normal calendars leave open: it asks **"did you actually do it?"**

Google Calendar shows you a block and moves on. This planner tracks whether each block got done, scores your follow-through, logs your daily mood alongside it, and makes checking in feel rewarding (streaks, XP, a satisfying clear-the-day moment) instead of like homework.

It also has an AI planning mode: brain-dump your messy week in plain words and Claude lays it out as an ideal week of time blocks you can review before anything lands on the calendar.

## Features

- **Week grid** (Mon-Sun, 6am-11pm): click any empty slot to add a block, click a block to edit it. Live "now" line on today.
- **Did-you-do-it loop**: once a block's start time passes, opening it asks Done / Skipped. Overdue unresolved blocks pulse gently until you answer. Day headers show 3/4 style scores.
- **Mood check-in**: one tap per day (5 faces). The stats strip shows mood next to each day's follow-through bar, so patterns like "I skip blocks on low days" become visible.
- **Streaks and XP**: 80%+ follow-through keeps the flame alive, finished blocks earn XP, clearing a whole day fires confetti. Small, honest dopamine, no dark patterns.
- **Brain-dump → ideal week**: paste everything on your plate; headless Claude returns a proposed week (with misalignment flags when your dump contradicts itself). You review, then apply.

## Run it

Requirements: Node.js (any recent version, zero npm dependencies). The brain-dump feature also needs the Claude Code CLI (`claude`) on PATH; everything else works without it.

```
node server.js
```

or double-click `Start Planner.bat`. Then open http://127.0.0.1:4321

The server binds to localhost only. All data stays on your machine in `data/planner.json`.

## How it works

- `server.js` - zero-dependency Node HTTP server. Serves the static frontend, persists state to `data/planner.json` with atomic writes, and exposes `POST /api/plan`, which spawns `claude -p --output-format json` with a strict-JSON planning prompt and validates whatever comes back before the browser sees it.
- `public/` - vanilla HTML/CSS/JS, no build step. The frontend keeps the whole state in memory, renders the week grid with absolutely positioned blocks, and debounce-saves to the server.

## Roadmap

- Google Calendar sync (dual mode: sync external events, keep custom data local)
- Drag blocks to move/resize
- Repeat-weekly template blocks
- Mood vs follow-through trend view over weeks
