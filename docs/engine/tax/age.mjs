// @ts-check
// Age bands for tax and SCSS eligibility, worked out from the date of birth for each tax year.
import { taxYearDates } from "../core/dates.mjs";

/** @param {string} iso */
function checkDob(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new Error(`Not an ISO date of birth: ${iso}`);
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) throw new Error(`Date of birth ${iso} is not a real date`);
}

/** @param {string} iso @param {number} years @param {number} days */
function shift(iso, years, days = 0) {
  checkDob(iso);
  const [y, m, d] = iso.split("-").map(Number);
  const t = Date.UTC(y + years, m - 1, d) + days * 86400000;   // 29 Feb in a common year rolls to 1 Mar
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * The date a person reaches an age for tax purposes: the day before that birthday (the 1 April rule;
 * a reading for the CA to confirm).
 * @param {string} dob
 * @param {number} age
 */
export function reachesAge(dob, age) {
  return shift(dob, age, -1);
}

/**
 * Age band for a tax year: below60, 60to79 or 80plus. A person is in a band if they reach its age at any
 * time in the tax year.
 * @param {string} dob
 * @param {string} taxYear
 * @returns {{ ageBand: "below60" | "60to79" | "80plus", uses: string[] }}
 */
export function ageBand(dob, taxYear) {
  const { end } = taxYearDates(taxYear);
  const band = reachesAge(dob, 80) <= end ? "80plus" : reachesAge(dob, 60) <= end ? "60to79" : "below60";
  return { ageBand: band, uses: [`tax.${taxYear}.age.day-before-birthday`] };
}

/**
 * The first date a person may open SCSS: the 60th birthday (the scheme's own age rule, not the tax rule).
 * @param {string} dob
 */
export function scssEligibleFrom(dob) {
  return shift(dob, 60);
}
