"""Nifty 50 index-fund NAVs (blueprint, Data feeds): AMFI's own daily NAV file is the main source; the
history for the 5-year return comes from mfapi.in, an unofficial mirror, so one NAV per run is checked
against AMFI's file, and the return is cross-checked against a second fund house's Nifty 50 fund within
0.5 point. The return is computed from NAVs, never copied from a factsheet."""
from __future__ import annotations

import json
from datetime import date, timedelta

from .core import FeedError, Record

AMFI_URL = "https://www.amfiindia.com/spages/NAVAll.txt"
MFAPI_URL = "https://api.mfapi.in/mf/{code}"


def parse_navall(text: str, codes: list[str]) -> dict[str, tuple[float, str]]:
    """Each scheme code's NAV and date from AMFI's NAVAll.txt (semicolon-separated, headed by its column names)."""
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    head = next((ln.split(";") for ln in lines if ln.lower().startswith("scheme code")), None)
    if not head:
        raise FeedError("AMFI file: no header line starting 'Scheme Code'")
    names = [h.strip().lower() for h in head]
    try:
        ci, ni, di = names.index("scheme code"), names.index("net asset value"), names.index("date")
    except ValueError as e:
        raise FeedError(f"AMFI file: missing column ({e})") from e
    out = {}
    for ln in lines:
        p = ln.split(";")
        if len(p) == len(head) and p[ci].strip() in codes:
            try:
                nav = float(p[ni])
            except ValueError as e:
                raise FeedError(f"AMFI file: NAV {p[ni]!r} for {p[ci]}") from e
            out[p[ci].strip()] = (nav, iso(p[di].strip()))
    missing = [c for c in codes if c not in out]
    if missing:
        raise FeedError(f"AMFI file: no NAV for scheme {', '.join(missing)}")
    return out


MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]


def iso(s: str) -> str:
    """'22-Dec-2026' (AMFI) or '22-12-2026' (mfapi) as an ISO date."""
    a = s.split("-")
    if len(a) != 3:
        raise FeedError(f"not a date: {s!r}")
    m = a[1].lower()[:3]
    mm = MONTHS.index(m) + 1 if m in MONTHS else int(a[1])
    return date(int(a[2]), mm, int(a[0])).isoformat()


def parse_history(body: str) -> list[tuple[str, float]]:
    """mfapi.in's JSON history as (date, NAV), oldest first."""
    try:
        data = json.loads(body)["data"]
        out = sorted((iso(r["date"]), float(r["nav"])) for r in data)
    except (KeyError, ValueError, TypeError) as e:
        raise FeedError(f"mfapi history: {e}") from e
    if len(out) < 2:
        raise FeedError("mfapi history: fewer than two NAVs")
    return out


def nav_on(history: list[tuple[str, float]], day: str) -> tuple[str, float]:
    """The NAV on a day, or the last one before it (a holiday), within 7 days."""
    before = [h for h in history if h[0] <= day]
    if not before or (date.fromisoformat(day) - date.fromisoformat(before[-1][0])).days > 7:
        raise FeedError(f"no NAV within 7 days before {day}")
    return before[-1]


def cagr(history: list[tuple[str, float]], end: str, years: int) -> float:
    """The yearly return from NAVs over `years` years to `end`, by actual days."""
    e = date.fromisoformat(end)
    try:
        s = e.replace(year=e.year - years)
    except ValueError:
        s = e.replace(year=e.year - years, day=28)
    d0, v0 = nav_on(history, s.isoformat())
    d1, v1 = nav_on(history, end)
    days = (date.fromisoformat(d1) - date.fromisoformat(d0)).days
    return (v1 / v0) ** (365 / days) - 1


def equity_return(main: list[tuple[str, float]], second: list[tuple[str, float]], navall: dict[str, tuple[float, str]], main_code: str,
                  end: str, fetched_at: str, years: int = 5, tolerance: float = 0.005) -> Record:
    """The main fund's 5-year return to `end`, accepted only if a second fund house's Nifty 50 fund agrees
    within half a point and the mirror's latest NAV matches AMFI's own file."""
    r1, r2 = cagr(main, end, years), cagr(second, end, years)
    if abs(r1 - r2) > tolerance:
        raise FeedError(f"the two Nifty 50 funds' {years}-year returns differ by {abs(r1 - r2) * 100:.2f} points")
    amfi_nav, amfi_day = navall[main_code]
    hist = dict(main)
    mirror = hist.get(amfi_day)
    check = "mirror NAV matches AMFI's file"
    if mirror is None:
        # the mirror may run a business day behind AMFI (fault-finder F10-04): its latest NAV must then be
        # from the business day before AMFI's date, allowing one market holiday, and within a day's move
        latest = max(d for d in hist if d < amfi_day) if any(d < amfi_day for d in hist) else None
        if latest is None or latest < previous_weekday(amfi_day, 2):
            raise FeedError(f"the mirror has no NAV on {amfi_day} and its latest ({latest}) is more than a business day behind AMFI's")
        if abs(hist[latest] - amfi_nav) > MIRROR_DAY_MOVE * amfi_nav:
            raise FeedError(f"the mirror's NAV on {latest} ({hist[latest]}) is more than {MIRROR_DAY_MOVE:.0%} from AMFI's on {amfi_day} ({amfi_nav})")
        check = f"mirror a business day behind AMFI ({latest}), its NAV within {MIRROR_DAY_MOVE:.0%} of AMFI's"
    elif abs(mirror - amfi_nav) > 1e-4 * amfi_nav:
        raise FeedError(f"the mirror's NAV on {amfi_day} ({mirror}) doesn't match AMFI's ({amfi_nav})")
    return Record(id="equity.return", value=r1, unit="a year, effective, after fund costs", source_url=MFAPI_URL.format(code=main_code), tier="secondary",
                  as_of=end, fetched_at=fetched_at, method="computed", label=f"Nifty 50 index fund, {years}-year return from NAVs",
                  checks=[f"second fund within {tolerance * 100} point ({r2 * 100:.2f}%)", check])


# how far a Nifty 50 fund's NAV may move in a day for the lagging mirror's check
MIRROR_DAY_MOVE = 0.05


def previous_weekday(day: str, n: int = 1) -> str:
    """The date n weekdays before `day` (ISO)."""
    d = date.fromisoformat(day)
    while n:
        d -= timedelta(days=1)
        if d.weekday() < 5:
            n -= 1
    return d.isoformat()


def month_end_before(today: date) -> str:
    """The last day of the month before `today`: the return's end date."""
    return (today.replace(day=1) - timedelta(days=1)).isoformat()
