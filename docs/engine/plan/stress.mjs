// @ts-check
// What could go wrong (blueprint modules 5 and 8, the decision engine's worst stress, R1-21 and R1-22;
// application plan, step 7). Each case is a change to a plan's projection, applied to every option
// alike, and is run through the same projection, so its result passes the same checks as the plan.
import { project, startValue } from "./project.mjs";
import { addMonths, toDay } from "../core/dates.mjs";
import { scssFlows } from "../instruments/scss.mjs";
import { returnFor } from "../instruments/equity.mjs";

/**
 * @typedef {import("./project.mjs").ProjectionInput} ProjectionInput
 * @typedef {import("./project.mjs").Holding} Holding
 */

/** Equity returns lower by `points` every year. @param {ProjectionInput} x @param {number} points */
export function equityLower(x, points) {
  if (!x.equity) return x;
  const r = x.equity.returns, years = Math.ceil(x.periods / (x.period === "year" ? 1 : 12));
  return { ...x, equity: { ...x.equity, returns: Array.from({ length: years }, (_, y) => returnFor(r, y) - points) } };
}

/** A fall of `fall` (a share) over the first 12 months, then the plan's own returns. @param {ProjectionInput} x @param {number} fall */
export function equityFallFirstYear(x, fall) {
  if (!x.equity) return x;
  const r = x.equity.returns, years = Math.ceil(x.periods / (x.period === "year" ? 1 : 12));
  return { ...x, equity: { ...x.equity, returns: Array.from({ length: years }, (_, y) => (y === 0 ? -fall : returnFor(r, y))) } };
}

/** Money reinvested at a rate lower by `points`. @param {ProjectionInput} x @param {number} points */
export const reinvestLower = (x, points) => ({ ...x, pool: { ...x.pool, rate: x.pool.rate - points } });

/** Reinvested at a set rate (the table of 5% to 9%). @param {ProjectionInput} x @param {number} rate */
export const reinvestAt = (x, rate) => ({ ...x, pool: { ...x.pool, rate } });

/** An inflation-linked income rising at `g` instead; a flat income is left as it is. @param {ProjectionInput} x @param {number} g */
export const incomeGrowthAt = (x, g) => ((x.income.growth ?? 0) > 0 ? { ...x, income: { ...x.income, growth: g } } : x);

/**
 * The corporate issuer the plan holds most of (by value at the start) defaults on the start date: it pays
 * nothing more, and `recovery` of the principal still owed comes back after `stopYears`.
 * @param {ProjectionInput} x @param {{ recovery: number, stopYears: number }} o
 */
export function largestIssuerDefaults(x, o) {
  const corp = (x.holdings ?? []).filter((h) => h.kind === "corporate" && h.issuer);
  if (!corp.length) return { x, issuer: null };
  /** @type {Map<string, number>} */
  const by = new Map();
  for (const h of corp) by.set(/** @type {string} */ (h.issuer), (by.get(/** @type {string} */ (h.issuer)) ?? 0) + startValue({ ...x, holdings: [h] }));
  const issuer = [...by.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
  const back = addMonths(x.start, 12 * o.stopYears);
  const holdings = (x.holdings ?? []).map((h) => {
    if (h.issuer !== issuer || h.kind !== "corporate") return h;
    const owed = h.flows.filter((f) => f.date > x.start).reduce((a, f) => a + f.principal, 0);
    return { ...h, flows: [{ date: back, interest: 0, principal: owed * o.recovery }] };
  });
  return { x: { ...x, holdings }, issuer };
}

/**
 * One parent from a date (R1-21): the survivor holds everything from then on, so one rebate is lost.
 * The deceased's SCSS account is closed and repaid to the nominee (the survivor), with interest at the
 * scheme rate to the date of death and at the savings rate until the claim is paid; if the survivor may
 * continue it (joint holder or sole nominee, and eligible) it runs on in the survivor's name, unless that
 * would take the survivor past the SCSS cap. The money is reinvested in the cash pool.
 * @param {ProjectionInput} x
 * @param {{ deceased: string, survivor: string, date: string, savingsRate: number, claimDays: number, cap: number, survivorMayContinue?: boolean }} d
 */
export function oneParentFrom(x, d) {
  toDay(d.date);
  /** @type {string[]} */
  const notes = [];
  const scssOf = (/** @type {string} */ id) => (x.holdings ?? []).filter((h) => h.owner === id && h.scss).reduce((a, h) => a + /** @type {any} */ (h.scss).deposit, 0);
  let continued = false;
  if (d.survivorMayContinue) {
    if (scssOf(d.survivor) + scssOf(d.deceased) <= d.cap) continued = true;
    else notes.push("Continuing the SCSS account would take the survivor past the SCSS cap, so it is closed and repaid");
  }
  const holdings = (x.holdings ?? []).map((h) => {
    if (h.owner !== d.deceased || !h.scss || continued) return h;
    return { ...h, flows: scssFlows({ .../** @type {any} */ (h.scss), closeOn: d.date, afterDeath: { savingsRate: d.savingsRate, claimDays: d.claimDays } }) };
  });
  notes.push("The deceased's own other income stops counting after the tax year of death; a family pension isn't modelled");
  return { x: { ...x, holdings, transfers: [...(x.transfers ?? []), { from: d.deceased, to: d.survivor, date: d.date }] }, scssContinued: continued, notes,
    uses: ["scss.savings-rate", "scss.claim-days", "scss.cap", "plan.death-case"] };
}

/**
 * The stress cases for a plan, each run through the projection.
 * @param {ProjectionInput} x
 * @param {{ equityLowerBy?: number, equityFall?: number, reinvestLowerBy?: number, inflationHigh?: number, recovery?: number, stopYears?: number, reinvestTable?: number[] }} [o]
 */
export function stressCases(x, o = {}) {
  const lower = o.equityLowerBy ?? 0.04, fall = o.equityFall ?? 0.59, cut = o.reinvestLowerBy ?? 0.01, infl = o.inflationHigh ?? 0.06;
  const recovery = o.recovery ?? 0.3, stopYears = o.stopYears ?? 3;
  const dflt = largestIssuerDefaults(x, { recovery, stopYears });
  /** @type {Array<{ id: string, label: string, input: ProjectionInput | null, why?: string }>} */
  const cases = [
    { id: "equity-lower", label: `Equity returns ${lower * 100} points lower every year`, input: x.equity ? equityLower(x, lower) : null, why: "no equity in the plan" },
    { id: "equity-fall", label: `A ${fall * 100}% fall in equity over the first 12 months`, input: x.equity ? equityFallFirstYear(x, fall) : null, why: "no equity in the plan" },
    { id: "equity-both", label: "Both together", input: x.equity ? equityFallFirstYear(equityLower(x, lower), fall) : null, why: "no equity in the plan" },
    { id: "reinvest-lower", label: `Money reinvested at ${cut * 100} point lower`, input: reinvestLower(x, cut) },
    { id: "inflation-high", label: `Income rising at ${infl * 100}% a year`, input: (x.income.growth ?? 0) > 0 ? incomeGrowthAt(x, infl) : null, why: "the income is flat" },
    { id: "largest-default", label: `The largest corporate issuer defaults, ${recovery * 100}% recovered after ${stopYears} years`, input: dflt.issuer ? dflt.x : null, why: "no corporate bonds in the plan" },
  ];
  let worst = incomeGrowthAt(reinvestLower(dflt.x, cut), infl);
  if (worst.equity) worst = equityFallFirstYear(worst, fall);
  cases.push({ id: "worst", label: "Worst case: all of the above but the 4-point equity case", input: worst });
  for (const r of o.reinvestTable ?? [0.05, 0.06, 0.07, 0.08, 0.09]) cases.push({ id: `reinvest-${Math.round(r * 1000) / 10}`, label: `Money reinvested at ${Math.round(r * 1000) / 10}%`, input: reinvestAt(x, r) });
  const uses = ["stress.equity-lower", "stress.equity-fall", "stress.reinvest-lower", "stress.inflation-high", "stress.reinvest-table", "credit.recovery", "credit.default-income-stop"];
  return { uses, cases: cases.map((c) => {
    if (!c.input) return { id: c.id, label: c.label, applies: false, why: c.why };
    const r = project(c.input);
    return { id: c.id, label: c.label, applies: true, ok: r.ok, final: r.final, target: r.target, margin: r.final - r.target, minCash: r.minCash, firstShortfall: r.firstShortfall,
      ...(c.id === "largest-default" || c.id === "worst" ? { issuer: dflt.issuer } : {}) };
  }) };
}

