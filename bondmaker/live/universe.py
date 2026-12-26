"""The planner's list of things it may buy, built only from the automatic sources.

  corporate bonds   listed on NSE or BSE (Upstox instrument files), described by NSDL's debt list, priced by
                    Upstox's quote API once the family's one-time Upstox login is done
  G-secs, SDLs,     today's NDS-OM trades from CCIL, the market RBI Retail Direct uses
  T-bills
Nothing here is typed in by the family. A bond that can't be used says why, in plain words, so the page can
show it in the bond list without asking anyone to fix it.
"""
from __future__ import annotations

import re
from datetime import date, timedelta

from . import links as L
from .ccil import STATES, Trade
from .exchange import Listing
from .nsdl import Bond

MIN_DAYS = 30                 # a bond within a month of redemption isn't worth buying
RETAIL_DIRECT_FACE = 10000    # RBI Retail Direct: the least face value of a G-sec, SDL or T-bill, in rupees


def _d(s: str) -> date:
    return date.fromisoformat(s)


def accrued_30_360(coupon: float, maturity: str, settle: date, per_year: int = 2) -> float:
    """Accrued interest per 100 of face on a government loan, 30/360 from its last coupon date (coupons fall
    on the maturity's day and month and every 12/per_year months before it)."""
    m = _d(maturity)
    step = 12 // per_year
    last = m
    while last > settle:
        y, mo = divmod(last.month - 1 - step, 12)
        last = date(last.year + y, mo + 1, min(m.day, 28 if mo + 1 == 2 else 30 if mo + 1 in (4, 6, 9, 11) else 31))
    d1, d2 = min(last.day, 30), min(settle.day, 30)
    days = (settle.year - last.year) * 360 + (settle.month - last.month) * 30 + (d2 - d1)
    return round(coupon * 100 * days / 360, 6)


def _gov_isin(t: Trade, listed: list[Listing]) -> Listing | None:
    """The NSE or BSE listing of a CCIL government security, matched on coupon and year (and state, or the
    T-bill's maturity date); None when no listing or more than one matches."""
    y = t.maturity[:4]
    hits = []
    for x in listed:
        if x.kind != t.kind:
            continue
        n = x.name.upper()
        if t.kind == "tbill":
            m = re.search(r"(\d\d)/(\d\d)/(\d\d)", n)
            if m and f"20{m.group(3)}-{m.group(2)}-{m.group(1)}" == t.maturity:
                hits.append(x)
            continue
        m = re.search(r"(\d+(?:\.\d+)?)%", n)
        if not m or abs(float(m.group(1)) / 100 - (t.coupon or 0)) > 1e-6 or y not in n:
            continue
        if t.kind == "sdl":
            code = next((k for k, v in STATES.items() if v == t.state), None)
            if not code or not re.search(rf"\b{code}\b", n):
                continue
        hits.append(x)
    isins = {h.isin for h in hits}
    return hits[0] if len(isins) == 1 else None


def build(nsdl: dict[str, Bond], defaulted: set[str], listings: list[Listing], trades: list[Trade], quotes: dict[str, dict], today: date) -> dict:
    """{offers, explorer, excluded counts}: offers in the engine's Offer shape plus isin, name, source and links."""
    cutoff = (today + timedelta(days=MIN_DAYS)).isoformat()
    offers, explorer = [], []
    why_count: dict[str, int] = {}

    def leave(row: dict, reason: str):
        row["reason"] = reason
        why_count[reason] = why_count.get(reason, 0) + 1
        explorer.append(row)

    seen = set()
    for x in listings:
        if x.kind != "corporate" or x.isin in seen:
            continue
        seen.add(x.isin)
        b = nsdl.get(x.isin)
        row = {"isin": x.isin, "name": x.name, "exchange": x.exchange, "symbol": x.symbol, "kind": "corporate"}
        if not b:
            leave(row, "not in NSDL's debt list")
            continue
        row.update(issuer=b.company, coupon=b.coupon, maturity=b.maturity, frequency=b.frequency, rating=b.rating, ratedOn=b.rated_on, face=b.face)
        if not b.maturity or b.maturity <= cutoff:
            leave(row, "redeemed or redeems within a month")
            continue
        if b.defaulted or x.isin in defaulted:
            leave(row, "issuer defaulted on a redemption (NSDL)")
            continue
        if b.flags:
            leave(row, b.flags[0])
            continue
        if not b.frequency:
            leave(row, "interest dates not readable from NSDL")
            continue
        if not b.rating:
            leave(row, "rating not yet available")
            continue
        if not b.face:
            leave(row, "face value not in NSDL's list")
            continue
        q = quotes.get(x.isin)
        if not q:
            leave(row, "no market price yet: connect Upstox")
            continue
        px = q.get("ask") or q.get("last")
        price = px / b.face * 100 if px else None
        if not price or not (50 < price < 200):
            leave(row, "no usable market price today")
            continue
        o = {"id": x.isin, "isin": x.isin, "name": x.name, "symbol": x.symbol, "issuer": b.company, "kind": "corporate",
             "rating": b.rating, "agency": b.agency, "ratedOn": b.rated_on, "lotFace": b.face * max(1, x.lot), "price": round(price, 4),
             "coupon": b.coupon, "frequency": b.frequency, "maturity": b.maturity, "listed": True, "exchange": x.exchange,
             "source": "NSDL debt list; price from Upstox", "priceKind": "ask" if q.get("ask") else "last trade", "priceTime": q.get("time")}
        if q.get("askQty") and b.face:
            o["maxLots"] = max(1, int(q["askQty"] // max(1, x.lot)))
        o["availableOn"] = L.available_on(o)
        offers.append(o)
        explorer.append({**row, "reason": None, "price": o["price"]})

    for t in trades:
        if t.maturity <= cutoff:
            continue
        lst = _gov_isin(t, listings)
        o = {"id": t.name, "name": t.name, "kind": t.kind, "issuer": "Government of India" if t.kind != "sdl" else f"Government of {t.state}",
             "lotFace": RETAIL_DIRECT_FACE, "price": t.price, "coupon": t.coupon, "frequency": "maturity" if t.kind == "tbill" else "semiannual",
             "maturity": t.maturity, "ytm": t.ytm, "source": "CCIL NDS-OM market watch", "priceKind": "last trade", "listed": bool(lst)}
        if lst:
            o.update(isin=lst.isin, symbol=lst.symbol)
        if t.kind == "sdl":
            o["state"] = t.state
        if t.coupon:
            o["accrued"] = accrued_30_360(t.coupon, t.maturity, today)
        o["availableOn"] = L.available_on(o)
        offers.append(o)
        explorer.append({"isin": o.get("isin"), "name": t.name, "kind": t.kind, "issuer": o["issuer"], "coupon": t.coupon, "maturity": t.maturity,
                         "frequency": o["frequency"], "rating": "Sovereign", "price": t.price, "reason": None})
    return {"asOf": today.isoformat(), "offers": offers, "explorer": explorer, "leftOut": dict(sorted(why_count.items(), key=lambda kv: -kv[1]))}
