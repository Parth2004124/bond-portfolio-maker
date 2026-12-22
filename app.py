"""Bond ladder planner for Wint Wealth bonds.  Run:  streamlit run app.py

Plans only. It never signs in to Wint Wealth, places orders or moves money.
"""
import io
import os
from datetime import date, timedelta

import pandas as pd
import streamlit as st

from bondmaker.bonds import bond_from_row
from bondmaker.optimiser import CashNeed, PlanInputs, build_plan
from bondmaker.report import write_report

HERE = os.path.dirname(os.path.abspath(__file__))
CAT_PATH = os.path.join(HERE, "data", "wint_catalogue_2026-12-22.csv")

st.set_page_config(page_title="Bond ladder planner", layout="wide")
st.title("Bond ladder planner")
st.caption("Spreads capital across Wint Wealth bonds to maximise after-tax money, with payouts timed to your cash "
           "needs. Bond data as read from Wint Wealth's public pages on 22 Dec 2026. Planning only: check every "
           "bond on Wint Wealth before investing.")

with st.sidebar:
    st.header("Money and dates")
    capital = st.number_input("Capital (Rs)", 10_000, 100_000_000, 500_000, step=10_000)
    start = st.date_input("Start (purchase) date", date.today() + timedelta(days=1))
    horizon = st.date_input("Horizon: every bond must mature by", date(date.today().year + 2, 12, 31))
    cash_rate = st.number_input("Interest on idle cash, % a year", 0.0, 10.0, 3.0, step=0.25) / 100
    cash_buffer = st.number_input("Always keep at least (Rs) in cash", 0, 10_000_000, 0, step=5_000)
    st.header("Tax")
    regime = st.radio("Regime", ["new", "old"], horizontal=True)
    age_band = st.selectbox("Age band (old regime)", ["below_60", "60_to_80", "above_80"])
    other_income = st.number_input("Other taxable income per year (Rs)", 0, 100_000_000, 0, step=50_000,
                                   help="Salary and other income after deductions. Sets the slab your bond interest falls in.")
    st.header("Limits")
    max_bond = st.slider("Max in one bond, % of capital", 5, 100, 25) / 100
    max_issuer = st.slider("Max with one issuer, % of capital", 5, 100, 30) / 100
    min_bonds = st.number_input("At least this many bonds", 0, 20, 0)
    min_position = st.number_input("Smallest position worth holding (Rs)", 0, 1_000_000, 10_000, step=5_000)
    floor = st.selectbox("Rating floor", ["none", "AAA", "AA+", "AA", "AA-", "A+", "A", "A-", "BBB+", "BBB"], index=0)
    allow_unrated = st.checkbox("Allow bonds whose rating isn't verified", True,
                                help="Wint's listing cards show no rating publicly. Fill ratings in the table below to use a floor.")

st.subheader("1. Cash needs")
needs_df = st.data_editor(pd.DataFrame([
    {"date": date.today() + timedelta(days=220), "amount": 120_000, "what for": "Fees"},
    {"date": date.today() + timedelta(days=400), "amount": 150_000, "what for": "Purchase"},
]), num_rows="dynamic", column_config={"date": st.column_config.DateColumn(), "amount": st.column_config.NumberColumn(format="%d")},
    width="stretch", key="needs")

st.subheader("2. Bonds to choose from")
st.caption("Edit ratings, payout frequency or structure once you've checked them on the listing. Switch a bond off with 'enabled'.")
cat_df = pd.read_csv(CAT_PATH, dtype=str).fillna("")
cat_df["enabled"] = cat_df["enabled"].isin(["1", "true", "True"])
cat_edit = st.data_editor(
    cat_df[["enabled", "id", "issuer", "source", "ytm_pct", "coupon_pct", "price_per_100", "maturity", "min_investment",
            "lot_size", "payout_frequency", "structure", "rating", "listed", "listing_name", "listing_url", "isin",
            "data_read_on", "notes"]],
    column_config={
        "payout_frequency": st.column_config.SelectboxColumn(options=["monthly", "quarterly", "semiannual", "annual", "maturity"]),
        "structure": st.column_config.SelectboxColumn(options=["bullet", "amortising"]),
        "listed": st.column_config.SelectboxColumn(options=["yes", "no", "unknown"]),
        "listing_url": st.column_config.LinkColumn(),
    }, width="stretch", hide_index=True, key="cat")

if st.button("Build the ladder", type="primary"):
    rows = cat_edit.to_dict("records")
    bonds = []
    for r in rows:
        r["enabled"] = "1" if r["enabled"] else "0"
        try:
            bonds.append(bond_from_row(r))
        except Exception as e:
            st.warning(f"Skipped {r.get('id')}: {e}")
    needs = [CashNeed(pd.to_datetime(r["date"]).date(), float(r["amount"]), str(r.get("what for", "")))
             for r in needs_df.to_dict("records") if r.get("date") and r.get("amount")]
    p = PlanInputs(capital=capital, start=start, horizon=horizon, needs=needs, regime=regime, age_band=age_band,
                   other_income=other_income, max_per_bond_pct=max_bond, max_per_issuer_pct=max_issuer,
                   min_bonds=int(min_bonds), min_rating=None if floor == "none" else floor,
                   allow_unverified_rating=allow_unrated, cash_rate=cash_rate, cash_buffer=cash_buffer,
                   min_position=min_position,
                   include_sources=("wint_curated", "wint_own", "directory_reference"))
    with st.spinner("Solving"):
        res = build_plan(bonds, p)
    m = res.metrics
    c = st.columns(4)
    c[0].metric("Invested", f"Rs {m['invested']:,.0f}", f"{m['bonds_used']} bonds, {m['issuers_used']} issuers")
    c[1].metric("Needs met", f"Rs {m['cash_needs_met']:,.0f}", f"short Rs {m['shortfall_total']:,.0f}" if m['shortfall_total'] > 1 else "all met")
    c[2].metric("Cash at horizon, after tax", f"Rs {m['final_cash']:,.0f}")
    c[3].metric("Whole-plan return after tax", f"{m['plan_after_tax_xirr']:.2%}" if m["plan_after_tax_xirr"] is not None else "n/a",
                f"bonds' pre-tax YTM {m['weighted_ytm_pre_tax']:.2%}")
    for w in res.warnings:
        st.warning(w)
    st.subheader("Ladder")
    st.dataframe(pd.DataFrame(res.holdings)[["bond", "issuer", "amount", "share", "ytm", "frequency", "structure",
                                             "maturity", "rating", "assumptions"]] if res.holdings else pd.DataFrame(),
                 width="stretch", hide_index=True)
    ev = pd.DataFrame(res.events)
    if not ev.empty:
        ev["month"] = pd.to_datetime(ev["date"]).dt.to_period("M").dt.to_timestamp()
        mon = ev.groupby("month").agg(interest=("interest", "sum"), principal=("principal", "sum"),
                                      need=("need", "sum"), cash_after=("cash_after", "last"))
        st.subheader("Money arriving vs cash needs, by month")
        st.bar_chart(mon[["interest", "principal", "need"]])
        st.subheader("Cash in hand after needs and tax")
        st.line_chart(mon[["cash_after"]])
    st.subheader("Tax by year")
    st.dataframe(pd.DataFrame(res.tax_years), width="stretch", hide_index=True)
    buf = io.BytesIO()
    write_report(res, buf, catalogue=bonds)
    st.download_button("Download the Excel report", buf.getvalue(), file_name="bond_ladder_plan.xlsx")
