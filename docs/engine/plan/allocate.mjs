// @ts-check
// Where the family's money goes (blueprint modules 1, 2 and 6; application plan, step 7), in order: the
// emergency fund first; then the safe part, k years of the first year's income plus the dated outflows
// due within k years, in SCSS first for each holder who may open it and then in government securities,
// listed corporate bonds and FDs as the picker chooses; the rest in a Nifty 50 index fund. Each holder's
// money is theirs (gifts are settled before the plan), so each holder's safe part and equity are their
// share of each. A holder under 60, or an HUF, can't open SCSS; nobody may hold more than its cap.
import { addMonths, toDay } from "../core/dates.mjs";
import { scssEligibleFrom } from "../tax/age.mjs";
import { emergencyFund } from "../protection.mjs";

/**
 * @typedef {object} AllocationHolder
 * @property {string} id
 * @property {"individual" | "huf"} kind
 * @property {string} [dob]
 * @property {"below60" | "60to79" | "80plus"} [ageBand]  used for SCSS only when there is no date of birth
 * @property {number} [share]   their share of the money (default: an even split)
 *
 * @typedef {object} AllocationInput
 * @property {number} capital
 * @property {string} start
 * @property {AllocationHolder[]} holders
 * @property {number} [monthly]          the first year's monthly income; without it the whole of the money is safe
 * @property {number} [k]                years of income the safe part holds (registry plan.safe-years)
 * @property {number} [emergencyMonths]  (registry emergency.months)
 * @property {number} [monthlyExpenses]  for the emergency fund; default: the monthly income
 * @property {Array<{ date: string, amount: number, label: string }>} [outflows]
 * @property {boolean} [useScss]         default true
 * @property {number} [scssCap]          (registry scss.cap)
 * @property {boolean} [useEquity]       default true
 * @property {number} [equityShare]      a fixed share of the invested money in equity, in place of the k-year rule
 * @property {string} [lastNeed]         for a plan that uses its money up, the last date it pays out: an SCSS
 *   deposit that matures after it is vetoed, since its principal would come back too late (maturity-after-need veto)
 * @property {number} [reserve]          cash held in the safe part before SCSS and bonds, to pay the income until
 *   they pay (required behaviour 3); the capital solver sets it
 */

/** Whether a holder may open SCSS on the start date, and why not. @param {AllocationHolder} h @param {string} start */
export function scssOpen(h, start) {
  if (h.kind !== "individual") return { ok: false, why: "an HUF can't open SCSS" };
  if (h.dob) return scssEligibleFrom(h.dob) <= start ? { ok: true } : { ok: false, why: `under 60 on the start date (60 on ${scssEligibleFrom(h.dob)})` };
  if (h.ageBand && h.ageBand !== "below60") return { ok: true, assumed: true };
  return { ok: false, why: "no date of birth, so not known to be 60" };
}

/**
 * Split the capital.
 * @param {AllocationInput} x
 */
export function allocate(x) {
  if (!(x.capital >= 0)) throw new Error("the capital must be 0 or more");
  toDay(x.start);
  if (!x.holders.length) throw new Error("a plan needs at least one holder");
  const shares = x.holders.map((h) => h.share ?? 1 / x.holders.length);
  if (shares.some((s) => !(s >= 0)) || Math.abs(shares.reduce((a, b) => a + b, 0) - 1) > 1e-9) throw new Error("the holders' shares must be 0 or more and add up to 1");
  const k = x.k ?? 7, months = x.emergencyMonths ?? 6, cap = x.scssCap ?? 3000000;
  const uses = ["plan.safe-years", "emergency.months", "scss.cap", "plan.allocation-order"];
  /** @type {string[]} */
  const warnings = [];
  const ef = emergencyFund({ months, monthlyExpenses: x.monthlyExpenses ?? x.monthly ?? 0, capital: x.capital });
  if (!ef.ok && ef.amount > 0) return { ok: false, reason: ef.reason, emergencyFund: ef.amount, uses };
  const invested = x.capital - ef.amount;
  const end = addMonths(x.start, 12 * k);
  const goals = (x.outflows ?? []).filter((o) => o.date > x.start && o.date <= end).reduce((a, o) => a + o.amount, 0);
  const safeNeed = x.monthly === undefined ? invested : k * 12 * x.monthly + goals;
  let safe, equity;
  if (x.equityShare !== undefined) {
    if (!(x.equityShare >= 0 && x.equityShare <= 1)) throw new Error("the equity share must be from 0 to 1");
    equity = invested * x.equityShare;
    safe = invested - equity;
    if (safe < safeNeed - 0.005) warnings.push(`The safe part holds less than ${k} years of income`);
  } else if (x.useEquity === false) {
    safe = invested; equity = 0;
  } else {
    safe = Math.min(invested, safeNeed); equity = invested - safe;
    if (invested < safeNeed - 0.005) warnings.push(`The money doesn't cover ${k} years of income in the safe part, so none goes to equity`);
  }
  // the reserve is cash inside the safe part; if it is larger than the safe part it comes out of equity
  const reserve = Math.min(invested, Math.max(0, x.reserve ?? 0));
  if (reserve > safe) { equity = Math.max(0, equity - (reserve - safe)); safe = reserve; }
  /** @type {Record<string, { money: number, safe: number, cash: number, scss: number, rest: number, equity: number, scssNote?: string }>} */
  const perHolder = {};
  x.holders.forEach((h, i) => {
    const mySafe = safe * shares[i], cash = reserve * shares[i];
    const late = x.lastNeed !== undefined && addMonths(x.start, 60) > x.lastNeed;
    const open = x.useScss === false ? { ok: false, why: "SCSS turned off" } : late ? { ok: false, why: "its 5-year term ends after the plan's last payment, so the deposit would come back too late" } : scssOpen(h, x.start);
    const scss = open.ok ? Math.min(cap, mySafe - cash) : 0;
    if (open.ok && "assumed" in open) warnings.push(`${h.id}: taken as 60 or over from the age band; enter a date of birth to check SCSS`);
    perHolder[h.id] = { money: invested * shares[i], safe: mySafe, cash, scss, rest: mySafe - cash - scss, equity: equity * shares[i], ...(open.ok ? {} : { scssNote: open.why }) };
  });
  const sum = (/** @type {"scss" | "rest"} */ f) => Object.values(perHolder).reduce((a, p) => a + p[f], 0);
  return { ok: true, emergencyFund: ef.amount, invested, safeNeed, safe, reserve, scss: sum("scss"), bondsAndFds: sum("rest"), equity,
    // the base of the unrated and state-loan caps in the family model: the whole safe part (blueprint rev 242)
    capBase: safe, perHolder, warnings, uses };
}
