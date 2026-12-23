"""Bond ladder planner for Wint Wealth bonds.  Run:  streamlit run app.py

Inputs: how much you have, and what you want back (a monthly or quarterly
after-tax payout, a full repayment date, or both). Everything else is set
automatically and can be changed under "More settings".
Plans only. It never signs in to Wint Wealth, places orders or moves money.
"""
import io
import os
from datetime import date, timedelta

import pandas as pd
import streamlit as st

from bondmaker.bonds import bond_from_row
from bondmaker.optimiser import CashNeed, build_plan
from bondmaker.report import write_report
from bondmaker.simple import latest_maturity, simple_inputs, summary_lines

HERE = os.path.dirname(os.path.abspath(__file__))
# Wint Wealth's terms bar automated collection and republishing, so the repo carries no Wint offer list.
# Put your own list at data/my_offers.csv (ignored by git) or point BOND_OFFERS_FILE at it.
CAT_PATH = os.environ.get("BOND_OFFERS_FILE", os.path.join(HERE, "data", "my_offers.csv"))

st.set_page_config(page_title="Bond ladder planner", layout="centered")
st.title("Bond ladder planner")
if not os.path.exists(CAT_PATH):
    st.error("No bond offer list found. Live offers are entered privately: save your list as data/my_offers.csv "
             "or set BOND_OFFERS_FILE.")
    st.stop()
st.caption("Bond data from your own offer list. Planning only: check every bond on "
           "Wint Wealth before investing.")

capital = st.number_input("How much do you have to invest? (Rs)", 10_000, 100_000_000, 500_000, step=10_000)

st.markdown("**What do you want back?** Give a regular payout, a full repayment date, or both.")
freq_label = st.radio("Regular payout after tax", ["None", "Monthly", "Quarterly"], horizontal=True, index=1)
payout = None
if freq_label != "None":
    payout_amt = st.number_input(f"{freq_label} amount you want, after tax (Rs). Leave at 0 for the most possible",
                                 0, 10_000_000, 0, step=500)
    payout = payout_amt if payout_amt > 0 else "max"
want_repay = st.checkbox("I want everything back by a date", True)
repay_date = st.date_input("Full repayment date", date(date.today().year + 3, 12, 31)) if want_repay else None
if freq_label != "None" and not want_repay:
    st.caption("No repayment date: payouts run until the last bond on the list matures, and you get the rest back then.")
if freq_label != "None" and payout == "max" and not want_repay:
    st.caption("'Most possible' keeps your full capital for the end.")

with st.expander("One-off withdrawals (optional)"):
    payback_df = st.data_editor(pd.DataFrame([{"date": None, "amount": None}]).astype({"date": "datetime64[ns]", "amount": "float"}),
                                num_rows="dynamic", hide_index=True, width="stretch", key="payback",
                                column_config={"date": st.column_config.DateColumn("Date"),
                                               "amount": st.column_config.NumberColumn("Amount (Rs)", format="%d")})

with st.expander("More settings (already set for you)"):
    start = st.date_input("Buy on", date.today() + timedelta(days=1))
    regime = st.radio("Tax regime", ["new", "old"], horizontal=True)
    age_band = st.selectbox("Age band (old regime)", ["below_60", "60_to_80", "above_80"])
    other_income = st.number_input("Other taxable income per year (Rs)", 0, 100_000_000, 0, step=50_000,
                                   help="Salary and other income after deductions; sets the slab your bond interest falls in.")
    max_bond = st.slider("Max in one bond, % of capital", 5, 100, 25) / 100
    max_issuer = st.slider("Max with one issuer, % of capital", 5, 100, 30) / 100
    min_position = st.number_input("Smallest position worth holding (Rs)", 1_000, 1_000_000,
                                   int(max(1_000, min(10_000, capital / 10))), step=1_000)
    cash_rate = st.number_input("Interest on idle cash, % a year", 0.0, 10.0, 3.0, step=0.25) / 100
    floor = st.selectbox("Rating floor", ["none", "AAA", "AA+", "AA", "AA-", "A+", "A", "A-", "BBB+", "BBB"])
    allow_unrated = st.checkbox("Allow bonds whose rating isn't verified", True)
    st.caption("Bond list: edit ratings, payout frequency or structure once checked on the listing.")
    cat_df = pd.read_csv(CAT_PATH, dtype=str).fillna("")
    cat_df["enabled"] = cat_df["enabled"].isin(["1", "true", "True"])
    cat_edit = st.data_editor(
        cat_df[["enabled", "id", "issuer", "source", "ytm_pct", "coupon_pct", "price_per_100", "maturity",
                "min_investment", "lot_size", "payout_frequency", "structure", "rating", "listed", "listing_name",
                "listing_url", "isin", "data_read_on", "notes"]],
        column_config={
            "payout_frequency": st.column_config.SelectboxColumn(options=["monthly", "quarterly", "semiannual", "annual", "maturity"]),
            "structure": st.column_config.SelectboxColumn(options=["bullet", "amortising"]),
            "listed": st.column_config.SelectboxColumn(options=["yes", "no", "unknown"]),
            "listing_url": st.column_config.LinkColumn(),
        }, width="stretch", hide_index=True, key="cat")

if st.button("Make my plan", type="primary"):
    rows = [r for r in payback_df.to_dict("records")
            if r.get("date") is not None and not pd.isna(r.get("date")) and r.get("amount") and not pd.isna(r.get("amount"))]
    payback = [(pd.to_datetime(r["date"]).date(), float(r["amount"])) for r in rows]
    try:
        p = simple_inputs(capital, payback, start=start, regime=regime, other_income=other_income,
                          payout=payout, payout_frequency=freq_label.lower() if freq_label != "None" else "monthly",
                          repay_date=repay_date, default_horizon=latest_maturity(CAT_PATH))
    except ValueError as e:
        st.error(str(e)); st.stop()
    p.age_band, p.max_per_bond_pct, p.max_per_issuer_pct = age_band, max_bond, max_issuer
    p.min_position, p.cash_rate = float(min_position), cash_rate
    p.min_rating, p.allow_unverified_rating = (None if floor == "none" else floor), allow_unrated
    p.include_sources = ("wint_curated", "wint_own", "directory_reference")
    bonds = []
    for r in cat_edit.to_dict("records"):
        r["enabled"] = "1" if r["enabled"] else "0"
        try:
            bonds.append(bond_from_row(r))
        except Exception as e:
            st.warning(f"Skipped {r.get('id')}: {e}")
    with st.spinner("Working out the best mix"):
        res = build_plan(bonds, p)
    m = res.metrics
    c = st.columns(3)
    c[0].metric("Invested", f"Rs {m['invested']:,.0f}", f"{m['bonds_used']} bonds")
    if m.get("level_payment_count"):
        c[1].metric("Most you can take each time", f"Rs {m['level_payment']:,.0f}", "after tax")
    else:
        c[1].metric(f"Back on {p.horizon:%d %b %Y}", f"Rs {m['final_cash']:,.0f}", "after tax")
    c[2].metric("Return after tax", f"{m['plan_after_tax_xirr']:.2%}" if m["plan_after_tax_xirr"] is not None else "n/a")
    st.text("\n".join(summary_lines(res)))
    for w in res.warnings:
        st.warning(w)
    ev = pd.DataFrame(res.events)
    if not ev.empty:
        ev["month"] = pd.to_datetime(ev["date"]).dt.to_period("M").dt.to_timestamp()
        mon = ev.groupby("month").agg(interest=("interest", "sum"), principal=("principal", "sum"),
                                      taken_out=("need", "sum"), cash_after=("cash_after", "last"))
        st.subheader("Money coming back each month")
        st.bar_chart(mon[["interest", "principal"]])
        st.subheader("Cash in hand")
        st.line_chart(mon[["cash_after"]])
    st.subheader("Tax by year")
    st.dataframe(pd.DataFrame(res.tax_years)[["tax_year", "bond_interest", "tax_due", "tds_deducted", "settle_at_filing"]],
                 width="stretch", hide_index=True)
    buf = io.BytesIO()
    write_report(res, buf, catalogue=bonds)
    st.download_button("Download the full plan (Excel)", buf.getvalue(), file_name="bond_ladder_plan.xlsx")
