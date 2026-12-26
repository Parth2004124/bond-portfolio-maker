"""Bonds that trade on NSE and BSE, from Upstox's public instrument files.

Upstox publishes every instrument it carries at
https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz and .../BSE.json.gz, with no login
(read on 24 Dec 2026). Debt sits in the NSE_EQ and BSE_EQ segments: on NSE the N0 to NZ series are bonds and
NCDs, GS government loans, TB treasury bills, SG state loans and GB sovereign gold bonds; on BSE, type F is
bonds and G government securities. The instrument key (segment|ISIN) is what Upstox's quote API takes.
"""
from __future__ import annotations

import gzip
import json
import re
from dataclasses import dataclass

URLS = {"NSE": "https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz",
        "BSE": "https://assets.upstox.com/market-quote/instruments/exchange/BSE.json.gz"}


@dataclass
class Listing:
    isin: str
    exchange: str          # NSE or BSE
    key: str               # Upstox instrument key, such as NSE_EQ|INE053F08411
    symbol: str
    name: str
    kind: str              # corporate, gsec, tbill, sdl, gold
    lot: int


def kind_of(exchange: str, itype: str, isin: str, name: str = "") -> str | None:
    """The engine's kind for an instrument, or None for anything that isn't a bond the planner may buy (a
    STRIPS piece pays one sum and isn't a loan the engine models)."""
    t = (itype or "").upper()
    if "STRIPS" in name.upper():
        return None
    if exchange == "NSE":
        if t == "GS":
            return "gsec" if isin.startswith("IN00") else None
        if t == "TB":
            return "tbill"
        if t == "SG":
            return "sdl"
        if t == "GB":
            return "gold"
        if re.fullmatch(r"N[0-9A-Z]", t):
            return "corporate"
        return None
    if exchange == "BSE":
        if t == "F":
            return "corporate" if isin.startswith("INE") else None
        if t == "G":
            return "gsec" if isin.startswith("IN00") else "sdl" if re.match(r"IN\d{2}", isin) else None
    return None


def parse(raw: bytes, exchange: str) -> list[Listing]:
    """The debt listings in one exchange's instrument file (gzip or plain JSON)."""
    try:
        data = json.loads(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)
    except (OSError, ValueError) as e:
        raise ValueError(f"Upstox {exchange} instrument file: {e}") from e
    out = []
    for d in data:
        seg = d.get("segment", "")
        if seg != f"{exchange}_EQ":
            continue
        isin = str(d.get("isin") or "")
        k = kind_of(exchange, d.get("instrument_type", ""), isin, d.get("name", ""))
        if not k or not re.fullmatch(r"IN[0-9A-Z]{10}", isin):
            continue
        out.append(Listing(isin=isin, exchange=exchange, key=d.get("instrument_key") or f"{seg}|{isin}", symbol=d.get("trading_symbol", ""),
                           name=re.sub(r"\s+", " ", d.get("name", "")).strip(), kind=k, lot=int(d.get("lot_size") or 1)))
    return out


def by_isin(listings: list[Listing]) -> dict[str, list[Listing]]:
    """Listings by ISIN, NSE first."""
    out: dict[str, list[Listing]] = {}
    for x in sorted(listings, key=lambda x: x.exchange != "NSE"):
        out.setdefault(x.isin, []).append(x)
    return out
