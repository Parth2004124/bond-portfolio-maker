// @ts-check
// Calendar arithmetic on ISO dates (YYYY-MM-DD), in UTC days so time zones never move a date.
// Pure: dates are passed in, never read from the clock.

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY = 86400000;

/**
 * Day number (days since 1970-01-01) of an ISO date. Refuses dates that don't exist.
 * @param {string} iso
 */
export function toDay(iso) {
  const m = ISO.exec(iso);
  if (!m) throw new Error(`Not an ISO date: ${iso}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) throw new Error(`${iso} is not a real date`);
  return t / DAY;
}

/** @param {number} day */
export const fromDay = (day) => new Date(day * DAY).toISOString().slice(0, 10);

/** @param {string} iso @param {number} days */
export const addDays = (iso, days) => fromDay(toDay(iso) + days);

/** Days from a to b (positive when b is later). @param {string} a @param {string} b */
export const daysBetween = (a, b) => toDay(b) - toDay(a);

/**
 * Add whole months, keeping the day of the month where it exists and otherwise using the month's last day
 * (31 Jan + 1 month = 28 or 29 Feb).
 * @param {string} iso
 * @param {number} months
 */
export function addMonths(iso, months) {
  toDay(iso);
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12), nm = total - ny * 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${String(ny).padStart(4, "0")}-${String(nm + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** Last day of the month of a date. @param {string} iso */
export function monthEnd(iso) {
  toDay(iso);
  const [y, m] = iso.split("-").map(Number);
  return fromDay(Date.UTC(y, m, 0) / DAY);
}

/**
 * The month ends on which a monthly income is paid. Each payment closes a full calendar month of the plan:
 * a plan starting on the 1st pays first at the end of that month; any other start pays first at the end
 * of the next month, and the days before it earn but pay no income (no short first payment).
 * @param {string} start
 * @param {number} count
 */
export function monthEnds(start, count) {
  toDay(start);
  const out = [];
  let d = start.endsWith("-01") ? monthEnd(start) : monthEnd(addMonths(start.slice(0, 8) + "01", 1));
  for (let i = 0; i < count; i++) { out.push(d); d = monthEnd(addMonths(d.slice(0, 8) + "01", 1)); }
  return out;
}

/**
 * The date of the first monthly payment, for the page to show beside the start date: a start on the 2nd
 * waits until the end of the next month.
 * @param {string} start
 */
export const firstIncomeDate = (start) => monthEnds(start, 1)[0];

/** Years between two dates on a 365-day basis, as used for discounting. @param {string} a @param {string} b */
export const yearFraction = (a, b) => daysBetween(a, b) / 365;

/**
 * Start and end dates of a tax year such as "2026-27".
 * @param {string} taxYear
 */
export function taxYearDates(taxYear) {
  const m = /^(\d{4})-(\d{2})$/.exec(taxYear);
  if (!m || (Number(m[1]) + 1) % 100 !== Number(m[2])) throw new Error(`Not a tax year: ${taxYear}`);
  const y = Number(m[1]);
  return { start: `${y}-04-01`, end: `${y + 1}-03-31`, startYear: y };
}

/** The tax year (1 April to 31 March) that a date falls in. @param {string} iso */
export function taxYearOf(iso) {
  toDay(iso);
  const [y, mo] = iso.split("-").map(Number);
  const s = mo >= 4 ? y : y - 1;
  return `${s}-${String((s + 1) % 100).padStart(2, "0")}`;
}

/**
 * Sum dated amounts by tax year, in date order of the years.
 * @param {Array<{ date: string, amount: number }>} flows
 * @returns {Array<{ taxYear: string, amount: number }>}
 */
export function sumByTaxYear(flows) {
  /** @type {Map<string, number>} */
  const m = new Map();
  for (const f of flows) m.set(taxYearOf(f.date), (m.get(taxYearOf(f.date)) ?? 0) + f.amount);
  return [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([taxYear, amount]) => ({ taxYear, amount }));
}

/**
 * Plan year of a date: year t (from 1) runs from the (t-1)-th anniversary of the start, exclusive, to the
 * t-th, inclusive, so a payment on an anniversary counts in the year it ends.
 * @param {string} start
 * @param {string} iso
 */
export function planYear(start, iso) {
  if (iso <= start) return 0;
  let t = 1;
  while (addMonths(start, 12 * t) < iso) t++;
  return t;
}

/**
 * Whether a sale counts as long-term: held more than 12 months, counted from the purchase date, so a sale
 * on the first anniversary is still short-term and one on the day after is long-term.
 * @param {string} bought
 * @param {string} sold
 */
export function heldMoreThan12Months(bought, sold) {
  return sold > addMonths(bought, 12);
}
