// @ts-check
// The bond picker (application plan, step 6): which bonds to buy, how many whole lots, and in whose name.
// It values every lot after the tax of the holder who would hold it and after expected credit loss, then
// solves a mixed-integer programme under the limits. The solver is passed in (HiGHS in the browser and in
// Node), so the picker itself stays pure.
//
// Limits (registry picker.limits, credit.unverified-limits, picker.sdl-per-state): per bond and per
// issuer as shares of corporate bond money, tightening by band (under Rs 2 lakh, Rs 2 to 10 lakh, from
// Rs 10 lakh). Corporate money is itself chosen by the solver once government paper is in the mix, so it
// solves once per band, with corporate money held inside that band, and keeps the best (required
// behaviour 9). Unverified ratings: 5% per issuer and 10% in all; one state's loans: 20%; both of one
// fixed base, the safe money (blueprint rev 242), which the caller passes in. Central government paper: no limit and no credit loss. From Rs 50 lakh of
// corporate money, whole lots are taken from the linear programme by rounding down and a repair step
// that re-checks every limit (picker.lp-switch).
// Bank FDs (kind "fd", interest paid out each quarter) are options beside the bonds: no corporate limit and
// no credit loss, but each holder's money at one bank is held within deposit insurance (DICGC), principal
// plus one quarter's interest, at the lowest insured principal of that bank's offers (registry dicgc.limit).
// Cash needed by date (fault-finder P9-02): given the plan's needs (income and dated outflows) and the
// fixed inflows beside the picker, the programme also chooses cash held at the start, and on every
// need date the cash from the start, the fixed inflows and the picked lots' flows after tax, each grown to
// that date at the reinvestment rate after tax, must cover the needs to that date. Start cash is limited to
// the needs before the first repayment any option makes, so split and maturities are chosen
// together and the plan can't become a pile of cash (decision 5A; registry picker.cash-needs). Money left
// as cash, at the start or over, counts in the objective at a savings rate (picker.cash-rate), so a T-bill,
// an FD or a short bond is preferred to idle cash where one is on offer; the cash rows grow cash at the
// reinvestment rate after tax, as the projection does, so the two agree on what the money can pay.
import { cashFlows } from "../instruments/bond.mjs";
import { daysBetween, heldMoreThan12Months, taxYearOf } from "../core/dates.mjs";
import { expectedLoss, issuerKey as creditIssuerKey, ratingBand } from "../credit.mjs";
import { insuredPrincipal } from "../instruments/fd.mjs";
import { scssFlows } from "../instruments/scss.mjs";

/**
 * @typedef {object} Offer
 * @property {string} id
 * @property {string} [name]
 * @property {string} issuer
 * @property {string} [isin]
 * @property {"corporate" | "gsec" | "sdl" | "tbill" | "fd" | "scss"} kind  an "fd" is a bank FD paying interest each quarter;
 *   issuer is the bank. An "scss" offer is one holder's SCSS deposit (onlyFor), opened on the purchase date
 * @property {string} [onlyFor]        the one holder who may hold it (an SCSS deposit)
 * @property {string} [state]          for a state loan, the state
 * @property {string} [rating]
 * @property {string} [agency]
 * @property {number} lotFace          face value of one lot, in rupees
 * @property {number} price            clean price per 100 of face
 * @property {number} [accrued]        accrued interest per 100 of face, paid on top of the price
 * @property {number | null} coupon
 * @property {"monthly" | "quarterly" | "semiannual" | "annual" | "maturity"} frequency
 * @property {string} maturity
 * @property {string} [firstCoupon]
 * @property {number} [maxLots]        lots on offer, if limited
 *
 * @typedef {object} PickerHolder
 * @property {string} id
 * @property {"individual" | "huf"} kind
 * @property {Record<string, number>} slabRate   marginal slab rate (with cess) for each tax year; "default" for the rest
 * @property {number} bondGainRate              rate on a listed bond's gain held more than 12 months (with surcharge and cess)
 * @property {number} [money]                    the most this holder may put into bonds
 *
 * @typedef {object} Limits
 * @property {Array<{ from: number, perBond: number, perIssuer: number }>} bands  from: corporate money in rupees
 * @property {{ perIssuer: number, total: number }} unverified
 * @property {number} sdlPerState
 * @property {number} lpFrom          corporate money from which the LP with repair is used
 * @property {number} [dicgc]          deposit insurance per depositor per bank, needed when any offer is an FD
 * @property {number} [minLine]        the smallest holding worth opening, in rupees, for one offer in one holder's name
 *   (registry picker.min-line): a line is either none or at least this much; none when not given
 *
 * @typedef {object} PickerInput
 * @property {Offer[]} offers
 * @property {PickerHolder[]} holders
 * @property {number} money            bond money to spend in all
 * @property {string} settle           purchase date
 * @property {string} horizon          the last date the plan needs money; later maturities are vetoed
 * @property {number} reinvest         effective annual reinvestment rate, before tax
 * @property {Record<string, any>} creditTables
 * @property {number} recovery
 * @property {Limits} limits
 * @property {string} [minRating]      the lowest band allowed, e.g. "A"
 * @property {number} [searchNodes]    a node limit on the whole-lot search, set only by tests (none by default)
 * @property {number} [searchSeconds]  the whole-lot search's time limit (registry picker.mip-gap; 1 second), changed only by tests
 * @property {number} [unverifiedHaircut]  share of cost assumed lost on an unverified bond; unverified bonds are
 *   left out unless this is given, because no default table is borrowed
 * @property {Array<{ date: string, amount: number }>} [needs]  cash the plan pays out on each date, after tax
 * @property {Array<{ date: string, interest: number, principal: number, holder: string }>} [fixedInflows]  cash from
 *   holdings beside the picker (SCSS), interest before tax
 * @property {number} [cashCap]        the most start cash allowed, in place of the needs before the first payment
 * @property {number} [cashRate]       what idle cash earns, before tax, for the objective (registry picker.cash-rate), so
 *   a T-bill, an FD or a short bond is preferred to idle cash
 * @property {number} [capBase]        the base of the unrated and state-loan caps (blueprint rev 242): the money
 *   invested after the emergency fund (retirement model) or the safe part (family model: G-secs, bonds, SCSS
 *   and FDs), fixed by the caller and not moved by the solver's corporate choice; default: the bond money
 */

/**
 * Each holder's FD room at each bank: the lowest insured principal of that bank's FD offers.
 * @param {Array<{ o: Offer, h: PickerHolder }>} cols @param {PickerInput} x
 * @returns {Array<{ holder: string, bank: string, room: number, in: (c: { o: Offer, h: PickerHolder }) => boolean }>}
 */
export function fdRooms(cols, x) {
  /** @type {Map<string, { holder: string, bank: string, room: number, in: (c: { o: Offer, h: PickerHolder }) => boolean }>} */
  const out = new Map();
  for (const c of cols.filter((d) => d.o.kind === "fd")) {
    const key = `${c.h.id}|${c.o.issuer}`, years = daysBetween(x.settle, c.o.maturity) / 365;
    const room = insuredPrincipal({ limit: /** @type {number} */ (x.limits.dicgc), rate: /** @type {number} */ (c.o.coupon), years, kind: "payout" });
    const was = out.get(key);
    if (!was || room < was.room) out.set(key, { holder: c.h.id, bank: c.o.issuer, room, in: (d) => d.o.kind === "fd" && d.h.id === c.h.id && d.o.issuer === c.o.issuer });
  }
  return [...out.values()];
}

/** One key per issuer (ISIN prefix, else the cleaned name). @param {Offer} o */
const issuerKey = (o) => creditIssuerKey(o) ?? o.issuer;
const BAND_ORDER = ["AAA", "AA", "A", "BBB", "BB", "B", "C", "D"];
const rateIn = (/** @type {PickerHolder} */ h, /** @type {string} */ ty) => h.slabRate[ty] ?? h.slabRate.default ?? 0;

// An HUF can't use RBI Retail Direct, which is for individuals, but can buy T-bills and G-secs at the
// auction's average price by a non-competitive bid through an exchange from its own demat account, Rs 10,000
// to Rs 2 crore face per security (registry picker.huf-exchange-bid; Parth's decision on fault-finder P9-04).
// Selling early is not confirmed for it, so such a line is held to maturity, as every pick here is.
export const HUF_BID = { min: 10000, max: 20000000,
  note: "Bought by a non-competitive bid through an exchange from the HUF's own demat account. Check with your broker first that it takes the bid for an HUF, and what it charges. Hold it to maturity: selling early isn't confirmed for an HUF." };
const hufBid = (/** @type {Offer} */ o) => o.kind === "tbill" || o.kind === "gsec";
/** The most lots a column may hold: the lots on offer, the money, and an HUF's exchange-bid ceiling. */
const maxLotsOf = (/** @type {{ o: Offer, h: PickerHolder, cost: number }} */ c, /** @type {number} */ money) =>
  Math.floor(Math.min(c.o.maxLots ?? Infinity, money / c.cost, c.h.kind === "huf" && hufBid(c.o) ? HUF_BID.max / c.o.lotFace : Infinity));
/** The fewest lots a line may hold if held at all: enough to reach the smallest holding (registry picker.min-line). */
export const minLotsOf = (/** @type {{ cost: number }} */ c, /** @type {PickerInput} */ x) =>
  Math.max(1, Math.ceil((x.limits.minLine ?? 0) / c.cost - 1e-9));

/**
 * Why an offer can't be held by this holder in this plan, or null.
 * @param {Offer} o @param {PickerHolder} h @param {PickerInput} x
 */
export function veto(o, h, x) {
  if (!(o.lotFace > 0 && o.price > 0)) return "no price or lot size";
  if (o.maturity <= x.settle) return "already matured";
  if (o.onlyFor && o.onlyFor !== h.id) return "only its own holder may hold it";
  if (o.maturity > x.horizon) return "matures after the last date the plan needs the money";
  if (h.kind === "huf" && o.kind === "sdl") return "an HUF's exchange bid in version 1 covers T-bills and G-secs, not SDLs";
  if (h.kind === "huf" && hufBid(o) && o.lotFace < HUF_BID.min) return `an HUF's exchange bid starts at Rs ${HUF_BID.min.toLocaleString("en-IN")} face, more than one lot here`;
  if (o.kind === "fd" && !((x.limits.dicgc ?? 0) > 0)) return "no deposit insurance limit given for FDs";
  if (o.kind === "corporate") {
    const band = ratingBand(o.rating);
    if (x.minRating && band && BAND_ORDER.indexOf(band) > BAND_ORDER.indexOf(x.minRating)) return `rated below ${x.minRating}`;
    if (unverified(o, x) && x.unverifiedHaircut === undefined) return "rating unverified: no default table for its agency";
  }
  return null;
}

/** @param {Offer} o @param {PickerInput} x */
function unverified(o, x) {
  return o.kind === "corporate" && expectedLoss({ kind: o.kind, rating: o.rating, agency: o.agency, exposure: 1, years: 1 }, x.creditTables, x.recovery).unverified;
}

/**
 * One lot's cash flows before tax: a T-bill repays face at maturity (its discount is the gain); an SCSS
 * deposit pays on the scheme's own quarter dates; anything else pays its coupons.
 * @param {Offer} o @param {string} settle
 * @returns {Array<{ date: string, interest: number, principal: number }>}
 */
export function offerFlows(o, settle) {
  if (o.kind === "tbill") return [{ date: o.maturity, interest: 0, principal: o.lotFace }];
  if (o.kind === "scss") return scssFlows({ deposit: o.lotFace, rate: /** @type {number} */ (o.coupon), open: settle, termYears: 5, blockYears: 3 });
  return cashFlows({ face: o.lotFace, coupon: o.coupon, frequency: o.frequency, maturity: o.maturity, firstCoupon: o.firstCoupon }, settle);
}

/** Cost of one lot. @param {Offer} o */
export const lotCost = (o) => (o.lotFace * (o.price + (o.accrued ?? 0))) / 100;

/**
 * One lot's flows after this holder's tax: interest at their slab rate in its tax year, each coupon in full
 * with no set-off of the accrued interest bought (the costlier reading until a CA confirms; registry
 * picker.accrued-setoff); a gain at maturity on a bond bought below face,
 * held more than 12 months, at the long-term bond rate or slab, whichever costs more (a reading), and at slab
 * otherwise; a T-bill's discount at slab (a reading); a loss on a bond bought above face is not set against
 * interest.
 * @param {Offer} o @param {PickerHolder} h @param {string} settle
 */
export function netFlows(o, h, settle) {
  const flows = offerFlows(o, settle);
  const gain = o.lotFace - (o.lotFace * o.price) / 100;
  return flows.map((f) => {
    const tau = rateIn(h, taxYearOf(f.date));
    let tax = f.interest * tau;
    // a gain held to maturity: as a long-term bond gain or at slab, whichever costs the holder more, until a
    // CA confirms (blueprint rev 242; registry picker.discount-gain)
    if (f.principal > 0 && gain > 0) tax += gain * (o.kind !== "tbill" && heldMoreThan12Months(settle, f.date) ? Math.max(h.bondGainRate, tau) : tau);
    return { date: f.date, amount: f.interest + f.principal - tax };
  });
}

/**
 * Value of one lot to this holder: its flows after tax, each discounted at the reinvestment rate after the
 * holder's tax in its tax year, less its cost and its expected credit loss.
 * @param {Offer} o @param {PickerHolder} h @param {PickerInput} x
 */
export function lotValue(o, h, x) {
  // each flow is discounted at the reinvestment rate after the holder's tax in that flow's tax year
  const pv = netFlows(o, h, x.settle).reduce((a, f) => a + f.amount / (1 + x.reinvest * (1 - rateIn(h, taxYearOf(f.date)))) ** (daysBetween(x.settle, f.date) / 365), 0);
  return pv - lotCost(o) - lotLoss(o, x);
}

/**
 * Expected credit loss on one lot: from its agency's default table, or the haircut for an unverified rating.
 * @param {Offer} o @param {Pick<PickerInput, "settle" | "creditTables" | "recovery" | "unverifiedHaircut">} x
 */
export function lotLoss(o, x) {
  if (o.kind === "fd") return 0;   // held within deposit insurance by the fd_ rows
  const cost = lotCost(o), years = daysBetween(x.settle, o.maturity) / 365;
  const el = expectedLoss({ kind: o.kind, rating: o.rating, agency: o.agency, exposure: cost, years }, x.creditTables, x.recovery);
  return el.unverified ? cost * /** @type {number} */ (x.unverifiedHaircut ?? 0) : /** @type {number} */ (el.loss);
}

/**
 * The holder's yield after tax on one lot: the rate at which the after-tax flows are worth its cost.
 * @param {Offer} o @param {PickerHolder} h @param {string} settle
 */
export function afterTaxYield(o, h, settle) {
  const f = netFlows(o, h, settle), cost = lotCost(o);
  const npv = (/** @type {number} */ r) => f.reduce((a, x) => a + x.amount / (1 + r) ** (daysBetween(settle, x.date) / 365), 0) - cost;
  let lo = -0.5, hi = 1;
  for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (npv(m) > 0) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

/**
 * The cash-needs rows (see the header): for each need date, each column's flows after tax grown to that
 * date per lot, the growth of start cash, what the needs less the fixed inflows come to, and the most start
 * cash allowed. Null when the plan gives no needs.
 * @param {Array<{ o: Offer, h: PickerHolder }>} cols @param {PickerInput} x
 */
/**
 * @typedef {{ rows: Array<{ date: string, a: number[], g: number, rhs: number }>, cap: number, rho: number, firstPayment: string, idleCost: number }} NeedsTable
 */
/** @type {WeakMap<object, { x: PickerInput, nt: NeedsTable }>} */
const NEEDS_CACHE = new WeakMap();

/**
 * @param {Array<{ o: Offer, h: PickerHolder }>} cols @param {PickerInput} x
 * @returns {NeedsTable | null}
 */
export function needsTable(cols, x) {
  const needs = x.needs ?? [];
  if (!needs.length) return null;
  const hit = NEEDS_CACHE.get(cols);
  if (hit && hit.x === x) return hit.nt;
  const nt = needsRows(cols, x, needs);
  NEEDS_CACHE.set(cols, { x, nt });
  return nt;
}

/**
 * @param {Array<{ o: Offer, h: PickerHolder }>} cols @param {PickerInput} x @param {Array<{ date: string, amount: number }>} needs
 * @returns {NeedsTable}
 */
function needsRows(cols, x, needs) {
  const tauMax = Math.max(0, ...x.holders.map((h) => Math.max(...Object.values(h.slabRate))));
  const rho = x.reinvest * (1 - tauMax);
  const grow = (/** @type {string} */ from, /** @type {string} */ to) => (1 + rho) ** (daysBetween(from, to) / 365);
  const flows = cols.map((c) => netFlows(c.o, c.h, x.settle));
  const fixed = (x.fixedInflows ?? []).map((f) => {
    const h = x.holders.find((q) => q.id === f.holder);
    return { date: f.date, amount: f.principal + f.interest * (1 - (h ? rateIn(h, taxYearOf(f.date)) : tauMax)) };
  });
  const dates = [...new Set(needs.map((n) => n.date))].filter((d) => d > x.settle).sort();
  // start cash sits in savings until it is spent, so it grows at the cash rate after tax in these rows; an
  // option's flows are reinvested at the reinvestment rate after tax, as the projection reinvests them
  // (fault-finder P9-02 and P9-03). The projection grows all cash at the reinvestment rate, so a pick that
  // meets these rows has a little to spare there
  const cashRho = (x.cashRate ?? 0.03) * (1 - tauMax);
  const rows = dates.map((t) => ({
    date: t,
    a: flows.map((fl) => fl.filter((f) => f.date <= t).reduce((s, f) => s + f.amount * grow(f.date, t), 0)),
    g: (1 + cashRho) ** (daysBetween(x.settle, t) / 365),
    rhs: needs.filter((n) => n.date <= t).reduce((s, n) => s + n.amount * grow(n.date, t), 0) - fixed.filter((f) => f.date <= t).reduce((s, f) => s + f.amount * grow(f.date, t), 0),
  }));
  // the first repayment any option or fixed inflow makes: before it, coupons alone rarely pay an income
  const first = [...cols.flatMap((c) => offerFlows(c.o, x.settle).filter((f) => f.principal > 0).map((f) => f.date)), ...(x.fixedInflows ?? []).map((f) => f.date)]
    .filter((d) => d > x.settle).sort()[0] ?? "9999-12-31";
  const cap = x.cashCap ?? needs.filter((n) => n.date < first).reduce((s, n) => s + n.amount, 0);
  // a rupee kept as cash to the last need date, against the same rupee at the reinvestment rate
  const last = dates[dates.length - 1] ?? x.settle;
  const idleCost = 1 - ((1 + cashRho) / (1 + rho)) ** (daysBetween(x.settle, last) / 365);
  return { rows, cap, rho, firstPayment: first, idleCost };
}

/**
 * The least start cash that meets every need date with these lots, or Infinity if none within the cap does.
 * @param {NeedsTable | null} nt @param {number[]} lots
 */
export function cashNeeded(nt, lots) {
  if (!nt) return 0;
  let r = 0;
  for (const row of nt.rows) r = Math.max(r, (row.rhs - row.a.reduce((s, v, j) => s + v * lots[j], 0)) / row.g);
  return r <= nt.cap + 0.01 ? r : Infinity;
}

const num = (/** @type {number} */ v) => (Math.abs(v) < 1e-12 ? "0" : v.toPrecision(15));
const term = (/** @type {number} */ c, /** @type {string} */ v) => `${c >= 0 ? "+" : "-"} ${num(Math.abs(c))} ${v}`;

/**
 * The model in CPLEX LP form for one band of corporate money.
 * @param {Array<{ o: Offer, h: PickerHolder, cost: number, value: number, unv: boolean }>} cols
 * @param {PickerInput} x @param {{ lo: number, hi: number, perBond: number, perIssuer: number }} band @param {boolean} integer
 */
function model(cols, x, band, integer) {
  const nt = needsTable(cols, x);
  // with cash needs, money left as cash (start cash R and the rest L) earns only the cash rate, so each of
  // its rupees costs what the reinvestment rate would have earned over the plan (picker.cash-rate)
  const idle = nt ? nt.idleCost : 0;
  const L = ["Maximize", " obj: " + (cols.map((c, j) => term(c.value, `x${j}`)).join(" ") || "0 x0") + (nt ? ` ${term(-idle, "R")} ${term(-idle, "Lc")}` : ""), "Subject To"];
  // money rows are written in units of Rs 10,000, which keeps the solver's numbers near 1
  const U = 1e-4;
  const sum = (/** @type {(c: typeof cols[number]) => boolean} */ f, k = 1) => cols.map((c, j) => (f(c) ? term(c.cost * k * U, `x${j}`) : "")).filter(Boolean).join(" ");
  const corp = (/** @type {typeof cols[number]} */ c) => c.o.kind === "corporate";
  L.push(nt ? ` budget: ${sum(() => true) || "0 x0"} + ${num(U)} R + ${num(U)} Lc = ${num(x.money * U)}` : ` budget: ${sum(() => true) || "0 x0"} <= ${num(x.money * U)}`);
  if (nt) nt.rows.forEach((row, k) => L.push(` need_${k}: ${cols.map((_, j) => term(row.a[j] * U, `x${j}`)).join(" ")} ${term(row.g * U, "R")} >= ${num(row.rhs * U)}`));
  for (const h of x.holders) if (h.money !== undefined) { const s = sum((c) => c.h.id === h.id); if (s) L.push(` hold_${h.id}: ${s} <= ${num(h.money * U)}`); }
  // corporate money as its own variable C keeps every limit row short: amount - share x C <= 0
  const C = sum(corp);
  if (C) {
    L.push(` csum: ${C} - 1 C = 0`);
    for (const id of new Set(cols.filter(corp).map((c) => c.o.id))) L.push(` bond_${safe(id)}: ${sum((c) => corp(c) && c.o.id === id)} ${term(-band.perBond, "C")} <= 0`);
    for (const k of new Set(cols.filter(corp).map((c) => issuerKey(c.o)))) L.push(` iss_${safe(k)}: ${sum((c) => corp(c) && issuerKey(c.o) === k)} ${term(-band.perIssuer, "C")} <= 0`);
  } else if (band.lo > 0) L.push(" band_lo: 0 x0 >= 1");
  const unv = cols.filter((c) => c.unv);
  if (unv.length) {
    L.push(` unv_all: ${sum((c) => c.unv)} <= ${num(x.limits.unverified.total * (x.capBase ?? x.money) * U)}`);
    for (const k of new Set(unv.map((c) => issuerKey(c.o)))) L.push(` unv_${safe(k)}: ${sum((c) => c.unv && issuerKey(c.o) === k)} <= ${num(x.limits.unverified.perIssuer * (x.capBase ?? x.money) * U)}`);
  }
  for (const r of fdRooms(cols, x)) L.push(` fd_${safe(r.holder)}_${safe(r.bank)}: ${sum(r.in)} <= ${num(r.room * U)}`);
  for (const st of new Set(cols.filter((c) => c.o.kind === "sdl").map((c) => c.o.state ?? "?"))) L.push(` sdl_${safe(st)}: ${sum((c) => c.o.kind === "sdl" && (c.o.state ?? "?") === st)} <= ${num(x.limits.sdlPerState * (x.capBase ?? x.money) * U)}`);
  // a line is none or at least the smallest holding (registry picker.min-line): a yes/no variable y per line
  // holds it between its fewest and most lots. The linear programme leaves this out, so its bound stays a bound
  const small = integer ? cols.map((c, j) => ({ j, lo: minLotsOf(c, x), hi: maxLotsOf(c, x.money) })).filter((m) => m.lo > 1 && m.lo <= m.hi) : [];
  for (const m of small) L.push(` mlo_${m.j}: x${m.j} - ${m.lo} y${m.j} >= 0`, ` mhi_${m.j}: x${m.j} - ${m.hi} y${m.j} <= 0`);
  L.push("Bounds");
  // a line whose most lots can't reach the smallest holding can't be held at all
  cols.forEach((c, j) => L.push(` 0 <= x${j} <= ${minLotsOf(c, x) > maxLotsOf(c, x.money) ? 0 : maxLotsOf(c, x.money)}`));
  // a band runs up to Rs 1 below its top, a margin the solver's tolerance can't cross
  if (C) L.push(` ${num(band.lo * U)} <= C <= ${Number.isFinite(band.hi) ? num((band.hi - 1) * U) : "+inf"}`);
  if (nt) L.push(` 0 <= R <= ${Number.isFinite(nt.cap) ? num(nt.cap) : "+inf"}`);
  if (!cols.length) L.push(" 0 <= x0 <= 0");
  if (integer && cols.length) L.push("General", " " + cols.map((_, j) => `x${j}`).join(" "));
  if (small.length) L.push("Binary", " " + small.map((m) => `y${m.j}`).join(" "));
  L.push("End");
  return L.join("\n");
}
const safe = (/** @type {string} */ s) => s.replace(/[^A-Za-z0-9_]/g, "_");

/**
 * The first limit a set of lots breaks, with the columns that could be cut to mend it, or null.
 * @param {Array<{ o: Offer, h: PickerHolder, cost: number, unv: boolean }>} cols
 * @param {number[]} lots @param {PickerInput} x @param {{ lo: number, hi: number, perBond: number, perIssuer: number }} band
 * @returns {null | { limit: string, cut: (c: { o: Offer, h: PickerHolder, unv: boolean }) => boolean }}
 */
export function limitBroken(cols, lots, x, band) {
  const amt = cols.map((c, j) => c.cost * lots[j]), tol = 0.005;
  const total = (/** @type {(c: typeof cols[number]) => boolean} */ f) => cols.reduce((a, c, j) => a + (f(c) ? amt[j] : 0), 0);
  const isCorp = (/** @type {{ o: Offer }} */ c) => c.o.kind === "corporate";
  const C = total(isCorp);
  if (lots.some((n, j) => !Number.isInteger(n) || n < 0 || n > maxLotsOf(cols[j], Infinity))) return { limit: "whole lots on offer", cut: () => true };
  const tiny = lots.findIndex((n, j) => n > 0 && n < minLotsOf(cols[j], x));
  if (tiny >= 0) return { limit: `smallest holding (${cols[tiny].o.id} for ${cols[tiny].h.id})`, cut: (c) => c === cols[tiny] };
  if (total(() => true) > x.money + tol) return { limit: "budget", cut: () => true };
  for (const h of x.holders) if (h.money !== undefined && total((c) => c.h.id === h.id) > h.money + tol) return { limit: `money of ${h.id}`, cut: (c) => c.h.id === h.id };
  // a band runs up to Rs 1 below its top
  if (C > band.hi - 1 + tol) return { limit: "top of the band", cut: isCorp };
  if (C < band.lo - tol) return { limit: "foot of the band", cut: () => false };
  for (const c of cols.filter(isCorp)) {
    if (total((d) => isCorp(d) && d.o.id === c.o.id) > band.perBond * C + tol) return { limit: `one bond (${c.o.id})`, cut: (d) => d.o.id === c.o.id };
    const k = issuerKey(c.o);
    if (total((d) => isCorp(d) && issuerKey(d.o) === k) > band.perIssuer * C + tol) return { limit: `one issuer (${c.o.issuer})`, cut: (d) => isCorp(d) && issuerKey(d.o) === k };
  }
  if (total((c) => c.unv) > x.limits.unverified.total * (x.capBase ?? x.money) + tol) return { limit: "unverified in all", cut: (c) => c.unv };
  for (const c of cols.filter((d) => d.unv)) {
    const k = issuerKey(c.o);
    if (total((d) => d.unv && issuerKey(d.o) === k) > x.limits.unverified.perIssuer * (x.capBase ?? x.money) + tol) return { limit: `unverified issuer (${c.o.issuer})`, cut: (d) => d.unv && issuerKey(d.o) === k };
  }
  for (const r of fdRooms(cols, x)) if (total(r.in) > r.room + tol) return { limit: `deposit insurance (${r.holder} at ${r.bank})`, cut: r.in };
  const nt = needsTable(cols, x);
  if (nt) {
    const cash = cashNeeded(nt, lots);
    if (!Number.isFinite(cash) || total(() => true) + cash > x.money + tol) return { limit: "cash needed by date", cut: () => false };
  }
  for (const c of cols.filter((d) => d.o.kind === "sdl")) {
    if (total((d) => d.o.kind === "sdl" && d.o.state === c.o.state) > x.limits.sdlPerState * (x.capBase ?? x.money) + tol) return { limit: `one state (${c.o.state})`, cut: (d) => d.o.kind === "sdl" && d.o.state === c.o.state };
  }
  return null;
}

/**
 * Does a set of lots keep every limit, budget and band?
 * @param {Parameters<typeof limitBroken>[0]} cols @param {number[]} lots @param {PickerInput} x @param {Parameters<typeof limitBroken>[3]} band
 */
export const keepsLimits = (cols, lots, x, band) => limitBroken(cols, lots, x, band) === null;

/**
 * Whole lots from a fractional or nearly whole answer: round down, then while a limit is broken mend it, by a
 * lot of another corporate bond where a share cap broke because the total fell, else by taking a lot off the
 * lowest-value column that can mend it, then add lots, best value per rupee first, while every
 * limit still holds.
 * @param {Array<{ o: Offer, h: PickerHolder, cost: number, value: number, unv: boolean }>} cols @param {number[]} frac @param {PickerInput} x @param {any} band
 */
export function repair(cols, frac, x, band) {
  const lots = frac.map((v) => Math.floor(v + 1e-6));
  const order = cols.map((_, j) => j).sort((a, b) => cols[a].value / cols[a].cost - cols[b].value / cols[b].cost);
  // a cap on one bond or one issuer is a share of the corporate total, so rounding down can break it by
  // lowering the total; a lot of another corporate bond, best value per rupee first, then mends it by raising
  // the total, where that lot breaks nothing about its own bond or issuer, the budget or the band's top.
  // Cutting comes only when no such lot fits, so the caps don't pull each other down (fault-finder P12-01)
  const isShare = (/** @type {{ limit: string }} */ b) => b.limit.startsWith("one bond") || b.limit.startsWith("one issuer");
  const raise = (/** @type {{ limit: string, cut: (c: any) => boolean }} */ fix) => [...order].reverse().find((k) => {
    if (cols[k].o.kind !== "corporate" || fix.cut(cols[k])) return false;
    const step = lots[k] === 0 ? minLotsOf(cols[k], x) : 1;
    lots[k] += step;
    const after = limitBroken(cols, lots, x, band);
    const ok = after === null || (isShare(after) && !after.cut(cols[k]));
    lots[k] -= step;
    return ok;
  });
  for (let broken = limitBroken(cols, lots, x, band), guard = 0; broken && guard < 100000; broken = limitBroken(cols, lots, x, band), guard++) {
    const fix = broken;
    const up = isShare(fix) ? raise(fix) : undefined;
    if (up !== undefined) { lots[up] += lots[up] === 0 ? minLotsOf(cols[up], x) : 1; continue; }
    const j = order.find((k) => lots[k] > 0 && fix.cut(cols[k]));
    if (j === undefined) return null;
    lots[j]--;
  }
  for (let added = true; added;) {
    added = false;
    for (const j of [...order].reverse()) {
      // a line not yet held starts at its fewest lots (registry picker.min-line), else one lot more
      const step = lots[j] === 0 ? minLotsOf(cols[j], x) : 1;
      lots[j] += step;
      if (keepsLimits(cols, lots, x, band)) added = true; else lots[j] -= step;
    }
  }
  return keepsLimits(cols, lots, x, band) ? lots : null;
}

/**
 * One column per offer and holder that may hold it and is worth buying; the rest with their reasons.
 * @param {PickerInput} x
 */
export function columns(x) {
  /** @type {Array<{ o: Offer, h: PickerHolder, cost: number, value: number, unv: boolean }>} */
  const cols = [];
  /** @type {Array<{ id: string, holder: string, reason: string }>} */
  const excluded = [];
  for (const o of x.offers) for (const h of x.holders) {
    const why = veto(o, h, x);
    if (why) { excluded.push({ id: o.id, holder: h.id, reason: why }); continue; }
    const value = lotValue(o, h, x);
    // with cash needs, an option worth less than cash can still be needed for its dates (a T-bill, an FD)
    if (value > 0 || x.needs?.length) cols.push({ o, h, cost: lotCost(o), value, unv: unverified(o, x) });
    else excluded.push({ id: o.id, holder: h.id, reason: "worth less after tax and credit loss than keeping the money at the reinvestment rate" });
  }
  return { cols, excluded };
}

/**
 * The bands the picker solves in: one per limits band, with the band holding the LP switch split there.
 * @param {Limits} limits
 * @returns {Array<{ lo: number, hi: number, perBond: number, perIssuer: number, lp: boolean }>}
 */
export function bandRuns(limits) {
  const bands = [...limits.bands].sort((a, b) => a.from - b.from), runs = [];
  for (let i = 0; i < bands.length; i++) {
    const b = bands[i], hi = i + 1 < bands.length ? bands[i + 1].from : Infinity;
    if (b.from < limits.lpFrom && hi > limits.lpFrom) {
      runs.push({ lo: b.from, hi: limits.lpFrom, perBond: b.perBond, perIssuer: b.perIssuer, lp: false });
      runs.push({ lo: limits.lpFrom, hi, perBond: b.perBond, perIssuer: b.perIssuer, lp: true });
    } else runs.push({ lo: b.from, hi, perBond: b.perBond, perIssuer: b.perIssuer, lp: b.from >= limits.lpFrom });
  }
  return runs;
}

/**
 * Pick the bonds. Returns the holdings, the money left over (to an FD or cash line, shown as such), the
 * band chosen, and every offer left out with its reason.
 * @param {PickerInput} x
 * @param {{ solve: (lp: string, opts?: any) => any }} highs
 */
export function pickBonds(x, highs) {
  if (!(x.money >= 0)) throw new Error("The bond money must be 0 or more");
  const { cols, excluded } = columns(x), runs = bandRuns(x.limits);
  // Each band's linear programme bounds what its whole lots can reach, so bands are solved best bound first
  // and a band whose bound can't beat the best whole-lot plan found so far is skipped.
  // the whole-lot search stops once the best plan found is within Rs 100 of value of the best possible, or
  // after 2,000 search nodes (registry picker.mip-gap): with two holders' identical columns the proof of the
  // last rupee can take longer than the time limit, which made a plan's build take 20 seconds
  // Each search is capped at 1 second (registry picker.mip-gap). A node limit made HiGHS stop with no lots
  // in hand ("Unknown", every column 0) on every build once corporate bonds were in the pool, and the search
  // run again to 20 seconds took about 17 minutes for one plan, 78 seconds with this limit (25 Dec 2026); a time-limit stop returns the
  // best mix found so far, kept and marked not proven. A node limit is set only when a test asks for one.
  const opts = { output_flag: false, time_limit: x.searchSeconds ?? 1, mip_rel_gap: 1e-6, mip_abs_gap: 100,
    ...(x.searchNodes !== undefined ? { mip_max_nodes: x.searchNodes } : {}) };
  const bounded = runs.filter((b) => b.lo <= x.money).map((band) => {
    const res = highs.solve(model(cols, x, band, false), opts);
    return { band, res, bound: res.Status === "Optimal" ? res.ObjectiveValue : -Infinity };
  }).filter((b) => b.bound > -Infinity).sort((a, b) => b.bound - a.bound);
  /** @type {null | { lots: number[], value: number, band: typeof runs[number], proven: boolean }} */
  let best = null;
  for (const { band, res: lp, bound } of bounded) {
    if (best && bound <= best.value + 1e-6) break;
    const raw0 = cols.map((_, j) => lp.Columns?.[`x${j}`]?.Primal ?? 0);
    let lots = band.lp ? repair(cols, raw0, x, band) : null, proven = false;
    if (!band.lp) {
      const res = highs.solve(model(cols, x, band, true), opts);
      // a time limit or the node limit (HiGHS reports "Unknown") leaves a feasible plan that may not be the
      // best: it is kept, if the solver found one, and marked as not proven (fault-finder P12-01)
      const stopped = ["Time limit reached", "Unknown"].includes(res.Status);
      if (!(res.Status === "Optimal" || stopped)) continue;
      const raw = cols.map((_, j) => res.Columns?.[`x${j}`]?.Primal ?? 0);
      lots = raw.map((v) => Math.round(v));
      // the solver's tolerances can leave a lot a hair off whole, and rounding can then cross a limit
      if (!keepsLimits(cols, lots, x, band)) { lots = repair(cols, raw, x, band); proven = false; } else proven = res.Status === "Optimal";
      // a stop on the node limit can come back with no lots at all (HiGHS gives the objective, every column 0)
      // (fault-finder P12-01): the band is searched again without the node limit, to the time limit, which
      // returns its lots; only if that too gives none does the band's linear programme, rounded down and
      // repaired, stand in. Rounding down can pull every cap down with the total, so the repair is the last resort
      if (stopped && (!lots || !keepsLimits(cols, lots, x, band))) {
        const { mip_max_nodes: _, ...noNodes } = opts;
        const again = highs.solve(model(cols, x, band, true), noNodes);
        const got = cols.map((_, j) => Math.round(again.Columns?.[`x${j}`]?.Primal ?? 0));
        lots = ["Optimal", "Time limit reached"].includes(again.Status) && keepsLimits(cols, got, x, band) ? got : repair(cols, raw0, x, band);
        proven = false;
      }
    }
    if (!lots || !keepsLimits(cols, lots, x, band)) continue;
    const value = lots.reduce((a, n, j) => a + n * cols[j].value, 0);
    if (!best || value > best.value + 1e-9) best = { lots, value, band, proven };
  }
  const lots = best?.lots ?? cols.map(() => 0);
  const holdings = cols.map((c, j) => ({ id: c.o.id, holder: c.h.id, issuer: c.o.issuer, kind: c.o.kind, lots: lots[j], amount: lots[j] * c.cost, value: lots[j] * c.value,
    ...(c.h.kind === "huf" && hufBid(c.o) ? { note: HUF_BID.note } : {}) }))
    .filter((h) => h.lots > 0);
  const spent = holdings.reduce((a, h) => a + h.amount, 0), leftover = x.money - spent;
  // the start cash the needs call for, within the left-over money
  const nt = needsTable(cols, x), cash = nt ? cashNeeded(nt, lots) : 0;
  // money the bonds can't take goes to an FD or cash line, shown with why (required behaviour 5)
  const smallest = Math.min(...cols.map((c) => c.cost));
  const leftoverLine = leftover > 0.005 ? { amount: leftover, to: "FD or cash",
    reason: !cols.length ? "no bond passed the checks" : leftover < smallest ? "less than the smallest lot of any bond that passed the checks" : "the limits per bond, per issuer and per band leave it over" } : null;
  return { holdings, spent, leftover, leftoverLine, value: best?.value ?? 0, band: best?.band ?? null, proven: best?.proven ?? true, excluded,
    ...(nt ? { needsMet: best !== null && Number.isFinite(cash), startCash: Number.isFinite(cash) ? cash : null, cashCap: nt.cap, firstPayment: nt.firstPayment } : {}),
    uses: ["picker.limits", "credit.unverified-limits", "picker.sdl-per-state", "picker.lp-switch", "picker.mip-gap", "credit.recovery", ...((x.limits.minLine ?? 0) > 0 ? ["picker.min-line"] : []), ...(cols.some((c) => c.o.kind === "fd") ? ["dicgc.limit"] : []), ...(cols.some((c) => c.h.kind === "huf" && hufBid(c.o)) ? ["picker.huf-exchange-bid"] : []), ...(nt ? ["picker.cash-needs"] : [])] };
}

/**
 * Corporate bond money by sector, from each offer's own sourced sector; an issuer with none counts as
 * "sector not known", and the count of such issuers comes with it for the one-sector warning
 * (required behaviour 6). No list of sectors is kept in code.
 * @param {Array<{ id: string, amount: number, kind: string }>} holdings
 * @param {Array<Offer & { sector?: { name: string, source: string } }>} offers
 */
export function sectorSummary(holdings, offers) {
  /** @type {Record<string, number>} */
  const bySector = {};
  const unknown = new Set();
  let total = 0;
  for (const h of holdings.filter((q) => q.kind === "corporate")) {
    const o = offers.find((q) => q.id === h.id), name = o?.sector?.name && o.sector.source ? o.sector.name : "sector not known";
    if (name === "sector not known") unknown.add(o ? issuerKey(o) : h.id);
    bySector[name] = (bySector[name] ?? 0) + h.amount;
    total += h.amount;
  }
  const shares = Object.fromEntries(Object.entries(bySector).map(([k, v]) => [k, total ? v / total : 0]));
  return { bySector, shares, unknownIssuers: unknown.size };
}
