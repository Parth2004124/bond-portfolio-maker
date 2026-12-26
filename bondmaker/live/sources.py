"""Fetching the sources, with a cache on the family's own computer.

Everything is read from the source's own public address; nothing is stored outside the cache folder
(~/.family-planner/cache by default). NSDL's list is kept by file name, so a new list is fetched only when
NSDL posts one; Upstox's instrument files once a day; CCIL's trades every 15 minutes.
"""
from __future__ import annotations

import json
import re
import time
import urllib.request
import zipfile
from dataclasses import dataclass, field
from datetime import date, datetime
from io import BytesIO
from pathlib import Path
from zoneinfo import ZoneInfo

from . import ccil, exchange, nsdl, tls

IST = ZoneInfo("Asia/Kolkata")
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"


@dataclass
class Status:
    """What each source gave on the last read, for the page's data panel."""
    name: str
    ok: bool
    detail: str
    asOf: str | None = None
    url: str | None = None


@dataclass
class Read:
    nsdl: dict = field(default_factory=dict)
    defaulted: set = field(default_factory=set)
    listings: list = field(default_factory=list)
    trades: list = field(default_factory=list)
    status: list = field(default_factory=list)


def get(url: str, data: bytes | None = None, headers: dict | None = None, timeout: int = 90) -> bytes:
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, "Accept-Language": "en-IN,en;q=0.9", **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout, context=tls.context()) as r:
        return r.read()


def _cached(path: Path, max_age: float | None, fetch) -> bytes:
    if path.exists() and (max_age is None or time.time() - path.stat().st_mtime < max_age):
        return path.read_bytes()
    raw = fetch()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".part")
    tmp.write_bytes(raw)
    tmp.replace(path)
    return raw


def xlsx_strings(raw: bytes) -> list[list[str]]:
    """Every text cell of an .xlsx, as one row of strings (enough to find ISINs; no library needed)."""
    with zipfile.ZipFile(BytesIO(raw)) as z:
        names = [n for n in z.namelist() if n.startswith("xl/sharedStrings") or n.startswith("xl/worksheets/")]
        text = " ".join(z.read(n).decode("utf-8", "replace") for n in names)
    return [re.findall(r">([^<]+)<", text)]


def ccil_tables() -> dict[str, str]:
    """CCIL's three NDS-OM tables: the page first, for its cookie, then each table by POST, as the page does."""
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(), urllib.request.HTTPSHandler(context=tls.context()))
    opener.addheaders = [("User-Agent", UA)]
    opener.open(ccil.PAGE, timeout=60).read()
    res = {}
    for kind, rid in ccil.TABLES.items():
        req = urllib.request.Request(ccil.RESOURCE.format(rid=rid), data=b"", method="POST", headers={
            "Origin": "https://www.ccilindia.com", "Referer": ccil.PAGE, "X-Requested-With": "XMLHttpRequest",
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "Accept": "application/json, text/javascript, */*; q=0.01"})
        res[kind] = opener.open(req, timeout=60).read().decode("utf-8", "replace")
    return res


def read_all(cache: Path, today: date | None = None, http=get, gov=ccil_tables) -> Read:
    """Read every source; one that fails is reported in status and the rest still load."""
    today = today or datetime.now(IST).date()
    out = Read()
    try:
        page = _cached(cache / "nsdl-page.html", 6 * 3600, lambda: http(nsdl.PAGE_URL)).decode("utf-8", "replace")
        url = nsdl.list_url(page)
        raw = _cached(cache / ("nsdl-" + re.sub(r"[^A-Za-z0-9._-]", "_", url.rsplit("/", 1)[-1])), None, lambda: http(url))
        out.nsdl = nsdl.parse(raw.decode("utf-8", "replace"))
        m = re.search(r"as_on_(\d\d)\.(\d\d)\.(\d{4})", url)
        out.status.append(Status("NSDL debt list", True, f"{len(out.nsdl):,} bonds", f"{m.group(3)}-{m.group(2)}-{m.group(1)}" if m else None, url))
        durl = nsdl.defaulted_url(page)
        if durl:
            draw = _cached(cache / ("nsdl-" + re.sub(r"[^A-Za-z0-9._-]", "_", durl.rsplit("/", 1)[-1])), None, lambda: http(durl))
            out.defaulted = nsdl.defaulted_isins(xlsx_strings(draw))
            out.status.append(Status("NSDL defaulted ISINs", True, f"{len(out.defaulted):,} ISINs", None, durl))
    except Exception as e:  # noqa: BLE001 - shown on the page as the source's state
        out.status.append(Status("NSDL debt list", False, f"could not be read: {e}", None, nsdl.PAGE_URL))
    for ex, url in exchange.URLS.items():
        try:
            raw = _cached(cache / f"upstox-{ex}-{today.isoformat()}.json.gz", None, lambda u=url: http(u))
            got = exchange.parse(raw, ex)
            out.listings += got
            out.status.append(Status(f"{ex} listings (Upstox)", True, f"{len(got):,} bonds and government securities", today.isoformat(), url))
        except Exception as e:  # noqa: BLE001
            out.status.append(Status(f"{ex} listings (Upstox)", False, f"could not be read: {e}", None, url))
    # CCIL shows only the day's trades, so on a weekend or holiday it shows none: the last market day's
    # trades are kept and used then, and the page says which day they are from
    last = cache / "ccil-last-market-day.json"
    try:
        raw = _cached(cache / "ccil.json", 900, lambda: json.dumps(gov()).encode())
        tables = json.loads(raw)
        for kind, body in tables.items():
            out.trades += ccil.parse(kind, body)
        now = datetime.now(IST).isoformat(timespec="minutes")
        if out.trades:
            last.write_text(json.dumps({"at": now, "tables": tables}))
            out.status.append(Status("CCIL NDS-OM trades", True, f"{len(out.trades)} government securities traded", now, ccil.PAGE))
        else:
            out.trades, at = _last_market_day(last)
            if out.trades:
                out.status.append(Status("CCIL NDS-OM trades", True, f"none traded today (market shut); {len(out.trades)} government securities at the last market day's prices", at, ccil.PAGE))
            else:
                out.status.append(Status("CCIL NDS-OM trades", True, "none traded today (market shut), and no market day saved yet: government securities come back on the next market day", now, ccil.PAGE))
    except Exception as e:  # noqa: BLE001
        out.trades, at = _last_market_day(last)
        out.status.append(Status("CCIL NDS-OM trades", bool(out.trades), f"could not be read: {e}" + (f"; using {len(out.trades)} prices from the last market day" if out.trades else ""), at, ccil.PAGE))
    return out


def _last_market_day(path: Path) -> tuple[list, str | None]:
    try:
        d = json.loads(path.read_text())
    except (OSError, ValueError):
        return [], None
    trades = [t for kind, body in d.get("tables", {}).items() for t in ccil.parse(kind, body)]
    return trades, d.get("at")
