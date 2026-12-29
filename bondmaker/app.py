"""The family planner as a private app on the family's own computer.

    python -m bondmaker.app            then open http://127.0.0.1:8765

It listens on 127.0.0.1 only, so nothing outside this computer can reach it. It serves the page, reads the
public data sources itself (bondmaker/live), and keeps its cache, the Upstox keys and the day's Upstox token
in ~/.family-planner (or FAMILY_PLANNER_HOME), never in the repository. The engine runs in the browser.
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import secrets
import threading
import time
import urllib.parse
import urllib.request
from dataclasses import asdict
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

from .live import links as L
from .live import sources, tls, universe, upstox

IST = ZoneInfo("Asia/Kolkata")
ROOT = Path(__file__).resolve().parent.parent
# address prefix -> folder: the same paths as in the repository, so the modules' own relative imports work
# both here and in the tests; nothing else in the repository is served
STATIC = {f"/{p}/": ROOT / p for p in ("app/ui", "docs/engine", "docs/family", "docs/data")}
FILES = {"/docs/highs.mjs": ROOT / "docs" / "highs.mjs", "/docs/highs.wasm": ROOT / "docs" / "highs.wasm"}
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("application/wasm", ".wasm")


class State:
    """The app's memory between requests: the last universe, and the settings file."""

    def __init__(self, home: Path, port: int, read=sources.read_all, quote=upstox.quotes, fetch_page=None, fixture: Path | None = None):
        self.home, self.port = home, port
        self.fixture = fixture
        self.cache = home / "cache"
        self.read, self.quote = read, quote
        self.fetch_page = fetch_page or _fetch_page
        self.lock = threading.Lock()
        self.universe: dict | None = None
        self.built_at = 0.0
        self.csrf = secrets.token_urlsafe(24)
        self.oauth_state = ""

    @property
    def redirect(self) -> str:
        return f"http://127.0.0.1:{self.port}/upstox/callback"

    def settings(self) -> dict:
        p = self.home / "settings.json"
        try:
            return json.loads(p.read_text())
        except (OSError, ValueError):
            return {}

    def save_settings(self, d: dict) -> None:
        self.home.mkdir(parents=True, exist_ok=True)
        p = self.home / "settings.json"
        p.write_text(json.dumps(d, indent=1))
        try:
            os.chmod(p, 0o600)
        except OSError:
            pass

    def upstox_state(self) -> dict:
        s = self.settings()
        tok = s.get("upstoxToken") or {}
        an = s.get("upstoxAnalytics") or {}
        today = datetime.now(IST).date().isoformat()
        daily = tok.get("day") == today and bool(tok.get("token"))
        return {"keys": bool(s.get("upstoxKey") and s.get("upstoxSecret")), "signedIn": daily or bool(an.get("token")),
                "analytics": bool(an.get("token")), "analyticsSavedOn": an.get("savedOn"), "redirect": self.redirect}

    def upstox_token(self) -> str | None:
        """The token quotes are read with: the analytics token when one is saved (read-only, a year, no daily
        sign-in, no static IP for market data), else today's sign-in."""
        s = self.settings()
        an, tok = s.get("upstoxAnalytics") or {}, s.get("upstoxToken") or {}
        if an.get("token"):
            return an["token"]
        return tok.get("token") if tok.get("day") == datetime.now(IST).date().isoformat() else None

    def build(self, refresh: bool = False) -> dict:
        if self.fixture:  # tests and screenshots: a universe read earlier, with nothing fetched
            return {**json.loads(self.fixture.read_text()), "upstox": self.upstox_state()}
        with self.lock:
            if self.universe and not refresh and time.time() - self.built_at < 900:
                return self.universe
            today = datetime.now(IST).date()
            r = self.read(self.cache, today)
            quotes, qstatus = {}, None
            up = self.upstox_state()
            if up["signedIn"]:
                keys = [x.key for x in r.listings if x.kind == "corporate"]
                try:
                    quotes = self.quote(keys, self.upstox_token())
                    qstatus = sources.Status("Upstox prices", True, f"{len(quotes):,} bonds priced", datetime.now(IST).isoformat(timespec="minutes"))
                except PermissionError as e:
                    s = self.settings()
                    if up["analytics"]:
                        s.pop("upstoxAnalytics", None)
                        e = PermissionError("Upstox refused the analytics token (ended or revoked): generate a new one in Upstox's Developer Apps, Analytics tab")
                    else:
                        s.pop("upstoxToken", None)
                    self.save_settings(s)
                    qstatus = sources.Status("Upstox prices", False, str(e))
                except Exception as e:  # noqa: BLE001
                    qstatus = sources.Status("Upstox prices", False, f"could not be read: {e}")
            else:
                qstatus = sources.Status("Upstox prices", False, "not connected: corporate bonds wait for a price")
            u = universe.build(r.nsdl, r.defaulted, r.listings, r.trades, quotes, today)
            u["sources"] = [asdict(s) for s in [*r.status, qstatus]]
            u["upstox"] = self.upstox_state()  # read again: a refused token was dropped above
            u["builtAt"] = datetime.now(IST).isoformat(timespec="seconds")
            self.universe, self.built_at = u, time.time()
            return u

    def check_links(self, urls: list[str]) -> dict:
        """Each direct link's state, checked once a week."""
        if self.fixture:
            return {}
        p = self.cache / "links.json"
        try:
            known = json.loads(p.read_text())
        except (OSError, ValueError):
            known = {}
        out, now = {}, time.time()
        for u in urls[:60]:
            if not any(u.startswith(v.split("{")[0]) for v in L.PATTERNS.values()):
                continue
            k = known.get(u)
            if not k or now - k["at"] > 7 * 86400:
                status, body = self.fetch_page(u)
                if status == 0:  # no answer at all (offline, or the site was down): left unchecked, asked again next time
                    out[u] = {"checked": None, "kind": "direct", "url": u}
                    continue
                k = {"at": now, **L.check({"platform": "", "url": u, "kind": "direct"}, status, body)}
                known[u] = k
            out[u] = {"checked": k.get("checked"), "kind": k.get("kind"), "url": k.get("url")}
        self.cache.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(known))
        return out


def _fetch_page(url: str) -> tuple[int, str]:
    try:
        req = urllib.request.Request(url, headers={"User-Agent": sources.UA})
        with urllib.request.urlopen(req, timeout=20, context=tls.context()) as r:
            return r.status, r.read(200000).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except Exception:  # noqa: BLE001
        return 0, ""


def make_handler(state: State):
    class Handler(BaseHTTPRequestHandler):
        server_version = "FamilyPlanner/1"

        def log_message(self, fmt, *args):  # quiet: one line per request is noise for the family
            pass

        def _host_ok(self) -> bool:
            # only this computer's own address: a page on another site can't reach the app through a renamed host
            return self.headers.get("Host", "") in (f"127.0.0.1:{state.port}", f"localhost:{state.port}")

        def _send(self, code: int, body: bytes, ctype: str, extra: dict | None = None):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _json(self, code: int, d) -> None:
            self._send(code, json.dumps(d).encode(), "application/json; charset=utf-8")

        def do_GET(self):  # noqa: N802
            if not self._host_ok():
                return self._send(403, b"Open the planner at http://127.0.0.1", "text/plain")
            u = urllib.parse.urlparse(self.path)
            q = urllib.parse.parse_qs(u.query)
            if u.path == "/":
                html = (STATIC["/app/ui/"] / "index.html").read_text().replace("__CSRF__", state.csrf)
                return self._send(200, html.encode(), "text/html; charset=utf-8")
            if u.path == "/api/universe":
                return self._json(200, state.build(refresh=q.get("refresh") == ["1"]))
            if u.path == "/api/upstox":
                return self._json(200, state.upstox_state())
            if u.path == "/upstox/login":
                s = state.settings()
                if not s.get("upstoxKey"):
                    return self._send(400, b"Add the Upstox API key in Settings first", "text/plain")
                state.oauth_state = secrets.token_urlsafe(16)
                url = upstox.login_url(s["upstoxKey"], state.redirect) + "&state=" + state.oauth_state
                return self._send(302, b"", "text/plain", {"Location": url})
            if u.path == "/upstox/callback":
                if not state.oauth_state or q.get("state") != [state.oauth_state] or not q.get("code"):
                    return self._send(400, b"This sign-in did not start here: start it again from the planner", "text/plain")
                state.oauth_state = ""
                s = state.settings()
                try:
                    tok = upstox.exchange_code(q["code"][0], s["upstoxKey"], s["upstoxSecret"], state.redirect)
                except Exception as e:  # noqa: BLE001
                    return self._send(502, str(e).encode(), "text/plain")
                s["upstoxToken"] = {"token": tok, "day": datetime.now(IST).date().isoformat()}
                state.save_settings(s)
                state.universe = None
                return self._send(302, b"", "text/plain", {"Location": "/#data"})
            for path, f in FILES.items():
                if u.path == path:
                    return self._file(f)
            for prefix, folder in STATIC.items():
                if u.path.startswith(prefix):
                    f = (folder / u.path[len(prefix):]).resolve()
                    if folder.resolve() in f.parents and f.is_file():
                        return self._file(f)
            return self._send(404, b"Not found", "text/plain")

        def _file(self, f: Path):
            ctype = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
            return self._send(200, f.read_bytes(), ctype)

        def do_POST(self):  # noqa: N802
            if not self._host_ok() or self.headers.get("X-Planner") != state.csrf:
                return self._send(403, b"Refused", "text/plain")
            n = int(self.headers.get("Content-Length") or 0)
            try:
                body = json.loads(self.rfile.read(min(n, 1_000_000)) or b"{}")
            except ValueError:
                return self._json(400, {"error": "not JSON"})
            u = urllib.parse.urlparse(self.path)
            if u.path == "/api/upstox/keys":
                key, secret = str(body.get("apiKey", "")).strip(), str(body.get("apiSecret", "")).strip()
                if not key or not secret:
                    return self._json(400, {"error": "Both the API key and the secret are needed"})
                s = state.settings(); s.update(upstoxKey=key, upstoxSecret=secret); s.pop("upstoxToken", None)
                state.save_settings(s)
                return self._json(200, state.upstox_state())
            if u.path == "/api/upstox/analytics":
                token = str(body.get("token", "")).strip()
                if not token or len(token) < 20 or any(c.isspace() for c in token):
                    return self._json(400, {"error": "Paste the whole analytics token from Upstox's Developer Apps, Analytics tab"})
                s = state.settings(); s["upstoxAnalytics"] = {"token": token, "savedOn": datetime.now(IST).date().isoformat()}
                state.save_settings(s); state.universe = None
                return self._json(200, state.upstox_state())
            if u.path == "/api/upstox/forget":
                s = state.settings()
                for k in ("upstoxKey", "upstoxSecret", "upstoxToken", "upstoxAnalytics"):
                    s.pop(k, None)
                state.save_settings(s); state.universe = None
                return self._json(200, state.upstox_state())
            if u.path == "/api/links":
                return self._json(200, state.check_links([str(x) for x in body.get("urls", [])]))
            return self._json(404, {"error": "no such call"})

    return Handler


def main(argv=None):
    ap = argparse.ArgumentParser(description="The family planner, on this computer only")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--home", default=os.environ.get("FAMILY_PLANNER_HOME", str(Path.home() / ".family-planner")))
    ap.add_argument("--fixture", help="tests only: serve a universe saved earlier instead of reading the sources")
    a = ap.parse_args(argv)
    state = State(Path(a.home), a.port, fixture=Path(a.fixture) if a.fixture else None)
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), make_handler(state))
    print(f"Family planner: open http://127.0.0.1:{a.port}  (Ctrl+C to stop). Data and settings: {a.home}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
