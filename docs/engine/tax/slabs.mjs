// @ts-check
// Tax on slab-rate income, before rebate, surcharge and cess.

/**
 * Tax on an amount under a list of bands, each [upper edge or null, rate], starting at `from`.
 * @param {number} income
 * @param {Array<[number | null, number]>} bands
 * @param {number} [from]
 */
export function bandTax(income, bands, from = 0) {
  let tax = 0, lo = from;
  for (const [hi, rate] of bands) {
    const top = hi === null ? Infinity : hi;
    if (top <= lo) continue;
    if (income > lo) tax += (Math.min(income, top) - lo) * rate;
    lo = top;
  }
  return tax;
}

/**
 * Slab tax for one holder.
 * @param {number} income  slab-rate income after deductions
 * @param {"new" | "old"} regime
 * @param {"below60" | "60to79" | "80plus" | "huf"} band  "huf" for an HUF
 * @param {Record<string, {value: any}>} rules
 */
export function slabTax(income, regime, band, rules) {
  if (regime === "new") return bandTax(income, rules["new.slabs"].value);
  const ex = rules["old.exemption"].value[band];
  if (ex === undefined) throw new Error(`Unknown age band: ${band}`);
  return bandTax(income, rules["old.slabs"].value, ex);
}

/**
 * The income on which slab tax starts: the basic exemption.
 * @param {"new" | "old"} regime
 * @param {"below60" | "60to79" | "80plus" | "huf"} band
 * @param {Record<string, {value: any}>} rules
 */
export function basicExemption(regime, band, rules) {
  if (regime === "new") return rules["new.slabs"].value[0][1] === 0 ? rules["new.slabs"].value[0][0] : 0;
  return rules["old.exemption"].value[band];
}
