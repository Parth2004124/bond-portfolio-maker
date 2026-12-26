"""Where each instrument can be bought: the platforms, with a link to that instrument's own page where the
platform has one.

A link is built only from a URL pattern the platform itself uses for its bond pages, seen in its public pages
on 24 Dec 2026:
  IndiaBonds   https://www.indiabonds.com/new-bond-details/<ISIN>/
  BondsIndia   https://www.bondsindia.com/bond-directory/bonddetail/<ISIN>
  Groww        https://groww.in/bonds/corporate-bonds/<ISIN>
  Jiraaf       https://www.jiraaf.com/bonds/isin/<ISIN>
Platforms whose bond pages need a name in the address (Wint Wealth, Grip, Altifi) or that have no page per
bond (RBI Retail Direct, Zerodha, Upstox, a post office) get their own home or search page and the words
"search on platform". A built link is "unchecked" until the app opens it once and sees the bond's page
(check()); a page that answers "not found" turns into "search on platform".
"""
from __future__ import annotations

import re

PATTERNS = {
    "IndiaBonds": "https://www.indiabonds.com/new-bond-details/{isin}/",
    "BondsIndia": "https://www.bondsindia.com/bond-directory/bonddetail/{isin}",
    "Groww": "https://groww.in/bonds/corporate-bonds/{isin}",
    "Jiraaf": "https://www.jiraaf.com/bonds/isin/{isin}",
}
SEARCH = {
    "RBI Retail Direct": "https://rbiretaildirect.org.in/",
    "Zerodha (Kite)": "https://kite.zerodha.com/",
    "Upstox": "https://upstox.com/",
    "Wint Wealth": "https://www.wintwealth.com/bonds/",
    "Grip": "https://www.gripinvest.in/bond-directory",
    "Altifi": "https://altifi.ai/",
    "India Post (SCSS at a post office)": "https://www.indiapost.gov.in/",
    "A bank that offers SCSS": None,
    "Zerodha Coin": "https://coin.zerodha.com/",
    "Groww mutual funds": "https://groww.in/mutual-funds",
}
NOT_FOUND = re.compile(r"security not found|page not found|bond not found|404", re.I)


def _direct(platform: str, isin: str) -> dict:
    return {"platform": platform, "url": PATTERNS[platform].format(isin=isin), "kind": "direct", "checked": None}


def _search(platform: str, what: str) -> dict:
    return {"platform": platform, "url": SEARCH[platform], "kind": "search", "search": what}


def available_on(offer: dict) -> list[dict]:
    """The platforms for one offer, direct links first."""
    k, isin = offer.get("kind"), offer.get("isin")
    what = offer.get("symbol") or isin or offer.get("name") or offer.get("id")
    if k in ("gsec", "tbill", "sdl"):
        out = [_search("RBI Retail Direct", offer.get("name") or offer["id"])]
        if isin:
            out += [_direct("IndiaBonds", isin), _direct("BondsIndia", isin)]
        if offer.get("listed"):
            out += [_search("Zerodha (Kite)", what), _search("Upstox", what)]
        return out
    if k == "corporate":
        out = [_direct(p, isin) for p in ("IndiaBonds", "Groww", "BondsIndia", "Jiraaf")] if isin else []
        out += [_search("Zerodha (Kite)", what), _search("Upstox", what), _search("Wint Wealth", isin or what), _search("Grip", isin or what)]
        return out
    if k == "scss":
        return [_search("India Post (SCSS at a post office)", "Senior Citizens Savings Scheme"), _search("A bank that offers SCSS", "Senior Citizens Savings Scheme")]
    if k == "fund":
        name = offer.get("name") or "Nifty 50 index fund, direct plan, growth"
        return [_search("Zerodha Coin", name), _search("Groww mutual funds", name)]
    return []


def check(link: dict, status: int, body: str) -> dict:
    """A direct link after the app opened it: kept when the platform showed the bond's page, otherwise turned
    into "search on platform" (the platform's page answered not found or an error)."""
    if link.get("kind") != "direct":
        return link
    ok = 200 <= status < 300 and not NOT_FOUND.search(body[:20000] if body else "")
    if ok:
        return {**link, "checked": True}
    return {"platform": link["platform"], "url": re.match(r"https://[^/]+/", link["url"]).group(0), "kind": "search",
            "search": link["url"].rstrip("/").rsplit("/", 1)[-1], "checked": False}
