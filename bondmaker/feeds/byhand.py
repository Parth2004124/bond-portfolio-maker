"""Feeds entered by hand into files in the repo (blueprint, Data feeds): the G-sec curve from CCIL
(whose terms bar automated collection), CPI from MoSPI, the SCSS rate while Indian Bank's page is off
(registry feeds.site-terms), and RBI auction results until their reader is built. Each file is checked by the same rules as an automatic feed."""
from __future__ import annotations

import json
from datetime import date

from .core import FeedError, Record

SPECS = {
    "gsec-curve": {"id": "gsec.10y", "unit": "a year, half-yearly", "tier": "exchange", "range": (0.02, 0.15),
                   "label": "10-year G-sec yield (CCIL, by hand)"},
    "cpi": {"id": "cpi.yoy", "unit": "a year", "tier": "regulator", "range": (-0.05, 0.25), "label": "CPI inflation (MoSPI, by hand)"},
    # by hand while Indian Bank's page stays off: its terms need written approval before its content is shown
    "scss-rate": {"id": "scss.rate", "unit": "a year, paid quarterly", "tier": "secondary", "range": (0.04, 0.12),
                  "label": "SCSS rate for the quarter (from a news report, by hand)", "until": True},
}


def read(kind: str, body: str, fetched_at: str) -> Record:
    spec = SPECS[kind]
    try:
        d = json.loads(body)
        value, as_of, url = float(d["value"]), d["as_of"], d["source_url"]
        date.fromisoformat(as_of)
        entered_by = d["entered_by"]
    except (KeyError, ValueError, TypeError) as e:
        raise FeedError(f"{kind}: {e}") from e
    checks = []
    if spec.get("until"):
        # a quarterly rate is good to its quarter's end; after that the next quarter's rate must be entered from
        # the Finance Ministry notice itself (fault-finder note on PR #10)
        try:
            until = d["valid_to"]
            date.fromisoformat(until)
        except (KeyError, ValueError, TypeError) as e:
            raise FeedError(f"{kind}: valid_to: {e}") from e
        if fetched_at[:10] > until:
            raise FeedError(f"{kind}: its quarter ended on {until}; enter the next quarter's rate from the Finance Ministry notice")
        checks.append(f"good to {until}; {d.get('source_kind', 'source not stated')}")
    lo, hi = spec["range"]
    if not lo <= value <= hi:
        raise FeedError(f"{kind}: {value} is outside {lo} to {hi}")
    if not str(url).startswith("https://"):
        raise FeedError(f"{kind}: source_url must be https")
    return Record(id=spec["id"], value=value, unit=spec["unit"], source_url=url, tier=spec["tier"], as_of=as_of, fetched_at=fetched_at,
                  method="by-hand", label=spec["label"], checks=[f"range {lo} to {hi}", f"entered by {entered_by}", *checks])
