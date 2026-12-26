"""Where each instrument can be bought: the platforms, with a link to that instrument's own page where the
platform has one.

A link is built only from a URL pattern the platform itself uses for its bond pages, seen in its public pages
on 24 Dec 2026:
  IndiaBonds   https://www.indiabonds.com/new-bond-details/<ISIN>/
  BondsIndia   https://www.bondsindia.com/bond-directory/bonddetail/<ISIN>
  Groww        https://groww.in/bonds/corporate-bonds/<ISIN>
  Jiraaf       https://www.jiraaf.com/bonds/isin/<ISIN>
Wint Wealth's bond pages carry the issuer's name and the ISIN, both in lower case, as search results showed on
26 Dec 2026 (for example https://www.wintwealth.com/bonds/treasure-tree-investments-limited/ine0d7q07er9/); the
link is built from NSDL's issuer name the same way. Wint's terms bar automated access, and Wint refused it
on 24 Dec 2026, so the app never opens a Wint page: its link stays "not checked", and a bond Wint doesn't sell,
or an issuer Wint names differently, may open a page that isn't there. Grip's bond directory pages carry the
ISIN, the issuer's name, the coupon and the maturity year (for example .../bonds/INE219X07447-indigrid-
infrastructure-trust-7-88-2029, seen in search results on 26 Dec 2026); Grip lists every listed bond there, and
its page says whether Grip sells it. Its terms weren't read, so the app doesn't open Grip's pages either.
Platforms with no public page per bond (RBI Retail Direct, Zerodha, Upstox, Altifi, a post office) get their
own home or search page and the words "search on platform". A built link is "unchecked" until the app opens it once and sees the bond's page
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
# built but never opened by the app (the platform's terms bar automated access)
NEVER_CHECKED = {
    "Wint Wealth": "https://www.wintwealth.com/bonds/{slug}/{isin_lower}/",
    "Grip": "https://www.gripinvest.in/bond-directory/bonds/{isin}-{slug}-{coupon}-{year}",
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


def slug(name: str) -> str:
    """An issuer's name as Wint writes it in a page address: lower case, words joined by hyphens."""
    return re.sub(r"[^a-z0-9]+", "-", (name or "").lower()).strip("-")


def _pct(coupon: float) -> str:
    """A coupon as Grip writes it in an address: 0.0788 -> "7-88", 0.125 -> "12-5", 0.10 -> "10"."""
    return f"{coupon * 100:.4f}".rstrip("0").rstrip(".").replace(".", "-")


def _never_checked(platform: str, offer: dict) -> dict | None:
    isin, s = offer.get("isin"), slug(offer.get("issuer") or "")
    if not s or not isin:
        return None
    fields = {"slug": s, "isin": isin, "isin_lower": isin.lower()}
    if "{coupon}" in NEVER_CHECKED[platform]:
        if not isinstance(offer.get("coupon"), (int, float)) or not str(offer.get("maturity") or "")[:4].isdigit():
            return None
        fields.update(coupon=_pct(offer["coupon"]), year=str(offer["maturity"])[:4])
    return {"platform": platform, "url": NEVER_CHECKED[platform].format(**fields), "kind": "direct", "checked": None, "noCheck": True}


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
        out += [_never_checked(p, offer) or _search(p, isin or what) for p in ("Wint Wealth", "Grip")]
        out += [_search("Zerodha (Kite)", what), _search("Upstox", what)]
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
    if link.get("kind") != "direct" or link.get("noCheck"):
        return link
    ok = 200 <= status < 300 and not NOT_FOUND.search(body[:20000] if body else "")
    if ok:
        return {**link, "checked": True}
    return {"platform": link["platform"], "url": re.match(r"https://[^/]+/", link["url"]).group(0), "kind": "search",
            "search": link["url"].rstrip("/").rsplit("/", 1)[-1], "checked": False}
