// Shared bits for the picker tests: HiGHS loaded once, a test default table, the registry's limits, and
// fictional offers (made-up issuers, not any platform's listings).
import loadHighs from "../../docs/highs.mjs";
import { readFileSync } from "node:fs";

export const highs = await loadHighs({ locateFile: (/** @type {string} */ f) => new URL(`../../docs/${f}`, import.meta.url).pathname });
const reg = JSON.parse(readFileSync(new URL("../../docs/data/assumptions.json", import.meta.url), "utf8")).entries;
const val = (/** @type {string} */ id) => reg.find((/** @type {any} */ e) => e.id === id).value;
export const LIMITS = { bands: val("picker.limits"), unverified: val("credit.unverified-limits"), sdlPerState: val("picker.sdl-per-state"), lpFrom: val("picker.lp-switch") };
/** A test table, not a real study: only the 3-year AA, A and BBB points are the blueprint's CRISIL FY2026 figures. */
export const TABLES = { CRISIL: { agency: "CRISIL", asOf: "FY2026", points: { AA: [[1, 0.0005], [3, 0.0014]], A: [[3, 0.0058]], BBB: [[3, 0.0197]] } } };
export const base = (/** @type {any} */ more = {}) => ({ settle: "2026-12-24", horizon: "2035-12-31", reinvest: 0.07394, creditTables: TABLES, recovery: 0.3, limits: LIMITS, ...more });
export const corp = (/** @type {string} */ id, /** @type {string} */ issuer, /** @type {number} */ coupon, /** @type {string} */ maturity, /** @type {any} */ more = {}) =>
  ({ id, issuer, kind: "corporate", rating: "CRISIL AA", agency: "CRISIL", lotFace: 10000, price: 100, coupon, frequency: "monthly", maturity, ...more });
export const holder = (/** @type {string} */ id, /** @type {number} */ rate, /** @type {any} */ more = {}) => ({ id, kind: "individual", slabRate: { default: rate }, bondGainRate: rate > 0 ? 0.13 : 0, ...more });
