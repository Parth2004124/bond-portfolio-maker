// @ts-check
// Senior Citizens' Savings Scheme: who may open it, the Rs 30 lakh cap, quarterly interest, extension in
// 3-year blocks, and what happens on the holder's death. Figures come from the registry (scss.*).
import { addDays, addMonths, daysBetween, toDay } from "../core/dates.mjs";
import { scssEligibleFrom } from "../tax/age.mjs";

/**
 * May this person open an SCSS account on this date? Individuals aged 60 or over only (the scheme's
 * 55-59 retiree and defence routes are not modelled in version 1); not an HUF.
 * @param {{ kind: "individual" | "huf", dob?: string, resident?: boolean }} person
 * @param {string} date
 */
export function canOpen(person, date) {
  if (person.kind !== "individual") return { ok: false, reason: "An HUF can't hold SCSS" };
  if (person.resident === false) return { ok: false, reason: "Non-residents can't open SCSS" };
  if (!person.dob) return { ok: false, reason: "Date of birth needed" };
  const from = scssEligibleFrom(person.dob);
  return date >= from ? { ok: true, from } : { ok: false, reason: `Eligible from ${from}`, from };
}

/**
 * The most a holder may still put in: the cap less what they already hold (a joint account counts in full
 * against its first holder).
 * @param {number} cap
 * @param {number} alreadyHeld
 */
export const room = (cap, alreadyHeld) => Math.max(0, cap - alreadyHeld);

/** The next calendar-quarter start (1 Jan, 1 Apr, 1 Jul or 1 Oct) strictly after a date. @param {string} iso */
export function nextQuarterStart(iso) {
  const [y, m] = iso.split("-").map(Number);
  const q = Math.floor((m - 1) / 3) * 3 + 4;   // month after this quarter
  return q > 12 ? `${y + 1}-01-01` : `${y}-${String(q).padStart(2, "0")}-01`;
}

/**
 * The first working day on or after a date. Saturdays and Sundays move to the Monday; bank and
 * post-office holidays are not modelled (registry: scss.payment-dates).
 * @param {string} iso
 */
export function firstWorkingDay(iso) {
  const dow = new Date(iso + "T00:00:00Z").getUTCDay();
  return dow === 6 ? addDays(iso, 2) : dow === 0 ? addDays(iso, 1) : iso;
}

/**
 * Interest and repayment of one SCSS deposit, on their dates (SCSS 2019, para 5(2)): interest runs from
 * the date of deposit to 31 March, 30 June, 30 September and 31 December, and is paid on the first
 * working day of April, July, October and January. A full calendar quarter earns a quarter of the
 * yearly rate; a part quarter (the first, the last, or one split by an extension's new rate) earns the
 * rate for its days over 365 (a reading: scss.broken-period). At maturity the last part quarter's
 * interest is paid with the deposit. Each extension adds 3 years at the rate on its maturity date, which
 * the caller passes in (default: today's rate, an assumption).
 *
 * On the holder's death (closeOn) the scheme rate runs to the date of death, then the Post Office
 * Savings Account rate runs until the account is repaid (para 7(2)); repayment comes after a claim
 * period, an assumption the caller passes in (scss.claim-days, scss.savings-rate). Interest not yet paid
 * by the date of death, and the deposit, arrive on the repayment date. At maturity, interest not yet paid
 * (including a quarter whose payday would fall after maturity) comes with the deposit.
 * @param {{ deposit: number, rate: number, open: string, termYears: number, blockYears: number,
 *           extensions?: number[], closeOn?: string, afterDeath?: { savingsRate: number, claimDays: number } }} x
 * @returns {Array<{ date: string, interest: number, principal: number }>}
 */
export function scssFlows(x) {
  if (!(x.deposit > 0) || !(x.rate >= 0)) throw new Error("SCSS needs a deposit above 0 and a rate of 0 or more");
  toDay(x.open);
  const rates = [x.rate, ...(x.extensions ?? [])];
  /** block boundaries: the opening date, then each maturity date */
  const bounds = [x.open];
  for (let b = 0; b < rates.length; b++) bounds.push(addMonths(x.open, 12 * (x.termYears + b * x.blockYears)));
  const maturity = bounds[bounds.length - 1];
  const dies = x.closeOn !== undefined && x.closeOn > x.open && x.closeOn < maturity;
  if (dies && !x.afterDeath) throw new Error("Closing on death needs afterDeath: the savings rate and the claim period");
  const end = dies ? /** @type {string} */ (x.closeOn) : maturity;
  /** interest earned from a to b, split where the rate changes @param {string} a @param {string} b */
  const earned = (a, b) => {
    let sum = 0;
    for (let k = 0; k < rates.length; k++) {
      const s = a > bounds[k] ? a : bounds[k], e = b < bounds[k + 1] ? b : bounds[k + 1];
      if (e > s) sum += (x.deposit * rates[k] * daysBetween(s, e)) / 365;
    }
    return sum;
  };
  const rateOn = (/** @type {string} */ d) => rates[Math.max(0, bounds.findIndex((b, k) => k > 0 && d < b) - 1)];
  /** @type {Array<{ date: string, interest: number, principal: number }>} */
  const out = [];
  let from = x.open, owed = 0;
  while (from < end) {
    const qEnd = nextQuarterStart(from), to = qEnd < end ? qEnd : end;
    const wholeQuarter = from.endsWith("-01") && ["01", "04", "07", "10"].includes(from.slice(5, 7)) && to === qEnd && rateOn(from) === rateOn(addDays(qEnd, -1));
    const interest = wholeQuarter ? (x.deposit * rateOn(from)) / 4 : earned(from, to);
    if (to === qEnd && firstWorkingDay(qEnd) < end) out.push({ date: firstWorkingDay(qEnd), interest, principal: 0 });
    else owed += interest;
    from = to;
  }
  if (!dies) {
    out.push({ date: maturity, interest: owed, principal: x.deposit });
  } else {
    const ad = /** @type {{ savingsRate: number, claimDays: number }} */ (x.afterDeath);
    const repay = addDays(end, ad.claimDays);
    out.push({ date: repay, interest: owed + (x.deposit * ad.savingsRate * ad.claimDays) / 365, principal: x.deposit });
  }
  return mergeSameDate(out.filter((f) => f.interest !== 0 || f.principal !== 0));
}

/** @param {Array<{ date: string, interest: number, principal: number }>} f */
function mergeSameDate(f) {
  /** @type {typeof f} */
  const out = [];
  for (const x of f) {
    const last = out[out.length - 1];
    if (last && last.date === x.date) { last.interest += x.interest; last.principal += x.principal; } else out.push({ ...x });
  }
  return out;
}

/**
 * What happens to an SCSS account when its holder dies (SCSS 2019, para 7(2) and 7(3), via the research
 * dossier, Module 6). The spouse may continue it only if it is joint or the spouse is the sole nominee, the
 * spouse is eligible on that date, and the spouse holds no account of their own; otherwise it closes: scheme interest to the
 * date of death, then savings-account interest until it is repaid (scssFlows with closeOn).
 * @param {{ joint: boolean, spouseSoleNominee: boolean, spouseEligible: boolean, spouseHasOwnAccount: boolean }} x
 */
export function onDeath(x) {
  if (x.spouseHasOwnAccount) return { outcome: "closed", reason: "Both spouses hold separate accounts, so the deceased's account is closed (para 7(3))" };
  if ((x.joint || x.spouseSoleNominee) && x.spouseEligible) return { outcome: "continued", reason: "The spouse continues the account on the same terms (para 7(2))" };
  return { outcome: "closed", reason: "Repaid to the nominee or legal heirs: scheme interest to the date of death, then Post Office Savings Account interest until repayment (para 7(2))" };
}
