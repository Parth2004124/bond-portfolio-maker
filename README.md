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

## Web page

Open **https://parth2004124.github.io/bond-portfolio-maker/** on a phone or laptop (it forwards to `docs/`). It runs
the same model in the browser (HiGHS compiled to WebAssembly, in `docs/`), so nothing is
sent to a server. In testing on five cases it gave the same plans as the Python version
below, to the rupee.

## Real bond data

`python -m bondmaker.fetch_wint` refreshes the bond list from Wint Wealth's public bond
pages and writes `data/catalogue.json` and `docs/catalogue.json` (the web page reads the
second). It:

- reads the bond sitemap that Wint lists in its robots.txt, and nothing robots.txt disallows;
- collects Wint's live offers (yield, maturity, minimum) from the offer cards on its pages;
- matches each offer to its ISIN page by issuer and maturity, taking the series whose coupon
  is closest to the offer's yield, and reads coupon, payout frequency, rating and issue type;
- where no ISIN page matches, takes the issuer's rating on its newest secured NCDs and marks
  it as such (`rating_basis`);
- waits at least a second between requests and caches pages in `data/.cache/`.

To refresh from the web page, press **Refresh bond data**: it opens the repo's
`Refresh bond data` workflow on GitHub, where **Run workflow** runs the fetcher on GitHub's
servers and commits the new bond list. It runs only when started by hand.

Wint has no public API or account link, so the planner cannot see holdings or place orders.
Run on 23 Dec 2026: 18 live offers; 7 matched to their own ISIN page, 8 rated from the
issuer's other bonds, 3 with no rating found (left out unless you include unrated bonds).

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

## Bond data, and what could not be read

Read from Wint Wealth's public pages on **22 December 2026**. No public API, CSV or data
feed was found; the main bonds page and the individual listing pages draw their figures
in the browser, so the reliable public source was the bond cards shown on Wint's bond
directory pages.

| Field | Status for the 20 listed bonds |
|---|---|
| Issuer, YTM, maturity | Read from the cards |
| Minimum investment | Read: Rs 1,000 for the 10 bonds curated by Wint Wealth, Rs 10,000 for the 10 "Bonds by Wint Wealth" |
| Coupon, price | Not shown. Modelled as bought at par with coupon equal to YTM |
| Payout frequency, repayment structure | Not shown. Modelled as monthly interest with principal at maturity |
| Credit rating | Not shown. Marked `UNVERIFIED` |
| Listed or unlisted | Not shown. Treated as unlisted for tax, which only matters if bought below par |

Three bonds from Wint's ISIN directory (Muthoottu Mini Financiers ICRA A, Sundaram Finance
CRISIL AAA, Bangalore International Airport CRISIL AAA) are included switched off. Their
pages show coupon, frequency and rating, but whether they can be bought on Wint was not
confirmed. They show how the rating floor and below-par pricing work.

Before investing, check each chosen bond's rating, payout schedule and structure on its
Wint listing (visible after signing in) and correct the catalogue. Some bonds sold on such platforms repay
principal in instalments rather than at maturity (the planner supports this as
`amortising`), and that would change the cash timeline.

## Tax rules applied (resident individual, tax year 2026-27)

| Item | Rule used | Source |
|---|---|---|
| Bond interest | Slab rate, as income from other sources, plus 4% cess | Wint Wealth taxation page |
| Slabs, new regime | Nil to 4L, 5% to 8L, 10% to 12L, 15% to 16L, 20% to 20L, 25% to 24L, 30% above; no tax up to 12L after rebate | BW Legal World, 1 Feb 2026 (Budget 2026: unchanged) |
| Slabs, old regime | Nil to 2.5L (3L at 60–80, 5L above 80), 5% to 5L, 20% to 10L, 30% above; 87A rebate to 5L | same |
| TDS | 10% on the whole interest once a payer's interest to you passes Rs 10,000 in a tax year | Income-tax Act 2025, s.393(1) Table Sl. 5(i); Wint taxation page |
| Held to maturity at par | No capital gain | Wint Wealth taxation page |
| Gain at redemption if bought below par | Listed, held over 12 months: 12.5%. Otherwise, and always for unlisted: slab rate | Finance (No. 2) Act 2024, from 23 Jul 2024; Business Standard, 1 Feb 2026 |

Assumptions to keep in view:

- Later tax years are assumed to keep the 2026-27 rules.
- A TDS refund is assumed to arrive on 31 December after the tax year ends. A refund due
  after the horizon is reported but not counted in the final cash.
- Not modelled: surcharge (income above Rs 50 lakh), advance-tax instalment dates,
  old-regime deductions (enter income after deductions), selling a bond before maturity,
  default or delay by an issuer, and reinvesting money once a bond matures.

## Sample runs (bond data of 22 Dec 2026; start 23 Dec 2026)

| Case | Setup | Result |
|---|---|---|
| 1 | Rs 5 lakh, no other income, needs of 1.2L (Aug 2027), 1.5L (Feb 2028), 2L (Dec 2028) | 6 bonds, 6 issuers; all needs met; Rs 1.03 lakh left at end-2028; whole-plan return after tax 9.86%. No tax due (under the 12L rebate), but Rs 3,639 of TDS is deducted and comes back as a refund |
| 2 | Rs 20 lakh, Rs 25 lakh other income, max 15% per bond, 20% per issuer, at least 6 bonds | 9 bonds, 8 issuers; all needs met; return after tax 5.90% against 10.48% pre-tax YTM. The gap is mostly the 31.2% tax rate, plus money sitting at 3% after early maturities |
| 3 | Rs 5 lakh with Rs 4.5 lakh needed in Feb 2027 | Needs cannot all be met; shortfall of Rs 79,618 reported |
| 4 | Rating floor A, unverified ratings excluded, directory bonds switched on | Only the three rated directory bonds qualify; return after tax 6.10% |

These cases are illustrations of the method, not recommendations of any bond.

## Files

- `bondmaker/bonds.py`: catalogue loading, payout schedules, price from YTM
- `bondmaker/tax.py`: slab tax, rebate, TDS constants, tax-year helpers
- `bondmaker/optimiser.py`: the MILP and the reporting of results
- `bondmaker/report.py`: Excel report
- `app.py`: Streamlit page
- `data/wint_catalogue_2026-12-22.csv`: the bond catalogue, with the date read and which fields were read
- `examples/`: four sample plans and their Excel reports
- `tests/test_planner.py`: tax figures checked by hand, yield reproduction, cash identity, limits
- `docs/`: the web page (`index.html`, `planner.mjs`, bond list `catalogue.json`, and the
  highs-js solver under its MIT licence)
