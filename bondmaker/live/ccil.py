"""Today's government security prices from CCIL's NDS-OM market watch.

CCIL's page https://www.ccilindia.com/market-watch loads three tables by POST from the same address with
p_p_resource_id NDSOMCG (central government loans), NDSOMSG (state loans) and NDSOM_TBILL (treasury bills);
each answers {"result1": "<JSON list as text>"} (read on 24 Dec 2026). NDS-OM is the RBI's trading system for
government securities, the market RBI Retail Direct buys and sells on.

Fields kept: ismt_idnt (the security's name, such as "06.94 GS 2036" or "182 DTB 08042027"), mrty_date
(DD/MM/YYYY), and the last trade's price and yield. CCIL labels them inconsistently across the tables (for
loans "lty" holds the price and "ltp" the yield; for T-bills the other way round), so the two are told apart
by size: a price is near 100, a yield is a few per cent.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import datetime

PAGE = "https://www.ccilindia.com/market-watch"
RESOURCE = ("https://www.ccilindia.com/market-watch?p_p_id=com_ccil_ndsom_marketwatch_CcilNDSOMMarketWatchPortlet_INSTANCE_iomu"
            "&p_p_lifecycle=2&p_p_state=normal&p_p_mode=view&p_p_resource_id={rid}&p_p_cacheability=cacheLevelPage")
TABLES = {"gsec": "NDSOMCG", "sdl": "NDSOMSG", "tbill": "NDSOM_TBILL"}

# state codes in CCIL's SDL names
STATES = {"AP": "Andhra Pradesh", "AR": "Arunachal Pradesh", "AS": "Assam", "BR": "Bihar", "CG": "Chhattisgarh", "CH": "Chhattisgarh", "GA": "Goa",
          "GJ": "Gujarat", "HR": "Haryana", "HP": "Himachal Pradesh", "JK": "Jammu and Kashmir", "JH": "Jharkhand", "KA": "Karnataka", "KL": "Kerala",
          "MP": "Madhya Pradesh", "MH": "Maharashtra", "MN": "Manipur", "ML": "Meghalaya", "MZ": "Mizoram", "NL": "Nagaland", "OD": "Odisha",
          "PB": "Punjab", "PY": "Puducherry", "RJ": "Rajasthan", "SK": "Sikkim", "TN": "Tamil Nadu", "TS": "Telangana", "TR": "Tripura",
          "UP": "Uttar Pradesh", "UK": "Uttarakhand", "WB": "West Bengal", "DL": "Delhi"}


@dataclass
class Trade:
    kind: str            # gsec, sdl, tbill
    name: str            # as CCIL shows it
    maturity: str        # ISO
    coupon: float | None
    price: float         # per 100 of face, clean
    ytm: float           # yearly, such as 0.0727
    state: str | None = None
    volume_cr: float | None = None


def _num(v) -> float | None:
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def parse(kind: str, body: str) -> list[Trade]:
    """One table's trades. Rows that can't be read are left out; a body that isn't the table raises."""
    try:
        rows = json.loads(json.loads(body)["result1"])
    except (ValueError, KeyError, TypeError) as e:
        raise ValueError(f"CCIL {kind} table: {e}") from e
    out = []
    for r in rows:
        name = re.sub(r"\s+", " ", str(r.get("ismt_idnt", ""))).strip()
        try:
            mat = datetime.strptime(str(r.get("mrty_date", "")).strip(), "%d/%m/%Y").date().isoformat()
        except ValueError:
            continue
        a, b = _num(r.get("lty")), _num(r.get("ltp"))
        if a is None or b is None or a <= 0 or b <= 0:
            continue
        price, y = (a, b) if a > b else (b, a)
        if not (50 < price < 200 and 0 < y < 20):
            continue
        coupon, state = None, None
        if kind != "tbill":
            m = re.match(r"(\d+(?:\.\d+)?)\s", name)
            if not m:
                continue
            coupon = float(m.group(1)) / 100
        if kind == "sdl":
            m = re.search(r"\s([A-Z]{2})\s+SGS", name)
            state = STATES.get(m.group(1)) if m else None
            if not state:
                continue
        out.append(Trade(kind=kind, name=name, maturity=mat, coupon=coupon, price=round(price, 4), ytm=round(y / 100, 6), state=state,
                         volume_cr=_num(r.get("tta"))))
    return out
