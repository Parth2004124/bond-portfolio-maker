"""Checks for the tax engine and the optimiser. Run: python -m pytest -q tests  (or python tests/test_planner.py)"""
import os, sys
from datetime import date
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from bondmaker import tax as T
from bondmaker.bonds import Bond, bond_from_row, load_catalogue, schedule, flat_yield_check
from bondmaker.optimiser import CashNeed, PlanInputs, build_plan

# Tests that need a bond list use the private offer file (data/my_offers.csv, not in git); they are skipped without it.
CAT = os.environ.get("BOND_OFFERS_FILE", os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "my_offers.csv"))
try:
    import pytest
    needs_offers = pytest.mark.skipif(not os.path.exists(CAT), reason="no private offer list")
except ImportError:
    needs_offers = lambda f: f
START = date(2026, 12, 23)


def test_tax_new_regime():
    assert T.income_tax(1_200_000, "new") == 0                 # full rebate up to Rs 12 lakh
    assert round(T.income_tax(1_600_000, "new")) == 124_800    # 20k + 40k + 60k, plus 4% cess
    assert round(T.income_tax(1_210_000, "new")) == 10_400     # marginal relief: capped at 10,000 + cess
    assert round(T.income_tax(3_000_000, "new")) == round((20_000 + 40_000 + 60_000 + 80_000 + 100_000 + 180_000) * 1.04)


def test_tax_old_regime():
    assert T.income_tax(500_000, "old") == 0                   # 87A rebate
    assert round(T.income_tax(1_000_000, "old")) == 117_000    # 12.5k + 100k, plus cess
    assert T.tax_year_of(date(2027, 3, 31)) == 2026 and T.tax_year_of(date(2027, 4, 1)) == 2027


def test_quarterly_bond_price_matches_browser_effective_annual_yield():
    bond = Bond(
        id="test-quarterly",
        issuer="Test",
        name="3-year quarterly 9% coupon",
        maturity=date(2029, 12, 23),
        ytm=0.10,
        coupon=0.09,
        price_per_100=None,
        min_investment=1000,
        lot_size=1000,
        frequency="quarterly",
    )

    dirty_price = schedule(bond, START).dirty_per_100
    browser_engine_price = 98.31469166654435
    assert abs(dirty_price - browser_engine_price) < 1e-6, (
        dirty_price,
        browser_engine_price,
    )


def test_missing_coupon_is_converted_from_effective_annual_ytm():
    bond = bond_from_row({
        "id": "missing-coupon",
        "issuer": "Test",
        "maturity": "2029-12-23",
        "ytm_pct": "10",
        "coupon_pct": "",
        "payout_frequency": "quarterly",
        "lot_size": "1000",
    })

    expected = 4 * ((1.10) ** (1 / 4) - 1)
    assert abs(bond.coupon - expected) < 1e-12

    maturity_bond = bond_from_row({
        "id": "maturity-coupon",
        "issuer": "Test",
        "maturity": "2029-12-23",
        "ytm_pct": "10",
        "coupon_pct": "",
        "payout_frequency": "maturity",
        "lot_size": "1000",
    })
    assert maturity_bond.coupon == 0.10


def test_coupon_equal_to_yield_prices_by_yield_not_as_a_forced_par():
    bond = Bond(
        id="coupon-equals-yield",
        issuer="Test",
        name="3-year quarterly 9% coupon",
        maturity=date(2029, 12, 23),
        ytm=0.09,
        coupon=0.09,
        price_per_100=None,
        min_investment=1000,
        lot_size=1000,
        frequency="quarterly",
    )

    schedule_for_bond = schedule(bond, START)
    browser_engine_price = 100.73545794449569
    assert abs(schedule_for_bond.dirty_per_100 - browser_engine_price) < 1e-6
    assert abs(flat_yield_check(schedule_for_bond, START) - bond.ytm) < 1e-9


@needs_offers
def test_schedules_reproduce_listed_yield():
    for b in load_catalogue(CAT):
        if b.ytm is None or not b.enabled:
            continue
        s = schedule(b, START)
        y = flat_yield_check(s, START)
        assert abs(y - b.ytm) < 0.002, (b.id, y, b.ytm)
        assert abs(sum(s.principal) * s.dirty_per_100 - 100) < 1e-6


def _check_plan(r, p):
    m = r.metrics
    assert r.status == "optimal"
    cap_bond = p.max_per_bond_pct * p.capital
    for h in r.holdings:
        assert h["amount"] <= cap_bond + 1
        assert h["amount"] >= 1000 - 1 and h["amount"] >= p.min_position - 1
        assert h["maturity"] <= p.horizon
    issuers = {}
    for h in r.holdings:
        issuers[h["issuer"]] = issuers.get(h["issuer"], 0) + h["amount"]
    assert all(v <= p.max_per_issuer_pct * p.capital + 1 for v in issuers.values())
    assert all(e["cash_after"] >= p.cash_buffer - 1e-6 for e in r.events)
    # cash identity: capital + inflows - tax withheld + refunds - needs + shortfall = final cash
    inflow = sum(e["interest"] + e["principal"] + e["cash_interest"] - e["withheld_for_tax"] + e["tds_refund"]
                 - e["need"] + e["shortfall"] for e in r.events)
    assert abs(p.capital - m["invested"] + inflow - m["final_cash"]) < 5, (p.capital - m["invested"] + inflow, m["final_cash"])


@needs_offers
def test_case_low_income_meets_needs():
    p = PlanInputs(capital=500_000, start=START, horizon=date(2028, 12, 31), min_position=10_000,
                   needs=[CashNeed(date(2027, 8, 1), 120_000), CashNeed(date(2028, 2, 1), 150_000),
                          CashNeed(date(2028, 12, 1), 200_000)])
    r = build_plan(load_catalogue(CAT), p)
    _check_plan(r, p)
    assert r.metrics["shortfall_total"] < 1
    assert r.metrics["total_tax_due"] < 1                      # income under Rs 12 lakh: rebate wipes the tax
    assert all(t["settle_at_filing"] <= 1 for t in r.tax_years)  # so any TDS comes back as a refund


@needs_offers
def test_case_high_slab_taxed():
    p = PlanInputs(capital=2_000_000, start=START, horizon=date(2029, 12, 31), other_income=2_500_000,
                   max_per_bond_pct=0.15, max_per_issuer_pct=0.20, min_bonds=6, min_position=25_000, cash_buffer=25_000,
                   needs=[CashNeed(date(2027, 6, 15), 300_000), CashNeed(date(2028, 1, 10), 500_000),
                          CashNeed(date(2029, 6, 1), 800_000)])
    r = build_plan(load_catalogue(CAT), p)
    _check_plan(r, p)
    assert r.metrics["bonds_used"] >= 6
    assert all(abs(t["rate_used"] - 0.312) < 0.001 for t in r.tax_years)  # 30% + 4% cess


@needs_offers
def test_shortfall_is_reported_not_hidden():
    p = PlanInputs(capital=500_000, start=START, horizon=date(2028, 6, 30), min_position=10_000,
                   needs=[CashNeed(date(2027, 2, 1), 450_000), CashNeed(date(2028, 6, 1), 150_000)])
    r = build_plan(load_catalogue(CAT), p)
    assert r.metrics["shortfall_total"] > 50_000
    assert any("could not all be met" in w for w in r.warnings)


@needs_offers
def test_rating_floor_excludes_unverified():
    p = PlanInputs(capital=1_000_000, start=START, horizon=date(2029, 12, 31), min_rating="A",
                   allow_unverified_rating=False)
    r = build_plan(load_catalogue(CAT), p)
    assert r.holdings == []  # every listing card is unrated in the public data


@needs_offers
def test_simple_two_inputs():
    from bondmaker.simple import simple_plan, simple_inputs
    r = simple_plan(500_000, [("2027-08-01", 120_000), ("2028-12-31", None)], catalogue_path=CAT, start=START)
    assert r.status == "optimal" and r.metrics["shortfall_total"] < 1
    assert r.inputs.horizon == date(2028, 12, 31) and len(r.inputs.needs) == 1
    assert all(h["maturity"] <= date(2028, 12, 31) for h in r.holdings)
    assert all(h["share"] <= 0.25 + 1e-9 for h in r.holdings)
    try:
        simple_inputs(500_000, [("2027-08-01", None), ("2028-12-31", 100_000)], start=START)
        assert False, "an 'everything left' row before the last date should be refused"
    except ValueError:
        pass


@needs_offers
def test_payout_modes():
    from bondmaker.simple import simple_plan
    # fixed monthly payout plus a repayment date
    r = simple_plan(500_000, catalogue_path=CAT, start=START, payout=3_000, payout_frequency="monthly",
                    repay_date="2029-12-31")
    pays = [e for e in r.events if e["need"] == 3_000]
    assert len(pays) == 36 and r.metrics["shortfall_total"] < 1
    # largest quarterly payout that still returns the capital
    r = simple_plan(500_000, catalogue_path=CAT, start=START, payout="max", payout_frequency="quarterly",
                    repay_date="2029-12-31")
    assert r.metrics["level_payment"] > 5_000 and r.metrics["final_cash"] >= 500_000 - 1
    # payout only: runs to the last maturity on the list
    r = simple_plan(500_000, catalogue_path=CAT, start=START, payout=3_000)
    assert r.inputs.horizon == date(2033, 12, 30) and r.metrics["shortfall_total"] < 1


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn(); print("ok", name)
