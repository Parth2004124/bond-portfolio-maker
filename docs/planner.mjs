// Bond ladder planner: browser port of the Python bondmaker package.
// Same model: mixed-integer programme solved with HiGHS (highs-js, WebAssembly).
// Plans only; it never contacts Wint Wealth or places orders.

// ---------- dates (UTC day numbers) ----------
const DAY = 86400000;
export const toDay = (s) => {
  if (typeof s === "number") return s;
  const [y, m, d] = String(s).slice(0, 10).split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY);
};
export const fromDay = (n) => new Date(n * DAY);
export const iso = (n) => fromDay(n).toISOString().slice(0, 10);
const ymd = (n) => { const d = fromDay(n); return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]; };
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export function addMonths(n, months) {
  const [y0, m0, d0] = ymd(n);
  const t = m0 - 1 + months;
  const y = y0 + Math.floor(t / 12), m = ((t % 12) + 12) % 12 + 1;
  return Math.round(Date.UTC(y, m - 1, Math.min(d0, daysInMonth(y, m))) / DAY);
}
export const taxYearOf = (n) => { const [y, m] = ymd(n); return m >= 4 ? y : y - 1; };
export const taxYearLabel = (y) => `${y}-${String(y + 1).slice(-2)}`;

// ---------- tax (tax year 2026-27 rules; see README for sources) ----------
export const CESS = 0.04, LTCG_LISTED = 0.125, TDS_RATE = 0.10, TDS_THRESHOLD = 10000;
const NEW_SLABS = [[400000, 0], [800000, 0.05], [1200000, 0.10], [1600000, 0.15], [2000000, 0.20], [2400000, 0.25], [Infinity, 0.30]];
const OLD_SLABS = {
  below_60: [[250000, 0], [500000, 0.05], [1000000, 0.20], [Infinity, 0.30]],
  "60_to_80": [[300000, 0], [500000, 0.05], [1000000, 0.20], [Infinity, 0.30]],
  above_80: [[500000, 0], [1000000, 0.20], [Infinity, 0.30]],
};
function slabTax(inc, slabs) {
  let tax = 0, lo = 0;
  for (const [hi, r] of slabs) { if (inc > lo) tax += (Math.min(inc, hi) - lo) * r; lo = hi; }
  return tax;
}
// Tax before surcharge and cess, after the rebate for resident individuals (section 156).
function baseTax(inc, regime, age) {
  let tax;
  if (regime === "new") {
    tax = slabTax(inc, NEW_SLABS);
    tax = inc <= 1200000 ? Math.max(0, tax - 60000) : Math.min(tax, inc - 1200000);
  } else {
    tax = slabTax(inc, OLD_SLABS[age]);
    if (inc <= 500000) tax = Math.max(0, tax - 12500);
  }
  return tax;
}
// Surcharge on income over Rs 50 lakh, with marginal relief at each threshold; the new regime stops at 25%.
const SURCHARGE = { new: [[5000000, 0.10], [10000000, 0.15], [20000000, 0.25]], old: [[5000000, 0.10], [10000000, 0.15], [20000000, 0.25], [50000000, 0.37]] };
export function taxWithSurcharge(inc, base) {
  // base(x) gives tax before surcharge on income x
  const tiers = SURCHARGE[base.regime];
  const t = base(inc);
  let k = -1; tiers.forEach(([th], i) => { if (inc > th) k = i; });
  if (k < 0) return t;
  const [th, rate] = tiers[k];
  const prevRate = k > 0 ? tiers[k - 1][1] : 0;
  return Math.min(t * (1 + rate), base(th) * (1 + prevRate) + (inc - th));
}
export function incomeTax(inc, regime = "new", age = "below_60") {
  inc = Math.max(0, inc);
  const base = (x) => baseTax(x, regime, age); base.regime = regime;
  return taxWithSurcharge(inc, base) * (1 + CESS);
}
export function incrementalRate(other, extra, regime, age) {
  const e = extra > 0 ? extra : 1000;
  return (incomeTax(other + e, regime, age) - incomeTax(other, regime, age)) / e;
}

// ---------- bonds ----------
const FREQ = { monthly: 12, quarterly: 4, semiannual: 2, "semi-annual": 2, "half-yearly": 2, annual: 1, yearly: 1, maturity: 0 };
const RATINGS = ["AAA", "AA+", "AA", "AA-", "A+", "A", "A-", "BBB+", "BBB", "BBB-", "BB+", "BB", "BB-", "B+", "B", "B-", "C", "D"];
export function ratingRank(r) {
  if (!r) return null;
  for (const raw of r.toUpperCase().split(/[\s,;]+/)) {
    const t = raw.split("/")[0].replace(/\(.*\)/g, "");
    const i = RATINGS.indexOf(t);
    if (i >= 0) return i;
  }
  return null;
}
const num = (x) => (x === undefined || x === null || String(x).trim() === "" ? null : Number(x));

export function bondFromRow(r) {
  const ytm = num(r.ytm_pct), cpn = num(r.coupon_pct);
  const b = {
    id: r.id, issuer: String(r.issuer).trim(), name: r.listing_name || r.id, maturity: toDay(r.maturity),
    ytm: ytm === null ? null : ytm / 100, coupon: cpn === null ? null : cpn / 100,
    price: num(r.price_per_100), minInv: num(r.min_investment) || 1000,
    lot: num(r.lot_size) || num(r.min_investment) || 1000,
    freq: String(r.payout_frequency || "monthly").toLowerCase(), structure: String(r.structure || "bullet").toLowerCase(),
    rating: r.rating || "UNVERIFIED", listed: String(r.listed || "unknown").toLowerCase(), source: r.source || "",
    url: r.listing_url || "", isin: r.isin || "", readOn: r.data_read_on || "", isinUrl: r.isin_url || "",
    issueMode: r.issue_mode || "", match: r.match || "", notes: r.notes || "",
    enabled: ["1", "true", "yes", "y", true, 1].includes(typeof r.enabled === "string" ? r.enabled.toLowerCase() : r.enabled),
    assumptions: [],
  };
  if (b.coupon === null && b.ytm !== null) { b.coupon = b.ytm; b.assumptions.push("coupon taken equal to the listed YTM (par proxy)"); }
  if (b.ytm === null && b.coupon !== null && b.price === null) b.assumptions.push("YTM not shown; bought at par, so yield equals coupon");
  if (b.coupon === null) throw new Error(`${b.id}: needs a YTM or a coupon`);
  return b;
}

function rawFlows(b, settle) {
  const m = FREQ[b.freq] ?? 12;
  let dates = [], prev = settle;
  if (m === 0) dates = [b.maturity];
  else {
    const step = 12 / m; let d = b.maturity;
    while (d > settle) { dates.push(d); d = addMonths(b.maturity, -step * dates.length); }
    prev = d; dates.sort((a, c) => a - c);
  }
  const n = dates.length, out = [];
  let outstanding = 100;
  dates.forEach((d, k) => {
    let intr, prin;
    if (m === 0) { intr = 100 * ((1 + b.coupon) ** ((b.maturity - settle) / 365) - 1); prin = 100; }
    else {
      intr = outstanding * b.coupon / m;
      prin = b.structure.startsWith("amort") ? 100 / n : (k === n - 1 ? outstanding : 0);
    }
    outstanding -= prin; out.push([d, intr, prin]);
  });
  const accrued = m === 0 ? 0 : 100 * b.coupon / m * (settle - prev) / ((dates[0] - prev) || 1);
  return { flows: out, accrued, m };
}
// Wint shows yields as an annual rate on its offer cards; treat it as effective annual (XIRR convention).
const pv = (flows, settle, y) => flows.reduce((s, [d, i, p]) => s + (i + p) / (1 + y) ** ((d - settle) / 365), 0);

export function schedule(b, settle) {
  const { flows, accrued, m } = rawFlows(b, settle);
  let clean, dirty;
  if (b.price !== null) { clean = b.price; dirty = clean + accrued; }
  else if (b.ytm !== null && Math.abs(b.ytm - b.coupon) > 1e-9) {
    dirty = pv(flows, settle, b.ytm); clean = dirty - accrued;
    if (!b.assumptions.includes("price derived from YTM")) b.assumptions.push("price derived from YTM");
  } else { clean = 100; dirty = 100 + accrued; }
  const k = 1 / dirty;
  const s = { dates: flows.map((f) => f[0]), interest: flows.map((f) => f[1] * k), principal: flows.map((f) => f[2] * k), dirty, clean, accrued };
  s.taxable = s.interest.slice(); if (s.taxable.length) s.taxable[0] = Math.max(0, s.taxable[0] - accrued * k);
  s.gain = flows.map((f) => f[2] * k * Math.max(0, 1 - clean / 100));
  return s;
}

// ---------- plan inputs from what you want back ----------
// Looser spread limits for small amounts, where a few lots fill a 25% cap.
export function defaultLimits(capital) {
  if (capital < 200000) return { maxBond: 0.5, maxIssuer: 0.6 };
  if (capital < 1000000) return { maxBond: 0.35, maxIssuer: 0.4 };
  return { maxBond: 0.25, maxIssuer: 0.3 };
}

export function simpleInputs({ capital, start, payout = null, payoutFrequency = "monthly", repayDate = null, payback = [],
  regime = "new", age = "below_60", otherIncome = 0, maxBond = 0.25, maxIssuer = 0.30, minPosition = null,
  cashRate = 0.03, minRating = null, allowUnverified = true, defaultHorizon }) {
  const st = toDay(start);
  const rows = payback.map(([d, a]) => [toDay(d), a]).sort((a, b) => a[0] - b[0]);
  if (!rows.length && !payout && !repayDate) throw new Error("Give a full repayment date, a monthly or quarterly payout, or both.");
  const horizon = repayDate ? toDay(repayDate) : rows.length ? rows[rows.length - 1][0] : defaultHorizon;
  if (horizon <= st || (rows.length && rows[0][0] <= st)) throw new Error("Dates must be after the start date.");
  const needs = rows.filter(([d, a]) => a !== null && a !== "" && d <= horizon).map(([d, a]) => ({ when: d, amount: Number(a), label: "Money back" }));
  let levelDates = [], minFinal = 0;
  if (payout) {
    const step = payoutFrequency === "quarterly" ? 3 : 1, dates = [];
    for (let k = 1; ; k++) { const d = addMonths(st, step * k); if (d > horizon) break; dates.push(d); }
    if (String(payout).toLowerCase() === "max") { levelDates = dates; minFinal = Number(capital); }
    else dates.forEach((d) => needs.push({ when: d, amount: Number(payout), label: `${payoutFrequency} payout` }));
  }
  return {
    capital: Number(capital), start: st, horizon, needs, regime, age, otherIncome, maxBond, maxIssuer,
    minPosition: minPosition ?? Math.max(1000, Math.min(10000, capital / 10)), cashRate, cashBuffer: 0,
    minRating, allowUnverified, minBonds: 0, levelDates, minFinal,
    sources: ["wint_curated", "wint_own", "directory_reference"], payoutFrequency,
  };
}

// ---------- the optimiser ----------
const PENALTY = 1000;
const fmt = (x) => { const v = Math.abs(x) < 1e-12 ? 0 : x; return (v >= 0 ? "+ " : "- ") + Math.abs(v).toPrecision(12); };

function xirr(flows) {
  const t0 = flows[0][0];
  const npv = (r) => flows.reduce((s, [d, a]) => s + a / (1 + r) ** ((d - t0) / 365), 0);
  let lo = -0.99, hi = 5;
  if (npv(lo) * npv(hi) > 0) return null;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (npv(lo) * npv(mid) <= 0) hi = mid; else lo = mid; }
  return (lo + hi) / 2;
}

export function buildPlan(highs, bonds, p, maxIter = 6) {
  const warnings = [];
  const needs = p.needs.filter((n) => n.when >= p.start && n.when <= p.horizon);
  const floor = p.minRating ? ratingRank(p.minRating) : null;
  const elig = [], excluded = [];
  for (const b of bonds) {
    let why = null;
    if (!b.enabled) why = "switched off";
    else if (!p.sources.includes(b.source)) why = "source not included";
    else if (b.maturity <= p.start) why = "already matured";
    else if (b.maturity > p.horizon) why = "matures after the repayment date";
    else if (floor !== null) {
      const r = ratingRank(b.rating);
      if (r === null && !p.allowUnverified) why = "rating unverified";
      else if (r !== null && r > floor) why = `rating ${b.rating} below ${p.minRating}`;
    }
    (why ? excluded.push([b, why]) : elig.push(b));
  }
  if (!elig.length) warnings.push("No bond passed the filters, so the plan keeps everything in cash.");
  const sch = elig.map((b) => schedule(b, p.start));
  const levelDates = p.levelDates.filter((d) => d > p.start && d <= p.horizon);
  let dateSet = new Set([p.start, p.horizon, ...needs.map((n) => n.when), ...levelDates]);
  sch.forEach((s) => s.dates.forEach((d) => { if (d <= p.horizon) dateSet.add(d); }));
  const refundDate = (y) => toDay(`${y + 1}-12-31`);
  [...new Set([...dateSet].map(taxYearOf))].forEach((y) => { if (refundDate(y) <= p.horizon) dateSet.add(refundDate(y)); });
  const grid = [...dateSet].sort((a, b) => a - b), K = grid.length, nb = elig.length;
  const idx = new Map(grid.map((d, k) => [d, k]));
  const needAt = new Array(K).fill(0), levelAt = new Array(K).fill(0);
  needs.forEach((n) => (needAt[idx.get(n.when)] += n.amount));
  levelDates.forEach((d) => (levelAt[idx.get(d)] += 1));
  const years = [...new Set(grid.map(taxYearOf))].sort();
  const Z = () => elig.map(() => new Array(K).fill(0));
  const gross = Z(), prin = Z(), taxable = Z(), gain = Z();
  sch.forEach((s, i) => s.dates.forEach((d, j) => {
    if (!idx.has(d)) return; const k = idx.get(d);
    gross[i][k] += s.interest[j]; prin[i][k] += s.principal[j]; taxable[i][k] += s.taxable[j]; gain[i][k] += s.gain[j];
  }));
  const grossY = {}, taxY = {};
  elig.forEach((b, i) => grid.forEach((d, k) => {
    const key = `${i}|${taxYearOf(d)}`; grossY[key] = (grossY[key] || 0) + gross[i][k]; taxY[key] = (taxY[key] || 0) + taxable[i][k];
  }));
  let rates = Object.fromEntries(years.map((y) => [y, incrementalRate(p.otherIncome, 0, p.regime, p.age)]));
  let tdsFlag = {}; elig.forEach((b) => years.forEach((y) => (tdsFlag[`${b.issuer}|${y}`] = true)));
  const refundMode = (b, y) => !!tdsFlag[`${b.issuer}|${y}`] && rates[y] < TDS_RATE;
  const cgRate = (b, d, tau) => (b.listed === "yes" && d - p.start > 365 ? LTCG_LISTED * (1 + CESS) : tau);
  const capBond = Math.min(p.capital, (p.maxBond || 1) * p.capital);
  const minTicket = elig.map((b) => Math.max(b.minInv, p.minPosition));

  let amt, s, u, w = 0, status = "", it = 0;
  for (it = 0; it < maxIter; it++) {
    const L = [];
    const obj = [`${fmt(1)} s${K - 1}`];
    for (let k = 0; k < K; k++) obj.push(`${fmt(-PENALTY)} u${k}`);
    if (levelDates.length) obj.push(`${fmt(100 * levelDates.length)} w`);
    L.push("Maximize", " obj: " + obj.join("\n "), "Subject To");
    grid.forEach((d, k) => {
      const y = taxYearOf(d), tau = rates[y], terms = [`${fmt(1)} s${k}`, `${fmt(-1)} u${k}`];
      if (levelAt[k]) terms.push(`${fmt(levelAt[k])} w`);
      let rhs;
      if (k === 0) { elig.forEach((b, i) => terms.push(`${fmt(b.lot)} n${i}`)); rhs = p.capital - needAt[0]; }
      else {
        const growth = 1 + p.cashRate * (1 - rates[taxYearOf(grid[k - 1])]) * (d - grid[k - 1]) / 365;
        terms.push(`${fmt(-growth)} s${k - 1}`);
        elig.forEach((b, i) => {
          const withheld = refundMode(b, y) ? TDS_RATE * gross[i][k] : taxable[i][k] * tau;
          let net = prin[i][k] + gross[i][k] - withheld - gain[i][k] * cgRate(b, d, tau);
          years.forEach((yy) => { if (refundDate(yy) === d && refundMode(b, yy)) net += TDS_RATE * grossY[`${i}|${yy}`] - rates[yy] * taxY[`${i}|${yy}`]; });
          if (net) terms.push(`${fmt(-b.lot * net)} n${i}`);
        });
        rhs = -needAt[k];
      }
      L.push(` bal${k}: ` + terms.join("\n ") + ` = ${rhs}`);
    });
    elig.forEach((b, i) => {
      L.push(` min${i}: ${fmt(b.lot)} n${i} ${fmt(-minTicket[i])} y${i} >= 0`);
      L.push(` cap${i}: ${fmt(b.lot)} n${i} ${fmt(-capBond)} y${i} <= 0`);
    });
    if (p.maxIssuer) {
      [...new Set(elig.map((b) => b.issuer))].forEach((iss, j) => {
        const t = elig.map((b, i) => (b.issuer === iss ? `${fmt(b.lot)} n${i}` : null)).filter(Boolean);
        L.push(` iss${j}: ` + t.join(" ") + ` <= ${p.maxIssuer * p.capital}`);
      });
    }
    if (!nb) L.push(" dummy: s0 >= 0");
    L.push("Bounds");
    elig.forEach((b, i) => L.push(` 0 <= n${i} <= ${Math.floor(capBond / b.lot)}`, ` 0 <= y${i} <= 1`));
    for (let k = 0; k < K; k++) L.push(` s${k} >= ${k === K - 1 ? Math.max(p.cashBuffer, p.minFinal) : p.cashBuffer}`, ` u${k} >= 0`);
    L.push(levelDates.length ? " w >= 0" : " w = 0");
    if (nb) L.push("General", " " + elig.map((_, i) => `n${i}`).join(" "), "Binary", " " + elig.map((_, i) => `y${i}`).join(" "));
    L.push("End");
    const res = highs.solve(L.join("\n"), { output_flag: false, time_limit: 30, mip_rel_gap: 1e-5 });
    status = res.Status;
    if (!res.Columns || !res.Columns.s0) return { status: `no solution (${res.Status})`, holdings: [], events: [], taxYears: [], metrics: {}, warnings, inputs: p };
    const col = (n) => (res.Columns[n] ? res.Columns[n].Primal : 0);
    amt = elig.map((b, i) => Math.round(col(`n${i}`)) * b.lot);
    s = grid.map((_, k) => col(`s${k}`)); u = grid.map((_, k) => col(`u${k}`)); w = levelDates.length ? col("w") : 0;
    const inc = Object.fromEntries(years.map((y) => [y, 0]));
    grid.forEach((d, k) => {
      const y = taxYearOf(d);
      elig.forEach((b, i) => (inc[y] += amt[i] * taxable[i][k]));
      if (k) inc[y] += s[k - 1] * p.cashRate * (d - grid[k - 1]) / 365;
    });
    const newRates = Object.fromEntries(years.map((y) => [y, incrementalRate(p.otherIncome, inc[y], p.regime, p.age)]));
    const moved = Math.max(...years.map((y) => Math.abs(newRates[y] - rates[y])));
    rates = newRates;
    const iy = {};
    elig.forEach((b, i) => years.forEach((y) => { const key = `${b.issuer}|${y}`; iy[key] = (iy[key] || 0) + amt[i] * (grossY[`${i}|${y}`] || 0); }));
    const nf = {}; Object.entries(iy).forEach(([k, v]) => (nf[k] = v > TDS_THRESHOLD));
    const changed = JSON.stringify(nf) !== JSON.stringify(tdsFlag);
    tdsFlag = nf;
    if (moved < 0.001 && !changed) break;
  }

  // ---------- results ----------
  const holdings = elig.map((b, i) => amt[i] > 0.5 ? {
    id: b.id, bond: b.name, issuer: b.issuer, amount: amt[i], share: amt[i] / p.capital, ytm: b.ytm ?? b.coupon,
    coupon: b.coupon, frequency: b.freq, structure: b.structure, maturity: b.maturity, rating: b.rating, url: b.url,
    readOn: b.readOn, isin: b.isin, isinUrl: b.isinUrl, source: b.source, notes: b.notes,
    interestTotal: amt[i] * sch[i].interest.reduce((a, x) => a + x, 0), assumptions: b.assumptions.join("; "),
  } : null).filter(Boolean).sort((a, b) => a.maturity - b.maturity);
  const taxRows = Object.fromEntries(years.map((y) => [y, { taxYear: taxYearLabel(y), bondInterest: 0, cashInterest: 0, taxDue: 0, tds: 0, rate: rates[y] }]));
  const events = grid.map((d, k) => {
    const y = taxYearOf(d), tau = rates[y];
    let g = 0, pr = 0, ti = 0, tds = 0, withheld = 0, cgt = 0, refund = 0;
    elig.forEach((b, i) => {
      if (!amt[i]) return;
      g += amt[i] * gross[i][k]; pr += amt[i] * prin[i][k]; ti += amt[i] * taxable[i][k];
      if (gross[i][k] && tdsFlag[`${b.issuer}|${y}`]) tds += TDS_RATE * amt[i] * gross[i][k];
      withheld += amt[i] * (refundMode(b, y) ? TDS_RATE * gross[i][k] : taxable[i][k] * tau);
      cgt += amt[i] * gain[i][k] * cgRate(b, d, tau);
      years.forEach((yy) => { if (refundDate(yy) === d && refundMode(b, yy)) refund += amt[i] * (TDS_RATE * grossY[`${i}|${yy}`] - rates[yy] * taxY[`${i}|${yy}`]); });
    });
    const ci = k ? s[k - 1] * p.cashRate * (d - grid[k - 1]) / 365 : 0;
    const r = taxRows[y]; r.bondInterest += ti; r.cashInterest += ci; r.taxDue += (ti + ci) * tau + cgt; r.tds += tds;
    return { date: d, interest: g, principal: pr, cashInterest: ci, tds, withheld: withheld + cgt + ci * tau, refund,
      out: needAt[k] + w * levelAt[k], shortfall: u[k], cash: s[k] };
  });
  const taxYears = years.map((y) => ({ ...taxRows[y], settle: taxRows[y].taxDue - taxRows[y].tds }));
  const invested = amt.reduce((a, b) => a + b, 0), shortfall = u.reduce((a, b) => a + b, 0);
  const flows = [[p.start, -p.capital], ...needs.map((n) => [n.when, n.amount]), ...levelDates.map((d) => [d, w]), [p.horizon, s[K - 1]]].sort((a, b) => a[0] - b[0]);
  const metrics = {
    invested, bonds: holdings.length, issuers: new Set(holdings.map((h) => h.issuer)).size, finalCash: s[K - 1],
    shortfall, levelPayment: w, levelCount: levelDates.length,
    wytm: invested ? holdings.reduce((a, h) => a + h.amount * h.ytm, 0) / invested : 0,
    xirr: shortfall < 1 ? xirr(flows) : null, taxDue: taxYears.reduce((a, t) => a + t.taxDue, 0), tds: taxYears.reduce((a, t) => a + t.tds, 0),
  };
  if (shortfall > 1) warnings.push(`The payouts can't all be met: short by Rs ${Math.round(shortfall).toLocaleString("en-IN")}. Lower the payout, add capital or move the date later.`);
  // ---------- why money is sitting in cash ----------
  const explain = [];
  const inr = (x) => "₹" + Math.round(x).toLocaleString("en-IN");
  const dmy = (n) => fromDay(n).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const idle = p.capital - invested;
  if (idle > Math.max(500, 0.01 * p.capital)) {
    const capI = p.maxIssuer ? p.maxIssuer * p.capital : Infinity;
    const issAmt = {}; elig.forEach((b, i) => (issAmt[b.issuer] = (issAmt[b.issuer] || 0) + amt[i]));
    const blocked = (b, i) => amt[i] + b.lot > capBond + 1 || issAmt[b.issuer] + b.lot > capI + 1 || (amt[i] === 0 && minTicket[i] > idle + 1);
    const rated = p.minRating && p.minRating !== "D" ? `rated ${p.minRating} or better ` : "";
    const scope = `${rated}mature${elig.length === 1 ? "s" : ""} by ${dmy(p.horizon)}`;
    if (!elig.length) explain.push(`${inr(idle)} stays in cash because no Wint bond ${rated}matures by ${dmy(p.horizon)}.`);
    else if (elig.every(blocked)) {
      const lim = [`${Math.round((p.maxBond || 1) * 100)}% (${inr(capBond)}) in one bond`];
      if (p.maxIssuer && p.maxIssuer < 1) lim.push(`${Math.round(p.maxIssuer * 100)}% (${inr(capI)}) with one issuer`);
      explain.push(`${inr(idle)} stays in cash because only ${elig.length} bond${elig.length === 1 ? "" : "s"} ${scope}, and your limits allow at most ${lim.join(" and ")}. Raise the limits, pick a later date or a lower rating level to invest it.`);
    } else {
      const firstIn = events.find((e, k) => k > 0 && e.interest + e.principal > 1);
      const earlyOut = events.filter((e) => e.out > 0 && (!firstIn || e.date < firstIn.date)).reduce((a, e) => a + e.out, 0);
      if (earlyOut > 0 && firstIn) explain.push(`${inr(idle)} stays in cash to pay you until the first bond payment arrives on ${dmy(firstIn.date)}${idle > earlyOut * 1.5 ? ", and because buying a further lot wouldn't add to what you get back" : ""}.`);
      else explain.push(`${inr(idle)} stays in cash because buying a further lot of the bonds still open within your limits wouldn't add to what you get back by ${dmy(p.horizon)} after tax.`);
    }
  }
  const early = holdings.filter((h) => p.horizon - h.maturity > 60).sort((a, b) => b.amount * (p.horizon - b.maturity) - a.amount * (p.horizon - a.maturity));
  if (early.length) {
    const h = early[0];
    explain.push(`${inr(h.amount)} in ${h.issuer} comes back on ${dmy(h.maturity)} and then waits in cash at ${(p.cashRate * 100).toFixed(1)}% until ${dmy(p.horizon)}, because the planner doesn't reinvest it.`);
  }
  if (holdings.some((h) => /^UNVERIFIED/i.test(h.rating))) warnings.push("Some chosen bonds have no verified rating. Check each one's rating on its Wint Wealth listing before investing.");
  if (holdings.some((h) => h.assumptions.includes("par proxy"))) warnings.push("For listing-card bonds, payouts are modelled as monthly interest at the listed YTM with principal at maturity. Check the real payout schedule on each listing.");
  return { status, holdings, events, taxYears, metrics, warnings, explain, inputs: p, excluded, iterations: it + 1 };
}
