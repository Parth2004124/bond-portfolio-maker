// @ts-check
// The Nifty 50 index-fund sleeve (blueprint module 5): lots bought on a date at a cost, valued by an index
// level that grows at the plan's equity return, and sold oldest lot first to refill the safe part. A lot
// held more than 12 months is long-term: sold after the same date one year on (fault-finder P8-01; a lot
// bought on 31 Jan 2027 and sold on 31 Jan 2028 is short-term, leap year or not). Its gain is taxed by the
// tax engine as a long-term equity gain, an earlier sale's as a short-term one.
import { daysBetween, heldMoreThan12Months, toDay } from "../core/dates.mjs";

/**
 * @typedef {object} Lot
 * @property {string} [holder]   whose lot it is (needed when tax is modelled)
 * @property {string} [bought]   purchase date; default the plan's start
 * @property {number} cost       what was paid for it
 * @property {number} [value]    what it is worth at the plan's start; default its cost
 *
 * @typedef {{ holder: string | undefined, bought: string, cost: number, units: number }} HeldLot
 * @typedef {{ holder: string | undefined, bought: string, units: number, proceeds: number, cost: number, gain: number, long: boolean, days: number }} Sale
 */

/** The equity return for plan year y (0 = the first): a fixed rate, or a list by year whose last entry repeats. @param {number | number[]} r @param {number} y */
export function returnFor(r, y) {
  if (typeof r === "number") return r;
  if (!Array.isArray(r) || r.length === 0) throw new Error("equity returns must be a rate or a list of rates by year");
  return r[Math.min(y, r.length - 1)];
}

/**
 * Lots as units of an index that stands at 1 on the plan's start.
 * @param {Lot[]} lots @param {string} start
 * @returns {HeldLot[]}
 */
export function openLots(lots, start) {
  return lots.map((l) => {
    if (!(l.cost >= 0) || !((l.value ?? l.cost) >= 0)) throw new Error("an equity lot needs a cost and value of 0 or more");
    const bought = l.bought ?? start;
    toDay(bought);
    if (bought > start) throw new Error("an equity lot must be bought on or before the plan's start");
    return { holder: l.holder, bought, cost: l.cost, units: l.value ?? l.cost };
  });
}

/** Is a lot bought on one date and sold on another long-term? Sold after the same date a year on. @param {string} bought @param {string} sold */
export const isLongTerm = (bought, sold) => heldMoreThan12Months(bought, sold);

/**
 * Sell lots, oldest first, for gross proceeds of `amount` at index level `level`. With `longOnly`, lots
 * that would be short-term are left alone. Changes `lots` in place unless `dryRun`.
 * @param {HeldLot[]} lots @param {number} amount @param {string} date @param {number} level
 * @param {{ longOnly?: boolean, dryRun?: boolean }} [opts]
 * @returns {{ sales: Sale[], proceeds: number }}
 */
export function sellOldestFirst(lots, amount, date, level, opts = {}) {
  if (!(amount >= 0) || !(level > 0)) throw new Error("a sale needs an amount of 0 or more and a level above 0");
  const order = lots.map((l, i) => ({ l, i })).sort((a, b) => (a.l.bought < b.l.bought ? -1 : a.l.bought > b.l.bought ? 1 : a.i - b.i));
  /** @type {Sale[]} */
  const sales = [];
  let left = amount;
  for (const { l } of order) {
    if (left <= 1e-9) break;
    const days = daysBetween(l.bought, date), long = isLongTerm(l.bought, date);
    if (l.units <= 1e-12 || (opts.longOnly && !long)) continue;
    const units = Math.min(l.units, left / level), proceeds = units * level, cost = (l.cost * units) / l.units;
    sales.push({ holder: l.holder, bought: l.bought, units, proceeds, cost, gain: proceeds - cost, long, days });
    if (!opts.dryRun) { l.cost -= cost; l.units -= units; }
    left -= proceeds;
  }
  return { sales, proceeds: amount - Math.max(0, left) };
}

/** What the lots are worth at an index level. @param {HeldLot[]} lots @param {number} level */
export const lotsValue = (lots, level) => lots.reduce((a, l) => a + l.units * level, 0);
