// @ts-check
// The solvers (application plan, step 5): the least capital that pays an income, the most income a capital
// pays, and the least gross income that nets a target after tax. Each is a search over the projection
// itself, never a separate formula, so the answer always passes the projection's own checks.
//
// Tax makes the search harder: the rebate's marginal relief, the old regime's cliff at Rs 5 lakh and the
// surcharge thresholds can make a little more income leave less after tax, so "enough" is not one
// interval. The search therefore first lists candidate points where that can happen (the planner's
// "candidate points"), checks them in rising order, and only searches between the last point that fails
// and the first that works. Inside such a band more money never leaves less (tested by brute force).
import { project } from "./project.mjs";
import { taxYearOf } from "../core/dates.mjs";
import { taxUnder } from "../tax/holder.mjs";
import { rulesFor } from "../tax/rules.mjs";
import { ageBand } from "../tax/age.mjs";

/**
 * @typedef {import("./project.mjs").Holding} Holding
 * @typedef {import("./project.mjs").Holder} Holder
 * @typedef {import("./project.mjs").TaxSettings} TaxSettings
 *
 * @typedef {object} Spec
 * @property {string} [start]                start date (default 2026-04-01, the start of a tax year)
 * @property {"month-end" | "year-end"} timing  "year-end" is the identity model for hand-worked cases
 * @property {number} [years]                  how long the income runs; with keep and no years, 3 years
 *   monthly (a full tax cycle with its filing) or 1 year at year end, which repeats unchanged
 *   (registry: plan.keep-horizon). A rising income needs years, to the plan's end age
 * @property {number} [growth]                 the yearly rise in the income
 * @property {number} yield                    effective annual rate the money earns
 * @property {boolean} keep                    keep the capital, or use it up by the end
 * @property {false | (TaxSettings & { holders: Holder[], owners: Record<string, number> })} tax
 * @property {Holding[]} [holdings]            fixed holdings beside the cash (bond picking is step 6)
 * @property {{ share: number, returns: number | number[], k: number }} [equity]  a share of the capital in the
 *   equity sleeve, owned in the same shares as the cash
 */

const DEFAULT_START = "2026-04-01";

/** @param {Spec} s */
function horizon(s) {
  if (s.years !== undefined) {
    if (!(Number.isInteger(s.years) && s.years >= 1 && s.years <= 100)) throw new Error("years must be a whole number from 1 to 100");
    return s.years;
  }
  if (!s.keep) throw new Error("Using the capital up needs a number of years");
  // a rising income eats into a kept capital later, so 3 years would understate it (fault P6-01)
  if ((s.growth ?? 0) > 0) throw new Error("Keeping the capital with a rising income needs the number of years to the plan's end age");
  return s.timing === "year-end" ? 1 : 3;
}

/**
 * The projection for a capital and a monthly income under a spec.
 * @param {Spec} s @param {number} capital @param {number} monthly
 * @returns {import("./project.mjs").ProjectionInput}
 */
export function toProjection(s, capital, monthly) {
  const years = horizon(s), yearly = s.timing === "year-end";
  if (s.timing !== "month-end" && !yearly) throw new Error('timing must be "month-end" or "year-end"');
  return {
    start: s.start ?? DEFAULT_START, periods: yearly ? years : 12 * years, period: yearly ? "year" : "month",
    income: { monthly, growth: s.growth, keep: s.keep },
    pool: { opening: capital * (1 - (s.equity?.share ?? 0)), rate: s.yield, owners: s.tax ? s.tax.owners : undefined },
    holdings: s.holdings, holders: s.tax ? s.tax.holders : undefined,
    tax: s.tax ? { files: s.tax.files, balanceLag: s.tax.balanceLag, refundLag: s.tax.refundLag, maxRounds: s.tax.maxRounds } : false,
    ...(s.equity && s.equity.share > 0 ? { equity: { returns: s.equity.returns, k: s.equity.k,
      lots: s.tax ? Object.entries(s.tax.owners).map(([holder, w]) => ({ holder, cost: capital * /** @type {any} */ (s.equity).share * w })) : [{ cost: capital * s.equity.share }] } } : {}),
  };
}

/** Does this capital pay this income? @param {Spec} s @param {number} capital @param {number} monthly */
export const works = (s, capital, monthly) => project(toProjection(s, capital, monthly)).ok;

/**
 * Income levels where tax can make more income leave less: each rebate limit and surcharge threshold, and
 * each again with the seniors' deposit deduction added. @param {any[]} files @param {string[]} taxYears
 */
function taxEdges(files, taxYears) {
  const out = new Set();
  for (const f of files) {
    if (!taxYears.some((y) => y >= f.taxYear) && taxYears.length) continue;
    const R = f.rules;
    const limits = [R["rebate.new"]?.value?.limit, R["rebate.old"]?.value?.limit,
      ...(R["surcharge.new"]?.value ?? []).map((/** @type {number[]} */ t) => t[0]), ...(R["surcharge.old"]?.value ?? []).map((/** @type {number[]} */ t) => t[0])];
    const d = R["senior-deposit-deduction"]?.value, ded = typeof d === "number" ? d : 0;
    for (const l of limits) if (Number.isFinite(l)) { out.add(l); if (ded) out.add(l + ded); }
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Capitals at which some holder's plan income in some tax year reaches a tax edge. Pool interest is linear
 * in the capital when tax is left out, so two runs give each year's line, and each edge gives one capital.
 * @param {Spec} s @param {number} monthly @param {number} hi
 */
export function candidateCapitals(s, monthly, hi) {
  if (!s.tax) return [];
  const t = s.tax;
  const noTax = { ...s, tax: /** @type {false} */ (false) };
  /** @param {number} c */
  const byYear = (c) => {
    /** @type {Map<string, number>} */
    const m = new Map();
    const p = toProjection(noTax, c, monthly), yearly = p.period === "year";
    // with the money allowed to run short, so the line holds past the point where it would
    for (const r of project({ ...p, income: { ...p.income, keep: false } }).rows) {
      const key = yearly ? String(r.period) : taxYearOf(r.date);
      m.set(key, (m.get(key) ?? 0) + r.poolInterest);
    }
    return m;
  };
  const c1 = hi / 2, c2 = hi, y1 = byYear(c1), y2 = byYear(c2);
  const years = [...y1.keys()].filter((k) => k.includes("-"));
  const edges = taxEdges(t.files, years.length ? years : [taxYearOf(s.start ?? DEFAULT_START)]);
  /** @type {number[]} */
  const out = [];
  for (const [key, i1] of y1) {
    const i2 = /** @type {number} */ (y2.get(key)), slope = (i2 - i1) / (c2 - c1), base = i1 - slope * c1;
    if (!(slope > 0)) continue;
    for (const h of t.holders) {
      const share = t.owners[h.id] ?? 0;
      if (!share) continue;
      const others = otherTotals(h, key.includes("-") ? key : taxYearOf(s.start ?? DEFAULT_START), t.files);
      const fixed = (s.holdings ?? []).filter((g) => g.owner === h.id).flatMap((g) => g.flows)
        .filter((f) => !key.includes("-") || taxYearOf(f.date) === key).reduce((a, f) => a + f.interest, 0);
      for (const e of edges) for (const other of others) {
        const c = ((e - other - fixed) / share - base) / slope;
        if (c > 0 && c < hi) out.push(c);
      }
    }
  }
  return out;
}

/**
 * A holder's other income as the tax engine counts it towards the rebate and surcharge lines, in each
 * regime: salary or pension after the standard deduction, gains included (fault P6-04).
 * @param {Holder} h @param {string} taxYear @param {any[]} files
 */
function otherTotals(h, taxYear, files) {
  const income = h.otherIncome ?? {};
  if (!Object.values(income).some((v) => v > 0)) return [0];
  const rules = rulesFor(taxYear, files);
  const band = h.kind === "huf" ? undefined : h.dob ? ageBand(h.dob, taxYear).ageBand : h.ageBand;
  const who = /** @type {any} */ ({ kind: h.kind, ageBand: band, income });
  return [...new Set([taxUnder(who, "new", rules).totalIncome, taxUnder(who, "old", rules).totalIncome])];
}

/**
 * The least value in [lo, hi] for which ok() holds, given ok(lo) fails and ok(hi) holds, searching only
 * between candidate points as the header explains.
 * @param {(v: number) => boolean} ok @param {number} lo @param {number} hi @param {number[]} candidates @param {number} tol
 */
function leastWorking(ok, lo, hi, candidates, tol) {
  const pts = [...new Set([lo, ...candidates.filter((c) => c > lo && c < hi), hi])].sort((a, b) => a - b);
  let below = lo, above = hi;
  for (let k = 1; k < pts.length; k++) {
    if (ok(pts[k])) { below = pts[k - 1]; above = pts[k]; break; }
  }
  for (let i = 0; i < 200 && above - below > tol; i++) {
    const mid = (below + above) / 2;
    if (ok(mid)) above = mid; else below = mid;
  }
  return above;
}

/**
 * The least capital that pays the income. Returns 0 when nothing is needed.
 * @param {Spec & { monthly: number }} s
 */
export function solveCapital(s) {
  if (!(s.monthly >= 0)) throw new Error("the monthly income must be 0 or more");
  const ok = (/** @type {number} */ c) => works(s, c, s.monthly);
  if (ok(0)) return { capital: 0, check: project(toProjection(s, 0, s.monthly)) };
  let hi = Math.max(1000, (12 * s.monthly) / Math.max(s.yield, 0.01));
  for (let i = 0; !ok(hi); i++) {
    if (i >= 60) throw new Error("No capital pays this income: check that the money earns enough to keep the capital");
    hi *= 2;
  }
  const grid = Array.from({ length: 40 }, (_, k) => hi * 2 ** (-k / 4)).filter((c) => c > 1);
  const cands = [...grid, ...candidateCapitals(s, s.monthly, hi)];
  const capital = leastWorking(ok, 0, hi, cands, Math.max(0.01, hi * 1e-13));
  return { capital, check: project(toProjection(s, capital, s.monthly)), edge: knifeEdge(ok, capital, hi, cands, s) };
}

/**
 * Whether the least capital sits on a knife edge (fault P6-03): it works, but Rs 1,000 more doesn't,
 * as at exactly Rs 12 lakh of interest, where any more falls inside the rebate's relief zone. Then the
 * page shows the robust figure beside it: the least capital above the gap that works, with every
 * Rs 1,000 step above it working too, and how far the plan falls short just above the least root.
 * Figures are rounded up to the rupee, never down.
 * @param {(c: number) => boolean} ok @param {number} least @param {number} hi @param {number[]} cands @param {Spec & { monthly: number }} s
 * @returns {null | { least: number, robust: number, shortfallJustAbove: number, note: string }}
 */
function knifeEdge(ok, least, hi, cands, s) {
  if (least <= 0 || ok(least + 1000)) return null;
  hi = Math.max(hi, 2 * least);
  for (let i = 0; !ok(hi) && i < 60; i++) hi *= 2;
  let robust = Math.ceil(leastWorking(ok, least + 1000, hi, cands, 0.01));
  for (let i = 0; i < 50 && ![1000, 5000, 10000, 50000].every((d) => ok(robust + d)); i++) robust = Math.ceil(leastWorking(ok, robust + 1000, hi, cands, 0.01));
  const above = project(toProjection(s, least + 1000, s.monthly));
  return { least, robust, shortfallJustAbove: Math.max(0, above.target - above.final),
    note: "The least capital works only at exactly this figure: a little more puts the income inside the rebate's relief zone, where tax takes slightly more than the extra. Plan on the robust figure." };
}

/**
 * The most monthly income a capital pays.
 * @param {Spec & { capital: number }} s
 */
export function solveIncome(s) {
  if (!(s.capital >= 0)) throw new Error("the capital must be 0 or more");
  const ok = (/** @type {number} */ m) => works(s, s.capital, m);
  if (!ok(0)) return { monthly: 0, check: project(toProjection(s, s.capital, 0)) };
  let hi = Math.max(1, s.capital / 12);
  for (let i = 0; ok(hi); i++) { if (i >= 60) throw new Error("Income without limit: check the inputs"); hi *= 2; }
  let lo = 0;
  for (let i = 0; i < 200 && hi - lo > 0.001; i++) { const mid = (lo + hi) / 2; if (ok(mid)) lo = mid; else hi = mid; }
  return { monthly: lo, check: project(toProjection(s, s.capital, lo)) };
}

/**
 * The least gross income, at slab rates as interest, that leaves the target after tax in one regime.
 * Never returns a second, larger root inside a relief zone (blueprint R1-01c).
 * @param {{ targetNet: number, regime: "new" | "old", ageBand?: "below60" | "60to79" | "80plus", kind?: "individual" | "huf",
 *           otherIncome?: Record<string, number> }} x
 * @param {{ taxYear: string, rules: Record<string, any> }} rulesFile
 */
export function grossForNet(x, rulesFile) {
  if (!(x.targetNet >= 0)) throw new Error("the target must be 0 or more");
  const holder = (/** @type {number} */ g) => /** @type {any} */ ({ kind: x.kind ?? "individual", ageBand: x.ageBand, income: { ...(x.otherIncome ?? {}), slabOther: g } });
  const base = taxUnder(holder(0), x.regime, rulesFile).tax;
  const net = (/** @type {number} */ g) => g - (taxUnder(holder(g), x.regime, rulesFile).tax - base);
  const ok = (/** @type {number} */ g) => net(g) >= x.targetNet - 1e-9;
  if (ok(x.targetNet)) return { gross: x.targetNet, net: net(x.targetNet) };
  let hi = Math.max(1, x.targetNet * 2);
  while (!ok(hi)) hi *= 2;
  const other = Object.values(x.otherIncome ?? {}).reduce((a, b) => a + b, 0);
  const gross = leastWorking(ok, x.targetNet, hi, taxEdges([rulesFile], []).map((e) => e - other), 0.001);
  return { gross, net: net(gross) };
}

/**
 * The most monthly income when the emergency fund is that many months of the income itself, solved
 * directly (required behaviour 7): the largest W for which the plan works with capital minus months x W
 * invested, by bisection to Rs 0.50. The fund is held apart and earns nothing in the plan.
 * @param {Spec & { capital: number, months: number }} s
 */
export function solveWithEmergencyFund(s) {
  if (!(s.capital >= 0) || !(s.months >= 0)) throw new Error("capital and months must be 0 or more");
  const ok = (/** @type {number} */ w) => s.capital - s.months * w >= 0 && works(s, s.capital - s.months * w, w);
  let lo = 0, hi = s.months > 0 ? s.capital / s.months : Math.max(1, s.capital / 12);
  if (!ok(0)) return { monthly: 0, emergencyFund: 0, invested: s.capital };
  for (let i = 0; ok(hi) && s.months === 0 && i < 60; i++) hi *= 2;
  while (hi - lo > 0.5) { const mid = (lo + hi) / 2; if (ok(mid)) lo = mid; else hi = mid; }
  return { monthly: lo, emergencyFund: s.months * lo, invested: s.capital - s.months * lo };
}
