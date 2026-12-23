// Retirement income planner: income wanted <-> capital needed, over many years.
// Year 1 onwards uses the live Wint bonds the optimiser picks; money those bonds can't take,
// and money from bonds as they mature, is assumed to earn a reinvestment yield the user sets.
// Annual model: each plan year runs 12 months from the start date. Plans only; never invests.
import * as P from "./planner.mjs";

// Filled from benchmarks.json (refreshed with the bond data); these are the values as of 23 Dec 2026.
export const SCSS = {
  rate: 0.082, cap: 3000000, years: 5, minAge: 60, period: "Oct to Dec 2026", announced: "Ministry of Finance, 30 Sep 2026",
  urlRate: "https://studycafe.in/government-keeps-small-savings-interest-rates-unchanged-for-october-december-quarter-of-fy-2026-27-427244.html",
  urlRules: "https://sbi.bank.in/web/personal-banking/investments-deposits/govt-schemes/senior-citizens-savings-scheme",
};
export function setScss(x) {
  if (x.rate_pct) SCSS.rate = x.rate_pct / 100;
  ["period", "announced", "urlRate", "urlRules", "checked_on"].forEach((k) => { if (x[k]) SCSS[k] = x[k]; });
  if (x.cap) SCSS.cap = x.cap;
}
export const STD_DED = { new: 75000, old: 50000 };   // on pension, which is taxed as salary
export const TTB_CAP = 50000;                         // old regime, seniors, bank/post office deposit interest only

// Spread limits that grow tighter as the money grows (editable in the form).
export function retirementLimits(capital) {
  if (capital < 200000) return { maxBond: 0.5, maxIssuer: 0.6 };
  if (capital < 1000000) return { maxBond: 0.35, maxIssuer: 0.4 };
  if (capital < 5000000) return { maxBond: 0.2, maxIssuer: 0.25 };
  return { maxBond: 0.15, maxIssuer: 0.2 };
}

// ---------- tax for one person, or an HUF ----------
// An HUF gets no rebate (section 156 of the Income-tax Act, 2025 is for resident individuals only).
const NEW_SLABS = [[400000, 0], [800000, 0.05], [1200000, 0.10], [1600000, 0.15], [2000000, 0.20], [2400000, 0.25], [Infinity, 0.30]];
const OLD_HUF = [[250000, 0], [500000, 0.05], [1000000, 0.20], [Infinity, 0.30]];
const slab = (inc, sl) => { let t = 0, lo = 0; for (const [hi, r] of sl) { if (inc > lo) t += (Math.min(inc, hi) - lo) * r; lo = hi; } return t; };
function hufTax(inc, regime) {
  const base = (x) => slab(Math.max(0, x), regime === "new" ? NEW_SLABS : OLD_HUF); base.regime = regime;
  return P.taxWithSurcharge(Math.max(0, inc), base) * (1 + P.CESS);
}
// interest: bond and other taxable interest; scss: SCSS interest (counts for 80TTB in the old regime).
function taxFor(person, interest, scss, regime) {
  if (person.kind === "huf") return hufTax((person.other || 0) + interest + scss - (regime === "old" ? person.deductions || 0 : 0), regime);
  const pension = person.pension || 0;
  let inc = Math.max(0, pension - Math.min(pension, STD_DED[regime])) + (person.other || 0) + interest + scss;
  if (regime === "old") {
    inc -= person.deductions || 0;
    if (person.age !== "below_60") inc -= Math.min(TTB_CAP, scss + (person.bankInterest || 0));
  }
  return P.incomeTax(Math.max(0, inc), regime, person.age);
}
// Tax the plan adds for one person: best regime with the plan minus best regime without it.
export function addedTax(person, interest, scss) {
  const w = { new: taxFor(person, interest, scss, "new"), old: taxFor(person, interest, scss, "old") };
  const wo = Math.min(taxFor(person, 0, 0, "new"), taxFor(person, 0, 0, "old"));
  const regime = w.new <= w.old ? "new" : "old";
  return { added: Math.max(0, w[regime] - wo), regime, withPlan: w, without: wo };
}

// ---------- the live-bond part, per rupee ----------
// From a plan built with buildPlan: yearly interest and principal per rupee of bond money.
export function liveProfile(plan, bondsById, start, years) {
  // Plan year t runs from the t-th anniversary of the start (exclusive) to the next one (inclusive),
  // so a payment that falls on an anniversary counts in the year it ends.
  const ends = []; for (let k = 1; k <= years + 1; k++) ends.push(P.addMonths(start, 12 * k));
  const C = plan.inputs.capital, yr = (d) => { const k = ends.findIndex((e) => d <= e); return k < 0 ? years + 1 : k; };
  const int = new Array(years).fill(0), prin = new Array(years).fill(0);
  let last = start;
  plan.holdings.forEach((h) => {
    const s = P.schedule({ ...bondsById[h.id], assumptions: [] }, start);
    s.dates.forEach((d, j) => {
      const t = yr(d); if (t >= years) return;
      int[t] += h.amount * s.interest[j] / C; prin[t] += h.amount * s.principal[j] / C;
      last = Math.max(last, d);
    });
  });
  return { int, prin, invested: plan.metrics.invested / C, lastMaturity: last, wytm: plan.metrics.wytm };
}

// ---------- the projection ----------
// r: reinvestment yield; cfg: {monthly, years, growth, keep, persons:[{age,pension,other,deductions,share}], scss}
export function simulate(C, live, r, cfg) {
  const N = cfg.years, persons = cfg.persons;
  const scssEach = persons.map((p) => (cfg.scss && p.kind !== "huf" && p.age !== "below_60" ? Math.min(SCSS.cap, p.share * C) : 0));
  const scssTotal = scssEach.reduce((a, b) => a + b, 0);
  const B = C - scssTotal;                         // money for bonds and the reinvested pool
  let bondsLeft = B * live.invested;               // principal still in live bonds
  let pool = B - bondsLeft;                        // money not in live bonds, earning r
  let scssLeft = scssTotal, minPool = Infinity, minCap = Infinity;
  const rows = [];
  const otherShare = persons.map((p, i) => (B > 0 ? Math.max(0, p.share * C - scssEach[i]) / B : 1 / persons.length));
  for (let t = 0; t < N; t++) {
    const liveInt = B * live.int[t], livePrin = B * live.prin[t];
    const scssInt = t < SCSS.years ? scssLeft * SCSS.rate : 0;
    const poolInt = pool * r + livePrin * r * 0.5;   // maturing money earns r from mid-year
    const gross = liveInt + scssInt + poolInt;
    let tax = 0; const regimes = [], perPerson = [];
    persons.forEach((p, i) => {
      const own = (liveInt + poolInt) * otherShare[i], ownScss = scssTotal ? scssInt * (scssEach[i] / scssTotal) : 0;
      const a = addedTax(p, own, ownScss);
      tax += a.added; regimes.push(a.regime); perPerson.push({ interest: own, scss: ownScss, ...a });
    });
    const need = cfg.monthly * 12 * (1 + cfg.growth) ** t;
    const net = gross - tax;
    bondsLeft -= livePrin; pool += livePrin;
    if (t + 1 === SCSS.years && scssLeft > 0) { pool += scssLeft; scssLeft = 0; }
    pool += net - need;
    const capital = pool + bondsLeft + scssLeft;
    minPool = Math.min(minPool, pool); minCap = Math.min(minCap, capital);
    rows.push({ t, liveInt, scssInt, poolInt, gross, tax, net, need, drawn: net - need, capital, bondsLeft, pool, regimes, perPerson,
      liveShare: capital > 0 ? bondsLeft / capital : 0 });
  }
  const target = cfg.keep ? C : 0;
  const final = rows.length ? rows[rows.length - 1].capital : C;
  return { rows, final, scssEach, ok: minCap >= -1 && final >= target - 1, liquidityGap: Math.max(0, -minPool), scssTotal, B };
}

const bisect = (f, lo, hi, iters = 60) => { for (let i = 0; i < iters; i++) { const m = (lo + hi) / 2; if (f(m)) hi = m; else lo = m; } return hi; };
export function capitalNeeded(live, r, cfg) {
  const hi = cfg.monthly * 12 * 200 + 1;
  if (!simulate(hi, live, r, cfg).ok) return null;
  return bisect((C) => simulate(C, live, r, cfg).ok, 0, hi);
}
// The biggest monthly income can be found by bisection because it is the point where the plan stops working.
export function maxIncome(C, live, r, cfg) {
  let lo = 0, hi = Math.max(1, C);
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (simulate(C, live, r, { ...cfg, monthly: m }).ok) lo = m; else hi = m; }
  return lo;
}

// ---------- term life cover ----------
// Needs method: today's value of the support your dependants would lose, growing with inflation and
// discounted at a safe rate, plus debts and goals, minus money already set aside and existing cover.
// Income method (human life value): today's value of what you would earn and pass on, to retirement.
export function pvGrowing(amount, years, growth, rate) {
  if (years <= 0) return 0;
  if (Math.abs(rate - growth) < 1e-9) return amount * years / (1 + rate);
  return amount * (1 - ((1 + growth) / (1 + rate)) ** years) / (rate - growth);
}
export function termCover(x) {
  const support = pvGrowing(x.support, x.supportYears, x.inflation, x.rate);
  const needs = Math.max(0, support + x.debts + x.goals - x.assets - x.existing);
  const hlv = pvGrowing(Math.max(0, x.income * (1 - x.ownShare)), x.workYears, x.incomeGrowth, x.rate);
  return { support, needs, hlv: Math.max(0, hlv - x.existing), hlvGross: hlv };
}
