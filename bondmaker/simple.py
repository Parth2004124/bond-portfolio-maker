"""Two-input planning: how much capital you have, and when you need money back.

Everything else is set automatically:
- start: tomorrow; horizon: the last payback date (every bond must mature by then)
- a payback row with no amount means "everything that's left" on that date
- tax: new regime, no other income (change with other_income / regime if that isn't you)
- spread: at most 25% in one bond and 30% with one issuer; smallest position
  Rs 10,000 or a tenth of capital, whichever is lower
- idle cash earns 3% a year

Command line:
    python -m bondmaker.simple 500000 2027-08-01:120000 2028-12-31:all
    python -m bondmaker.simple 500000 --monthly 3000 --repay 2029-12-31
    python -m bondmaker.simple 500000 --quarterly max --repay 2029-12-31
    python -m bondmaker.simple 500000 --monthly 3000
"""
from __future__ import annotations

import os
import sys
from datetime import date, timedelta

from .bonds import add_months, load_catalogue, parse_date
from .optimiser import CashNeed, PlanInputs, build_plan

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CATALOGUE = os.path.join(HERE, "data", "wint_catalogue_2026-12-22.csv")


STEP = {"monthly": 1, "quarterly": 3}


def payout_dates(start: date, horizon: date, frequency: str = "monthly"):
    step = STEP[frequency]
    out, k = [], 1
    while True:
        d = add_months(start, step * k)
        if d > horizon:
            return out
        out.append(d); k += 1


def latest_maturity(catalogue_path=DEFAULT_CATALOGUE):
    return max(b.maturity for b in load_catalogue(catalogue_path)
               if b.enabled and b.source in ("wint_curated", "wint_own"))


def simple_inputs(capital: float, payback=None, start: date | None = None, regime: str = "new",
                  other_income: float = 0.0, payout=None, payout_frequency: str = "monthly",
                  repay_date=None, default_horizon: date | None = None) -> PlanInputs:
    """Build plan inputs from what you want back. Give any of:

    payback          list of (date, amount or None) one-off withdrawals; None on the last date = everything left
    payout           regular after-tax payout: an amount, or "max" for the largest level payout
                     that still returns your capital in full on the repayment date
    payout_frequency "monthly" or "quarterly"
    repay_date       date you want everything back (principal and anything left over)
    """
    payback = list(payback or [])
    if not payback and payout in (None, "", 0) and repay_date is None:
        raise ValueError("Give a full repayment date, a monthly or quarterly payout, or both.")
    rows = sorted(((parse_date(d), a) for d, a in payback), key=lambda r: r[0])
    for d, a in rows[:-1]:
        if a in (None, "", "all"):
            raise ValueError("Only the last date can be 'everything left'; give an amount for the earlier dates.")
    start = start or date.today() + timedelta(days=1)
    if repay_date is not None:
        horizon = parse_date(repay_date)
    elif rows:
        horizon = rows[-1][0]
    else:
        horizon = default_horizon or latest_maturity()
    if horizon <= start or (rows and rows[0][0] <= start):
        raise ValueError("Dates must be after the start date.")
    needs = [CashNeed(d, float(a), "Money back") for d, a in rows if a not in (None, "", "all") and d <= horizon]
    level_dates, min_final = [], 0.0
    if payout not in (None, "", 0):
        if payout_frequency not in STEP:
            raise ValueError("payout_frequency must be monthly or quarterly")
        dates = payout_dates(start, horizon, payout_frequency)
        if str(payout).lower() == "max":
            level_dates, min_final = dates, float(capital)
        else:
            needs += [CashNeed(d, float(payout), f"{payout_frequency} payout") for d in dates]
    return PlanInputs(
        capital=float(capital), start=start, horizon=horizon, needs=needs,
        regime=regime, other_income=other_income,
        max_per_bond_pct=0.25, max_per_issuer_pct=0.30,
        min_position=max(1_000.0, min(10_000.0, capital / 10)),
        cash_rate=0.03, include_sources=("wint_curated", "wint_own"),
        level_payment_dates=level_dates, min_final_cash=min_final,
    )


def simple_plan(capital, payback=None, catalogue_path=DEFAULT_CATALOGUE, **kw):
    kw.setdefault("default_horizon", latest_maturity(catalogue_path))
    p = simple_inputs(capital, payback, **kw)
    res = build_plan(load_catalogue(catalogue_path), p)
    m = res.metrics
    first_maturity = min((h["maturity"] for h in res.holdings), default=None)
    if not res.holdings:
        res.warnings.insert(0, "No bond matures before your repayment date, so the money stays in cash.")
    if res.holdings and m.get("invested", 0) < 0.9 * p.capital and m["shortfall_total"] < 1 and not p.level_payment_dates:
        res.warnings.insert(0, f"Only a few bonds mature by {p.horizon:%d %b %Y}, and the 25% limit per bond "
                               f"keeps Rs {p.capital - m['invested']:,.0f} in cash. A later repayment date opens up more bonds.")
    return res


def summary_lines(res):
    p, m = res.inputs, res.metrics
    nb, ni = m['bonds_used'], m['issuers_used']
    out = [f"Put Rs {m['invested']:,.0f} into {nb} bond{'s' if nb != 1 else ''} from {ni} issuer{'s' if ni != 1 else ''}:"]
    for h in res.holdings:
        out.append(f"  Rs {h['amount']:>10,.0f}  {h['bond']}  (YTM {h['ytm']:.2%}, matures {h['maturity']:%d %b %Y})")
    kept = p.capital - m["invested"]
    if kept > 1:
        out.append(f"Keep Rs {kept:,.0f} in cash.")
    regular = [n for n in p.needs if n.label.endswith("payout")]
    oneoff = [n for n in p.needs if not n.label.endswith("payout")]
    if regular:
        out.append(f"You get Rs {regular[0].amount:,.0f} after tax, {regular[0].label.split()[0]}, "
                   f"{len(regular)} times from {regular[0].when:%d %b %Y} to {regular[-1].when:%d %b %Y}.")
    if m.get("level_payment_count"):
        freq = "every month" if len(p.level_payment_dates) < 2 or (p.level_payment_dates[1] - p.level_payment_dates[0]).days < 60 else "every quarter"
        out.append(f"The most you can take {freq} and still get your Rs {p.capital:,.0f} back: "
                   f"Rs {m['level_payment']:,.0f} after tax, {m['level_payment_count']} times.")
    for n in oneoff:
        out.append(f"On {n.when:%d %b %Y} you take out Rs {n.amount:,.0f}.")
    out.append(f"On {p.horizon:%d %b %Y} you get back Rs {m['final_cash']:,.0f}, after tax.")
    if m["shortfall_total"] > 1:
        out.append(f"Short by Rs {m['shortfall_total']:,.0f}: the payback amounts are more than this capital can reach in time.")
    if m["plan_after_tax_xirr"] is not None:
        out.append(f"That works out to {m['plan_after_tax_xirr']:.2%} a year after tax.")
    return out


def _parse_arg(s):
    d, _, a = s.partition(":")
    return d, (None if a.strip().lower() in ("", "all", "rest") else float(a.replace(",", "")))


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(description="Bond ladder from capital plus what you want back.")
    ap.add_argument("capital")
    ap.add_argument("payback", nargs="*", help="DATE:AMOUNT one-off withdrawals; DATE:all on the last one")
    ap.add_argument("--monthly", help="after-tax amount each month, or max")
    ap.add_argument("--quarterly", help="after-tax amount each quarter, or max")
    ap.add_argument("--repay", help="date you want everything back")
    a = ap.parse_args(argv)
    payout, freq = (a.monthly, "monthly") if a.monthly else ((a.quarterly, "quarterly") if a.quarterly else (None, "monthly"))
    if payout and payout.lower() != "max":
        payout = float(payout.replace(",", ""))
    res = simple_plan(float(a.capital.replace(",", "")), [_parse_arg(x) for x in a.payback],
                      payout=payout, payout_frequency=freq, repay_date=a.repay)
    print("\n".join(summary_lines(res)))
    for w in res.warnings:
        print("note:", w)
    return res


if __name__ == "__main__":
    main()
