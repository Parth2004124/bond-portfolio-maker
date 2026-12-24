// @ts-check
// The projection: period by period on actual payment dates (application plan, step 5). Holdings pay their
// own cash flows into one family cash pool; the pool earns the reinvestment rate, pays the income at each
// period end, and pays or gets back tax on its dates. Tax is worked per holder per tax year (April to
// March): TDS when each payer pays, advance tax for holders under 60, the balance at filing and any refund
// later. Cash may never go below zero: a period that would is a shortfall, never borrowing.
//
// Months: a plan starting on the 1st pays first at that month's end; any other start pays first at the
// end of the next month, and that first period earns interest for its actual days.
// "month" is the real model. "year" pays the income once at each year's end and settles that year's tax
// with it; it exists for the hand-worked identity cases and uses the first tax year's rules throughout.
import { addMonths, daysBetween, monthEnds, taxYearOf, taxYearDates, toDay } from "../core/dates.mjs";
import { rulesFor } from "../tax/rules.mjs";
import { ageBand } from "../tax/age.mjs";
import { bestRegime } from "../tax/holder.mjs";
import { tdsForYear, canFileNilDeclaration, advanceTax } from "../tax/tds.mjs";

/**
 * @typedef {{ date: string, interest: number, principal: number }} Flow
 * @typedef {"slabOther" | "seniorDepositInterest"} IncomeKind
 * @typedef {object} Holding
 * @property {string} id
 * @property {string} owner        the holder whose income its interest is
 * @property {Flow[]} flows
 * @property {IncomeKind} taxKind
 * @property {{ id: string, kind: "bond" | "deposit" | "government", security?: string }} [payer]  for TDS; none means no TDS
 * @property {number} [startValue]  what the holding is worth at the start (its price, or face for one bought at par);
 *   default: the principal it still has to repay. Counts in the capital a kept plan must keep
 *
 * @typedef {object} Holder
 * @property {string} id
 * @property {"individual" | "huf"} kind
 * @property {string} [dob]                    sets the age band for each tax year
 * @property {"below60" | "60to79" | "80plus"} [ageBand]  used when there is no date of birth
 * @property {Record<string, number>} [otherIncome]  income outside the plan each tax year, by tax category
 *
 * @typedef {object} TaxSettings
 * @property {any[]} files         tax rules files; a later year with no file uses the latest earlier one
 * @property {number} [balanceLag] months after the tax year ends when the balance is paid (default 4, July)
 * @property {number} [refundLag]  months after the tax year ends when a refund arrives (default 9)
 * @property {number} [maxRounds]  rounds to settle tax and cash together (default 50)
 * @property {"none" | "high"} [firstGuess]  the tax schedule the rounds start from (for the independence test)
 *
 * @typedef {object} ProjectionInput
 * @property {string} start
 * @property {number} periods
 * @property {"month" | "year"} period
 * @property {{ monthly: number, growth?: number, keep: boolean, target?: number }} income
 *   growth: the yearly rise in the income; keep: the money left at the end must be at least the target
 *   (default: the opening cash plus the holdings' value at the start)
 * @property {{ opening: number, rate: number, owners?: Record<string, number> }} pool
 *   rate: effective annual reinvestment rate; owners: each holder's share of the pool and its interest
 * @property {Holding[]} [holdings]
 * @property {Holder[]} [holders]
 * @property {false | TaxSettings} tax
 */

const CASH_EPS = 0.005, KEEP_EPS = 0.001;

/** @param {ProjectionInput} x */
function validate(x) {
  toDay(x.start);
  if (!(Number.isInteger(x.periods) && x.periods >= 1 && x.periods <= 1200)) throw new Error("periods must be a whole number from 1 to 1200");
  if (x.period !== "month" && x.period !== "year") throw new Error('period must be "month" or "year"');
  if (!(x.income.monthly >= 0)) throw new Error("the monthly income must be 0 or more");
  if (!(x.pool.opening >= 0) || !(x.pool.rate > -1)) throw new Error("the opening cash must be 0 or more and the rate above -100%");
  if (x.tax) {
    const owners = x.pool.owners ?? {};
    const share = Object.values(owners).reduce((a, b) => a + b, 0);
    if (Math.abs(share - 1) > 1e-9) throw new Error("the pool's owner shares must add up to 1");
    const ids = new Set((x.holders ?? []).map((h) => h.id));
    for (const id of [...Object.keys(owners), ...(x.holdings ?? []).map((h) => h.owner)]) if (!ids.has(id)) throw new Error(`No holder ${id}`);
  }
}

/**
 * Run the plan. Returns every period's row, whether it works, the first date it ran short, the money left
 * at the end, and the tax for each holder and tax year.
 * @param {ProjectionInput} x
 */
export function project(x) {
  validate(x);
  const yearly = x.period === "year";
  const ends = yearly ? Array.from({ length: x.periods }, (_, k) => addMonths(x.start, 12 * (k + 1))) : monthEnds(x.start, x.periods);
  /** holding flows by the period they arrive in: the first period ending on or after the flow's date */
  /** @type {Array<Array<{ h: Holding, f: Flow }>>} */
  const byPeriod = ends.map(() => []);
  for (const h of x.holdings ?? []) for (const f of h.flows) {
    const k = ends.findIndex((e) => f.date <= e);
    if (k >= 0 && f.date > x.start) byPeriod[k].push({ h, f });
  }
  const uses = x.period === "month" && !x.start.endsWith("-01") ? ["plan.first-period"] : [];
  if (!x.tax) return { ...cash(x, ends, byPeriod, new Map(), 0), rounds: 0, taxByHolderYear: {}, uses };
  const tax = x.tax, max = tax.maxRounds ?? 50;
  let plan = tax.firstGuess === "high" ? highGuess(x, ends) : { at: new Map(), after: 0 }, prev = plan;
  let run = cash(x, ends, byPeriod, plan.at, plan.after), rounds = 0, settled = false;
  while (rounds < max && !settled) {
    rounds++;
    const next = schedule(x, taxFor(x, run.booked), ends);
    settled = maxDiff(next.at, plan.at) + Math.abs(next.after - plan.after) < 0.01;
    prev = plan;
    plan = next;
    run = cash(x, ends, byPeriod, plan.at, plan.after);
  }
  if (x.period === "month") uses.push("plan.tax-balance-date", "plan.refund-lag");
  if (settled) return { ...run, rounds, settled, taxByHolderYear: taxFor(x, run.booked), uses };
  // Tax that flips between two schedules (an amount just at the advance-tax threshold, or at a rebate
  // edge) never settles. The plan then counts as working only if it works under both, the worse of the
  // two is reported, and the page shows both final amounts (required behaviour 1).
  const other = cash(x, ends, byPeriod, prev.at, prev.after);
  const worse = other.final < run.final ? other : run;
  return { ...worse, ok: run.ok && other.ok, rounds, settled, lastTwo: [other.final, run.final], taxByHolderYear: taxFor(x, worse.booked), uses };
}

/** A deliberately wrong first tax schedule: 30% of each period's opening cash interest, paid that period. */
function highGuess(/** @type {ProjectionInput} */ x, /** @type {string[]} */ ends) {
  /** @type {Map<number, number>} */
  const at = new Map();
  ends.forEach((_, k) => at.set(k, 0.3 * x.pool.opening * x.pool.rate / (x.period === "year" ? 1 : 12)));
  return { at, after: 0 };
}

/** @param {Map<number, number>} a @param {Map<number, number>} b */
function maxDiff(a, b) {
  let m = 0;
  for (const k of new Set([...a.keys(), ...b.keys()])) m = Math.max(m, Math.abs((a.get(k) ?? 0) - (b.get(k) ?? 0)));
  return m;
}

/**
 * One pass of the cash model, with the tax payments fixed.
 * @param {ProjectionInput} x @param {string[]} ends @param {Array<Array<{ h: Holding, f: Flow }>>} byPeriod
 * @param {Map<number, number>} taxAt tax paid (+) or refunded (-) in each period @param {number} taxAfter tax still owed after the plan ends
 */
function cash(x, ends, byPeriod, taxAt, taxAfter) {
  const yearly = x.period === "year";
  // whole months earn (1 + rate)^(1/12); a first period that starts mid-month earns for its days
  const firstDays = !yearly && !x.start.endsWith("-01") ? daysBetween(x.start, ends[0]) : 0;
  const growthAt = (/** @type {number} */ k) => yearly ? 1 + x.pool.rate : (1 + x.pool.rate) ** (k === 0 && firstDays ? firstDays / 365 : 1 / 12);
  /** @type {Record<string, Record<string, { slabOther: number, seniorDepositInterest: number, payers: Record<string, { kind: "bond" | "deposit" | "government", security?: string, interest: number }> }>>} */
  const booked = {};
  const book = (/** @type {string} */ holder, /** @type {string} */ date, /** @type {IncomeKind} */ kind, /** @type {number} */ amount, /** @type {Holding["payer"]} */ payer) => {
    const key = yearly ? `${taxYearOf(x.start)}#${date}` : taxYearOf(date);
    const y = ((booked[holder] ??= {})[key] ??= { slabOther: 0, seniorDepositInterest: 0, payers: {} });
    y[kind] += amount;
    if (payer) (y.payers[payer.id] ??= { kind: payer.kind, security: payer.security, interest: 0 }).interest += amount;
  };
  let pool = x.pool.opening, shortfall = -1, minCash = Infinity;
  const rows = [];
  for (let k = 0; k < ends.length; k++) {
    const date = ends[k];
    // a negative balance is a shortfall: it never earns (or owes) interest
    const poolInterest = pool > 0 ? pool * (growthAt(k) - 1) : 0;
    pool += poolInterest;
    if (x.tax) for (const [o, s] of Object.entries(x.pool.owners ?? {})) if (poolInterest) book(o, date, "slabOther", poolInterest * s, undefined);
    let inflow = 0, interest = 0;
    for (const { h, f } of byPeriod[k]) {
      inflow += f.interest + f.principal;
      interest += f.interest;
      if (x.tax && f.interest) book(h.owner, yearly ? date : f.date, h.taxKind, f.interest, h.payer);
    }
    const year = yearly ? k : Math.floor(k / 12);   // the income rises once a year: payments 13 to 24 are year 2's
    const income = (yearly ? 12 : 1) * x.income.monthly * (1 + (x.income.growth ?? 0)) ** year;
    const tax = taxAt.get(k) ?? 0;
    pool += inflow - income - tax;
    if (pool < -CASH_EPS && shortfall < 0) shortfall = k;
    minCash = Math.min(minCash, pool);
    rows.push({ period: k + 1, date, poolInterest, interest, inflow, income, tax, cash: pool });
  }
  const last = ends[ends.length - 1];
  const principalLeft = (x.holdings ?? []).reduce((a, h) => a + h.flows.filter((f) => f.date > last).reduce((s, f) => s + f.principal, 0), 0);
  const final = pool + principalLeft - taxAfter;
  const target = x.income.keep ? (x.income.target ?? x.pool.opening + startValue(x)) : 0;
  const kept = final >= target - KEEP_EPS;
  return { ok: shortfall < 0 && kept, firstShortfall: shortfall < 0 ? null : rows[shortfall].date, minCash, final, target, taxAfterEnd: taxAfter, rows, booked };
}

/** The holdings' value at the start: each one's startValue, or the principal it still has to repay. @param {ProjectionInput} x */
export function startValue(x) {
  return (x.holdings ?? []).reduce((a, h) => a + (h.startValue ?? h.flows.filter((f) => f.date > x.start).reduce((s, f) => s + f.principal, 0)), 0);
}

/**
 * The tax the plan adds for each holder and tax year: tax with the plan's income less tax without it, each
 * under the cheaper regime, and the TDS its payers would cut.
 * @param {ProjectionInput} x @param {Record<string, Record<string, any>>} booked
 */
function taxFor(x, booked) {
  const files = /** @type {TaxSettings} */ (x.tax).files;
  /** @type {Record<string, Record<string, any>>} */
  const out = {};
  for (const h of x.holders ?? []) {
    for (const [key, inc] of Object.entries(booked[h.id] ?? {})) {
      const taxYear = key.split("#")[0], rules = rulesFor(taxYear, files);
      const band = h.kind === "huf" ? undefined : h.dob ? ageBand(h.dob, taxYear).ageBand : h.ageBand;
      const other = h.otherIncome ?? {}, holder = { kind: h.kind, ageBand: band, income: other };
      const merged = { ...other };
      for (const k of /** @type {IncomeKind[]} */ (["slabOther", "seniorDepositInterest"])) if (inc[k]) merged[k] = (merged[k] ?? 0) + inc[k];
      const without = bestRegime(/** @type {any} */ (holder), rules).chosen, withPlan = bestRegime(/** @type {any} */ ({ ...holder, income: merged }), rules).chosen;
      const nil = band ? canFileNilDeclaration({ ageBand: band, estimatedTax: withPlan.tax, totalIncome: withPlan.totalIncome, regime: withPlan.regime }, rules) : false;
      const payers = Object.values(inc.payers).map((p) => ({ kind: p.kind, interest: p.interest, security: p.security }));
      const tds = band ? tdsForYear({ taxYear, holder: { ageBand: band, canFileNilDeclaration: nil }, payers }, rules) : { tds: 0, perPayer: payers.map(() => 0) };
      (out[h.id] ??= {})[key] = { taxYear, added: withPlan.tax - without.tax, total: withPlan.tax, regime: withPlan.regime, ageBand: band,
        tds: tds.tds, tdsByPayer: Object.fromEntries(Object.keys(inc.payers).map((id, i) => [id, tds.perPayer[i]])), nilDeclaration: nil, rulesAssumedFrom: rules.assumedFrom };
    }
  }
  return out;
}

/**
 * Place the tax on its dates. Monthly: each payer's TDS spread over its payments in the year, advance-tax
 * instalments for holders under 60, the balance at filing, a refund later. TDS is credited against the
 * plan's added tax (the holder's other income is assumed to settle its own tax). Yearly: the year's added
 * tax is paid at the year's end.
 * @param {ProjectionInput} x @param {Record<string, Record<string, any>>} taxes @param {string[]} ends
 */
function schedule(x, taxes, ends) {
  const t = /** @type {TaxSettings} */ (x.tax);
  /** @type {Map<number, number>} */
  const at = new Map();
  let after = 0;
  const put = (/** @type {string} */ date, /** @type {number} */ amount) => {
    if (!amount) return;
    const k = ends.findIndex((e) => date <= e);
    if (k < 0) after += amount; else at.set(k, (at.get(k) ?? 0) + amount);
  };
  for (const [hid, years] of Object.entries(taxes)) for (const [key, y] of Object.entries(years)) {
    if (x.period === "year") { put(key.split("#")[1], y.added); continue; }
    // each payer's TDS is cut from its payments in the year, in proportion to their interest
    let cut = 0;
    for (const [payerId, owed] of Object.entries(/** @type {Record<string, number>} */ (y.tdsByPayer))) {
      if (!owed) continue;
      const paid = (x.holdings ?? []).filter((h) => h.owner === hid && h.payer?.id === payerId)
        .flatMap((h) => h.flows.filter((f) => f.interest > 0 && taxYearOf(f.date) === y.taxYear));
      const total = paid.reduce((a, f) => a + f.interest, 0);
      for (const f of paid) put(f.date, (owed * f.interest) / total);
      cut += owed;
    }
    const rules = rulesFor(y.taxYear, t.files), end = taxYearDates(y.taxYear).end;
    const left = y.added - cut;
    const adv = y.ageBand ? advanceTax({ taxYear: y.taxYear, ageBand: y.ageBand, taxAfterTds: left }, rules).instalments : [];
    let advPaid = 0;
    for (const i of adv) { put(i.date, i.amount); advPaid += i.amount; }
    const balance = left - advPaid;
    put(addMonths(end, balance >= 0 ? (t.balanceLag ?? 4) : (t.refundLag ?? 9)), balance);
  }
  return { at, after };
}
