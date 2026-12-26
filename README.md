# Bond ladder planner for Wint Wealth bonds

A planning tool that decides how much to put into each of several Wint Wealth bonds so that
the money you need arrives on the dates you need it, and so that, subject to that, the cash
left on your chosen horizon date is as large as possible after tax.

It only plans. It does not sign in to Wint Wealth, place orders or move money.

## Retirement income (the main tab)

Built for one question: how much does a portfolio need to pay my parents a set income every month, after tax, for 20 or 30 years, and what does the money I have pay? It works in both directions and from ₹10,000 up.

- Picks today's Wint bonds with the same optimiser, preferring bonds that lock in yields for longer.
- Projects year by year; once today's bonds mature, money is assumed reinvested at a yield you set, with a table from 6% to 10%.
- Tax per person (senior and super senior bands, pension standard deduction, both regimes, the cheaper one each year), only the tax the plan adds.
- Options: keep the capital or use it up, raise the income each year, two holders, SCSS first (₹30 lakh each at 8.2%).
- Shows the recommended plan in plain words, alternatives, risks, sources and a year-by-year table (CSV).

Tested on 23 Dec 2026 data, two parents aged 60 to 79 with no other income, AA- and up, 25 years, capital kept: ₹50,000 a month needs about ₹65.6 lakh (₹79.9 lakh if yields after 2031 are 2 points lower); ₹10 lakh pays about ₹7,679 a month; ₹50,000 pays about ₹369 a month.

## Family planner: a private app on your own computer

The family planner runs on your computer only and reads every bond, G-sec, state loan and T-bill itself; you
enter family facts (dates of birth, income, the goal) and nothing else.

```bash
python3 -m bondmaker.app        # then open http://127.0.0.1:8765
```

It needs Python 3.10 or later and nothing else to install. It listens on 127.0.0.1, so no other device can
reach it, and keeps its cache and settings in `~/.family-planner`, never in this repository.

Where the data comes from, read fresh by the app:

| Data | Source | How often |
|---|---|---|
| Every bond's coupon, dates, interest frequency, rating and default flag | NSDL's list of debt instruments | when NSDL posts a new list |
| Which bonds trade on NSE and BSE | Upstox's public instrument files | daily |
| G-sec, state loan and T-bill prices | CCIL's NDS-OM market watch (the market RBI Retail Direct uses) | every 15 minutes |
| Corporate bond prices | Upstox's quote API, after a one-time Upstox sign-in | each time the data is read |

**Upstox, once:** in Upstox's Developer Apps page, open the Analytics tab, press *Generate Token*, and paste the token on the planner's *Data and prices* screen. The analytics token lasts a year, can only read market data, and needs no daily sign-in; Upstox lets market-quote calls come from any connection, so no static IP is needed (Upstox asks for a registered static IP only for order and account calls, which the planner never makes). The older way, an app with the redirect URL the screen shows, its API key and secret, and a sign-in each day (it ends at 3:30 a.m.), still works. Until then the plan uses government securities, SCSS and the index fund, and says that corporate bonds wait for a price.

Each recommendation lists where it can be bought ("Available on"): a direct link where the platform has a
page per ISIN (IndiaBonds, BondsIndia, Groww, Jiraaf), checked by the app, and "search on platform" for the
rest (RBI Retail Direct, Zerodha, Upstox, Wint Wealth, Grip, a post office for SCSS).

## Web page

Open **https://parth2004124.github.io/bond-portfolio-maker/** on a phone or laptop (it forwards to `docs/`). It runs
the same model in the browser (HiGHS compiled to WebAssembly, in `docs/`), so nothing is
sent to a server. In testing on five cases it gave the same plans as the Python version
below, to the rupee.

## Bond data: entered privately

Wint Wealth's User Terms (read 23 Dec 2026) bar robots, scrapers and systematic automated
collection, and bar copying or republishing Wint's content; personal-use copying is allowed.
So this public repo and its web pages carry no Wint offer list, and the automatic refresh job
has been removed (23 Dec 2026, on Parth's decision).

To plan, load your own list of offers on the web page with **Load my offer list**. The file
is read in your browser and is not uploaded. It uses the same fields as before (issuer, ytm_pct,
maturity, min_investment, lot_size, coupon_pct, payout_frequency, structure, rating, source,
enabled). For the Streamlit page and the tests, save the list as `data/my_offers.csv` (ignored
by git) or set `BOND_OFFERS_FILE`.

`bondmaker/fetch_wint.py` is kept as code only and is not run anywhere. Asking Wint for written
consent or a data feed is the route to automatic reading.

## The short version

Give it **how much you have**, and **what you want back**: a monthly or quarterly payout
after tax, a full repayment date, or both. Everything else (tax, spread across bonds and
issuers, the payout timeline) is set for you.

- Payout and repayment date: you get the payout each period and everything else on the date.
- Repayment date only: the plan makes the amount you get back on that date as large as possible.
- Payout only: payouts run until the last bond on the list matures, and you get the rest then.
- Payout left at 0 on the page (or `max`): the largest level payout that still returns your
  full capital on the repayment date.

```bash
python -m pip install -r requirements.txt
streamlit run app.py                         # page: capital + payback dates, then "Make my plan"
python -m bondmaker.simple 500000 --monthly 3000 --repay 2029-12-31
python -m bondmaker.simple 500000 --quarterly max --repay 2029-12-31
python -m bondmaker.simple 500000 --repay 2028-12-31
python -m bondmaker.simple 500000 2027-08-01:120000 2028-12-31:all   # one-off withdrawals
```

Payouts are after tax: tax is set aside from each bond payout before it is counted as
yours. Defaults: new tax regime with no other income, at most 25% in one bond and 30%
with one issuer, smallest position Rs 10,000 (or a tenth of capital if lower), idle cash at
3%. Each can be changed under "More settings" on the page.

## What it does

Under the two inputs, the full planner takes:

- **Capital** and a **start date** (when you would buy).
- **Cash needs**: amounts and dates.
- **A horizon**: every bond chosen must mature by this date.
- **Tax position**: regime (new or old), age band, and your other taxable income per year.
- **Limits**: maximum share of capital in one bond and with one issuer, smallest position
  worth holding, optional minimum number of bonds, optional rating floor, a cash buffer to
  keep at all times, and the rate idle cash earns (savings or sweep account).

It returns a ladder (bond, amount, maturity), a payout-by-payout cash timeline, a monthly
summary with charts, and tax by year, including the TDS each issuer will deduct and the
refund or extra tax you settle when you file.

## How to run it

```bash
python -m pip install -r requirements.txt
streamlit run app.py                                   # interactive page
python -m bondmaker.cli examples/case1_student.json    # one plan from a JSON file, writes an Excel report
python tests/test_planner.py                           # checks
```

## Why this stack

Python, because Finsistant, StockSight and CFA Cockpit are Python-first and the optimiser
needs a proper integer solver (HiGHS, through `scipy.optimize.milp`). Streamlit gives a
working page with editable tables and no front-end build. The Excel report is there because
a plan is easier to check, annotate and keep as a workbook than as a web page.

## The model

A mixed-integer linear programme over a calendar of events (every payout date, every cash
need, every expected TDS refund, the horizon).

- **Decision**: number of lots of each eligible bond bought on the start date.
- **Objective**: maximise cash in hand on the horizon date.
- **Cash balance**: on each event date, cash = previous cash grown at the idle-cash rate
  (after tax) + payouts − tax withheld + refunds − cash need. Cash may not fall below the
  buffer.
- **Cash needs**: met on their dates. If they cannot be, the gap is reported as a
  shortfall, with a heavy penalty, instead of the solver simply failing.
- **Spread**: per-bond cap, per-issuer cap, minimum ticket (Wint's minimum, or your
  smallest-position setting if larger), optional minimum number of bonds.
- **Tax**: tax on each payout is set aside when it arrives, at the extra tax that the plan's
  income adds on top of your other income in that tax year. Because that rate depends on how
  much interest the plan earns, the model is re-solved until the rates and the TDS pattern
  stop changing (usually two or three passes).

What the objective does not see: credit risk. A higher yield usually means a weaker borrower,
and the optimiser will lean towards the highest yields that the limits allow. The issuer cap,
the rating floor and your own review of each bond are the controls on that.

These cases are illustrations of the method, not recommendations of any bond.

## Files

- `bondmaker/bonds.py`: catalogue loading, payout schedules, price from YTM
- `bondmaker/tax.py`: slab tax, rebate, TDS constants, tax-year helpers
- `bondmaker/optimiser.py`: the MILP and the reporting of results
- `bondmaker/report.py`: Excel report
- `app.py`: Streamlit page
- `data/my_offers.csv`: your private bond offer list (not in git)
- `examples/`: four sample plan inputs (the Excel reports were removed with the Wint data)
- `tests/test_planner.py`: tax figures checked by hand, yield reproduction, cash identity, limits
- `docs/`: the web page (`index.html`, `planner.mjs`, and the
  highs-js solver under its MIT licence)
