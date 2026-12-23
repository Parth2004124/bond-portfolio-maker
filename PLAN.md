# Revamp plan (23 Dec 2026)

Parth's ask: full revamp, actual bond data, try to connect to Wint Wealth. Same priority as Finsistant v3.

## What Wint Wealth access allows (checked 23 Dec 2026)

- **No public API, data feed or partner programme** turned up in searches or on Wint's site.
  The buyable listings (`/bonds/listing/...`) are drawn in the browser from Wint's own app
  backend, are marked `noindex, nofollow`, and can't be read as plain pages.
- **No account link (OAuth) exists**, so "connecting" his Wint account is not available as a
  feature. Reading his holdings would mean signing in to his account in a browser each time,
  with his yes, which is not a durable connection.
- **The bond directory is open to crawlers.** `robots.txt` lists `bonds-sitemap.xml`, which
  holds several thousand ISIN pages (`/bonds/<issuer>/<isin>/`, all lastmod 2026-12-23,
  changefreq daily). Each page shows coupon, payout frequency, maturity, rating, secured or
  not, face value, issue size, active or inactive, and cards for the live Wint offers
  (issuer, YTM, maturity, minimum). Blocked paths: app, referral, campaign, portfolio, `q=`.
- No Terms of Use page was found to confirm what reuse Wint permits; the risk-disclosure
  page refers to terms but doesn't link them.

## Other real sources

- **IndiaBonds ISIN pages**: rating with agency and outlook, coupon type, frequency,
  redemption type, listed or not, trustee. Example: INE549K07JC1, Muthoot Fincorp 8.75%
  monthly, 24 Sep 2029, CRISIL AA, which lines up with Wint's curated Muthoot Fincorp
  listing (9% YTM, 24 Sep 2029).
- **NSE "bonds traded in capital market"** and **BSE debt EOD**: exchange prices and yields
  for listed bonds; NSE often blocks automated requests.
- **CDSL credit rating files**: rating by ISIN, but robots.txt disallows fetching.

## Proposed build

1. **Data pipeline** (`data/refresh.py`, run nightly by GitHub Actions, free on a public repo):
   crawl Wint's bond sitemap politely (about 1 request a second), keep active bonds, read the
   live-offer cards, match each offer to its ISIN by issuer + maturity (+ coupon vs YTM),
   cross-check ratings on IndiaBonds, write `catalogue.json` with the read date shown in the app.
2. **Planner engine**: keep the HiGHS model; add real payout schedules, a rating floor on by
   default, an expected-loss haircut by rating (only with a sourced default table), and
   reinvestment of maturing money.
3. **App redesign** (React + Vite, deployed to GitHub Pages by Actions): input panel, a ladder
   timeline of maturities, monthly cash-flow chart, payout calendar, tax panel, bond explorer
   with filters (rating, yield, tenure, frequency, issuer), scenario comparison, and each bond
   linking to its Wint listing to invest there. Restrained, consistent visual style.
4. **Optional**: import a Wint holdings statement (CSV or PDF export) to plan around bonds he
   already owns.

## Needs from Parth

- Allow `www.wintwealth.com` and `www.indiabonds.com` in Settings > Network access, so the
  fetcher can be built and tested from Claude's cloud workspace (both are blocked now).

## Progress (23 Dec 2026)

- Done: fetcher (`bondmaker/fetch_wint.py`), web app redesign (`docs/`: plan tab with ladder
  and cash-flow charts, payout calendar, mix by rating and issuer, tax by year; live-bonds tab
  with filters; method tab), risk levels using real ratings.
- Open: scheduled refresh (GitHub Actions is free on a public repo, so a nightly job is an
  option once he wants it); reinvesting maturing money; expected loss by rating from a
  sourced default study; importing a Wint holdings statement.
