"""Off in live runs: Indian Bank's terms need written approval before its content is shown (registry
feeds.site-terms, 24 Dec 2026); the SCSS rate is a by-hand file meanwhile. Kept, with its tests.

The SCSS rate for the quarter, from Indian Bank's page of small savings rates, which quotes the
Government of India memorandum. Any change to the rate is held for Parth until the Finance Ministry
notice itself is read (blueprint, Data feeds)."""
from __future__ import annotations

import re

from .core import FeedError, Record, column, dmy, number, tables

URL = "https://indianbank.bank.in/en/interest-rates-for-small-savings-schemes"


def parse(html: str, fetched_at: str) -> Record:
    for t in tables(html):
        head = next((r for r in t if any("rate of interest" in c.lower() for c in r)), None)
        if head is None:
            continue
        name = column(head, "scheme")
        cols = [i for i, h in enumerate(head) if "rate of interest" in h.lower()]
        # the latest period: the column whose 'from' date is the latest
        periods = []
        for i in cols:
            m = re.search(r"from\s*(\d{2}\.\d{2}\.\d{4})\s*to\s*(\d{2}\.\d{2}\.\d{4})", head[i], re.I)
            if m:
                periods.append((dmy(m.group(1)), dmy(m.group(2)), i))
        if not periods:
            raise FeedError("no 'from ... to ...' period in the rate headers")
        start, end, col = max(periods)
        rows = [r for r in t if len(r) > max(name, col) and "senior citizen" in r[name].lower()]
        if len(rows) != 1:
            raise FeedError(f"expected one Senior Citizens row, found {len(rows)}")
        rate = number(rows[0][col])
        return Record(id="scss.rate", value=rate / 100, unit="a year, paid quarterly", source_url=URL, tier="secondary", as_of=start,
                      fetched_at=fetched_at, method="read", valid_to=end, label="SCSS rate for the quarter",
                      checks=["header names", "latest period", "single source: held for the Finance Ministry notice"])
    raise FeedError("no table with a 'Rate of interest' column")
