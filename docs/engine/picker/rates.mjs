// @ts-check
// Each holder's marginal tax rates for the picker, from the tax engine, and the loop that repeats the pick
// until those rates settle (required behaviour 2): a holder's rate depends on the interest the pick gives
// them, and the pick depends on the rate.
import { bestRegime } from "../tax/holder.mjs";
import { rulesFor } from "../tax/rules.mjs";
import { ageBand } from "../tax/age.mjs";
import { taxYearDates, taxYearOf } from "../core/dates.mjs";
import { pickBonds } from "./bond-picker.mjs";
import { cashFlows } from "../instruments/bond.mjs";

const STEP = 1000;

/**
 * Rates for one holder in one tax year, each under the holder's cheaper regime. slab: the tax the plan's own
 * interest adds, per rupee of it (with no plan interest yet, the rate on the next Rs 1,000). The rate on
 * the next rupee alone would misvalue a holder pushed just past the Rs 12 lakh line, where it is 104%
 * though the plan's interest as a whole still leaves money after tax, and the pick would flip between
 * buying and not buying (registry picker.rate-method). bondGain: the rate on the next Rs 1,000 of long-term
 * bond gain on top of the plan's interest.
 * @param {import("../plan/project.mjs").Holder} h @param {string} taxYear @param {number} planInterest @param {any[]} files
 */
export function marginalRates(h, taxYear, planInterest, files) {
  const rules = rulesFor(taxYear, files);
  const band = h.kind === "huf" ? undefined : h.dob ? ageBand(h.dob, taxYear).ageBand : h.ageBand;
  const income = { ...(h.otherIncome ?? {}) };
  income.slabOther = (income.slabOther ?? 0) + planInterest;
  const tax = (/** @type {Record<string, number>} */ inc) => bestRegime(/** @type {any} */ ({ kind: h.kind, ageBand: band, income: inc }), rules).chosen.tax;
  const base = tax(income), without = tax({ ...income, slabOther: income.slabOther - planInterest });
  return {
    slab: planInterest > 0 ? (base - without) / planInterest : (tax({ ...income, slabOther: income.slabOther + STEP }) - base) / STEP,
    bondGain: (tax({ ...income, bondLong: (income.bondLong ?? 0) + STEP }) - base) / STEP,
  };
}

/**
 * Pick the bonds with each holder's money fixed, each valued at their own rates (marginalRates), repeated
 * until the rates move by less than 0.1 point (at most 20 rounds). Use it inside a fixed split between
 * holders: across holders, pickForFamily (family.mjs) searches the split. With rounds that don't settle,
 * the last pick comes back with usable: false and both of the last two rate sets, for the page to say why;
 * it is never shown as the plan.
 * @param {Omit<import("./bond-picker.mjs").PickerInput, "holders"> & { holders: Array<{ tax: import("../plan/project.mjs").Holder, money?: number }>, files: any[], maxRounds?: number }} x
 * @param {{ solve: (lp: string, opts?: any) => any }} highs
 */
export function pickWithTax(x, highs) {
  // every tax year from the purchase to the last maturity the plan can hold
  const last = [x.horizon, ...x.offers.map((o) => o.maturity)].filter((d) => d <= x.horizon).sort().at(-1) ?? x.settle;
  /** @type {string[]} */
  const years = [];
  for (let y = taxYearDates(taxYearOf(x.settle)).startYear; y <= taxYearDates(taxYearOf(last)).startYear; y++) years.push(`${y}-${String((y + 1) % 100).padStart(2, "0")}`);
  /** @param {Record<string, Record<string, number>>} planned */
  const ratesFor = (planned) => x.holders.map(({ tax: h }) => {
    /** @type {Record<string, number>} */
    const slab = {};
    let bondGain = 0;
    for (const y of years) {
      const r = marginalRates(h, y, planned[h.id]?.[y] ?? 0, x.files);
      slab[y] = r.slab;
      bondGain = Math.max(bondGain, r.bondGain);
    }
    return { slab, bondGain };
  });
  let rates = ratesFor({}), prev = rates, pick, rounds = 0, settled = false;
  const max = x.maxRounds ?? 20;
  while (!settled && rounds < max) {
    rounds++;
    const holders = x.holders.map((h, i) => ({ id: h.tax.id, kind: h.tax.kind, money: h.money, slabRate: rates[i].slab, bondGainRate: rates[i].bondGain }));
    pick = pickBonds({ ...x, holders }, highs);
    /** @type {Record<string, Record<string, number>>} */
    const planned = {};
    for (const hold of pick.holdings) {
      const o = /** @type {import("./bond-picker.mjs").Offer} */ (x.offers.find((q) => q.id === hold.id));
      // a T-bill's discount is slab income in its maturity's tax year
      const flows = o.kind === "tbill" ? [{ date: o.maturity, interest: o.lotFace * (1 - o.price / 100) }]
        : cashFlows({ face: o.lotFace, coupon: o.coupon, frequency: o.frequency, maturity: o.maturity, firstCoupon: o.firstCoupon }, x.settle);
      for (const f of flows) (planned[hold.holder] ??= {})[taxYearOf(f.date)] = (planned[hold.holder][taxYearOf(f.date)] ?? 0) + f.interest * hold.lots;
    }
    const next = ratesFor(planned);
    settled = next.every((r, i) => Math.abs(r.bondGain - rates[i].bondGain) < 0.001 && years.every((y) => Math.abs(r.slab[y] - rates[i].slab[y]) < 0.001));
    prev = rates;
    rates = next;
  }
  // a pick whose rates didn't settle is never the plan: usable is false and the page shows why
  return { ...pick, rounds, settled, usable: settled, rates: Object.fromEntries(x.holders.map((h, i) => [h.tax.id, prev[i]])), ...(settled ? {} : { lastTwoRates: [prev, rates] }) };
}
