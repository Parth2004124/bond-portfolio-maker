// @ts-check
// Bonds, G-secs, SDLs and T-bills: cash flows on their real dates, price from an effective annual
// yield and back, duration, convexity and exact repricing. Yields are effective annual throughout;
// quoted yields are converted on the way in.
import { addMonths, daysBetween, toDay, planYear } from "../core/dates.mjs";

/** Coupons a year for each frequency name. */
export const PER_YEAR = Object.freeze({ monthly: 12, quarterly: 4, semiannual: 2, annual: 1, maturity: 0 });

/**
 * @typedef {object} Bond
 * @property {number} face            face value in rupees (per lot or in all)
 * @property {number | null} coupon   coupon rate a year; null when not known
 * @property {keyof typeof PER_YEAR} frequency
 * @property {string} maturity        ISO date of the last payment
 * @property {string} [firstCoupon]   ISO date of the first coupon, if the schedule doesn't run back from maturity
 *
 * @typedef {{ date: string, interest: number, principal: number }} Flow
 */

/** @param {Bond} b */
function checkBond(b) {
  if (!b || !(b.face > 0)) throw new Error("A bond needs a face value above 0");
  if (!(b.frequency in PER_YEAR)) throw new Error(`Unknown coupon frequency: ${b.frequency}`);
  if (b.coupon === null || b.coupon === undefined) throw new Error("The coupon is not known: use couponRange for a flagged bond");
  if (!Number.isFinite(b.coupon) || b.coupon < 0) throw new Error("The coupon must be 0 or more");
  toDay(b.maturity);
}

/**
 * Every payment after the settlement date, on its date. Coupon dates run back from maturity in whole
 * periods (or forward from the first coupon when one is given); each coupon is face x coupon / periods.
 * @param {Bond} b
 * @param {string} settle  payments on or before this date are excluded
 * @returns {Flow[]}
 */
export function cashFlows(b, settle) {
  checkBond(b);
  toDay(settle);
  if (b.maturity <= settle) return [];
  const n = PER_YEAR[b.frequency];
  if (n === 0) return [{ date: b.maturity, interest: 0, principal: b.face }];
  const step = 12 / n, each = (b.face * /** @type {number} */ (b.coupon)) / n;
  /** @type {string[]} */
  const dates = [];
  if (b.firstCoupon) {
    for (let k = 0; ; k++) { const d = addMonths(b.firstCoupon, k * step); if (d >= b.maturity) break; if (d > settle) dates.push(d); }
    dates.push(b.maturity);
  } else {
    for (let k = 0; ; k++) { const d = addMonths(b.maturity, -k * step); if (d <= settle) break; dates.unshift(d); }
  }
  return dates.map((date) => ({ date, interest: each, principal: date === b.maturity ? b.face : 0 }));
}

/**
 * Times to each flow in years. "act365" counts days on a 365-day basis, as platform yields to maturity do.
 * "periods" counts coupon periods (k + w) / n, where w is the part of the current period still to run, as
 * G-sec and SDL yields do; with it a bond priced on a coupon date at its own coupon is worth exactly par.
 * @param {Flow[]} flows
 * @param {string} settle
 * @param {{ basis?: "act365" | "periods", perYear?: number }} [opts]
 */
export function times(flows, settle, opts = {}) {
  const basis = opts.basis ?? "act365";
  if (basis === "act365") return flows.map((f) => daysBetween(settle, f.date) / 365);
  const n = opts.perYear;
  if (basis !== "periods" || !n) throw new Error('basis is "act365", or "periods" with perYear');
  const first = flows[0].date, prev = addMonths(first, -12 / n);
  const w = daysBetween(settle, first) / daysBetween(prev, first);
  return flows.map((_, k) => (k + w) / n);
}

/**
 * Price (dirty, with accrued interest) of future flows at an effective annual yield.
 * @param {Flow[]} flows
 * @param {string} settle
 * @param {number} y
 * @param {{ basis?: "act365" | "periods", perYear?: number }} [opts]
 */
export function priceAt(flows, settle, y, opts) {
  if (!(y > -1)) throw new Error("The yield must be above -100%");
  if (!flows.length) return 0;
  const ts = times(flows, settle, opts);
  return flows.reduce((a, f, i) => a + (f.interest + f.principal) / (1 + y) ** ts[i], 0);
}

/**
 * The effective annual yield at which the flows are worth the price.
 * @param {Flow[]} flows
 * @param {string} settle
 * @param {number} price
 * @param {{ basis?: "act365" | "periods", perYear?: number }} [opts]
 */
export function yieldFromPrice(flows, settle, price, opts) {
  if (!flows.length || !(price > 0)) throw new Error("Need future flows and a price above 0");
  let lo = -0.99, hi = 10;
  if (priceAt(flows, settle, hi, opts) > price || priceAt(flows, settle, lo, opts) < price) throw new Error("No yield between -99% and 1000% gives that price");
  for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (priceAt(flows, settle, m, opts) > price) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

/**
 * Macaulay and modified duration (years), convexity, and the exact price after the yield rises or falls
 * by 1 point. The point is moved on the yield as it is quoted: on the effective annual yield for a bond
 * on the "act365" basis, and on the half-yearly quoted yield for one on the "periods" basis with two
 * coupons a year (so 7.26% quoted becomes 8.26% quoted, 8.43% effective). `shiftOn` says which.
 * @param {Flow[]} flows
 * @param {string} settle
 * @param {number} y  effective annual yield
 * @param {{ basis?: "act365" | "periods", perYear?: number }} [opts]
 */
export function riskMeasures(flows, settle, y, opts) {
  const p = priceAt(flows, settle, y, opts);
  if (!(p > 0)) throw new Error("No future flows to measure");
  const ts = times(flows, settle, opts);
  let mac = 0, conv = 0;
  flows.forEach((f, i) => {
    const t = ts[i], pv = (f.interest + f.principal) / (1 + y) ** t;
    mac += t * pv; conv += t * (t + 1) * pv;
  });
  mac /= p;
  const quotedHalfYearly = opts?.basis === "periods" && opts.perYear === 2;
  const shifted = (/** @type {number} */ d) => (quotedHalfYearly ? fromSemiannual(toSemiannual(y) + d) : y + d);
  return { price: p, macaulay: mac, modified: mac / (1 + y), convexity: conv / (p * (1 + y) ** 2),
    priceUp1: priceAt(flows, settle, shifted(0.01), opts), priceDown1: priceAt(flows, settle, shifted(-0.01), opts),
    shiftOn: quotedHalfYearly ? "half-yearly quoted yield" : "effective annual yield" };
}

/**
 * Interest and principal by plan year, counting a payment on an anniversary in the year it ends.
 * @param {Flow[]} flows
 * @param {string} start
 * @param {number} years
 */
export function byPlanYear(flows, start, years) {
  const interest = new Array(years + 1).fill(0), principal = new Array(years + 1).fill(0);
  for (const f of flows) {
    const t = planYear(start, f.date);
    if (t >= 1 && t <= years) { interest[t] += f.interest; principal[t] += f.principal; }
  }
  return { interest, principal };
}

/**
 * A T-bill's effective annual yield from its price: (face / price)^(365 / days) - 1. RBI's quoted
 * discount yield is never used as is.
 * @param {{ face: number, price: number, days: number }} t
 */
export function tbillYield(t) {
  if (!(t.face > 0 && t.price > 0 && t.price <= t.face && t.days > 0 && t.days <= 364)) throw new Error("A T-bill needs a price at or below face and 1 to 364 days");
  return { discount: t.face - t.price, effectiveYield: (t.face / t.price) ** (365 / t.days) - 1 };
}

/** A yield quoted with half-yearly compounding, as effective annual. @param {number} y */
export function fromSemiannual(y) { return (1 + y / 2) ** 2 - 1; }

/** An effective annual yield as a half-yearly quoted yield. @param {number} y */
export function toSemiannual(y) { return 2 * (Math.sqrt(1 + y) - 1); }

/**
 * For a bond whose coupon is not known: the coupons to test, from yield - 1 point to yield + 1 point, so
 * the page can show its after-tax yield as a range instead of assuming coupon = yield.
 * @param {number} offerYield
 */
export function couponRange(offerYield) {
  return { flagged: "coupon not known", coupons: [Math.max(0, offerYield - 0.01), offerYield, offerYield + 0.01] };
}
