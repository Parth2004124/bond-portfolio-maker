"""Run a plan from a JSON file:  python -m bondmaker.cli examples/case1_student.json"""
from __future__ import annotations

import argparse
import json
import os
from datetime import date

from .bonds import load_catalogue, parse_date
from .optimiser import CashNeed, PlanInputs, build_plan
from .report import write_report

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CATALOGUE = os.path.join(HERE, "data", "wint_catalogue_2026-12-22.csv")


def inputs_from_dict(d: dict) -> PlanInputs:
    needs = [CashNeed(parse_date(n["date"]), float(n["amount"]), n.get("label", "")) for n in d.get("needs", [])]
    return PlanInputs(
        capital=float(d["capital"]), start=parse_date(d.get("start", date.today().isoformat())),
        horizon=parse_date(d["horizon"]), needs=needs, regime=d.get("regime", "new"),
        age_band=d.get("age_band", "below_60"), other_income=float(d.get("other_income", 0)),
        other_income_by_year={int(k): float(v) for k, v in d.get("other_income_by_year", {}).items()},
        max_per_bond_pct=d.get("max_per_bond_pct", 0.25), max_per_bond=d.get("max_per_bond"),
        max_per_issuer_pct=d.get("max_per_issuer_pct", 0.30), min_bonds=int(d.get("min_bonds", 0)),
        min_rating=d.get("min_rating"), allow_unverified_rating=bool(d.get("allow_unverified_rating", True)),
        cash_rate=float(d.get("cash_rate", 0.03)), cash_buffer=float(d.get("cash_buffer", 0)),
        min_position=float(d.get("min_position", 0)),
        include_sources=tuple(d.get("include_sources", ["wint_curated", "wint_own"])),
    )


def main(argv=None):
    ap = argparse.ArgumentParser(description="Plan a bond ladder from the Wint Wealth catalogue.")
    ap.add_argument("plan", help="JSON file with capital, horizon, needs, tax and limits")
    ap.add_argument("--catalogue", default=DEFAULT_CATALOGUE)
    ap.add_argument("--out", help="Excel report path (default: next to the plan file)")
    a = ap.parse_args(argv)
    with open(a.plan, encoding="utf-8") as fh:
        cfg = json.load(fh)
    cat = load_catalogue(a.catalogue)
    res = build_plan(cat, inputs_from_dict(cfg))
    out = a.out or os.path.splitext(a.plan)[0] + "_plan.xlsx"
    write_report(res, out, catalogue=cat, title=cfg.get("title", "Bond ladder plan"))
    m = res.metrics
    print(f"{cfg.get('title', a.plan)}: {res.status}")
    for h in res.holdings:
        print(f"  {h['bond']:<40} Rs {h['amount']:>11,.0f}  YTM {h['ytm']:.2%}  matures {h['maturity']}")
    print(f"  invested Rs {m['invested']:,.0f} in {m['bonds_used']} bonds / {m['issuers_used']} issuers; "
          f"needs met Rs {m['cash_needs_met']:,.0f} of {m['cash_needs_total']:,.0f}; "
          f"cash at horizon Rs {m['final_cash']:,.0f}; after-tax XIRR "
          + (f"{m['plan_after_tax_xirr']:.2%}" if m['plan_after_tax_xirr'] is not None else "n/a"))
    for w in res.warnings:
        print("  note:", w)
    print("  report:", out)
    return res


if __name__ == "__main__":
    main()
