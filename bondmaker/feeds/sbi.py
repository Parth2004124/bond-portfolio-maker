"""Off in live runs: SBI's terms need written approval before its content is shown (registry
feeds.site-terms, 24 Dec 2026). Kept, with its tests, for the day Parth decides.

SBI's retail term deposit rates: the senior citizens' rate for 5 to 10 years (blueprint, Data feeds).

The table is read by its header names (fault F-10: SBI's cells hold bare numbers such as 7.05*). The
column is the senior citizens' rate in force: a column headed "revised" and "senior" if the page has one,
else the one headed "senior". The source's structure was not checked against SBI's live page in this
build: the fixture is hand-made with invented numbers (SBI's terms are not yet read), so the first real
run must be read by a person before its figure is trusted.
"""
from __future__ import annotations

import re

from .core import FeedError, Record, column, dmy, number, tables

URL = "https://sbi.co.in/web/interest-rates/deposit-rates/retail-domestic-term-deposits"
ROW = re.compile(r"5\s*years?\s*and\s*up\s*to\s*10\s*years?", re.I)


def parse(html: str, fetched_at: str) -> Record:
    for t in tables(html):
        head_i = next((i for i, r in enumerate(t) if any("senior" in c.lower() for c in r) and any("tenor" in c.lower() for c in r)), None)
        if head_i is None:
            continue
        head = t[head_i]
        tenor = column(head, "tenor")
        revised = [i for i, h in enumerate(head) if "senior" in h.lower() and "revised" in h.lower()]
        col = revised[0] if len(revised) == 1 else column(head, "senior")
        rows = [r for r in t[head_i + 1:] if len(r) > max(tenor, col) and ROW.search(r[tenor])]
        if len(rows) != 1:
            raise FeedError(f"expected one row for 5 to 10 years, found {len(rows)}")
        rate = number(rows[0][col])
        m = re.search(r"w\.?\s*e\.?\s*f\.?\s*(\d{2}[./]\d{2}[./]\d{4})", head[col], re.I) or re.search(r"w\.?\s*e\.?\s*f\.?\s*(\d{2}[./]\d{2}[./]\d{4})", html, re.I)
        if not m:
            raise FeedError("no 'w.e.f.' date for the rates")
        return Record(id="fd.sbi-senior-5-10y", value=rate / 100, unit="a year, compounded quarterly", source_url=URL, tier="issuer",
                      as_of=dmy(m.group(1)), fetched_at=fetched_at, method="read", label="SBI senior citizens, 5 to 10 years",
                      checks=["header names", "one matching row"])
    raise FeedError("no table with a tenor column and a senior citizens' column")
