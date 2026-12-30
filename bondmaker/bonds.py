"""Bond catalogue loading and per-rupee cash-flow schedules."""
from __future__ import annotations

import calendar
import csv
import math
from dataclasses import dataclass, field
from datetime import date, datetime

FREQ = {"monthly": 12, "quarterly": 4, "semiannual": 2, "semi-annual": 2,
        "half-yearly": 2, "annual": 1, "yearly": 1, "maturity": 0}

RATING_ORDER = ["AAA", "AA+", "AA", "AA-", "A+", "A", "A-", "BBB+", "BBB", "BBB-",
                "BB+", "BB", "BB-", "B+", "B", "B-", "C", "D"]


def parse_date(s) -> date:
    if isinstance(s, date):
        return s
    return datetime.strptime(str(s).strip()[:10], "%Y-%m-%d").date()


def add_months(d: date, months: int) -> date:
    m = d.month - 1 + months
    y = d.year + m // 12
    m = m % 12 + 1
    return date(y, m, min(d.day, calendar.monthrange(y, m)[1]))


def rating_rank(rating: str) -> int | None:
    """Rank on the domestic scale (0 = AAA). None if the rating is missing or unverified."""
    if not rating:
        return None
    token = rating.strip().upper().split()[-1]
    token = token.replace("(CE)", "").replace("(SO)", "")
    return RATING_ORDER.index(token) if token in RATING_ORDER else None


def _f(x):
    x = "" if x is None else str(x).strip()
    return float(x) if x not in ("", "nan", "None") else None


@dataclass
class Bond:
    id: str
    issuer: str
    name: str
    maturity: date
    ytm: float | None            # decimal
    coupon: float | None         # decimal
    price_per_100: float | None  # clean price, if known
    min_investment: float
    lot_size: float
    frequency: str = "monthly"
    structure: str = "bullet"    # bullet | amortising
    rating: str = "UNVERIFIED"
    listed: str = "unknown"      # yes | no | unknown
    source: str = ""
    url: str = ""
    isin: str = ""
    read_on: str = ""
    notes: str = ""
    enabled: bool = True
    assumptions: list = field(default_factory=list)

    @property
    def periods_per_year(self) -> int:
        return FREQ.get(self.frequency.lower(), 12)

    @property
    def rank(self):
        return rating_rank(self.rating)


def load_catalogue(path: str) -> list[Bond]:
    """CSV (one row per bond) or the JSON written by bondmaker.fetch_wint."""
    if path.endswith(".json"):
        import json
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        rows = data["bonds"] if isinstance(data, dict) else data
        return [bond_from_row({k: ("" if v is None else v) for k, v in r.items()}) for r in rows]
    out = []
    with open(path, newline="", encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            out.append(bond_from_row(r))
    return out


def bond_from_row(r: dict) -> Bond:
    ytm, cpn = _f(r.get("ytm_pct")), _f(r.get("coupon_pct"))
    b = Bond(
        id=str(r["id"]), issuer=str(r["issuer"]).strip(), name=str(r.get("listing_name") or r["id"]),
        maturity=parse_date(r["maturity"]),
        ytm=ytm / 100 if ytm is not None else None,
        coupon=cpn / 100 if cpn is not None else None,
        price_per_100=_f(r.get("price_per_100")),
        min_investment=_f(r.get("min_investment")) or 1000.0,
        lot_size=_f(r.get("lot_size")) or _f(r.get("min_investment")) or 1000.0,
        frequency=str(r.get("payout_frequency") or "monthly").strip().lower(),
        structure=str(r.get("structure") or "bullet").strip().lower(),
        rating=str(r.get("rating") or "UNVERIFIED").strip(),
        listed=str(r.get("listed") or "unknown").strip().lower(),
        source=str(r.get("source") or ""), url=str(r.get("listing_url") or ""),
        isin=str(r.get("isin") or ""), read_on=str(r.get("data_read_on") or ""),
        notes=str(r.get("notes") or ""),
        enabled=str(r.get("enabled", "1")).strip().lower() in ("1", "true", "yes", "y"),
    )
    if b.coupon is None and b.ytm is not None:
        m = b.periods_per_year
        b.coupon = b.ytm if m == 0 else m * ((1 + b.ytm) ** (1 / m) - 1)
        b.assumptions.append("coupon derived from the listed effective-annual YTM")
    if b.ytm is None and b.coupon is not None and b.price_per_100 is None:
        b.assumptions.append("YTM not shown; bought at par, so yield equals coupon")
    if b.coupon is None:
        raise ValueError(f"{b.id}: needs a YTM or a coupon")
    return b


@dataclass
class Schedule:
    """Cash flows for Rs 1 paid (dirty price) on the settlement date."""
    dates: list
    interest: list       # gross coupon received, per Rs 1 invested
    principal: list      # principal received, per Rs 1 invested
    taxable_interest: list  # interest net of accrued interest paid at purchase
    capital_gain: list   # redemption gain (if bought below par), per Rs 1
    dirty_per_100: float
    clean_per_100: float
    accrued_per_100: float


def _coupon_dates(b: Bond, settle: date):
    m = b.periods_per_year
    if m == 0:
        return settle, [b.maturity]
    step = 12 // m
    dates, d = [], b.maturity
    while d > settle:
        dates.append(d)
        d = add_months(b.maturity, -step * len(dates))
    return d, sorted(dates)


def _raw_flows(b: Bond, settle: date):
    """Flows per 100 face from settlement, plus accrued interest at settlement."""
    prev, dates = _coupon_dates(b, settle)
    m = b.periods_per_year
    n = len(dates)
    out, outstanding = [], 100.0
    for k, d in enumerate(dates):
        if m == 0:
            yrs = (b.maturity - settle).days / 365
            intr = 100 * ((1 + b.coupon) ** yrs - 1)
            prin = 100.0
        else:
            intr = outstanding * b.coupon / m
            if b.structure.startswith("amort"):
                prin = 100.0 / n          # equal principal instalments
            else:
                prin = outstanding if k == n - 1 else 0.0
        outstanding -= prin
        out.append((d, intr, prin))
    if m == 0:
        accrued = 0.0
    else:
        span = (dates[0] - prev).days or 1
        accrued = 100 * b.coupon / m * (settle - prev).days / span
    return out, accrued


def _pv(flows, settle, y):
    return sum((i + p) / (1 + y) ** ((d - settle).days / 365) for d, i, p in flows)


def schedule(b: Bond, settle: date) -> Schedule:
    flows, accrued = _raw_flows(b, settle)
    if b.price_per_100 is not None:
        clean = b.price_per_100
        dirty = clean + accrued
    elif b.ytm is not None:
        dirty = _pv(flows, settle, b.ytm)
        clean = dirty - accrued
        if "price derived from YTM" not in b.assumptions:
            b.assumptions.append("price derived from YTM")
    else:
        clean = 100.0
        dirty = 100.0 + accrued
    k = 1.0 / dirty
    dates = [d for d, _, _ in flows]
    intr = [i * k for _, i, _ in flows]
    prin = [p * k for _, _, p in flows]
    taxable = list(intr)
    if taxable:
        taxable[0] = max(0.0, taxable[0] - accrued * k)
    gain = [p * k * max(0.0, 1 - clean / 100) for _, _, p in flows]
    return Schedule(dates, intr, prin, taxable, gain, dirty, clean, accrued)


def flat_yield_check(s: Schedule, settle: date) -> float:
    """Effective-annual XIRR of the per-Rs-1 schedule, ACT/365."""
    lo, hi = -0.5, 1.0
    for _ in range(200):
        mid = (lo + hi) / 2
        pv = sum((i + p) / (1 + mid) ** ((d - settle).days / 365)
                 for d, i, p in zip(s.dates, s.interest, s.principal)) - 1.0
        if pv > 0:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2
