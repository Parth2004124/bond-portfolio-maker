// @ts-check
// Credit: expected loss from the rating agency's own cumulative default rates, the spread over the
// government curve, and what a default of the largest holding would do. Tables are data passed in.

/** Kinds of paper with no expected credit loss. */
export const SOVEREIGN = Object.freeze(["gsec", "tbill", "sdl", "scss", "frsb"]);

/**
 * The band a rating belongs to: AAA, AA, A, BBB, BB, B, C or D. The +/- notch, an agency name in front and
 * an outlook in brackets are dropped. A credit-enhanced or structured rating (CE, SO) keeps its suffix,
 * as "AA(CE)", because it rests on a guarantee or structure and no default table for it has been read.
 * @param {string | null | undefined} rating
 */
export function ratingBand(rating) {
  if (!rating) return null;
  const up = String(rating).toUpperCase();
  const enhanced = /\((CE|SO)\)/.exec(up);
  // "[ICRA]AA+ (Stable)", "CRISIL AA/Stable", "IND AA-/Negative", "CARE A; Stable": drop bracketed agency tags
  // and outlooks, then split on spaces, "/", ";", "," and "|"
  const words = up.replace(/\[.*?\]/g, " ").replace(/\(.*?\)/g, " ").split(/[\s/;,|]+/);
  for (const w of words) { const m = /^(AAA|AA|A|BBB|BB|B|C|D)[+-]?$/.exec(w); if (m) return enhanced ? `${m[1]}(${enhanced[1]})` : m[1]; }
  return null;
}

/** Agency names as written on rating pages, to the names default tables are stored under. */
const AGENCIES = /** @type {Array<[RegExp, string]>} */ ([
  [/^crisil\b/i, "CRISIL"], [/^icra\b/i, "ICRA"], [/^(care|careedge)\b/i, "CARE"], [/^(india ratings|ind-?ra|fitch india)\b/i, "India Ratings"],
  [/^acuit[eé]\b/i, "Acuite"], [/^infomerics\b/i, "Infomerics"], [/^brickwork\b/i, "Brickwork"],
]);

/**
 * The agency's standard name ("Crisil Ratings Limited" becomes "CRISIL"), or the name as given, trimmed.
 * @param {string | null | undefined} name
 */
export function agencyName(name) {
  if (!name) return null;
  const t = String(name).trim();
  for (const [re, std] of AGENCIES) if (re.test(t)) return std;
  return t;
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
  const agency = agencyName(h.agency);
  const byName = Object.fromEntries(Object.entries(tables).map(([k, v]) => [agencyName(k), v]));
  const table = agency ? byName[agency] : undefined;
  if (!table) return { loss: null, defaultRate: null, unverified: true, reason: `no default table loaded for ${agency ?? "an unnamed agency"}` };
  if (band !== "D" && !table.points[band]) return { loss: null, defaultRate: null, unverified: true, reason: `${table.agency} has no default rates for ${band}` };
  if (band === "D") return { loss: h.exposure * (1 - recovery), defaultRate: 1, unverified: false, reason: "in default" };
  const p = cumulativeDefault(table, band, h.years);
  return { loss: h.exposure * p * (1 - recovery), defaultRate: p, unverified: false, reason: `${table.agency} ${band}, ${table.asOf}` };
}

/**
 * @typedef {{ basis: "effective" | "semiannual", points: Array<[number, number]> }} Curve
 *   CCIL's G-sec curve is quoted with half-yearly compounding ("semiannual"); it is converted to effective
 *   annual before any comparison with a bond's effective yield.
 */

/**
 * Effective annual yield on the government curve for a term, interpolated in a straight line between
 * tenor points and flat beyond the ends.
 * @param {Curve} curve
 * @param {number} years
 */
export function curveAt(curve, years) {
  if (!curve || !Array.isArray(curve.points) || !curve.points.length) throw new Error("The curve has no points");
  if (curve.basis !== "effective" && curve.basis !== "semiannual") throw new Error('The curve basis must be "effective" or "semiannual"');
  const pts = [...curve.points].sort((a, b) => a[0] - b[0]);
  let y = pts[pts.length - 1][1];
  if (years <= pts[0][0]) y = pts[0][1];
  else for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    if (years <= x1) { const [x0, y0] = pts[i - 1]; y = y0 + ((y1 - y0) * (years - x0)) / (x1 - x0); break; }
  }
  return curve.basis === "semiannual" ? (1 + y / 2) ** 2 - 1 : y;
}

/** Spread of a bond's effective yield over the government curve at the same term. @param {number} y @param {Curve} curve @param {number} years */
export const spread = (y, curve, years) => y - curveAt(curve, years);

/**
 * The key bonds of one issuer share: the first seven characters of the ISIN (the "INE" prefix and the
 * issuer's code), or, with no ISIN, the issuer's name in lower case without "limited", "ltd", "private"
 * and punctuation.
 * @param {{ isin?: string, issuer?: string }} h
 */
export function issuerKey(h) {
  if (h.isin && /^IN[A-Z0-9]{10}$/.test(h.isin.trim().toUpperCase())) return h.isin.trim().toUpperCase().slice(0, 7);
  if (!h.issuer) return null;
  return "name:" + h.issuer.toLowerCase().replace(/[.,()&'-]/g, " ").replace(/\b(the|limited|ltd|private|pvt|company|co)\b/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * If the largest issuer defaults: every bond of that issuer stops paying while recovery runs, and the
 * recovery share of their capital comes back at the end. Bonds are grouped by issuer (issuerKey), issuers
 * compared on their total exposure; government paper is left out. With a tie, the issuer listed first
 * counts as largest.
 * @param {Array<{ name: string, issuer: string, isin?: string, exposure: number, yearlyIncome: number, kind?: string }>} holdings
 * @param {{ recovery: number, stopYears: number }} a
 */
export function largestIssuerDefault(holdings, a) {
  /** @type {Map<string, { issuer: string, bonds: string[], exposure: number, yearlyIncome: number }>} */
  const by = new Map();
  for (const h of holdings) {
    if (SOVEREIGN.includes(h.kind ?? "")) continue;
    const key = issuerKey(h);
    if (!key) throw new Error(`Holding ${h.name} has no issuer or ISIN`);
    const g = by.get(key) ?? { issuer: h.issuer, bonds: [], exposure: 0, yearlyIncome: 0 };
    g.bonds.push(h.name); g.exposure += h.exposure; g.yearlyIncome += h.yearlyIncome;
    by.set(key, g);
  }
  if (!by.size) return null;
  const big = [...by.values()].reduce((m, g) => (g.exposure > m.exposure ? g : m));
  return { issuer: big.issuer, bonds: big.bonds, incomeLostPerYear: big.yearlyIncome, yearsWithoutIncome: a.stopYears, capitalStuck: big.exposure,
    recovered: big.exposure * a.recovery, lost: big.exposure * (1 - a.recovery) };
}
