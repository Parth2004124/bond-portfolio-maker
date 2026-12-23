"""Refresh the bond catalogue from Wint Wealth's public bond directory.

What it reads, and only this:
- https://www.wintwealth.com/bonds-sitemap.xml (listed in Wint's robots.txt) for the ISIN pages
- a handful of public directory pages, whose page data carries Wint's live offers
  (the "Bonds by Wint Wealth" and "Curated by Wint Wealth" cards: name, YTM, maturity, minimum)
- for each live offer, the issuer's ISIN pages, newest first, until one matches the offer's
  maturity; that page gives coupon, payout frequency, rating, face value and issue type

It does not sign in, call Wint's app API, or touch paths that robots.txt disallows. Requests
are spaced at least one second apart and cached on disk, so a re-run reads little.

Usage:  python -m bondmaker.fetch_wint [--out data/catalogue.json] [--max-per-issuer 60]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import time
import urllib.request
from datetime import date, datetime

BASE = "https://www.wintwealth.com"
UA = "Mozilla/5.0 (compatible; bond-ladder-planner/1.0; personal research tool)"
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(HERE, "data", ".cache")
DISALLOWED = ("/app", "/referral", "/campaign", "/ivory", "/portfolio", "q=")

# Offer names on Wint's cards vs issuer slugs in its directory. Checked by hand on 23 Dec 2026.
ISSUER_SLUGS = {
    "muthoot fincorp": ["muthoot-fincorp-limited"],
    "iifl finance": ["iifl-finance-limited"],
    "capri global": ["capri-global-capital-limited"],
    "indostar capital finance": ["indostar-capital-finance-limited"],
    "piramal finance": ["piramal-finance-limited", "piramal-capital-and-housing-finance-limited"],
    "creditaccess grameen": ["creditaccess-grameen-limited"],
    "u gro capital": ["ugro-capital-limited"],
    "smc global": ["smc-global-securities-limited"],
    "wint capital (ambium finserve)": ["ambium-finserve-limited", "ambium-finserve-private-limited"],
    "navi finserv": ["navi-finserv-limited"],
    "progfin": ["progfin-private-limited"],
    "rupeek capital": ["rupeek-capital-private-limited"],
    "manba finance": ["manba-finance-limited"],
}

_last = [0.0]


def get(url: str, cache_hours: float = 20) -> str:
    if any(d in url for d in DISALLOWED):
        raise ValueError(f"robots.txt disallows {url}")
    os.makedirs(CACHE, exist_ok=True)
    key = os.path.join(CACHE, hashlib.sha1(url.encode()).hexdigest() + ".html")
    if os.path.exists(key) and time.time() - os.path.getmtime(key) < cache_hours * 3600:
        return open(key, encoding="utf-8").read()
    wait = 1.0 - (time.time() - _last[0])
    if wait > 0:
        time.sleep(wait)
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                body = r.read().decode("utf-8", "replace")
            break
        except Exception as e:  # 5xx or network: back off, then give up quietly
            _last[0] = time.time()
            code = getattr(e, "code", None)
            if attempt == 2 or (code and 400 <= code < 600):
                with open(key, "w", encoding="utf-8") as fh:   # remember the failure for this cache period
                    fh.write("")
                return ""
            time.sleep(3 * (attempt + 1))
    _last[0] = time.time()
    with open(key, "w", encoding="utf-8") as fh:
        fh.write(body)
    return body


def page_data(html: str) -> dict:
    m = re.search(r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>', html, re.S)
    if not m:
        return {}
    return json.loads(m.group(1)).get("props", {}).get("pageProps", {})


def sitemap_isins() -> dict:
    xml = get(BASE + "/bonds-sitemap.xml")
    out = {}
    for slug, isin in re.findall(r"wintwealth\.com/bonds/([a-z0-9-]+)/([a-z0-9]{12})/", xml):
        out.setdefault(slug, set()).add(isin)
    categories = sorted(set(re.findall(r"wintwealth\.com/bonds/([a-z0-9-]+)/</loc>", xml)))
    # newest series first (the 2-character serial before the check digit), secured NCDs ('07') ahead of others
    return {k: sorted(v, key=lambda i: (i[9:11], i[7:9] == "07"), reverse=True) for k, v in out.items()}, categories


def collect_offers(isins_by_slug, n_pages=12):
    """Union of the live-offer cards over several ISIN pages (the cards rotate from page to page)."""
    offers = {}
    slugs = sorted(isins_by_slug, key=lambda s: -len(isins_by_slug[s]))[:n_pages]
    pages = [f"/bonds/{s}/{isins_by_slug[s][0]}/" for s in slugs]
    for path in pages:
        pp = page_data(get(BASE + path))
        for key, source in (("wintBondsData", "wint_own"), ("wintCuratedBondsForCuratedSection", "wint_curated")):
            for o in pp.get(key) or []:
                if o.get("productType") != "BOND":
                    continue
                pid = o["productId"]
                offers.setdefault(pid, {"productId": pid, "name": o["productName"].strip(), "ytm": float(o["interestRate"]),
                                        "maturity": o["maturityDate"], "issuePrice": float(o["issuePrice"]),
                                        "minUnits": int(o.get("minUnitsForBuyTransaction") or 1), "source": source})
    return offers


def isin_details(slug: str, isin: str) -> dict | None:
    pp = page_data(get(f"{BASE}/bonds/{slug}/{isin}/", cache_hours=24 * 14))
    b = pp.get("bondDetailsData")
    if not b:
        return None
    kv = {d["key"]: d["value"] for d in (b.get("primaryDetails") or []) + (b.get("secondaryDetails") or [])}

    def pct(x):
        try:
            return float(str(x).replace("%", "").strip())
        except (TypeError, ValueError):
            return None
    mat = kv.get("Maturity Date")
    try:
        mat = datetime.strptime(mat, "%d %b %Y").date().isoformat() if mat else None
    except ValueError:
        mat = None
    rating = norm_rating((kv.get("Credit Rating") or "").strip() or (kv.get("Other ratings") or "").strip() or None)
    return {
        "isin": b["isin"], "issuer": b["issuerName"], "description": b.get("securityDescription"),
        "coupon_pct": pct(kv.get("Coupon Rate")), "ytm_pct_directory": pct(kv.get("YTM")),
        "face_value": pct(kv.get("Face Value")), "maturity": mat, "allotment": kv.get("Allotment Date"),
        "frequency": (kv.get("Interest repayment frequency") or "").strip().lower() or None,
        "rating": rating, "issue_mode": ", ".join(b.get("tags") or []), "issue_size": kv.get("Issue Size"),
        "seniority": kv.get("Seniority in repayment"), "url": f"{BASE}/bonds/{slug}/{isin}/",
        "similar": pp.get("similarBondsByIssuerName") or [],
    }


RATING_RE = re.compile(r"(AAA|AA\+|AA-|AA|A\+|A-|A|BBB\+|BBB-|BBB|BB\+|BB-|BB|B\+|B-|B|C|D)(\s*\((?:CE|SO)\))?\s*$")


def norm_rating(r):
    """'India RatingsA+' -> 'India Ratings A+'; strips outlook text after a slash."""
    if not r:
        return None
    r = re.sub(r"\s+", " ", str(r).split("/")[0]).strip()
    m = RATING_RE.search(r)
    if not m:
        return r
    agency = r[:m.start()].strip()
    return f"{agency} {m.group(1)}{(m.group(2) or '').replace(' ', '')}".strip()


FREQ_N = {"monthly": 12, "quarterly": 4, "half yearly": 2, "half-yearly": 2, "semi annually": 2, "semi-annually": 2,
          "semiannually": 2, "annually": 1, "yearly": 1, "on maturity": 0, "cumulative": 0}


def effective(coupon_pct, freq):
    n = FREQ_N.get((freq or "").lower(), 1)
    if not coupon_pct:
        return None
    return ((1 + coupon_pct / 100 / n) ** n - 1) * 100 if n else coupon_pct


def _from_similar(x, slug):
    """Bond facts from a card in another page's 'other bonds by this issuer' list."""
    def f(v):
        try:
            return float(v)
        except (TypeError, ValueError):
            return None
    return {"isin": x["isin"].upper(), "issuer": x.get("issuerName"), "description": None,
            "coupon_pct": f(x.get("couponRate")), "ytm_pct_directory": None, "face_value": f(x.get("faceValue")),
            "maturity": x.get("maturityDate"), "allotment": None,
            "frequency": (x.get("interestRepayment") or "").strip().lower() or None,
            "rating": norm_rating(x.get("creditRating")), "issue_mode": x.get("issueMode") or "",
            "issue_size": x.get("issueSize"), "seniority": None,
            "url": f"{BASE}/bonds/{x.get('issuerNameSlug') or slug}/{x['isin'].lower()}/", "similar": [],
            "via": "issuer list on another page"}


def match_offer(offer, slugs, isins_by_slug, max_per_issuer=60):
    """Find the ISIN behind a live offer: same maturity, coupon closest to the offer's YTM.

    Reads the issuer's ISIN pages newest first. Each page also lists up to 30 of the issuer's
    other bonds with their maturity, so a match often turns up without opening its own page."""
    found = {}
    for slug in slugs:
        for isin in isins_by_slug.get(slug, [])[:max_per_issuer]:
            d = isin_details(slug, isin)
            if not d:
                continue
            if d["maturity"] == offer["maturity"]:
                found[d["isin"]] = d
            for x in d["similar"]:
                if x.get("maturityDate") == offer["maturity"] and x["isin"].upper() not in found:
                    full = isin_details(x.get("issuerNameSlug") or slug, x["isin"].lower())
                    found[x["isin"].upper()] = full if (full and full["maturity"] == offer["maturity"]) else _from_similar(x, slug)
            if found:
                break
        if found:
            break
    if not found:
        return None, []
    scored = sorted(found.values(), key=lambda d: abs((effective(d["coupon_pct"], d["frequency"]) or 99) - offer["ytm"]))
    return scored[0], scored[1:]


def issuer_rating(slugs, isins_by_slug, max_pages=6):
    """Most common rating among the issuer's bonds shown on its cached ISIN pages (a proxy)."""
    seen = []   # (isin, rating) for the issuer's secured NCDs ('07' series), newest first
    for slug in slugs:
        for isin in isins_by_slug.get(slug, [])[:max_pages]:
            d = isin_details(slug, isin)
            if not d:
                continue
            seen.append((d["isin"].upper(), d["rating"]))
            seen += [(x["isin"].upper(), norm_rating(x.get("creditRating"))) for x in d["similar"] if x.get("instrumentStatus") == "Active"]
    secured = sorted({(i, r) for i, r in seen if r and i[7:9] == "07"}, key=lambda t: t[0][9:11], reverse=True)
    return secured[0][1] if secured else None


def norm_freq(f):
    f = (f or "").lower()
    if "month" in f:
        return "monthly"
    if "quarter" in f:
        return "quarterly"
    if "half" in f or "semi" in f:
        return "semiannual"
    if "annual" in f or "year" in f:
        return "annual"
    if "maturity" in f or "cumul" in f:
        return "maturity"
    return None


def build(max_per_issuer=60, log=print):
    read_on = date.today().isoformat()
    isins_by_slug, categories = sitemap_isins()
    log(f"sitemap: {sum(len(v) for v in isins_by_slug.values())} ISIN pages, {len(isins_by_slug)} issuers")
    offers = collect_offers(isins_by_slug)
    log(f"live offers seen: {len(offers)}")
    rows, taken = [], set()
    for pid, o in sorted(offers.items(), key=lambda kv: kv[1]["maturity"]):
        if o["maturity"] <= read_on:
            continue
        slugs = ISSUER_SLUGS.get(o["name"].lower(), [])
        d, alts = (match_offer(o, slugs, isins_by_slug, max_per_issuer) if slugs else (None, []))
        if d and d["isin"] in taken:            # two offers, same issuer and maturity: give each its own series
            free = [a for a in alts if a["isin"] not in taken]
            d, alts = (free[0], [x for x in [d] + alts if x is not free[0]]) if free else (None, [])
        if d:
            taken.add(d["isin"])
        name_slug = re.sub(r"\s+", "-", o["name"].strip())
        row = {
            "id": f"W{pid}", "issuer": o["name"], "listing_name": f"{o['name']} ({pid})", "source": o["source"],
            "listing_url": f"{BASE}/bonds/listing/{name_slug}-{pid}/", "ytm_pct": o["ytm"], "maturity": o["maturity"],
            "min_investment": o["issuePrice"] * o["minUnits"], "lot_size": o["issuePrice"], "data_read_on": read_on,
            "enabled": "1",
        }
        if d:
            freq = norm_freq(d["frequency"])
            row.update({
                "rating_basis": "this bond's ISIN page", "isin": d["isin"], "coupon_pct": d["coupon_pct"], "payout_frequency": freq or "monthly",
                "structure": "bullet", "rating": d["rating"] or "UNVERIFIED",
                "listed": "yes" if "public" in d["issue_mode"].lower() else "unknown",
                "issue_mode": d["issue_mode"], "face_value": d["face_value"], "isin_url": d["url"],
                "match": "maturity match" + (f"; {len(alts)} other series with the same maturity" if alts else ""),
                "fields_read_from_page": "offer card: YTM, maturity, minimum; ISIN page: coupon, frequency, rating, issue type",
                "notes": ("" if freq else "payout frequency not shown on the ISIN page; monthly assumed. ")
                         + ("Several series share this maturity; check the series on the listing." if alts else ""),
            })
        else:
            proxy = issuer_rating(slugs, isins_by_slug) if slugs else None
            row.update({"isin": "", "coupon_pct": None, "payout_frequency": "monthly", "structure": "bullet",
                        "rating": proxy or "UNVERIFIED", "rating_basis": "issuer's other bonds" if proxy else "",
                        "listed": "unknown", "match": "no ISIN match",
                        "fields_read_from_page": "offer card: YTM, maturity, minimum",
                        "notes": "No ISIN page matched; coupon taken as the yield and payouts as monthly"
                                 + ("; rating is the issuer's rating on its other bonds" if proxy else "") + "."})
        log(f"  {row['listing_name']:<42} {row['maturity']}  {row['ytm_pct']:>5}%  -> {row.get('isin') or '-'} {row['rating']}")
        rows.append(row)
    return {"read_on": read_on, "source": "Wint Wealth public bond directory", "bonds": rows}


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(HERE, "data", "catalogue.json"))
    ap.add_argument("--web", default=os.path.join(HERE, "docs", "catalogue.json"), help="copy for the web page; '' to skip")
    ap.add_argument("--max-per-issuer", type=int, default=60)
    a = ap.parse_args(argv)
    cat = build(a.max_per_issuer)
    for path in [a.out] + ([a.web] if a.web else []):
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(cat, fh, indent=1)
        print(f"wrote {len(cat['bonds'])} bonds to {path}")


if __name__ == "__main__":
    main()
