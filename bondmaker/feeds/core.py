"""Records, Indian dates, a careful fetch and an HTML table reader shared by every feed."""
from __future__ import annotations

import re
import time
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import datetime
from html.parser import HTMLParser
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")
UA = "Mozilla/5.0 (compatible; family-planner-refresh/1.0; personal research tool)"


class FeedError(Exception):
    """A source that can't be read or doesn't parse: the feed is rejected with this reason."""


def ist_now() -> datetime:
    """Now in India; dates are stamped in Asia/Kolkata, not the runner's UTC clock (fault F-12)."""
    return datetime.now(IST)


@dataclass
class Record:
    """One figure, as the blueprint's data gate keeps it."""
    id: str
    value: float
    unit: str
    source_url: str
    tier: str            # statute, regulator, exchange, issuer, secondary
    as_of: str           # the source's own date
    fetched_at: str
    method: str          # read, computed or by-hand
    valid_to: str | None = None
    checks: list[str] = field(default_factory=list)
    label: str = ""

    def to_json(self) -> dict:
        return asdict(self)


def fetch(url: str, *, tries: int = 4, timeout: int = 60, sleep=time.sleep, opener=None) -> bytes:
    """GET with retries and backoff for HTTP 429 and 5xx, honouring Retry-After (fault F-6). Nothing is
    cached, so a failed read can never be served later as an empty page (F-5, F-9)."""
    op = opener or urllib.request.urlopen
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "en"})
            with op(req, timeout=timeout) as r:
                body = r.read()
            if not body:
                raise FeedError(f"{url}: empty response")
            return body
        except urllib.error.HTTPError as e:
            last = e
            if e.code != 429 and e.code < 500:
                raise FeedError(f"{url}: HTTP {e.code}") from e
            wait = e.headers.get("Retry-After") if e.headers else None
            delay = float(wait) if wait and str(wait).isdigit() else 2 ** i
            if i < tries - 1:
                sleep(min(delay, 120))
        except (urllib.error.URLError, TimeoutError) as e:
            last = e
            if i < tries - 1:
                sleep(2 ** i)
    raise FeedError(f"{url}: no answer after {tries} tries ({last})")


class _Tables(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tables: list[list[list[str]]] = []
        self.row = None
        self.cell = None
        self.depth = 0

    def handle_starttag(self, tag, attrs):
        if tag == "table":
            self.tables.append([])
            self.depth += 1
        elif tag == "tr" and self.depth:
            self.row = []
        elif tag in ("td", "th") and self.row is not None:
            self.cell = []
        elif tag == "br" and self.cell is not None:
            self.cell.append(" ")

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self.cell is not None and self.row is not None:
            self.row.append(re.sub(r"\s+", " ", "".join(self.cell)).strip())
            self.cell = None
        elif tag == "tr" and self.row is not None:
            if self.row and self.tables:
                self.tables[-1].append(self.row)
            self.row = None
        elif tag == "table":
            self.depth = max(0, self.depth - 1)

    def handle_data(self, d):
        if self.cell is not None:
            self.cell.append(d)


def tables(html: str) -> list[list[list[str]]]:
    """Every table on the page as rows of cell texts."""
    p = _Tables()
    p.feed(html)
    return p.tables


def number(cell: str) -> float:
    """A rate from a cell: '7.05', '7.05%', '7.05*' or '7.05 %'. Anything else is rejected."""
    m = re.fullmatch(r"\s*(\d{1,2}(?:\.\d{1,3})?)\s*%?\s*\**\s*", cell)
    if not m:
        raise FeedError(f"not a rate: {cell!r}")
    return float(m.group(1))


def column(header: list[str], *words: str) -> int:
    """The one column whose header holds every word (case ignored); never a column by position (F-1)."""
    hits = [i for i, h in enumerate(header) if all(w.lower() in h.lower() for w in words)]
    if len(hits) != 1:
        raise FeedError(f"expected one column headed with {words}, found {len(hits)} in {header}")
    return hits[0]


def dmy(s: str) -> str:
    """'15.12.2026' or '15/12/2026' as an ISO date."""
    m = re.fullmatch(r"(\d{2})[./-](\d{2})[./-](\d{4})", s.strip())
    if not m:
        raise FeedError(f"not a date: {s!r}")
    return f"{m.group(3)}-{m.group(2)}-{m.group(1)}"
