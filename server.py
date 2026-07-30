"""Local web server for the Claude Code token counter.

Stdlib only — no pip installs. Serves the dashboard and JSON endpoints:
    GET /                     -> dashboard
    GET /static/<file>        -> static assets
    GET /api/projects         -> [{slug, path, cost, messages}]
    GET /api/stats?project=X   -> full aggregate for project X (or __all__)

Run:
    python server.py            # http://127.0.0.1:8770
    python server.py 9000       # custom port
"""
from __future__ import annotations

import json
import sys
import webbrowser
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

import scanner

HERE = Path(__file__).resolve().parent
STATIC = HERE / "static"
PRICING = scanner.load_pricing()

# slug -> (max_mtime, records). Reparse only when a transcript changes.
_records_cache: dict[str, tuple[float, list]] = {}


def _max_mtime(project_dir: Path) -> float:
    m = 0.0
    for f in project_dir.rglob("*.jsonl"):
        try:
            m = max(m, f.stat().st_mtime)
        except OSError:
            pass
    return m


def _records(slug: str) -> list:
    d = scanner.resolve_project_dir(slug)
    mt = _max_mtime(d)
    cached = _records_cache.get(slug)
    if cached and cached[0] == mt:
        return cached[1]
    recs = scanner.parse_project(d)
    _records_cache[slug] = (mt, recs)
    return recs


def _filter_days(records: list, days: int | None) -> list:
    if not days:
        return records
    cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    return [r for r in records if r.get("timestamp") and r["timestamp"] >= cutoff]


def stats_for(slug: str, days: int | None) -> dict:
    if slug == "__all__":
        return stats_all(days)
    recs = _filter_days(_records(slug), days)
    return scanner.aggregate(recs, PRICING)


def stats_all(days: int | None) -> dict:
    all_records = []
    leaderboard = []
    for proj in scanner.list_projects():
        recs = _filter_days(_records(proj["slug"]), days)
        if not recs:
            continue
        all_records.extend(recs)
        cost = sum(scanner.cost_of(r, PRICING) for r in recs)
        leaderboard.append({"slug": proj["slug"], "path": proj["path"],
                            "cost": cost, "messages": len(recs)})
    agg = scanner.aggregate(all_records, PRICING)
    leaderboard.sort(key=lambda x: -x["cost"])
    agg["leaderboard"] = leaderboard
    return agg


def projects_list() -> list[dict]:
    out = []
    for proj in scanner.list_projects():
        recs = _records(proj["slug"])
        if not recs:
            continue
        cost = sum(scanner.cost_of(r, PRICING) for r in recs)
        out.append({"slug": proj["slug"], "path": proj["path"],
                    "cost": cost, "messages": len(recs)})
    out.sort(key=lambda x: -x["cost"])
    return out


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # quiet

    def _send(self, code: int, body: bytes, ctype: str):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj, code=200):
        self._send(code, json.dumps(obj).encode("utf-8"), "application/json")

    def do_GET(self):
        u = urlparse(self.path)
        path = u.path
        try:
            if path == "/" or path == "/index.html":
                self._serve_static("index.html")
            elif path.startswith("/static/"):
                self._serve_static(path[len("/static/"):])
            elif path == "/api/projects":
                self._json(projects_list())
            elif path == "/api/stats":
                q = parse_qs(u.query)
                slug = (q.get("project") or ["__all__"])[0]
                rng = (q.get("range") or ["all"])[0]
                days = None if rng == "all" else int(rng)
                self._json(stats_for(slug, days))
            else:
                self._json({"error": "not found"}, 404)
        except FileNotFoundError:
            self._json({"error": "not found"}, 404)
        except Exception as e:  # surface errors as JSON, don't crash the server
            self._json({"error": str(e)}, 500)

    def _serve_static(self, rel: str):
        fp = (STATIC / rel).resolve()
        if not str(fp).startswith(str(STATIC.resolve())) or not fp.exists():
            self._json({"error": "not found"}, 404)
            return
        ctypes = {".html": "text/html", ".js": "application/javascript",
                  ".css": "text/css", ".json": "application/json"}
        self._send(200, fp.read_bytes(), ctypes.get(fp.suffix, "application/octet-stream"))


def main(argv):
    port = int(argv[1]) if len(argv) > 1 else 8770
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    url = f"http://127.0.0.1:{port}/"
    print(f"Token Counter running at {url}")
    print("Press Ctrl+C to stop.")
    try:
        webbrowser.open(url)
    except Exception:
        pass
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main(sys.argv)
