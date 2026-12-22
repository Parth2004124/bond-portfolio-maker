"""Bond ladder optimiser: mixed-integer linear programme solved with HiGHS (scipy.optimize.milp).

Decision: how many lots of each eligible bond to buy on the start date.
Objective: maximise cash in hand on the horizon date, after tax, after every cash need
has been paid on its date.
Constraints: cash never goes below the buffer; cash needs are met on their dates
(any gap is reported as a shortfall rather than making the plan fail); limits per
bond and per issuer; minimum investment per bond; optional minimum number of bonds;
rating floor; bonds must mature by the horizon.

Tax is set aside when each payout arrives, at the incremental slab rate for that tax
year, so cash shown as spendable is already net of tax. Because that rate depends on
how much interest the plan earns, the model is re-solved until the rates settle.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp
from scipy.sparse import lil_matrix

from . import tax as T
from .bonds import Bond, parse_date, rating_rank, schedule

SHORTFALL_PENALTY = 1_000.0


@dataclass
class CashNeed:
    when: date
    amount: float
    label: str = ""


@dataclass
class PlanInputs:
    capital: float
    start: date
    horizon: date
    needs: list = field(default_factory=list)          # list[CashNeed]
    regime: str = "new"                                  # new | old
    age_band: str = "below_60"
    other_income: float = 0.0                            # other taxable slab income per tax year
    other_income_by_year: dict = field(default_factory=dict)  # {2026: 450000, ...}
    max_per_bond: float | None = None                    # rupees
    max_per_bond_pct: float | None = 0.25                # share of capital
    max_per_issuer_pct: float | None = 0.30
    min_bonds: int = 0
    min_rating: str | None = None                        # e.g. "A" ; None = no floor
    allow_unverified_rating: bool = True
    cash_rate: float = 0.03                              # interest on idle cash (savings / sweep), annual
    cash_buffer: float = 0.0
    min_position: float = 0.0                            # smallest amount worth holding in one bond
    refund_month_day: tuple = (12, 31)                   # TDS refund assumed received on this date after the tax year ends
    level_payment_dates: list = field(default_factory=list)  # dates of a payout whose size the solver maximises
    min_final_cash: float = 0.0                          # cash that must be left on the horizon date
    include_sources: tuple = ("wint_curated", "wint_own")

    def other_income_for(self, y: int) -> float:
        return self.other_income_by_year.get(y, self.other_income)


@dataclass
class PlanResult:
    status: str
    holdings: list
    events: list
    tax_years: list
    metrics: dict
    excluded: list
    warnings: list
    inputs: PlanInputs


def _eligible(bonds, p: PlanInputs):
    keep, excluded = [], []
    floor = rating_rank(p.min_rating) if p.min_rating else None
    for b in bonds:
        why = None
        if not b.enabled:
            why = "switched off in the catalogue"
        elif p.include_sources and b.source not in p.include_sources:
            why = f"source '{b.source}' not included"
        elif b.maturity <= p.start:
            why = "already matured"
        elif b.maturity > p.horizon:
            why = "matures after the horizon"
        elif floor is not None:
            r = b.rank
            if r is None and not p.allow_unverified_rating:
                why = "rating unverified"
            elif r is not None and r > floor:
                why = f"rating {b.rating} below {p.min_rating}"
        if why:
            excluded.append((b, why))
        else:
            keep.append(b)
    return keep, excluded


def xirr(flows):
    """flows: list of (date, amount). Annual rate, ACT/365."""
    if not flows:
        return None
    t0 = flows[0][0]

    def npv(r):
        return sum(a / (1 + r) ** ((d - t0).days / 365) for d, a in flows)
    lo, hi = -0.99, 5.0
    if npv(lo) * npv(hi) > 0:
        return None
    for _ in range(300):
        mid = (lo + hi) / 2
        if npv(lo) * npv(mid) <= 0:
            hi = mid
        else:
            lo = mid
    return (lo + hi) / 2


def build_plan(bonds: list[Bond], p: PlanInputs, max_iter: int = 6) -> PlanResult:
    warnings = []
    if p.horizon <= p.start:
        raise ValueError("horizon must be after the start date")
    needs = [n for n in p.needs if p.start <= n.when <= p.horizon]
    if len(needs) < len(p.needs):
        warnings.append("Cash needs outside the start-to-horizon window were ignored.")
    if p.other_income + max(p.other_income_by_year.values(), default=0) > 5_000_000:
        warnings.append("Income above Rs 50 lakh attracts surcharge, which this planner leaves out.")

    elig, excluded = _eligible(bonds, p)
    scheds = {b.id: schedule(b, p.start) for b in elig}
    if not elig:
        warnings.append("No bond passed the filters, so the plan keeps everything in cash. "
                        "Listing cards carry no public rating: add ratings in the catalogue or allow unverified ones.")

    # event grid
    level_dates = sorted(d for d in p.level_payment_dates if p.start < d <= p.horizon)
    dates = {p.start, p.horizon} | {n.when for n in needs} | set(level_dates)
    for s in scheds.values():
        dates |= {d for d in s.dates if d <= p.horizon}
    years0 = sorted({T.tax_year_of(d) for d in dates})
    def refund_date(y):
        m, dd = p.refund_month_day
        return date(y + 1, m, dd)
    dates |= {refund_date(y) for y in years0 if refund_date(y) <= p.horizon}
    grid = sorted(dates)
    idx = {d: k for k, d in enumerate(grid)}
    K, nb = len(grid), len(elig)
    need_at = np.zeros(K)
    for n in needs:
        need_at[idx[n.when]] += n.amount
    level_at = np.zeros(K)
    for d in level_dates:
        level_at[idx[d]] += 1.0
    has_level = bool(level_dates)
    years = sorted({T.tax_year_of(d) for d in grid})

    # per-bond, per-event flows (per Rs 1 invested)
    gross = np.zeros((nb, K)); prin = np.zeros((nb, K)); taxable = np.zeros((nb, K)); gain = np.zeros((nb, K))
    for i, b in enumerate(elig):
        s = scheds[b.id]
        for d, a, pr, ti, g in zip(s.dates, s.interest, s.principal, s.taxable_interest, s.capital_gain):
            k = idx[d]
            gross[i, k] += a; prin[i, k] += pr; taxable[i, k] += ti; gain[i, k] += g

    def cg_rate(b: Bond, d: date, slab_rate: float) -> float:
        held_long = (d - p.start).days > 365
        if b.listed == "yes" and held_long:
            return T.LTCG_LISTED_BOND * (1 + T.CESS)
        return slab_rate

    rates = {y: T.incremental_rate(p.other_income_for(y), 0, p.regime, p.age_band) for y in years}
    cap_bond = p.capital
    if p.max_per_bond_pct:
        cap_bond = min(cap_bond, p.max_per_bond_pct * p.capital)
    if p.max_per_bond:
        cap_bond = min(cap_bond, p.max_per_bond)

    # per-bond gross interest by tax year (per Rs 1) for TDS refunds
    gross_y = {(i, y): 0.0 for i in range(nb) for y in years}
    tax_y = {(i, y): 0.0 for i in range(nb) for y in years}
    for i in range(nb):
        for k, d in enumerate(grid):
            gross_y[(i, T.tax_year_of(d))] += gross[i, k]
            tax_y[(i, T.tax_year_of(d))] += taxable[i, k]
    tds_flag = {(b.issuer, y): True for b in elig for y in years}   # start conservative: TDS everywhere

    def deduct_rate(b, y):
        """Cash withheld at each payout, per Rs 1 of gross interest-equivalent, and whether a refund follows."""
        tau = rates[y]
        return tds_flag.get((b.issuer, y), False) and tau < T.TDS_RATE

    sol = None
    for it in range(max_iter):
        # variable layout: n_i (nb ints) | y_i (nb bins) | s_k (K) | u_k (K)
        nv = 2 * nb + 2 * K + 1                 # last variable: level payment w
        W = nv - 1
        c = np.zeros(nv)
        c[2 * nb + K - 1] = -1.0                # maximise final cash
        c[2 * nb + K:2 * nb + 2 * K] = SHORTFALL_PENALTY      # penalise shortfall
        if has_level:
            c[W] = -100.0 * len(level_dates)    # the level payout comes first, final cash second
        lots = np.array([b.lot_size for b in elig])
        A = lil_matrix((K + 2 * nb + 64, nv)); lb = []; ub = []; row = 0
        # cash balance rows
        for k, d in enumerate(grid):
            y = T.tax_year_of(d); tau = rates[y]
            A[row, 2 * nb + k] = 1.0
            A[row, 2 * nb + K + k] = -1.0
            if level_at[k]:
                A[row, W] = level_at[k]
            if k == 0:
                for i in range(nb):
                    A[row, i] = lots[i]
                rhs = p.capital - need_at[0]
            else:
                days = (d - grid[k - 1]).days
                growth = 1 + p.cash_rate * (1 - rates[T.tax_year_of(grid[k - 1])]) * days / 365
                A[row, 2 * nb + k - 1] = -growth
                for i, b in enumerate(elig):
                    withheld = T.TDS_RATE * gross[i, k] if deduct_rate(b, y) else taxable[i, k] * tau
                    net = prin[i, k] + gross[i, k] - withheld - gain[i, k] * cg_rate(b, d, tau)
                    # TDS refund for an earlier tax year arrives on its refund date
                    for yy in years:
                        if refund_date(yy) == d and deduct_rate(b, yy):
                            net += T.TDS_RATE * gross_y[(i, yy)] - rates[yy] * tax_y[(i, yy)]
                    if net:
                        A[row, i] = -lots[i] * net
                rhs = -need_at[k]
            lb.append(rhs); ub.append(rhs); row += 1
        # min ticket and per-bond cap: lot*n - min*y >= 0 ; lot*n - cap*y <= 0
        for i, b in enumerate(elig):
            A[row, i] = lots[i]; A[row, nb + i] = -max(b.min_investment, p.min_position); lb.append(0); ub.append(np.inf); row += 1
            A[row, i] = lots[i]; A[row, nb + i] = -cap_bond; lb.append(-np.inf); ub.append(0); row += 1
        # per-issuer cap
        if p.max_per_issuer_pct:
            for iss in sorted({b.issuer for b in elig}):
                if row >= A.shape[0]:
                    A.resize((row + 64, nv))
                for i, b in enumerate(elig):
                    if b.issuer == iss:
                        A[row, i] = lots[i]
                lb.append(-np.inf); ub.append(p.max_per_issuer_pct * p.capital); row += 1
        if p.min_bonds and nb:
            if row >= A.shape[0]:
                A.resize((row + 1, nv))
            for i in range(nb):
                A[row, nb + i] = 1
            lb.append(min(p.min_bonds, nb)); ub.append(np.inf); row += 1
        A = A[:row].tocsr()
        lo_b = np.zeros(nv); hi_b = np.full(nv, np.inf)
        hi_b[:nb] = np.floor(cap_bond / lots)
        hi_b[nb:2 * nb] = 1
        lo_b[2 * nb:2 * nb + K] = p.cash_buffer
        lo_b[2 * nb + K - 1] = max(p.cash_buffer, p.min_final_cash)
        if not has_level:
            hi_b[W] = 0
        integrality = np.zeros(nv); integrality[:2 * nb] = 1
        res = milp(c, constraints=LinearConstraint(A, lb, ub), bounds=Bounds(lo_b, hi_b),
                   integrality=integrality, options={"time_limit": 60, "mip_rel_gap": 1e-5})
        if res.x is None:
            return PlanResult(f"no solution ({res.message})", [], [], [], {}, excluded, warnings, p)
        sol = res.x
        n_lots = np.round(sol[:nb])
        amt = n_lots * lots
        s = sol[2 * nb:2 * nb + K]
        # recompute tax-year interest and update rates
        inc = {y: 0.0 for y in years}
        for k, d in enumerate(grid):
            y = T.tax_year_of(d)
            inc[y] += float(amt @ taxable[:, k])
            if k:
                inc[y] += s[k - 1] * p.cash_rate * (d - grid[k - 1]).days / 365
        new_rates = {y: T.incremental_rate(p.other_income_for(y), inc[y], p.regime, p.age_band) for y in years}
        moved = max(abs(new_rates[y] - rates[y]) for y in years)
        rates = new_rates
        iy = {}
        for i, b in enumerate(elig):
            for y in years:
                iy[(b.issuer, y)] = iy.get((b.issuer, y), 0.0) + amt[i] * gross_y[(i, y)]
        new_flags = {key: v > T.TDS_THRESHOLD for key, v in iy.items()}
        flags_changed = new_flags != tds_flag
        tds_flag = new_flags
        if moved < 0.001 and not flags_changed:
            break
    status = "optimal" if res.status == 0 else res.message

    # ---------- reporting ----------
    shortfall = sol[2 * nb + K:2 * nb + 2 * K]
    level_amount = float(sol[-1]) if has_level else 0.0
    holdings = []
    for i, b in enumerate(elig):
        if amt[i] > 0.5:
            sc = scheds[b.id]
            holdings.append({
                "id": b.id, "bond": b.name, "issuer": b.issuer, "isin": b.isin,
                "amount": float(amt[i]), "share": float(amt[i] / p.capital),
                "face_value": float(amt[i] * 100 / sc.dirty_per_100),
                "ytm": b.ytm if b.ytm is not None else b.coupon, "coupon": b.coupon,
                "frequency": b.frequency, "structure": b.structure, "maturity": b.maturity,
                "rating": b.rating, "listed": b.listed, "source": b.source, "url": b.url,
                "read_on": b.read_on, "assumptions": "; ".join(b.assumptions),
                "gross_interest_total": float(amt[i] * sum(sc.interest)),
            })
    holdings.sort(key=lambda h: h["maturity"])

    events = []
    tax_rows = {y: {"tax_year": T.tax_year_label(y), "other_income": p.other_income_for(y),
                    "bond_interest": 0.0, "cash_interest": 0.0, "capital_gains": 0.0,
                    "tax_due": 0.0, "tds_deducted": 0.0, "rate_used": float(rates[y])} for y in years}
    refund_after_horizon = 0.0
    for k, d in enumerate(grid):
        y = T.tax_year_of(d); tau = rates[y]
        g = float(amt @ gross[:, k]); pr = float(amt @ prin[:, k]); ti = float(amt @ taxable[:, k])
        withheld = tds = cg = cgt = refund = 0.0
        for i, b in enumerate(elig):
            if not amt[i]:
                continue
            if gross[i, k] and tds_flag.get((b.issuer, y)):
                tds += T.TDS_RATE * amt[i] * gross[i, k]
            withheld += amt[i] * (T.TDS_RATE * gross[i, k] if deduct_rate(b, y) else taxable[i, k] * tau)
            if gain[i, k]:
                cg += amt[i] * gain[i, k]
                cgt += amt[i] * gain[i, k] * cg_rate(b, d, tau)
            for yy in years:
                if refund_date(yy) == d and deduct_rate(b, yy):
                    refund += amt[i] * (T.TDS_RATE * gross_y[(i, yy)] - rates[yy] * tax_y[(i, yy)])
        ci = float(s[k - 1] * p.cash_rate * (d - grid[k - 1]).days / 365) if k else 0.0
        payers = [elig[i].name for i in range(nb) if amt[i] and (gross[i, k] or prin[i, k])]
        events.append({"date": d, "interest": g, "principal": pr, "cash_interest": ci,
                       "tds": tds, "withheld_for_tax": withheld + cgt + ci * tau, "tds_refund": refund,
                       "need": float(need_at[k] + level_amount * level_at[k]), "invested": float(amt.sum()) if k == 0 else 0.0,
                       "shortfall": float(shortfall[k]), "cash_after": float(s[k]), "from": ", ".join(payers)})
        r = tax_rows[y]
        r["bond_interest"] += ti; r["cash_interest"] += ci; r["capital_gains"] += cg
        r["tax_due"] += (ti + ci) * tau + cgt; r["tds_deducted"] += tds
    tax_list = []
    for y in years:
        r = tax_rows[y]
        r["settle_at_filing"] = r["tax_due"] - r["tds_deducted"]   # >0 pay with the return; <0 refund
        if refund_date(y) > p.horizon and r["settle_at_filing"] < 0:
            refund_after_horizon += -r["settle_at_filing"]
        tax_list.append(r)
    total_need_met = float(sum(n.amount for n in needs) - shortfall.sum())
    flows = [(p.start, -p.capital)] + [(n.when, n.amount) for n in needs] + [(d, level_amount) for d in level_dates]
    flows.append((p.horizon, float(s[-1])))
    flows.sort(key=lambda x: x[0])
    wavg_ytm = (sum(h["amount"] * h["ytm"] for h in holdings) / amt.sum()) if amt.sum() else 0.0
    metrics = {
        "capital": p.capital, "invested": float(amt.sum()), "bonds_used": len(holdings),
        "issuers_used": len({h["issuer"] for h in holdings}),
        "cash_needs_total": float(sum(n.amount for n in needs)), "cash_needs_met": total_need_met,
        "level_payment": level_amount, "level_payment_count": len(level_dates),
        "shortfall_total": float(shortfall.sum()), "final_cash": float(s[-1]),
        "weighted_ytm_pre_tax": float(wavg_ytm),
        "plan_after_tax_xirr": xirr(flows) if shortfall.sum() < 1 else None,
        "total_tax_due": float(sum(r["tax_due"] for r in tax_list)),
        "refund_due_after_horizon": float(refund_after_horizon),
        "total_tds": float(sum(r["tds_deducted"] for r in tax_list)),
        "solver_status": status, "tax_iterations": it + 1,
    }
    if shortfall.sum() > 1:
        warnings.append(f"Cash needs could not all be met: shortfall of Rs {shortfall.sum():,.0f}. "
                        "Raise capital, move a need later, or relax the limits.")
    if any(h["rating"].upper().startswith("UNVERIFIED") for h in holdings):
        warnings.append("Some chosen bonds have no verified rating. Check each one's rating on the Wint "
                        "Wealth listing before relying on this plan.")
    if any("par proxy" in h["assumptions"] for h in holdings):
        warnings.append("For listing-card bonds, payouts are modelled as monthly interest at the listed YTM "
                        "with principal at maturity. Check the real payout schedule on each listing.")
    return PlanResult(status, holdings, events, tax_list, metrics, excluded, warnings, p)
