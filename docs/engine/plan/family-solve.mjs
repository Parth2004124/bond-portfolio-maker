// @ts-check
// The family plan, built and solved (required behaviour 1; application plan, step 7). For one capital,
// buildFamilyPlan places the money (allocate), picks each holder's bonds and FDs within their own money
// (pickForFamily), and runs the month-by-month projection. solveFamilyCapital then solves the bond choice
// and the capital together: from a first guess, halved until a plan built at it fails (so the rounds climb
// to the least answer rather than stop at a larger one), it builds the plan, finds the least scale of that plan that
// works, rebuilds at the new capital with a fresh pick, and repeats until the capital moves by less than
// Rs 1 (at most 50 rounds). If it doesn't settle it says so and gives the last two values. The answer is
// always checked on a plan built at that capital with whole lots, and raised until that plan works.
// Each round also sizes the cash reserve (required behaviour 3): the least cash, held before SCSS and the
// bonds, that keeps every month's cash at zero or more until they pay. It is shown as its own line.
import { allocate } from "./allocate.mjs";
import { familyProjection, pickToHoldings } from "./family.mjs";
import { project } from "./project.mjs";
import { solveCapital } from "./solve.mjs";
import { pickForFamily } from "../picker/family.mjs";
import { addMonths } from "../core/dates.mjs";

/**
 * @typedef {import("./project.mjs").ProjectionInput} ProjectionInput
 * @typedef {import("./project.mjs").Holder} Holder
 *
 * @typedef {object} FamilySpec
 * @property {string} start
 * @property {number} months
 * @property {number} monthly
 * @property {number} [growth]
 * @property {boolean} keep
 * @property {Array<Holder & { share?: number }>} holders
 * @property {number} [k]
 * @property {number} [emergencyMonths]
 * @property {number} [monthlyExpenses]
 * @property {Array<{ date: string, amount: number, label: string }>} [outflows]
 * @property {boolean} [useScss]
 * @property {boolean} [useEquity]
 * @property {number} [equityShare]
 * @property {number} scssRate
 * @property {number} [scssCap]
 * @property {number} reinvest
 * @property {number | number[]} equityReturn
 * @property {import("./project.mjs").TaxSettings} tax
 * @property {{ offers: import("../picker/bond-picker.mjs").Offer[], creditTables: Record<string, any>, recovery: number,
 *   limits: import("../picker/bond-picker.mjs").Limits, minRating?: string, unverifiedHaircut?: number, horizon?: string }} picker
 */

/**
 * The family plan for one capital.
 * @param {FamilySpec} x @param {{ solve: (lp: string, opts?: any) => any }} highs @param {number} capital @param {number} [reserve]
 */
export function buildFamilyPlan(x, highs, capital, reserve = 0) {
  const allocation = allocate({ capital, reserve, start: x.start, holders: x.holders, monthly: x.monthly, k: x.k, emergencyMonths: x.emergencyMonths,
    monthlyExpenses: x.monthlyExpenses, outflows: x.outflows, useScss: x.useScss, useEquity: x.useEquity, equityShare: x.equityShare, scssCap: x.scssCap });
  if (!allocation.ok) return { ok: false, reason: allocation.reason, allocation };
  const a = /** @type {any} */ (allocation);
  let pick = null, bonds = /** @type {any[]} */ ([]);
  if (a.bondsAndFds > 0.005 && x.picker.offers.length) {
    const lastMonth = addMonths(x.start, x.months);
    pick = pickForFamily({ offers: x.picker.offers, money: a.bondsAndFds, settle: x.start, horizon: x.picker.horizon ?? lastMonth, reinvest: x.reinvest,
      creditTables: x.picker.creditTables, recovery: x.picker.recovery, limits: x.picker.limits, minRating: x.picker.minRating, unverifiedHaircut: x.picker.unverifiedHaircut,
      capBase: a.capBase, files: x.tax.files,
      // each holder's money is their own, so each holder's bond money is fixed and no split is searched
      holders: x.holders.map((h) => ({ tax: h, money: a.perHolder[h.id].rest })) }, highs);
    if (!pick.usable) return { ok: false, reason: pick.reason, allocation };
    bonds = pickToHoldings(/** @type {any[]} */ (pick.holdings), x.picker.offers, x.start);
  }
  const projection = familyProjection({ allocation: a, start: x.start, months: x.months, monthly: x.monthly, growth: x.growth, keep: x.keep, scssRate: x.scssRate,
    bonds, reinvest: x.reinvest, equityReturn: x.equityReturn, k: x.k, holders: x.holders, tax: x.tax, outflows: x.outflows });
  const run = project(projection);
  return { ok: run.ok, capital, allocation: a, pick, projection, run };
}

/**
 * The same plan with every amount scaled by f: cash, holdings, SCSS deposits and equity. Used only inside
 * a round, to find how much of this plan the income needs; the next round rebuilds with whole lots.
 * @param {ProjectionInput} p @param {number} f
 * @returns {ProjectionInput}
 */
export function scalePlan(p, f) {
  return { ...p, pool: { ...p.pool, opening: p.pool.opening * f },
    holdings: (p.holdings ?? []).map((h) => ({ ...h, startValue: h.startValue === undefined ? undefined : h.startValue * f,
      flows: h.flows.map((q) => ({ ...q, interest: q.interest * f, principal: q.principal * f, ...(q.gain ? { gain: q.gain * f } : {}) })),
      ...(h.scss ? { scss: { ...h.scss, deposit: h.scss.deposit * f } } : {}) })),
    ...(p.equity ? { equity: { ...p.equity, lots: p.equity.lots.map((l) => ({ ...l, cost: l.cost * f, ...(l.value !== undefined ? { value: l.value * f } : {}) })) } } : {}) };
}

/**
 * The least extra opening cash that keeps every month's cash at zero or more, with the holdings as they
 * are: each month's shortfall brought back to the start at the cash rate, then checked and raised.
 * @param {ProjectionInput} p
 */
export function reserveNeeded(p) {
  const run = (/** @type {number} */ extra) => project({ ...p, income: { ...p.income, keep: false }, pool: { ...p.pool, opening: p.pool.opening + extra } });
  let extra = 0;
  for (let i = 0; i < 30; i++) {
    const r = run(extra);
    if (r.minCash >= -0.005) return extra;
    const need = Math.max(...r.rows.map((row, k) => -row.cash / (1 + p.pool.rate) ** ((k + 1) / 12)));
    extra += Math.max(need, 1);
  }
  return extra;
}

/**
 * The plan for one capital with its own cash reserve: the reserve is raised, round by round, by the cash
 * the plan still lacks in its worst month, until no month runs short or the reserve takes everything.
 * It depends on the capital alone, so the capital rounds below are a function of the capital.
 * @param {FamilySpec} x @param {{ solve: (lp: string, opts?: any) => any }} highs @param {number} capital
 */
export function withReserve(x, highs, capital) {
  let reserve = 0, plan = buildFamilyPlan(x, highs, capital, 0);
  for (let i = 0; i < 20 && plan.projection; i++) {
    const extra = reserveNeeded(plan.projection);
    if (extra < 0.5 || reserve >= /** @type {number} */ (plan.allocation.invested)) break;
    reserve = Math.ceil(reserve + extra);
    plan = buildFamilyPlan(x, highs, capital, reserve);
  }
  return { plan, reserve };
}

/**
 * The least scale of a plan that works: doubling or halving from 1 to bracket it, a grid of points
 * between to find the first that works (more money can work, fail, and work again near a tax edge), then
 * bisection to `tol`.
 * @param {ProjectionInput} p @param {number} tol
 */
function leastScale(p, tol) {
  const ok = (/** @type {number} */ f) => project(scalePlan(p, f)).ok;
  let hi = 1;
  for (let i = 0; !ok(hi); i++) { if (i >= 40) throw new Error("No capital pays this income: check that the money earns enough"); hi *= 2; }
  const pts = [0, ...Array.from({ length: 48 }, (_, k) => hi * 2 ** (-k / 4)).reverse()];
  let below = 0, above = hi;
  for (let k = 1; k < pts.length; k++) if (ok(pts[k])) { below = pts[k - 1]; above = pts[k]; break; }
  for (let i = 0; i < 200 && above - below > tol; i++) { const m = (below + above) / 2; if (ok(m)) above = m; else below = m; }
  return above;
}

/**
 * The least capital for the family plan, with the bond choice solved alongside it.
 * @param {FamilySpec} x @param {{ solve: (lp: string, opts?: any) => any }} highs
 * @param {{ guess?: number, maxRounds?: number }} [o]  guess: the flat yield the first capital is worked from
 */
export function solveFamilyCapital(x, highs, o = {}) {
  const ef = (x.emergencyMonths ?? 6) * (x.monthlyExpenses ?? x.monthly);
  const first = solveCapital({ start: x.start, timing: "month-end", years: Math.ceil(x.months / 12), yield: o.guess ?? 0.09, keep: x.keep, growth: x.growth, tax: false, monthly: x.monthly }).capital;
  let capital = Math.ceil(ef + first);
  // the rounds climb from a capital that fails, so a first guess that is already enough is halved until
  // it isn't: from above, the rounds could stop at a plan that works but isn't the least
  for (let i = 0; i < 40 && capital > 1 && withReserve(x, highs, capital).plan.ok; i++) capital = Math.ceil(capital / 2);
  /** @type {number[]} */
  const history = [capital];
  let settled = false, rounds = 0;
  for (; rounds < (o.maxRounds ?? 50) && !settled; rounds++) {
    const { plan } = withReserve(x, highs, capital);
    if (!plan.projection) { capital = Math.ceil(capital * 2); history.push(capital); continue; }
    const invested = /** @type {number} */ (plan.allocation.invested);
    const next = Math.ceil(ef + invested * leastScale(plan.projection, 0.5 / Math.max(1, invested)));
    settled = Math.abs(next - capital) < 1;
    capital = next;
    history.push(capital);
  }
  // the answer must work as built, with whole lots: raise it until it does
  let { plan, reserve } = withReserve(x, highs, capital), raised = 0;
  for (let step = 1; !plan.ok && raised < 60; raised++, step *= 2) ({ plan, reserve } = withReserve(x, highs, (capital = Math.ceil(capital + step))));
  if (!plan.ok) throw new Error("No capital found that pays this income with whole lots");
  return { capital, reserve, plan, rounds, settled, raised, history, ...(settled ? {} : { lastTwo: history.slice(-2) }), uses: ["plan.capital-loop", "plan.reserve", ...(/** @type {string[]} */ (plan.allocation.uses ?? []))] };
}
