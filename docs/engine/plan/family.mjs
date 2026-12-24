// @ts-check
// The family plan's projection (application plan, step 7): the allocation's SCSS accounts, the picker's
// bonds, the cash and FD line and the equity sleeve, put together as one projection, so the plan, its
// stress cases and the one-parent case all run through the same month-by-month model.
import { cashFlows } from "../instruments/bond.mjs";
import { scssFlows } from "../instruments/scss.mjs";
import { heldMoreThan12Months, toDay } from "../core/dates.mjs";
import { reachesAge } from "../tax/age.mjs";

/**
 * @typedef {import("./project.mjs").Holding} Holding
 * @typedef {import("./project.mjs").Holder} Holder
 * @typedef {import("./project.mjs").ProjectionInput} ProjectionInput
 * @typedef {import("../picker/bond-picker.mjs").Offer} Offer
 */

/** Whole months from one date to another, counting a part month as a month. @param {string} a @param {string} b */
function monthsTo(a, b) {
  const [y1, m1, d1] = a.split("-").map(Number), [y2, m2, d2] = b.split("-").map(Number);
  return (y2 - y1) * 12 + (m2 - m1) + (d2 > d1 ? 1 : 0);
}

/**
 * How long a plan runs (R1-22): to the youngest individual holder's end age, by default their 100th
 * birthday (registry plan.end-age). An HUF has no end age, so a plan for an HUF alone needs its years.
 * @param {{ start: string, holders: Array<{ id: string, kind: "individual" | "huf", dob?: string }>, endAge?: number }} x
 */
export function planHorizon(x) {
  toDay(x.start);
  const age = x.endAge ?? 100;
  const people = x.holders.filter((h) => h.kind === "individual");
  if (!people.length) throw new Error("An HUF's plan has no end age: give the number of years");
  if (people.some((h) => !h.dob)) throw new Error("The plan's end needs each person's date of birth");
  const ends = people.map((h) => ({ id: h.id, end: reachesAge(/** @type {string} */ (h.dob), age) }));
  const youngest = ends.sort((a, b) => (a.end > b.end ? -1 : 1))[0];
  if (youngest.end <= x.start) throw new Error(`Everyone is ${age} or over on the start date`);
  const months = Math.max(1, monthsTo(x.start, youngest.end));
  return { endDate: youngest.end, youngest: youngest.id, months, years: Math.ceil(months / 12), uses: ["plan.end-age"] };
}

/**
 * The picker's holdings as projection holdings: each lot's cash flows, in its holder's name, with its
 * payer for TDS and, on a bond bought below face and held more than 12 months, the gain at maturity.
 * @param {Array<{ id: string, holder: string, lots: number, amount: number }>} picked @param {Offer[]} offers @param {string} settle
 * @returns {Holding[]}
 */
export function pickToHoldings(picked, offers, settle) {
  return picked.map((p) => {
    const o = offers.find((q) => q.id === p.id);
    if (!o) throw new Error(`No offer ${p.id}`);
    if (o.kind === "scss") return { ...scssHolding(p.holder, p.lots * o.lotFace, settle, /** @type {number} */ (o.coupon)), startValue: p.amount };
    const gainPerLot = Math.max(0, o.lotFace - (o.lotFace * o.price) / 100);
    const flows = o.kind === "tbill"
      ? [{ date: o.maturity, interest: gainPerLot * p.lots, principal: (o.lotFace * o.price * p.lots) / 100 }]
      : cashFlows({ face: o.lotFace, coupon: o.coupon, frequency: o.frequency, maturity: o.maturity, firstCoupon: o.firstCoupon }, settle).map((f) => {
        const long = f.principal > 0 && gainPerLot > 0 && heldMoreThan12Months(settle, f.date);
        // a shorter-held gain at maturity is slab income, booked with the interest
        const short = f.principal > 0 && gainPerLot > 0 && !long ? gainPerLot : 0;
        return { date: f.date, interest: (f.interest + short) * p.lots, principal: (f.principal - short) * p.lots, ...(long ? { gain: gainPerLot * p.lots } : {}) };
      });
    // TDS: a company's interest is cut as bond interest, a bank's as deposit interest, government paper's not at all
    const payer = o.kind === "corporate" ? { id: o.issuer, kind: /** @type {const} */ ("bond") } : o.kind === "fd" ? { id: o.issuer, kind: /** @type {const} */ ("deposit") }
      : { id: o.id, kind: /** @type {const} */ ("government"), security: o.id };
    return { id: `${p.id}@${p.holder}`, owner: p.holder, flows, taxKind: o.kind === "fd" ? "seniorDepositInterest" : "slabOther", payer, issuer: o.issuer, kind: o.kind, startValue: p.amount };
  });
}

/**
 * The SCSS account for a holder, opened on the start date, interest paid quarterly.
 * @param {string} holder @param {number} deposit @param {string} start @param {number} rate @param {number[]} [extensions] each 3-year block's rate
 * @returns {Holding}
 */
export function scssHolding(holder, deposit, start, rate, extensions = []) {
  const spec = { deposit, rate, open: start, termYears: 5, blockYears: 3, extensions };
  return { id: `scss@${holder}`, owner: holder, flows: scssFlows(spec), taxKind: "seniorDepositInterest", payer: { id: `scss-${holder}`, kind: "deposit" }, kind: "scss", scss: spec };
}

/**
 * Put the family plan together as one projection.
 * @param {object} x
 * @param {ReturnType<typeof import("./allocate.mjs").allocate> & { ok: true }} x.allocation
 * @param {string} x.start
 * @param {number} x.months                 how many months the plan runs (see planHorizon)
 * @param {number} x.monthly
 * @param {number} [x.growth]
 * @param {boolean} x.keep
 * @param {number} x.scssRate
 * @param {Holding[]} [x.bonds]             from pickToHoldings, bought on the start date
 * @param {number} x.reinvest               effective annual rate the cash earns
 * @param {number | number[]} x.equityReturn
 * @param {number} [x.k]
 * @param {Holder[]} [x.holders]
 * @param {false | import("./project.mjs").TaxSettings} x.tax
 * @param {Array<{ date: string, amount: number, label: string }>} [x.outflows]
 * @returns {ProjectionInput}
 */
export function familyProjection(x) {
  const a = x.allocation;
  if (!a.ok || !a.perHolder) throw new Error("the allocation must have worked");
  const ids = Object.keys(a.perHolder);
  /** @type {Holding[]} */
  const holdings = [];
  for (const id of ids) if (a.perHolder[id].scss > 0) holdings.push(scssHolding(id, a.perHolder[id].scss, x.start, x.scssRate));
  holdings.push(...(x.bonds ?? []));
  // each holder's safe money not in SCSS or bonds stays as cash (or an FD) in their name
  const cashBy = Object.fromEntries(ids.map((id) => [id, (a.perHolder[id].cash ?? 0) + Math.max(0, a.perHolder[id].rest - (x.bonds ?? []).filter((b) => b.owner === id).reduce((s, b) => s + (b.startValue ?? 0), 0))]));
  const opening = Object.values(cashBy).reduce((s, v) => s + v, 0);
  const owners = Object.fromEntries(ids.map((id) => [id, opening > 0 ? cashBy[id] / opening : a.perHolder[id].money / (a.invested || 1)]));
  const lots = ids.filter((id) => a.perHolder[id].equity > 0).map((id) => ({ holder: id, cost: a.perHolder[id].equity }));
  return {
    start: x.start, periods: x.months, period: "month",
    income: { monthly: x.monthly, growth: x.growth, keep: x.keep },
    pool: { opening, rate: x.reinvest, owners },
    holdings, holders: x.holders, tax: x.tax, outflows: x.outflows,
    ...(lots.length ? { equity: { lots, returns: x.equityReturn, k: x.k ?? 7 } } : {}),
  };
}

