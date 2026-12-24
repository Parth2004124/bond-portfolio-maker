"""Independent cross-check of the JavaScript bond picker (docs/engine/picker/bond-picker.mjs).

Written separately from the JavaScript, from the application plan's rules, and used only by the tests in
tests/test_picker_crosscheck.py. It covers what the stored cross-check cases use: fixed-coupon bonds
bought on a coupon date (no accrued interest), government securities, state loans, one flat tax rate per
holder, and default tables by agency. It values each lot the same way and solves the same whole-lot
programme with SciPy's HiGHS, once per band of corporate money, keeping the best.
"""
from __future__ import annotations

import json
import re
from datetime import date

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp

PER_YEAR = {"monthly": 12, "quarterly": 4, "semiannual": 2, "annual": 1, "maturity": 0}
BANDS = ["AAA", "AA", "A", "BBB", "BB", "B", "C", "D"]
SOVEREIGN = {"gsec", "tbill", "sdl"}



HUF_BID_MIN, HUF_BID_MAX = 10000, 20000000

def held_more_than_12_months(bought: str, sold: str) -> bool:
    """Sold after the same date a year on (the engine's heldMoreThan12Months; 29 Feb rolls to 28 Feb)."""
    b = d(bought)
    try:
        year_on = b.replace(year=b.year + 1)
    except ValueError:
        year_on = b.replace(year=b.year + 1, day=28)
    return d(sold) > year_on


def d(s: str) -> date:
    return date.fromisoformat(s)


def add_months(s: str, n: int) -> str:
    y, m, dd = (int(x) for x in s.split("-"))
    total = y * 12 + (m - 1) + n
    ny, nm = divmod(total, 12)
    last = [31, 29 if (ny % 4 == 0 and (ny % 100 != 0 or ny % 400 == 0)) else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][nm]
    return f"{ny:04d}-{nm + 1:02d}-{min(dd, last):02d}"


def flows(o: dict, settle: str) -> list[tuple[str, float, float]]:
    if o["kind"] == "tbill" or PER_YEAR[o["frequency"]] == 0:
        return [(o["maturity"], 0.0, o["lotFace"])]
    n = PER_YEAR[o["frequency"]]
    step = 12 // n
    each = o["lotFace"] * o["coupon"] / n
    dates, k = [], 0
    while True:
        dt = add_months(o["maturity"], -k * step)
        if dt <= settle:
            break
        dates.insert(0, dt)
        k += 1
    return [(dt, each, o["lotFace"] if dt == o["maturity"] else 0.0) for dt in dates]


def band_of(rating: str | None) -> str | None:
    if not rating:
        return None
    for word in re.split(r"[\s/;,|()\[\]]+", rating.upper()):
        w = word.rstrip("+-")
        if w in BANDS:
            return w
    return None


def cumulative(points: list, years: float) -> float:
    x0, y0 = 0.0, 0.0
    for x, y in points:
        if years <= x:
            return y0 + (y - y0) * (years - x0) / (x - x0)
        x0, y0 = x, y
    return min(1.0, y0 * years / x0)


def cost(o: dict) -> float:
    return o["lotFace"] * (o["price"] + o.get("accrued", 0)) / 100


def unverified(o: dict, case: dict) -> bool:
    if o["kind"] != "corporate":
        return False
    table = case["creditTables"].get(o.get("agency", ""))
    b = band_of(o.get("rating"))
    return table is None or b is None or (b != "D" and b not in table["points"])


def lot_value(o: dict, h: dict, case: dict) -> float:
    settle = case["settle"]
    tau = h["slabRate"]["default"]
    gain = o["lotFace"] - o["lotFace"] * o["price"] / 100
    pv = 0.0
    for dt, interest, principal in flows(o, settle):
        tax = interest * tau
        days = (d(dt) - d(settle)).days
        if principal > 0 and gain > 0:
            # held to maturity: long-term bond gain or slab, whichever costs more, until a CA confirms
            tax += gain * (max(h["bondGainRate"], tau) if o["kind"] != "tbill" and held_more_than_12_months(settle, dt) else tau)
        pv += (interest + principal - tax) / (1 + case["reinvest"] * (1 - tau)) ** (days / 365)
    c = cost(o)
    years = (d(o["maturity"]) - d(settle)).days / 365
    if o["kind"] in SOVEREIGN:
        loss = 0.0
    elif unverified(o, case):
        loss = c * case["unverifiedHaircut"]
    else:
        b = band_of(o["rating"])
        p = 1.0 if b == "D" else cumulative(case["creditTables"][o["agency"]]["points"][b], years)
        loss = c * p * (1 - case["recovery"])
    return pv - c - loss


def columns(case: dict) -> list[dict]:
    cols = []
    for o in case["offers"]:
        for h in case["holders"]:
            if o["maturity"] <= case["settle"] or o["maturity"] > case["horizon"]:
                continue
            # an HUF buys T-bills and G-secs by an exchange bid, Rs 10,000 to Rs 2 crore face per security,
            # but no SDLs (registry picker.huf-exchange-bid)
            if h["kind"] == "huf" and (o["kind"] == "sdl" or (o["kind"] in ("tbill", "gsec") and o["lotFace"] < HUF_BID_MIN)):
                continue
            if unverified(o, case) and "unverifiedHaircut" not in case:
                continue
            v = lot_value(o, h, case)
            if v > 0:
                cols.append({"o": o, "h": h, "cost": cost(o), "value": v, "unv": unverified(o, case)})
    return cols


def issuer_key(o: dict) -> str:
    isin = (o.get("isin") or "").strip().upper()
    return isin[:7] if re.fullmatch(r"IN[A-Z0-9]{10}", isin) else "name:" + o["issuer"].lower()


def solve_band(cols: list[dict], case: dict, lo: float, hi: float, per_bond: float, per_issuer: float):
    n = len(cols)
    if n == 0:
        return None
    c = np.array([x["cost"] for x in cols])
    corp = np.array([1.0 if x["o"]["kind"] == "corporate" else 0.0 for x in cols])
    rows, lb, ub = [], [], []

    def add(row, low, high):
        rows.append(row), lb.append(low), ub.append(high)

    add(c, -np.inf, case["money"])
    for h in case["holders"]:
        if "money" in h:
            add(c * np.array([1.0 if x["h"]["id"] == h["id"] else 0.0 for x in cols]), -np.inf, h["money"])
    add(c * corp, lo, hi - 1 if np.isfinite(hi) else np.inf)   # a band runs up to Rs 1 below its top
    for oid in {x["o"]["id"] for x in cols if x["o"]["kind"] == "corporate"}:
        mask = np.array([1.0 if x["o"]["id"] == oid else 0.0 for x in cols])
        add(c * mask - per_bond * c * corp, -np.inf, 0)
    for key in {issuer_key(x["o"]) for x in cols if x["o"]["kind"] == "corporate"}:
        mask = np.array([1.0 if x["o"]["kind"] == "corporate" and issuer_key(x["o"]) == key else 0.0 for x in cols])
        add(c * mask - per_issuer * c * corp, -np.inf, 0)
    unv = np.array([1.0 if x["unv"] else 0.0 for x in cols])
    if unv.any():
        lim = case["limits"]["unverified"]
        add(c * unv, -np.inf, lim["total"] * case.get("capBase", case["money"]))
        for key in {issuer_key(x["o"]) for x in cols if x["unv"]}:
            add(c * np.array([1.0 if x["unv"] and issuer_key(x["o"]) == key else 0.0 for x in cols]), -np.inf, lim["perIssuer"] * case.get("capBase", case["money"]))
    for st in {x["o"].get("state") for x in cols if x["o"]["kind"] == "sdl"}:
        add(c * np.array([1.0 if x["o"]["kind"] == "sdl" and x["o"].get("state") == st else 0.0 for x in cols]), -np.inf, case["limits"]["sdlPerState"] * case.get("capBase", case["money"]))
    upper = np.array([min(x["o"].get("maxLots", np.inf), np.floor(case["money"] / x["cost"]),
                          np.floor(HUF_BID_MAX / x["o"]["lotFace"]) if x["h"]["kind"] == "huf" and x["o"]["kind"] in ("tbill", "gsec") else np.inf) for x in cols])
    res = milp(-np.array([x["value"] for x in cols]), constraints=LinearConstraint(np.array(rows), lb, ub),
               integrality=np.ones(n), bounds=Bounds(np.zeros(n), upper), options={"mip_rel_gap": 1e-9})
    if res.status != 0:
        return None
    lots = np.round(res.x)
    return float(lots @ np.array([x["value"] for x in cols])), lots


def pick(case: dict) -> dict:
    cols = columns(case)
    bands = sorted(case["limits"]["bands"], key=lambda b: b["from"])
    best = None
    for i, b in enumerate(bands):
        hi = bands[i + 1]["from"] if i + 1 < len(bands) else float("inf")
        if b["from"] > case["money"]:
            continue
        r = solve_band(cols, case, b["from"], hi, b["perBond"], b["perIssuer"])
        if r and (best is None or r[0] > best[0] + 1e-9):
            best = r
    value, lots = best if best else (0.0, np.zeros(len(cols)))
    return {
        "value": value,
        "spent": float(sum(n * x["cost"] for n, x in zip(lots, cols))),
        "lotValues": {f'{x["o"]["id"]}|{x["h"]["id"]}': x["value"] for x in cols},
    }


if __name__ == "__main__":
    import sys
    print(json.dumps(pick(json.load(open(sys.argv[1])))))
