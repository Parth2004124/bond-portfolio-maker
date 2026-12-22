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
"""
from __future__ import annotations

import os
import sys
from datetime import date, timedelta

from .bonds import load_catalogue, parse_date
from .optimiser import CashNeed, PlanInputs, build_plan

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CATALOGUE = os.path.join(HERE, "data", "wint_catalogue_2026-12-22.csv")


def simple_inputs(capital: float, payback, start: date | None = None, regime: str = "new",
                  other_income: float = 0.0) -> PlanInputs:
    """payback: list of (date, amount or None). None means take everything left on that date."""
    if not payback:
        raise ValueError("Give at least one date when you need the money back.")
    rows = sorted(((parse_date(d), a) for d, a in payback), key=lambda r: r[0])
    for d, a in rows[:-1]:
        if a in (None, "", "all"):
            raise ValueError("Only the last date can be 'everything left'; give an amount for the earlier dates.")
    start = start or date.today() + timedelta(days=1)
    if rows[0][0] <= start:
        raise ValueError("Payback dates must be after the start date.")
    needs = [CashNeed(d, float(a), "Money back") for d, a in rows if a not in (None, "", "all")]
    return PlanInputs(
        capital=float(capital), start=start, horizon=rows[-1][0], needs=needs,
        regime=regime, other_income=other_income,
        max_per_bond_pct=0.25, max_per_issuer_pct=0.30,
        min_position=max(1_000.0, min(10_000.0, capital / 10)),
        cash_rate=0.03, include_sources=("wint_curated", "wint_own"),
    )


def simple_plan(capital, payback, catalogue_path=DEFAULT_CATALOGUE, **kw):
    p = simple_inputs(capital, payback, **kw)
    res = build_plan(load_catalogue(catalogue_path), p)
    first_maturity = min((h["maturity"] for h in res.holdings), default=None)
    if not res.holdings:
        res.warnings.insert(0, "No bond matures before your first payback date, so the money stays in cash.")
    elif first_maturity and p.needs and p.needs[0].when < first_maturity:
        res.warnings.insert(0, f"Your first payback on {p.needs[0].when:%d %b %Y} comes before any bond matures, "
                               "so it is paid from cash kept aside and bond interest.")
    if res.holdings and m_invested(res) < 0.9 * p.capital and res.metrics["shortfall_total"] < 1:
        res.warnings.insert(0, f"Only a few bonds mature by {p.horizon:%d %b %Y}, and the 25% limit per bond "
                               f"keeps Rs {p.capital - m_invested(res):,.0f} in cash. A later payback date opens up more bonds.")
    return res


def m_invested(res):
    return res.metrics.get("invested", 0.0)


def summary_lines(res):
    p, m = res.inputs, res.metrics
    nb, ni = m['bonds_used'], m['issuers_used']
    out = [f"Put Rs {m['invested']:,.0f} into {nb} bond{'s' if nb != 1 else ''} from {ni} issuer{'s' if ni != 1 else ''}:"]
    for h in res.holdings:
        out.append(f"  Rs {h['amount']:>10,.0f}  {h['bond']}  (YTM {h['ytm']:.2%}, matures {h['maturity']:%d %b %Y})")
    kept = p.capital - m["invested"]
    if kept > 1:
        out.append(f"Keep Rs {kept:,.0f} in cash.")
    for n in p.needs:
        out.append(f"On {n.when:%d %b %Y} you take out Rs {n.amount:,.0f}.")
    out.append(f"On {p.horizon:%d %b %Y} you have Rs {m['final_cash']:,.0f} left, after tax.")
    if m["shortfall_total"] > 1:
        out.append(f"Short by Rs {m['shortfall_total']:,.0f}: the payback amounts are more than this capital can reach in time.")
    if m["plan_after_tax_xirr"] is not None:
        out.append(f"That works out to {m['plan_after_tax_xirr']:.2%} a year after tax.")
    return out


def _parse_arg(s):
    d, _, a = s.partition(":")
    return d, (None if a.strip().lower() in ("", "all", "rest") else float(a.replace(",", "")))


def main(argv=None):
    argv = argv if argv is not None else sys.argv[1:]
    if len(argv) < 2:
        print(__doc__); return
    res = simple_plan(float(argv[0].replace(",", "")), [_parse_arg(a) for a in argv[1:]])
    print("\n".join(summary_lines(res)))
    for w in res.warnings:
        print("note:", w)
    return res


if __name__ == "__main__":
    main()
