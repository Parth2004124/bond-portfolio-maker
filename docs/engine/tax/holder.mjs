// @ts-check
// Tax for one holder (an individual or an HUF) for one tax year, under one regime or whichever costs less.
// Order of the computation: slab income after deductions, special-rate gains with any unused basic
// exemption set against them, the s.156 rebate on slab tax only, surcharge with marginal relief (capped
// on gains), then cess. Every rule read is listed in `uses`.
import { slabTax, basicExemption } from "./slabs.mjs";

/**
 * @typedef {object} Income  rupees in the tax year; every field defaults to 0
 * @property {number} [salaryOrPension]       taxed as salary, after the standard deduction (individuals only)
 * @property {number} [slabOther]             interest and other income at slab rates
 * @property {number} [seniorDepositInterest] bank, co-operative bank and post office deposit interest (SCSS, FDs), at slab rates
 * @property {number} [equityShort]           listed equity gains, held 12 months or less
 * @property {number} [equityLong]            listed equity gains, held more than 12 months
 * @property {number} [bondLong]              listed bond gains, held more than 12 months
 *
 * @typedef {object} Holder
 * @property {"individual" | "huf"} kind
 * @property {"below60" | "60to79" | "80plus"} [ageBand]  required for an individual
 * @property {boolean} [resident]  defaults to true; version 1 refuses a non-resident
 * @property {Income} income
 * @property {number} [oldRegimeDeductions]  other deductions allowed only in the old regime
 *
 * @typedef {object} TaxResult
 * @property {"new" | "old"} regime
 * @property {number} slabIncome
 * @property {number} totalIncome
 * @property {number} slabTax
 * @property {number} rebate
 * @property {number} gainsTax
 * @property {number} surcharge
 * @property {number} cess
 * @property {number} tax         exact, with cess
 * @property {number} taxRounded  total income and tax rounded to the nearest Rs 10
 * @property {string[]} uses
 */

const FIELDS = ["salaryOrPension", "slabOther", "seniorDepositInterest", "equityShort", "equityLong", "bondLong"];
const BANDS = ["below60", "60to79", "80plus"];

/** @param {Holder} h */
function check(h) {
  if (!h || (h.kind !== "individual" && h.kind !== "huf")) throw new Error("A holder is an individual or an HUF");
  if (h.kind === "individual" && !BANDS.includes(/** @type {string} */ (h.ageBand))) throw new Error(`Unknown age band: ${h.ageBand}`);
  const inc = h.income ?? {};
  for (const [k, v] of Object.entries(inc)) {
    if (!FIELDS.includes(k)) throw new Error(`Unknown income field: ${k}`);
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error(`${k} must be a finite amount of 0 or more`);
  }
  if (h.kind === "huf" && (inc.salaryOrPension ?? 0) > 0) throw new Error("An HUF has no salary or pension");
  const d = h.oldRegimeDeductions ?? 0;
  if (!Number.isFinite(d) || d < 0) throw new Error("oldRegimeDeductions must be 0 or more");
}

/**
 * Tax for one holder under one regime.
 * @param {Holder} holder
 * @param {"new" | "old"} regime
 * @param {{ taxYear: string, rules: Record<string, any> }} rulesFile
 * @returns {TaxResult}
 */
export function taxUnder(holder, regime, rulesFile) {
  check(holder);
  if (regime !== "new" && regime !== "old") throw new Error(`Unknown regime: ${regime}`);
  const R = rulesFile.rules, uses = new Set();
  const use = (/** @type {string} */ id) => { uses.add(`tax.${rulesFile.taxYear}.${id}`); return R[id].value; };
  if (holder.resident === false && use("residents-only")) throw new Error("Version 1 plans for resident holders only");
  const exact = compute(holder, regime, use, false);
  const rounded = compute(holder, regime, use, true);
  return { ...exact, taxRounded: rounded.tax, uses: [...uses].sort() };
}

/**
 * @param {Holder} holder
 * @param {"new" | "old"} regime
 * @param {(id: string) => any} use
 * @param {boolean} round
 * @param {number} [cut] rupees of income to remove, slab income first (for surcharge relief at a threshold)
 * @returns {Omit<TaxResult, "taxRounded" | "uses">}
 */
function compute(holder, regime, use, round, cut = 0) {
  const inc = holder.income ?? {};
  const g = (/** @type {keyof Income} */ k) => inc[k] ?? 0;
  const individual = holder.kind === "individual";
  const band = individual ? /** @type {"below60"|"60to79"|"80plus"} */ (holder.ageBand) : "huf";
  const rules = { "new.slabs": { value: use("new.slabs") }, "old.exemption": { value: use("old.exemption") }, "old.slabs": { value: use("old.slabs") } };
  const r10 = (/** @type {number} */ x) => (round ? Math.round(x / use("rounding")) * use("rounding") : x);

  // Slab income after deductions.
  const salary = g("salaryOrPension");
  const std = salary > 0 ? Math.min(salary, use("standard-deduction")[regime]) : 0;
  const senior = g("seniorDepositInterest");
  const seniorDed = regime === "old" && individual && band !== "below60" && senior > 0 ? Math.min(senior, use("senior-deposit-deduction")) : 0;
  const other = regime === "old" ? (holder.oldRegimeDeductions ?? 0) : 0;
  let slabIncome = Math.max(0, salary - std + g("slabOther") + senior - seniorDed - other);

  // Special-rate gains, after the 1.25 lakh equity exemption.
  const eqL = use("gains.equity-long"), bdL = use("gains.bond-long"), eqS = use("gains.equity-short");
  let gains = { equityLong: g("equityLong"), bondLong: g("bondLong"), equityShort: g("equityShort") };
  if (cut > 0) {   // income at a surcharge threshold: take the cut off in the order of the reading (gains first)
    let left = cut;
    for (const k of use("surcharge.relief-cut-order")) {
      if (k === "slab") { const t = Math.min(left, slabIncome); slabIncome -= t; left -= t; }
      else { const t = Math.min(left, gains[/** @type {keyof typeof gains} */ (k)]); gains[/** @type {keyof typeof gains} */ (k)] -= t; left -= t; }
    }
  }
  let gainsGross = gains.equityLong + gains.bondLong + gains.equityShort;
  if (round) {   // total income rounded to the nearest Rs 10; the difference goes to slab income, or the largest gain
    const diff = r10(slabIncome + gainsGross) - (slabIncome + gainsGross);
    if (slabIncome + diff >= 0 && (slabIncome > 0 || gainsGross === 0)) slabIncome += diff;
    else { const k = /** @type {keyof typeof gains} */ (Object.keys(gains).reduce((a, b) => (gains[/** @type {keyof typeof gains} */ (b)] > gains[/** @type {keyof typeof gains} */ (a)] ? b : a))); gains[k] = Math.max(0, gains[k] + diff); }
    gainsGross = gains.equityLong + gains.bondLong + gains.equityShort;
  }
  const totalIncome = slabIncome + gainsGross;
  /** @type {Record<string, number>} */
  const taxable = { equityLong: Math.max(0, gains.equityLong - eqL.exemption), bondLong: Math.max(0, gains.bondLong - bdL.exemption), equityShort: gains.equityShort };
  const rate = { equityLong: eqL.rate, bondLong: bdL.rate, equityShort: eqS };
  if (gainsGross > 0) {
    let shortfall = Math.max(0, basicExemption(regime, band, rules) - slabIncome);
    for (const k of use("gains.unused-exemption-order")) { const t = Math.min(shortfall, taxable[k]); taxable[k] -= t; shortfall -= t; }
  }
  const gainsTax = Object.keys(taxable).reduce((a, k) => a + taxable[k] * rate[/** @type {keyof typeof rate} */ (k)], 0);

  // Slab tax and the rebate, which offsets slab tax only.
  const sTax = slabTax(slabIncome, regime, band, rules);
  let rebate = 0;
  if (individual) {
    const rb = use(regime === "new" ? "rebate.new" : "rebate.old");
    if (gainsGross > 0) use("rebate.slab-tax-only");
    if (totalIncome <= rb.limit) rebate = Math.min(rb.max, sTax);
    else if (rb.marginalRelief) {
      if (gainsGross > 0) use("rebate.relief-with-gains");   // costliest reading: no relief
      else rebate = Math.max(0, sTax - (totalIncome - rb.limit));
    }
  }
  const normal = sTax - rebate;

  // Surcharge by total income, capped on gains, with marginal relief at each threshold.
  const tiers = use(regime === "new" ? "surcharge.new" : "surcharge.old");
  let s = 0, threshold = 0;
  // a paisa of tolerance: the relief step below re-computes the tax at the threshold, where floating-point
  // subtraction can leave income a hair above it, which must not count as crossing it again
  for (const [t, r] of tiers) if (totalIncome > t + 0.01) { s = r; threshold = t; }
  let surcharge = 0;
  if (s > 0) {
    const sg = gainsTax > 0 ? Math.min(s, use("surcharge.gains-cap")) : s;
    surcharge = normal * s + gainsTax * sg;
    const atT = compute(holder, regime, use, round, cut + (totalIncome - threshold));
    const ceiling = atT.slabTax - atT.rebate + atT.gainsTax + atT.surcharge + (totalIncome - threshold);
    if (normal + gainsTax + surcharge > ceiling) surcharge = Math.max(0, ceiling - normal - gainsTax);
  }
  const cess = (normal + gainsTax + surcharge) * use("cess");
  const tax = r10(normal + gainsTax + surcharge + cess);
  return { regime, slabIncome, totalIncome, slabTax: sTax, rebate, gainsTax, surcharge, cess, tax };
}

/**
 * Tax under both regimes and the cheaper one. An HUF may also choose either regime.
 * @param {Holder} holder
 * @param {{ taxYear: string, rules: Record<string, any> }} rulesFile
 */
export function bestRegime(holder, rulesFile) {
  const n = taxUnder(holder, "new", rulesFile), o = taxUnder(holder, "old", rulesFile);
  const chosen = o.tax < n.tax ? o : n;
  return { chosen, new: n, old: o };
}

/**
 * The tax the plan adds: tax with the extra income less tax without it, each under its own cheaper regime.
 * @param {Holder} holder  the holder's other income
 * @param {Income} extra   what the plan adds
 * @param {{ taxYear: string, rules: Record<string, any> }} rulesFile
 */
export function addedTax(holder, extra, rulesFile) {
  const merged = { ...holder.income };
  for (const [k, v] of Object.entries(extra)) merged[/** @type {keyof Income} */ (k)] = (merged[/** @type {keyof Income} */ (k)] ?? 0) + /** @type {number} */ (v);
  const without = bestRegime(holder, rulesFile), withPlan = bestRegime({ ...holder, income: merged }, rulesFile);
  return { added: withPlan.chosen.tax - without.chosen.tax, without, withPlan };
}
