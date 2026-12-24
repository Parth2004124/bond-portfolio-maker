// @ts-check
// Credit: expected loss from the rating agency's own cumulative default rates, the spread over the
// government curve, and what a default of the largest holding would do. Tables are data passed in.

/** Kinds of paper with no expected credit loss. */
export const SOVEREIGN = Object.freeze(["gsec", "tbill", "sdl", "scss", "frsb"]);

/**
 * The band a rating belongs to: AAA, AA, A, BBB, BB, B, C or D (the +/- notch, an agency name in front
 * and an outlook in brackets are dropped).
 * @param {string | null | undefined} rating
 */
export function ratingBand(rating) {
  if (!rating) return null;
  const words = String(rating).toUpperCase().replace(/\(.*?\)/g, " ").split(/\s+/);
  for (const w of words) { const m = /^(AAA|AA|A|BBB|BB|B|C|D)[+-]?$/.exec(w); if (m) return m[1]; }
  return null;
}

/**
 * @typedef {{ agency: string, asOf: string, points: Record<string, Array<[number, number]>> }} DefaultTable
 *   points[band] = [[years, cumulative default rate], ...] in rising years
 */

/**
 * Cumulative default probability for a band over t years from the agency's table. Between the table's
 * years it is interpolated in a straight line from (0, 0); beyond the last year it rises in proportion to
 * the years (a planner assumption, shown as such), never above 1.
 * @param {DefaultTable} table
 * @param {string} band
 * @param {number} years
 */
export function cumulativeDefault(table, band, years) {
  const pts = table.points[band];
  if (!pts || !pts.length) throw new Error(`${table.agency} has no default rates for ${band}`);
  if (!(years >= 0)) throw new Error("years must be 0 or more");
  let [x0, y0] = [0, 0];
  for (const [x, y] of pts) {
    if (years <= x) return y0 + ((y - y0) * (years - x0)) / (x - x0);
    [x0, y0] = [x, y];
  }
  return Math.min(1, (y0 * years) / x0);
}

/**
 * Expected credit loss on one holding: exposure x cumulative default to maturity x (1 - recovery).
 * Government paper has none. A rating from an agency whose table isn't loaded is unverified: no table is
 * borrowed from another agency.
 * @param {{ kind: string, rating?: string | null, agency?: string | null, exposure: number, years: number }} h
 * @param {Record<string, DefaultTable>} tables  by agency name
 * @param {number} recovery  share recovered after a default, 0 to 1
 */
export function expectedLoss(h, tables, recovery) {
  if (!(recovery >= 0 && recovery <= 1)) throw new Error("recovery must be between 0 and 1");
  if (SOVEREIGN.includes(h.kind)) return { loss: 0, defaultRate: 0, unverified: false, reason: "government paper" };
  const band = ratingBand(h.rating);
  if (!band) return { loss: null, defaultRate: null, unverified: true, reason: "no rating found" };
  const table = h.agency ? tables[h.agency] : undefined;
  if (!table) return { loss: null, defaultRate: null, unverified: true, reason: `no default table loaded for ${h.agency ?? "an unnamed agency"}` };
  if (band === "D") return { loss: h.exposure * (1 - recovery), defaultRate: 1, unverified: false, reason: "in default" };
  const p = cumulativeDefault(table, band, h.years);
  return { loss: h.exposure * p * (1 - recovery), defaultRate: p, unverified: false, reason: `${table.agency} ${band}, ${table.asOf}` };
}

/**
 * Yield on the government curve for a term, interpolated in a straight line between tenor points and
 * flat beyond the ends.
 * @param {Array<[number, number]>} curve  [[years, yield], ...]
 * @param {number} years
 */
export function curveAt(curve, years) {
  if (!curve.length) throw new Error("The curve has no points");
  const pts = [...curve].sort((a, b) => a[0] - b[0]);
  if (years <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    if (years <= x1) { const [x0, y0] = pts[i - 1]; return y0 + ((y1 - y0) * (years - x0)) / (x1 - x0); }
  }
  return pts[pts.length - 1][1];
}

/** Spread of a bond over the government curve at the same term. @param {number} y @param {Array<[number, number]>} curve @param {number} years */
export const spread = (y, curve, years) => y - curveAt(curve, years);

/**
 * If the largest holding defaults: the yearly income lost while recovery runs, the capital stuck, and the
 * part recovered at the end. Holdings with the same exposure: the first one listed counts as largest.
 * @param {Array<{ name: string, exposure: number, yearlyIncome: number, kind?: string }>} holdings
 * @param {{ recovery: number, stopYears: number }} a
 */
export function largestHoldingDefault(holdings, a) {
  const credit = holdings.filter((h) => !SOVEREIGN.includes(h.kind ?? ""));
  if (!credit.length) return null;
  const big = credit.reduce((m, h) => (h.exposure > m.exposure ? h : m));
  return { name: big.name, incomeLostPerYear: big.yearlyIncome, yearsWithoutIncome: a.stopYears, capitalStuck: big.exposure,
    recovered: big.exposure * a.recovery, lost: big.exposure * (1 - a.recovery) };
}
