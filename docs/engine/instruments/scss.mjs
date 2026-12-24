// @ts-check
// Senior Citizens' Savings Scheme: who may open it, the Rs 30 lakh cap, quarterly interest, extension in
// 3-year blocks, and what happens on the holder's death. Figures come from the registry (scss.*).
import { addMonths, daysBetween, toDay } from "../core/dates.mjs";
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

/**
 * Interest and repayment of one SCSS deposit, on their dates. Interest is paid every 3 months from the
 * opening date (the scheme pays quarterly; fixed calendar payment dates are not modelled), at the opening
 * rate for 5 years. Each extension adds 3 years at the rate on the maturity date, which the caller passes
 * in (default: today's rate, an assumption).
 * @param {{ deposit: number, rate: number, open: string, termYears: number, blockYears: number,
 *           extensions?: number[], closeOn?: string }} x
 *   extensions: the rate for each 3-year block taken; closeOn: the date the account closes early (death)
 * @returns {Array<{ date: string, interest: number, principal: number }>}
 */
export function scssFlows(x) {
  if (!(x.deposit > 0) || !(x.rate >= 0)) throw new Error("SCSS needs a deposit above 0 and a rate of 0 or more");
  toDay(x.open);
  const blocks = [{ years: x.termYears, rate: x.rate }, ...(x.extensions ?? []).map((r) => ({ years: x.blockYears, rate: r }))];
  /** @type {Array<{ date: string, interest: number, principal: number }>} */
  const out = [];
  let start = x.open;
  for (const b of blocks) {
    for (let q = 1; q <= b.years * 4; q++) {
      const prev = addMonths(start, (q - 1) * 3), date = addMonths(start, q * 3);
      if (x.closeOn && x.closeOn < date) {
        if (x.closeOn > prev) out.push({ date: x.closeOn, interest: (x.deposit * b.rate * daysBetween(prev, x.closeOn)) / 365, principal: 0 });
        out.push({ date: x.closeOn, interest: 0, principal: x.deposit });
        return mergeSameDate(out);
      }
      out.push({ date, interest: (x.deposit * b.rate) / 4, principal: 0 });
    }
    start = addMonths(start, b.years * 12);
  }
  out[out.length - 1].principal = x.deposit;
  return out;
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
 * spouse is eligible on that date, and the spouse holds no account of their own; otherwise it closes and is
 * repaid with scheme interest to the date of death.
 * @param {{ joint: boolean, spouseSoleNominee: boolean, spouseEligible: boolean, spouseHasOwnAccount: boolean }} x
 */
export function onDeath(x) {
  if (x.spouseHasOwnAccount) return { outcome: "closed", reason: "Both spouses hold separate accounts, so the deceased's account is closed (para 7(3))" };
  if ((x.joint || x.spouseSoleNominee) && x.spouseEligible) return { outcome: "continued", reason: "The spouse continues the account on the same terms (para 7(2))" };
  return { outcome: "closed", reason: "Repaid to the nominee or legal heirs with interest to the date of death (para 7(2))" };
}
