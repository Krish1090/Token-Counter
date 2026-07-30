"""Core scanner + pricing engine for Claude Code token usage.

Parses the JSONL transcripts Claude Code writes under
~/.claude/projects/<slug>/**/*.jsonl, extracts per-message token usage,
prices it against pricing.json, and aggregates. No network calls.

Run standalone to print a summary for one project (or all):
    python scanner.py                 # all projects
    python scanner.py <slug-or-path>  # one project
"""
from __future__ import annotations

import json
import os
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROJECTS_ROOT = Path(os.path.expanduser("~")) / ".claude" / "projects"


# --------------------------------------------------------------------------- #
# Pricing
# --------------------------------------------------------------------------- #
def load_pricing(path: Path | None = None) -> dict:
    with open(path or (HERE / "pricing.json"), encoding="utf-8") as f:
        return json.load(f)


def rate_for_model(model: str, pricing: dict) -> dict:
    """First substring match wins; order in pricing.json is most-specific-first."""
    for m in pricing["models"]:
        if m["match"] in model:
            return m
    # Unknown model: treat as free so it is visible but not miscounted.
    return {"match": model, "name": model, "input": 0.0, "output": 0.0}


def cost_of(rec: dict, pricing: dict) -> float:
    r = rate_for_model(rec["model"], pricing)
    cm = pricing["cache_multipliers"]
    in_rate = r["input"] / 1_000_000
    out_rate = r["output"] / 1_000_000
    return (
        rec["input"] * in_rate
        + rec["output"] * out_rate
        + rec["cache_read"] * in_rate * cm["read"]
        + rec["cache_write_5m"] * in_rate * cm["write_5m"]
        + rec["cache_write_1h"] * in_rate * cm["write_1h"]
    )


def uncached_cost_of(rec: dict, pricing: dict) -> float:
    """What it would have cost if every cache read/write were billed as fresh input."""
    r = rate_for_model(rec["model"], pricing)
    in_rate = r["input"] / 1_000_000
    out_rate = r["output"] / 1_000_000
    fresh_input = rec["input"] + rec["cache_read"] + rec["cache_write_5m"] + rec["cache_write_1h"]
    return fresh_input * in_rate + rec["output"] * out_rate


# --------------------------------------------------------------------------- #
# Parsing
# --------------------------------------------------------------------------- #
def _tools_in(content) -> list[str]:
    tools = []
    if isinstance(content, list):
        for block in content:
            if isinstance(block, dict) and block.get("type") == "tool_use":
                name = block.get("name")
                if name:
                    tools.append(name)
    return tools


def parse_project(project_dir: Path) -> list[dict]:
    """Return normalized, deduped assistant records for one project folder."""
    records: dict[str, dict] = {}  # dedupe key -> record (last write wins)
    for jsonl in project_dir.rglob("*.jsonl"):
        try:
            with open(jsonl, encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        d = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if d.get("type") != "assistant":
                        continue
                    msg = d.get("message") or {}
                    usage = msg.get("usage")
                    if not usage:
                        continue
                    model = msg.get("model", "unknown")
                    if model.startswith("<"):  # e.g. "<synthetic>" internal messages
                        continue
                    cc = usage.get("cache_creation") or {}
                    rec = {
                        "model": model,
                        "input": usage.get("input_tokens", 0) or 0,
                        "output": usage.get("output_tokens", 0) or 0,
                        "cache_read": usage.get("cache_read_input_tokens", 0) or 0,
                        "cache_write_5m": cc.get("ephemeral_5m_input_tokens", 0) or 0,
                        "cache_write_1h": cc.get("ephemeral_1h_input_tokens", 0) or 0,
                        "timestamp": d.get("timestamp"),
                        "session": d.get("sessionId"),
                        "cwd": d.get("cwd"),
                        "sidechain": bool(d.get("isSidechain")),
                        "agent": d.get("attributionAgent"),
                        "branch": d.get("gitBranch"),
                        "version": d.get("version"),
                        "entrypoint": d.get("entrypoint"),
                        "tools": _tools_in(msg.get("content")),
                    }
                    # Dedupe: same streamed message can recur across lines.
                    key = f"{msg.get('id')}|{d.get('requestId')}"
                    records[key] = rec
        except OSError:
            continue
    return list(records.values())


def list_projects() -> list[dict]:
    out = []
    if not PROJECTS_ROOT.exists():
        return out
    for d in sorted(PROJECTS_ROOT.iterdir()):
        if not d.is_dir():
            continue
        # Peek one record for the real cwd; fall back to decoding the slug.
        cwd = None
        for jsonl in d.rglob("*.jsonl"):
            try:
                with open(jsonl, encoding="utf-8") as f:
                    for line in f:
                        try:
                            j = json.loads(line)
                        except json.JSONDecodeError:
                            continue
                        if j.get("cwd"):
                            cwd = j["cwd"]
                            break
            except OSError:
                pass
            if cwd:
                break
        out.append({"slug": d.name, "path": cwd or d.name.replace("-", "\\")})
    return out


def resolve_project_dir(slug_or_path: str) -> Path:
    p = PROJECTS_ROOT / slug_or_path
    if p.exists():
        return p
    cand = Path(slug_or_path)
    if cand.exists() and cand.is_dir():
        return cand
    raise FileNotFoundError(slug_or_path)


# --------------------------------------------------------------------------- #
# Aggregation
# --------------------------------------------------------------------------- #
def _day(ts: str | None) -> str | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(timezone.utc).strftime("%Y-%m-%d")
    except ValueError:
        return None


def _hour_dow(ts: str | None):
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(timezone.utc)
        return dt.weekday(), dt.hour  # Mon=0
    except ValueError:
        return None


def aggregate(records: list[dict], pricing: dict) -> dict:
    totals = {
        "messages": 0, "input": 0, "output": 0, "cache_read": 0,
        "cache_write_5m": 0, "cache_write_1h": 0, "cost": 0.0, "uncached_cost": 0.0,
    }
    by_model: dict[str, dict] = defaultdict(lambda: {"messages": 0, "input": 0, "output": 0,
                                                     "cache_read": 0, "cache_write": 0, "cost": 0.0})
    by_day: dict[str, dict] = defaultdict(lambda: {"cost": 0.0, "tokens": 0, "messages": 0})
    by_session: dict[str, dict] = defaultdict(lambda: {"cost": 0.0, "input": 0, "output": 0,
                                                       "cache_read": 0, "cache_write": 0, "messages": 0,
                                                       "models": set(), "first": None, "last": None})
    by_agent: dict[str, dict] = defaultdict(lambda: {"cost": 0.0, "messages": 0})
    by_tool: dict[str, int] = defaultdict(int)
    heatmap = [[0] * 24 for _ in range(7)]

    for rec in records:
        c = cost_of(rec, pricing)
        uc = uncached_cost_of(rec, pricing)
        cw = rec["cache_write_5m"] + rec["cache_write_1h"]
        tok = rec["input"] + rec["output"] + rec["cache_read"] + cw

        totals["messages"] += 1
        totals["input"] += rec["input"]
        totals["output"] += rec["output"]
        totals["cache_read"] += rec["cache_read"]
        totals["cache_write_5m"] += rec["cache_write_5m"]
        totals["cache_write_1h"] += rec["cache_write_1h"]
        totals["cost"] += c
        totals["uncached_cost"] += uc

        r = rate_for_model(rec["model"], pricing)
        m = by_model[r["name"]]
        m["messages"] += 1
        m["input"] += rec["input"]
        m["output"] += rec["output"]
        m["cache_read"] += rec["cache_read"]
        m["cache_write"] += cw
        m["cost"] += c

        day = _day(rec["timestamp"])
        if day:
            by_day[day]["cost"] += c
            by_day[day]["tokens"] += tok
            by_day[day]["messages"] += 1

        s = by_session[rec["session"] or "unknown"]
        s["cost"] += c
        s["input"] += rec["input"]
        s["output"] += rec["output"]
        s["cache_read"] += rec["cache_read"]
        s["cache_write"] += cw
        s["messages"] += 1
        s["models"].add(r["name"])
        ts = rec["timestamp"]
        if ts:
            if s["first"] is None or ts < s["first"]:
                s["first"] = ts
            if s["last"] is None or ts > s["last"]:
                s["last"] = ts

        agent_name = rec["agent"] or ("subagent" if rec["sidechain"] else "main")
        by_agent[agent_name]["cost"] += c
        by_agent[agent_name]["messages"] += 1

        for t in rec["tools"]:
            by_tool[t] += 1

        hd = _hour_dow(rec["timestamp"])
        if hd:
            heatmap[hd[0]][hd[1]] += 1

    sessions = []
    for sid, s in by_session.items():
        dur = 0.0
        if s["first"] and s["last"]:
            try:
                a = datetime.fromisoformat(s["first"].replace("Z", "+00:00"))
                b = datetime.fromisoformat(s["last"].replace("Z", "+00:00"))
                dur = (b - a).total_seconds()
            except ValueError:
                pass
        sessions.append({
            "session": sid, "cost": s["cost"], "input": s["input"], "output": s["output"],
            "cache_read": s["cache_read"], "cache_write": s["cache_write"], "messages": s["messages"],
            "models": sorted(s["models"]), "duration_sec": dur,
            "first": s["first"], "last": s["last"],
        })
    sessions.sort(key=lambda x: x["cost"], reverse=True)

    cache_denom = totals["input"] + totals["cache_read"] + totals["cache_write_5m"] + totals["cache_write_1h"]
    cache_hit_rate = (totals["cache_read"] / cache_denom) if cache_denom else 0.0

    return {
        "totals": totals,
        "cache_hit_rate": cache_hit_rate,
        "savings": totals["uncached_cost"] - totals["cost"],
        "by_model": [{"name": k, **v} for k, v in sorted(by_model.items(), key=lambda kv: -kv[1]["cost"])],
        "by_day": [{"day": k, **v} for k, v in sorted(by_day.items())],
        "sessions": sessions,
        "by_agent": [{"name": k, **v} for k, v in sorted(by_agent.items(), key=lambda kv: -kv[1]["cost"])],
        "by_tool": [{"name": k, "count": v} for k, v in sorted(by_tool.items(), key=lambda kv: -kv[1])],
        "heatmap": heatmap,
    }


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #
def _fmt_usd(x: float) -> str:
    return f"${x:,.2f}"


def _fmt_tok(x: int) -> str:
    return f"{x:,}"


def _print_summary(name: str, agg: dict):
    t = agg["totals"]
    print(f"\n=== {name} ===")
    print(f"  Messages:        {_fmt_tok(t['messages'])}")
    print(f"  Input tokens:    {_fmt_tok(t['input'])}")
    print(f"  Output tokens:   {_fmt_tok(t['output'])}")
    print(f"  Cache read:      {_fmt_tok(t['cache_read'])}")
    print(f"  Cache write 5m:  {_fmt_tok(t['cache_write_5m'])}")
    print(f"  Cache write 1h:  {_fmt_tok(t['cache_write_1h'])}")
    print(f"  Cache hit rate:  {agg['cache_hit_rate']*100:.1f}%")
    print(f"  API-equiv cost:  {_fmt_usd(t['cost'])}")
    print(f"  Without caching: {_fmt_usd(t['uncached_cost'])}  (cache saved {_fmt_usd(agg['savings'])})")
    print(f"  Sessions:        {_fmt_tok(len(agg['sessions']))}")
    if agg["by_model"]:
        print("  By model:")
        for m in agg["by_model"]:
            print(f"    {m['name']:<22} {_fmt_usd(m['cost']):>12}  ({_fmt_tok(m['messages'])} msgs)")


def main(argv: list[str]):
    pricing = load_pricing()
    if len(argv) > 1:
        d = resolve_project_dir(argv[1])
        _print_summary(d.name, aggregate(parse_project(d), pricing))
        return
    # All projects.
    grand = None
    per = []
    for proj in list_projects():
        recs = parse_project(PROJECTS_ROOT / proj["slug"])
        if not recs:
            continue
        agg = aggregate(recs, pricing)
        per.append((proj["path"], agg["totals"]["cost"]))
        _print_summary(proj["path"], agg)
    print("\n=== LEADERBOARD (by API-equivalent cost) ===")
    for path, cost in sorted(per, key=lambda x: -x[1]):
        print(f"  {_fmt_usd(cost):>12}  {path}")
    print(f"\n  TOTAL across all projects: {_fmt_usd(sum(c for _, c in per))}")


if __name__ == "__main__":
    main(sys.argv)
