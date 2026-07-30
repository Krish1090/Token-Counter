# Claude Code Token Counter

![Python](https://img.shields.io/badge/Python-3776AB?logo=python&logoColor=white) ![Zero deps](https://img.shields.io/badge/dependencies-none-brightgreen) ![Stdlib only](https://img.shields.io/badge/stdlib-only-informational)

A local web dashboard that scans your Claude Code transcripts, shows how many
tokens you've used, which models, and what it *would* have cost on the API at
current pricing. Nothing leaves your machine — it only reads
`~/.claude/projects` and a local pricing table.

## Run

Double-click **`run.bat`**, or from a terminal:

```
python server.py
```

Then open <http://127.0.0.1:8770/> (it opens automatically). Pick a project (or
"All projects") and a date range.

- **⭳ CSV** — download the current view (summary, per-model, per-agent, per-day,
  tools, leaderboard, and every session) as a spreadsheet-ready CSV.
- **● Live** — toggle auto-refresh; the dashboard re-scans every 10s and updates
  in place, so a Claude Code session you're running right now shows up without a
  manual reload.
- Custom port: `python server.py 9000`
- Quick text summary in the terminal: `python scanner.py`

No dependencies — pure Python standard library, works on the stock Python 3.

## What it shows

- **Cost** — API-equivalent cost, per model and per token type
- **Cache savings** — actual cost vs. what it would have cost without prompt
  caching (usually a huge gap)
- **Tokens** — input / output / cache-read / cache-write (5m & 1h) breakdown
- **Charts** — daily cost, cumulative cost, cost by model, token composition,
  and a UTC hour × weekday activity heatmap
- **Tables** — per-model, per-agent (main vs. subagents), top tools, sortable
  sessions, and a cross-project leaderboard (in the "All projects" view)
- **CSV export** and **live auto-refresh** (see the buttons in the top bar)

## Editing prices

Prices live in **`pricing.json`** (USD per 1M tokens). Cache tokens are derived
automatically: 5-minute cache writes bill at 1.25× input, 1-hour writes at 2×,
and cache reads at 0.1× input. Edit the table when Anthropic's pricing changes;
the change takes effect on the next page refresh.

## How it works

`scanner.py` streams each `*.jsonl` transcript line by line, keeps assistant
messages that carry a `usage` block, de-duplicates streamed message fragments by
message id, and prices each record. `server.py` caches parsed records by file
modification time, so re-scans are near-instant and pick up new sessions
automatically. The frontend (`static/`) is plain HTML + vanilla JS with
hand-rolled SVG charts — no build step, no external libraries.

## Files

| File | Purpose |
|------|---------|
| `scanner.py` | Core parser + pricing engine (also a standalone CLI) |
| `server.py` | Local HTTP server + JSON API |
| `pricing.json` | Editable per-model price table |
| `static/` | Dashboard UI (`index.html`, `app.js`, `style.css`) |
| `run.bat` | One-click Windows launcher |
