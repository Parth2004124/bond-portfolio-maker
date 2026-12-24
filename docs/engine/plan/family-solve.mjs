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
import { allocate, scssOpen } from "./allocate.mjs";
import { familyProjection, pickToHoldings } from "./family.mjs";
import { project } from "./project.mjs";
import { solveCapital } from "./solve.mjs";
import { pickForFamily } from "../picker/family.mjs";
import { addMonths, monthEnds } from "../core/dates.mjs";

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

/** The margin on each dated need given to the picker (registry picker.needs-margin). */
export const NEEDS_MARGIN = 0.0025;

/**
 * The family plan for one capital.
 * @param {FamilySpec} x @param {{ solve: (lp: string, opts?: any) => any }} highs @param {number} capital @param {number} [reserve]
 */
export function buildFamilyPlan(x, highs, capital, reserve = 0) {
  // SCSS is one of the picker's options, beside bonds, T-bills and FDs, so the split of the safe part and its
  // dates are chosen together (decision 5A; fault-finder P9-02); the allocation itself places none
  const allocation = allocate({ capital, reserve, useScss: false, start: x.start, holders: x.holders, monthly: x.monthly, k: x.k, emergencyMonths: x.emergencyMonths,
    monthlyExpenses: x.monthlyExpenses, outflows: x.outflows, useEquity: x.useEquity, equityShare: x.equityShare, scssCap: x.scssCap });
  if (!allocation.ok) return { ok: false, reason: allocation.reason, allocation };
  const a = /** @type {any} */ (allocation);
  let pick = null, bonds = /** @type {any[]} */ ([]);
  // the cash the safe part must pay by each date (fault-finder P9-02 and P9-03): the whole plan when
  // there is no equity; with equity, the safe part's k years (or the plan, if shorter), so that it pays
  // the income alone through a fall, when the refill is skipped; the refill only tops it up
  const safeMonths = a.equity > 0.005 ? Math.min(x.months, 12 * (x.k ?? 7)) : x.months;
  const ends = monthEnds(x.start, safeMonths);
  // each need carries a small margin (registry picker.needs-margin): the picker takes tax at each holder's
  // top rate on each flow's date, while the projection works the tax a year at a time, and whole lots leave
  // the two a few hundred rupees apart on the tightest dates
  const pad = 1 + NEEDS_MARGIN;
  const needs = ends.map((date, i) => ({ date, amount: pad * x.monthly * (1 + (x.growth ?? 0)) ** Math.floor(i / 12) }))
    .concat((x.outflows ?? []).filter((o) => o.date > x.start && o.date <= ends[ends.length - 1]).map((o) => ({ date: o.date, amount: pad * o.amount })));
  const scssOffers = x.useScss === false ? [] : x.holders.filter((h) => scssOpen(h, x.start).ok).map((h) => ({ id: `scss-${h.id}`, issuer: "SCSS", kind: /** @type {const} */ ("scss"),
    onlyFor: h.id, lotFace: 1000, price: 100, coupon: x.scssRate, frequency: /** @type {const} */ ("quarterly"), maturity: addMonths(x.start, 60), maxLots: Math.floor((x.scssCap ?? 3000000) / 1000) }));
  const offers = [...scssOffers, ...x.picker.offers];
  /** @type {string[]} */
  const notes = [];
  if (a.bondsAndFds > 0.005 && offers.length) {
    // a use-up plan needs nothing after its last payment, so an option that repays later is vetoed
    const lastMonth = x.keep ? addMonths(x.start, x.months) : monthEnds(x.start, x.months)[x.months - 1];
    const pickWith = (/** @type {number | undefined} */ cashCap) => pickForFamily({ cashCap, offers, money: a.bondsAndFds, settle: x.start, horizon: x.picker.horizon ?? lastMonth, reinvest: x.reinvest,
      creditTables: x.picker.creditTables, recovery: x.picker.recovery, limits: x.picker.limits, minRating: x.picker.minRating, unverifiedHaircut: x.picker.unverifiedHaircut,
      capBase: a.capBase, files: x.tax.files, needs,
      // each holder's money is their own, so each holder's bond money is fixed and no split is searched
      holders: x.holders.map((h) => ({ tax: h, money: a.perHolder[h.id].rest })) }, highs);
    pick = pickWith(undefined);
    // when the options on offer can't pay the income on its dates with start cash only for the months
    // before they first pay, cash fills the gap and the plan says so
    if (pick.usable && /** @type {any} */ (pick).needsMet === false) {
      const cap = /** @type {number} */ (/** @type {any} */ (pick).cashCap);
      // the cap is lifted only as far as the dates need: doubled until they're met, so the gap is filled with
      // as little cash as the options allow, and lifted altogether only as a last step
      for (let c = Math.max(cap, 1000) * 2; c < 2 * a.bondsAndFds && /** @type {any} */ (pick).needsMet === false; c *= 2) pick = pickWith(c);
      if (/** @type {any} */ (pick).needsMet === false) pick = pickWith(Infinity);
      const extra = (/** @type {any} */ (pick).startCash ?? 0) - cap;
      if (extra > 1) notes.push(`The options on offer can't pay the income on its dates by themselves, so Rs ${Math.round(extra).toLocaleString("en-IN")} more is held as cash at the start; shorter options (T-bills, short bonds or FDs) would put it to work`);
    }
    if (!pick.usable) return { ok: false, reason: pick.reason, allocation };
    if (/** @type {any} */ (pick).needsMet === false) return { ok: false, reason: "the options and the money can't pay the income on its dates", allocation, pick };
    bonds = pickToHoldings(/** @type {any[]} */ (pick.holdings), offers, x.start);
    // an HUF's T-bills and G-secs go by an exchange bid, which a broker must confirm first (P9-04)
    if (/** @type {any[]} */ (pick.holdings).some((h) => h.note)) notes.push("The HUF's T-bills and G-secs are bought by an exchange bid: check with your broker first, and hold them to maturity");
  }
  const projection = familyProjection({ allocation: a, start: x.start, months: x.months, monthly: x.monthly, growth: x.growth, keep: x.keep, scssRate: x.scssRate,
    bonds, reinvest: x.reinvest, equityReturn: x.equityReturn, k: x.k, holders: x.holders, tax: x.tax, outflows: x.outflows });
  const run = project(projection);
  // a plan that sits mostly in cash is flagged (fault-finder P9-02): cash earns the reinvestment rate only by assumption
  const cashShare = a.safe > 0 ? projection.pool.opening / a.safe : 0;
  const warnings = [...(a.warnings ?? []), ...notes, ...(cashShare > 0.5 ? [`${Math.round(cashShare * 100)}% of the safe part is cash at the start`] : [])];
  return { ok: run.ok, capital, allocation: a, pick, projection, run, cashShare, warnings };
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
  // the reserve covers only the months before the plan's holdings first pay (fault-finder P9-02)
  const cap = plan.projection ? reserveCap(plan.projection) : 0;
  for (let i = 0; i < 20 && plan.projection && !plan.ok; i++) {
    const extra = reserveNeeded(plan.projection);
    if (extra < 0.5 || reserve >= Math.min(cap, /** @type {number} */ (plan.allocation.invested))) break;
    const next = Math.min(cap, Math.ceil(reserve + extra));
    if (next <= reserve) break;
    reserve = next;
    plan = buildFamilyPlan(x, highs, capital, reserve);
  }
  return { plan, reserve };
}

/**
 * The most the reserve may hold: the income and outflows due before the plan's holdings first pay.
 * @param {ProjectionInput} p
 */
export function reserveCap(p) {
  const first = (p.holdings ?? []).flatMap((h) => h.flows.map((f) => f.date)).filter((d) => d > p.start).sort()[0] ?? "9999-12-31";
  const ends = monthEnds(p.start, p.periods).filter((d) => d < first);
  return ends.reduce((s, _, i) => s + p.income.monthly * (1 + (p.income.growth ?? 0)) ** Math.floor(i / 12), 0)
    + (p.outflows ?? []).filter((o) => o.date > p.start && o.date < first).reduce((s, o) => s + o.amount, 0);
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
  let settled = false, rounds = 0, bestSeen = Infinity;
  for (; rounds < (o.maxRounds ?? 50) && !settled; rounds++) {
    const { plan } = withReserve(x, highs, capital);
    // the least capital whose plan worked in any round: rounds that swing can end far above it
    if (plan.ok) bestSeen = Math.min(bestSeen, capital);
    if (!plan.projection) { capital = Math.ceil(capital * 2); history.push(capital); continue; }
    const invested = /** @type {number} */ (plan.allocation.invested);
    const next = Math.ceil(ef + invested * leastScale(plan.projection, 0.5 / Math.max(1, invested)));
    settled = Math.abs(next - capital) < 1;
    capital = next;
    history.push(capital);
  }
  if (!settled && bestSeen < capital) capital = bestSeen;
  // the answer must work as built, with whole lots: raise it until it does
  let { plan, reserve } = withReserve(x, highs, capital), raised = 0;
  for (let step = 1; !plan.ok && raised < 60; raised++, step *= 2) ({ plan, reserve } = withReserve(x, highs, (capital = Math.ceil(capital + step))));
  if (!plan.ok) throw new Error("No capital found that pays this income with whole lots");
  // a plan isn't monotone in its capital (fault-finder P9-01): scan down in 1% steps to 30% below and keep
  // the least capital that works, then search down to the rupee between it and the step below it
  const works = (/** @type {number} */ c) => withReserve(x, highs, c);
  const grid = Array.from({ length: 30 }, (_, k) => Math.ceil(capital * (1 - 0.01 * (k + 1))));
  let least = capital;
  for (const c of grid) { const w = works(c); if (w.plan.ok) { least = c; ({ plan, reserve } = w); } }
  let lo = Math.max(...grid.filter((c) => c < least), Math.ceil(capital * 0.7) - 1);
  // whole lots make small islands that work below a capital that fails, so the step below is searched in
  // tenths before the search to the rupee
  const step = least - lo;
  for (let k = 1; k < 10; k++) {
    const c = Math.ceil(least - (step * k) / 10);
    if (c <= lo) break;
    const w = works(c);
    if (w.plan.ok) { least = c; ({ plan, reserve } = w); k = 0; lo = Math.max(lo, Math.ceil(least - step) - 1); }
  }
  // the search to the rupee runs from the least found down to the tenth below it, which failed
  lo = Math.max(lo, Math.ceil(least - step / 10) - 1);
  for (let i = 0; i < 40 && least - lo > 1; i++) {
    const mid = Math.ceil((lo + least) / 2), w = works(mid);
    if (w.plan.ok) { least = mid; ({ plan, reserve } = w); } else lo = mid;
  }
  const scanned = capital - least;
  capital = least;
  return { capital, reserve, plan, scannedDown: scanned, rounds, settled, raised, history, ...(settled ? {} : { lastTwo: history.slice(-2) }), uses: ["plan.capital-loop", "plan.reserve", "picker.needs-margin", ...(/** @type {string[]} */ (plan.allocation.uses ?? []))] };
}
