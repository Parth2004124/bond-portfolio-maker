// @ts-check
// Splitting the bond money between holders (fault P7-01). Valuing each holder at one rate makes the
// programme linear, so it would put all free money on whichever holder looks cheaper and flip the next
// round. Instead an outer search sets each holder's amount; inside a fixed split the rate loop
// (pickWithTax) settles; and every split is scored by the tax engine itself on the final pick. Only a
// settled pick can be the plan.
import { pickWithTax } from "./rates.mjs";
import { lotCost, lotLoss } from "./bond-picker.mjs";
import { cashFlows } from "../instruments/bond.mjs";
import { daysBetween, heldMoreThan12Months, taxYearDates, taxYearOf } from "../core/dates.mjs";
import { bestRegime, taxUnder } from "../tax/holder.mjs";
import { rulesFor } from "../tax/rules.mjs";
import { ageBand } from "../tax/age.mjs";

/** Each holder's total income at which the new regime's rebate stops (s.156): the cliff the split search aims under. */
const REBATE_LINE = 1200000;

/**
 * A holder's other income as the new regime's rebate test counts it in the first tax year: salary or
 * pension after the standard deduction, gains included (fault-finder note on P7-01).
 * @param {FamilyInput} x @param {FamilyInput["holders"][number]["tax"]} h
 */
export function otherTotal(x, h) {
  const income = h.otherIncome ?? {};
  if (!Object.values(income).some((v) => v > 0)) return 0;
  const y = taxYearOf(x.settle), band = h.kind === "huf" ? undefined : h.dob ? ageBand(h.dob, y).ageBand : (h.ageBand ?? "below60");
  return taxUnder(/** @type {any} */ ({ kind: h.kind, ageBand: band, income }), "new", rulesFor(y, x.files)).totalIncome;
}

/**
 * @typedef {import("./bond-picker.mjs").Offer} Offer
 * @typedef {Parameters<typeof pickWithTax>[0]} FamilyInput
 */

/**
 * The income a pick gives each holder in each tax year, by tax category: coupons (less accrued interest
 * bought) and a T-bill's discount at slab, a gain below face held more than 12 months as a long-term bond
 * gain, a shorter one at slab.
 * @param {FamilyInput} x @param {Array<{ id: string, holder: string, lots: number }>} holdings
 */
export function incomeByYear(x, holdings) {
  /** @type {Record<string, Record<string, { slabOther: number, bondLong: number }>>} */
  const out = {};
  for (const h of holdings) {
    const o = /** @type {Offer} */ (x.offers.find((q) => q.id === h.id));
    const add = (/** @type {string} */ date, /** @type {"slabOther" | "bondLong"} */ k, /** @type {number} */ v) => {
      const y = ((out[h.holder] ??= {})[taxYearOf(date)] ??= { slabOther: 0, bondLong: 0 });
      y[k] += v * h.lots;
    };
    const gain = o.lotFace - (o.lotFace * o.price) / 100;
    if (o.kind === "tbill") { add(o.maturity, "slabOther", gain); continue; }
    let accrued = (o.lotFace * (o.accrued ?? 0)) / 100;
    for (const f of cashFlows({ face: o.lotFace, coupon: o.coupon, frequency: o.frequency, maturity: o.maturity, firstCoupon: o.firstCoupon }, x.settle)) {
      const off = Math.min(accrued, f.interest);
      accrued -= off;
      add(f.date, "slabOther", f.interest - off);
      if (f.principal > 0 && gain > 0) add(f.date, heldMoreThan12Months(x.settle, f.date) ? "bondLong" : "slabOther", gain);
    }
  }
  return out;
}

/**
 * The tax a pick adds for each holder and tax year, from the tax engine under the cheaper regime.
 * @param {FamilyInput} x @param {Array<{ id: string, holder: string, lots: number }>} holdings
 */
export function addedTax(x, holdings) {
  const inc = incomeByYear(x, holdings);
  /** @type {Record<string, Record<string, number>>} */
  const out = {};
  for (const { tax: h } of x.holders) {
    for (const [y, add] of Object.entries(inc[h.id] ?? {})) {
      const rules = rulesFor(y, x.files), band = h.kind === "huf" ? undefined : h.dob ? ageBand(h.dob, y).ageBand : h.ageBand;
      const other = { ...(h.otherIncome ?? {}) };
      const tax = (/** @type {Record<string, number>} */ i) => bestRegime(/** @type {any} */ ({ kind: h.kind, ageBand: band, income: i }), rules).chosen.tax;
      // a gain held to maturity: as a long-term bond gain or as slab income, whichever costs more (rev 242)
      const asGain = tax({ ...other, slabOther: (other.slabOther ?? 0) + add.slabOther, bondLong: (other.bondLong ?? 0) + add.bondLong });
      const asSlab = tax({ ...other, slabOther: (other.slabOther ?? 0) + add.slabOther + add.bondLong });
      (out[h.id] ??= {})[y] = Math.max(asGain, asSlab) - tax(other);
    }
  }
  return out;
}

/**
 * What a pick is worth to the family: its flows before tax, less the tax the engine says it adds (paid at
 * each tax year's end), less its cost and expected credit loss, all discounted at the reinvestment rate.
 * Money left over counts at its face value.
 * @param {FamilyInput} x @param {Array<{ id: string, holder: string, lots: number }>} holdings
 */
export function familyValue(x, holdings) {
  const df = (/** @type {string} */ d) => (1 + x.reinvest) ** -(daysBetween(x.settle, d) / 365);
  let v = 0;
  for (const h of holdings) {
    const o = /** @type {Offer} */ (x.offers.find((q) => q.id === h.id));
    const flows = o.kind === "tbill" ? [{ date: o.maturity, interest: 0, principal: o.lotFace }]
      : cashFlows({ face: o.lotFace, coupon: o.coupon, frequency: o.frequency, maturity: o.maturity, firstCoupon: o.firstCoupon }, x.settle);
    v += h.lots * (flows.reduce((a, f) => a + (f.interest + f.principal) * df(f.date), 0) - lotCost(o) - lotLoss(o, x));
  }
  for (const years of Object.values(addedTax(x, holdings))) for (const [y, t] of Object.entries(years)) v -= t * df(taxYearDates(y).end);
  return v;
}

/**
 * Pick the bonds for the family, searching the split of money between holders. A holder given money keeps
 * exactly that ceiling; the rest of the money is split among the others. Splits tried: all to one holder,
 * even, and each holder up to their Rs 12 lakh rebate line at the best yield on offer; then moves of 20%,
 * 10%, 5%, 2% and 1% of the money between pairs while any improves the family's value; then each holder
 * set just under the rebate line from the interest their pick actually earns. Each split's pick must
 * settle; a split whose rates don't settle is skipped, never shown.
 * @param {FamilyInput} x @param {{ solve: (lp: string, opts?: any) => any }} highs
 */
export function pickForFamily(x, highs) {
  const fixed = x.holders.filter((h) => h.money !== undefined), free = x.holders.filter((h) => h.money === undefined);
  const freeMoney = Math.max(0, x.money - fixed.reduce((a, h) => a + /** @type {number} */ (h.money), 0));
  /** @type {Map<string, any>} */
  const seen = new Map();
  const evaluate = (/** @type {number[]} */ split) => {
    const key = split.map((v) => Math.round(v)).join(",");
    if (seen.has(key)) return seen.get(key);
    const holders = x.holders.map((h) => (h.money !== undefined ? h : { ...h, money: split[free.indexOf(h)] }));
    const pick = pickWithTax({ ...x, holders }, highs);
    const r = pick.settled ? { pick, split, value: familyValue(x, /** @type {any[]} */ (pick.holdings)) } : null;
    seen.set(key, r);
    return r;
  };
  /** @type {number[][]} */
  const starts = [];
  const n = free.length;
  if (n === 0) starts.push([]);
  else {
    starts.push(free.map(() => freeMoney / n));
    free.forEach((_, i) => starts.push(free.map((__, j) => (i === j ? freeMoney : 0))));
    const best = Math.max(0.0001, ...x.offers.map((o) => (o.coupon ?? 0) / (o.price / 100)));
    free.forEach(({ tax: h }, i) => {
      const room = Math.max(0, REBATE_LINE - otherTotal(x, h));
      const mine = Math.min(freeMoney, room / best), rest = (freeMoney - mine) / Math.max(1, n - 1);
      starts.push(free.map((__, j) => (i === j ? mine : n > 1 ? rest : mine)));
    });
  }
  let best = null;
  for (const s of starts) { const r = evaluate(s); if (r && (!best || r.value > best.value + 1e-6)) best = r; }
  if (best && n > 1) {
    for (const step of [0.2, 0.1, 0.05, 0.02, 0.01].map((f) => f * freeMoney)) {
      for (let improved = true; improved;) {
        improved = false;
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
          if (i === j || best.split[i] < step - 1e-6) continue;
          const s = [...best.split];
          s[i] -= step; s[j] += step;
          const r = evaluate(s);
          if (r && r.value > best.value + 1e-6) { best = r; improved = true; }
        }
      }
    }
  }
  // The rebate line is a cliff, so the best split often puts a holder just under it, closer than a 1% move
  // can reach. For each holder, from the interest per rupee their pick earns, try the amount that puts
  // their highest year's plan interest at the line, and one to five Rs 10,000 steps below it.
  for (let pass = 0; best && n > 1 && pass < 3; pass++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      const h = free[i].tax, mine = best.split[i];
      const inc = incomeByYear(x, best.pick.holdings)[h.id] ?? {};
      const top = Math.max(0, ...Object.values(inc).map((y) => y.slabOther + y.bondLong));
      if (!(mine > 0 && top > 0)) continue;
      const other = otherTotal(x, h);
      const line = Math.floor((((REBATE_LINE - other) / top) * mine) / 10000) * 10000;
      for (const d of [0, 10000, 20000, 30000, 50000]) {
        const target = Math.min(freeMoney, Math.max(0, line - d));
        if (Math.abs(target - mine) < 1) continue;
        const others = freeMoney - target, rest = best.split.reduce((/** @type {number} */ a, /** @type {number} */ v, /** @type {number} */ j) => a + (j === i ? 0 : v), 0);
        const s = best.split.map((/** @type {number} */ v, /** @type {number} */ j) => (j === i ? target : rest > 0 ? (v * others) / rest : others / (n - 1)));
        const r = evaluate(s);
        if (r && r.value > best.value + 1e-6) { best = r; moved = true; }
      }
    }
    if (!moved) break;
  }
  if (!best) return { usable: false, reason: "No split of the money between holders gave a pick whose tax rates settled", tried: seen.size };
  return { usable: true, ...best.pick, split: Object.fromEntries(free.map((h, i) => [h.tax.id, best.split[i]])), familyValue: best.value,
    addedTax: addedTax(x, best.pick.holdings), tried: seen.size, uses: [...best.pick.uses, "picker.split-search"] };
}
