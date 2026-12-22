"""Indian personal income tax, as it applies to bond income for a resident individual.

Rates are those in force for tax year 2026-27 (1 Apr 2026 to 31 Mar 2027), the first
year under the Income-tax Act, 2025. Budget 2026 (1 Feb 2026) left the slabs unchanged.
The planner applies the same rules to later years, which is an assumption: future
budgets may change them.

Sources (read 22 Dec 2026):
- Slabs and the new-regime rebate: BW Legal World, 1 Feb 2026, "Budget 2026 keeps
  income tax slabs unchanged for FY 2026-27".
- Listed bonds: LTCG 12.5% without indexation after 12 months; STCG at slab.
  Unlisted bonds and debentures: slab rate whatever the holding period (Finance
  (No. 2) Act 2024, effective 23 Jul 2024; Zerodha Z-Connect and Business Standard,
  1 Feb 2026).
- TDS on interest on securities: Income-tax Act 2025, s.393(1) Table Sl. 5(i),
  on the whole amount once interest from a payer exceeds Rs 10,000 in the year, at
  the rate in force (10% for residents). Wint Wealth's taxation page also says 10%.

Not modelled: surcharge (applies above Rs 50 lakh of income), old-regime deductions
(enter taxable income net of them), and set-off of capital losses.
"""
from __future__ import annotations

CESS = 0.04
LTCG_LISTED_BOND = 0.125
TDS_RATE = 0.10
TDS_THRESHOLD = 10_000

NEW_SLABS = [(400_000, 0.0), (800_000, 0.05), (1_200_000, 0.10), (1_600_000, 0.15),
             (2_000_000, 0.20), (2_400_000, 0.25), (float("inf"), 0.30)]
NEW_REBATE_LIMIT = 1_200_000
NEW_REBATE_MAX = 60_000

OLD_SLABS = {
    "below_60": [(250_000, 0.0), (500_000, 0.05), (1_000_000, 0.20), (float("inf"), 0.30)],
    "60_to_80": [(300_000, 0.0), (500_000, 0.05), (1_000_000, 0.20), (float("inf"), 0.30)],
    "above_80": [(500_000, 0.0), (1_000_000, 0.20), (float("inf"), 0.30)],
}
OLD_REBATE_LIMIT = 500_000
OLD_REBATE_MAX = 12_500


def _slab_tax(income: float, slabs) -> float:
    tax, lower = 0.0, 0.0
    for upper, rate in slabs:
        if income > lower:
            tax += (min(income, upper) - lower) * rate
        lower = upper
    return tax


def income_tax(income: float, regime: str = "new", age_band: str = "below_60") -> float:
    """Tax plus 4% cess on normal (slab-rate) income for one tax year."""
    income = max(0.0, income)
    if regime == "new":
        tax = _slab_tax(income, NEW_SLABS)
        if income <= NEW_REBATE_LIMIT:
            tax = max(0.0, tax - NEW_REBATE_MAX)
        else:  # marginal relief: tax may not exceed income above the rebate limit
            tax = min(tax, income - NEW_REBATE_LIMIT)
    elif regime == "old":
        tax = _slab_tax(income, OLD_SLABS[age_band])
        if income <= OLD_REBATE_LIMIT:
            tax = max(0.0, tax - OLD_REBATE_MAX)
    else:
        raise ValueError("regime must be 'new' or 'old'")
    return tax * (1 + CESS)


def incremental_rate(other_income: float, extra: float, regime="new", age_band="below_60") -> float:
    """Average tax rate on `extra` slab income stacked on top of `other_income`."""
    if extra <= 0:
        # rate on the next rupee, used as a starting estimate
        extra_probe = 1_000.0
        return (income_tax(other_income + extra_probe, regime, age_band)
                - income_tax(other_income, regime, age_band)) / extra_probe
    return (income_tax(other_income + extra, regime, age_band)
            - income_tax(other_income, regime, age_band)) / extra


def tax_year_of(d) -> int:
    """Tax year labelled by its starting calendar year: 1 Apr 2026 to 31 Mar 2027 -> 2026."""
    return d.year if d.month >= 4 else d.year - 1


def tax_year_label(y: int) -> str:
    return f"{y}-{str(y + 1)[-2:]}"
