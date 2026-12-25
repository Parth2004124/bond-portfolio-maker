// @ts-check
// One family's case: what the page asks, its defaults, its checks, and keeping it in this browser only
// (Parth's decision 11A: saved in the browser, with export to a file; nothing is sent anywhere).
import { dates } from "../engine/index.mjs";

export const VERSION = 1;
export const STORE_KEY = "family-planner-case-v1";

/**
 * @typedef {{ salaryOrPension?: number, slabOther?: number, seniorDepositInterest?: number, rent?: number }} OtherIncome
 *   rent: rent received in the year, after municipal taxes; taxed after the 30% deduction of s.22(1)(a) of the 2025 Act
 * @typedef {{ id: string, label: string, role: "father" | "mother" | "self", dob: string, otherIncome: OtherIncome, oldRegimeDeductions?: number }} Person
 * @typedef {object} Case
 * @property {number} version
 * @property {"need" | "have"} direction     income wanted -> capital needed, or capital held -> income possible
 * @property {string} start                  first day of the plan
 * @property {Person[]} people
 * @property {{ married: boolean, hufFormedOn?: string }} self
 * @property {{ monthly: number, capital: number, years: number, keep: boolean, growth: number, frequency: "monthly" | "quarterly", margin: number }} goal
 * @property {{ months: number, monthlyExpenses: number, yearlySupport: number, supportYears: number, loans: number, setAside: number,
 *   existingCover: number, shareToOthers: number, yearsToRetirement: number, healthPremium: number, healthRenewal: string }} protect
 * @property {{ route: "parents" | "self" | "huf", useEquity: boolean }} plan  whose name the plan holds the money in, and whether it uses equity
 * @property {string[]} defaults  the fields still at the planner's default; a field leaves the list when it is changed
 * @property {Record<string, number>} overrides  registry figures the family changed in step 8, by id
 */

/** Fields a new case fills in with the planner's defaults, so the page marks each one (fault-finder P11-01). */
export const DEFAULT_FIELDS = ["start", "goal.monthly", "goal.years", "goal.growth", "goal.keep", "goal.frequency", "goal.margin", "protect.months", "protect.monthlyExpenses",
  "protect.yearlySupport", "protect.supportYears", "protect.loans", "protect.setAside", "protect.existingCover", "protect.shareToOthers", "protect.yearsToRetirement",
  "protect.healthPremium", "protect.healthRenewal", "plan.route", "plan.useEquity"];
export const ROLES = /** @type {const} */ (["father", "mother", "self"]);

/** The first day of the month after `today`. @param {string} today */
export const nextMonth = (today) => dates.addMonths(`${today.slice(0, 7)}-01`, 1);

/** The safety margin a new case starts with: Parth's choice of 25 Dec 2026. */
export const MARGIN = 0.3;

/**
 * A new case. Dates of birth start empty: the page asks for them rather than guess.
 * @param {string} today
 * @returns {Case}
 */
export function defaultCase(today) {
  const start = nextMonth(today);
  return {
    version: VERSION, direction: "need", start,
    people: [
      { id: "father", label: "Father", role: "father", dob: "", otherIncome: {} },
      { id: "mother", label: "Mother", role: "mother", dob: "", otherIncome: {} },
      { id: "self", label: "Parth", role: "self", dob: "", otherIncome: {} },
    ],
    self: { married: false },
    // margin: 30% more capital than the plan needs exactly, Parth's choice of 25 Dec 2026
    goal: { monthly: 50000, capital: 0, years: 25, keep: false, growth: 0.04, frequency: "monthly", margin: MARGIN },
    protect: { months: 6, monthlyExpenses: 50000, yearlySupport: 600000, supportYears: 25, loans: 0, setAside: 0, existingCover: 0,
      shareToOthers: 0.5, yearsToRetirement: 30, healthPremium: 0, healthRenewal: start },
    plan: { route: "parents", useEquity: true },
    defaults: [...DEFAULT_FIELDS],
    overrides: {},
  };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const realDay = (/** @type {string} */ s) => ISO.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/**
 * Problems with a case, each tied to the field it is about. An empty list means the case can be used.
 * @param {Case} c
 * @returns {Array<{ field: string, message: string }>}
 */
export function problems(c) {
  /** @type {Array<{ field: string, message: string }>} */
  const out = [];
  const need = (/** @type {boolean} */ ok, /** @type {string} */ field, /** @type {string} */ message) => { if (!ok) out.push({ field, message }); };
  need(c.version === VERSION, "version", "This file is from another version of the planner");
  need(realDay(c.start), "start", "Enter the plan's start date");
  for (const p of c.people) {
    need(realDay(p.dob), `${p.id}.dob`, `Enter ${p.label}'s date of birth`);
    if (realDay(p.dob)) need(p.dob < c.start, `${p.id}.dob`, `${p.label}'s date of birth must be before the start`);
    for (const [k, v] of Object.entries(p.otherIncome)) need(Number.isFinite(v) && /** @type {number} */ (v) >= 0, `${p.id}.${k}`, `${p.label}'s other income must be 0 or more`);
  }
  const g = c.goal;
  if (c.direction === "need") need(g.monthly > 0, "goal.monthly", "Enter the income wanted");
  else need(g.capital > 0, "goal.capital", "Enter the capital held");
  need(Number.isInteger(g.years) && g.years >= 1 && g.years <= 60, "goal.years", "Years must be a whole number from 1 to 60");
  need(g.growth >= 0 && g.growth <= 0.12, "goal.growth", "The yearly rise must be from 0% to 12%");
  need(Number.isFinite(g.margin) && g.margin >= 0 && g.margin <= 1, "goal.margin", "The safety margin must be from 0% to 100%");
  const pr = c.protect;
  need(pr.months >= 0 && pr.months <= 36, "protect.months", "Months of expenses must be from 0 to 36");
  need(pr.monthlyExpenses >= 0, "protect.monthlyExpenses", "Expenses must be 0 or more");
  need(pr.shareToOthers >= 0 && pr.shareToOthers <= 1, "protect.shareToOthers", "The share must be from 0% to 100%");
  if (c.self.hufFormedOn) need(realDay(c.self.hufFormedOn), "self.hufFormedOn", "Enter the date the HUF was formed");
  if (c.plan.route === "huf") need(!!c.self.hufFormedOn, "plan.route", "The HUF can hold the money only once it is formed");
  return out;
}

/**
 * A case read from a file or from the browser's storage, or an error that says why it can't be used.
 * @param {string} text
 * @returns {{ ok: true, case: Case } | { ok: false, reason: string }}
 */
export function parseCase(text) {
  let c;
  try { c = JSON.parse(text); } catch { return { ok: false, reason: "The file isn't a saved case (it isn't JSON)" }; }
  if (!c || typeof c !== "object" || c.version !== VERSION || !Array.isArray(c.people) || !c.goal || !c.protect || !c.self) {
    return { ok: false, reason: "The file isn't a saved case from this version of the planner" };
  }
  // exactly one row each for father, mother and Parth, each with its own id (fault-finder P11-03)
  for (const role of ROLES) {
    const n = c.people.filter((/** @type {any} */ p) => p && p.role === role).length;
    if (n !== 1) return { ok: false, reason: `The file must have exactly one row for ${role === "self" ? "Parth" : `the ${role}`}; it has ${n}` };
  }
  if (c.people.length !== ROLES.length || new Set(c.people.map((/** @type {any} */ p) => p.id)).size !== ROLES.length) {
    return { ok: false, reason: "The file's family rows aren't the father, the mother and Parth, each once" };
  }
  if (!c.people.every((/** @type {any} */ p) => typeof p.id === "string" && typeof p.label === "string" && typeof p.dob === "string" && p.otherIncome && typeof p.otherIncome === "object")) {
    return { ok: false, reason: "A family row in the file is missing its name, date of birth or other income" };
  }
  if (c.defaults !== undefined && !(Array.isArray(c.defaults) && c.defaults.every((/** @type {unknown} */ d) => typeof d === "string"))) {
    return { ok: false, reason: "The file's list of default figures isn't readable" };
  }
  const plan = c.plan && ["parents", "self", "huf"].includes(c.plan.route) ? { route: c.plan.route, useEquity: c.plan.useEquity !== false } : { route: "parents", useEquity: true };
  const overrides = c.overrides && typeof c.overrides === "object" ? Object.fromEntries(Object.entries(c.overrides).filter(([, v]) => typeof v === "number" && Number.isFinite(v))) : {};
  // a case saved before the safety margin existed starts with the default margin, marked as the default
  const goal = typeof c.goal.margin === "number" ? c.goal : { ...c.goal, margin: MARGIN };
  const defaults = [...(c.defaults ?? [])];
  if (typeof c.goal.margin !== "number" && !defaults.includes("goal.margin")) defaults.push("goal.margin");
  return { ok: true, case: /** @type {Case} */ ({ ...c, goal, plan, defaults, overrides }) };
}

/** Marks a field as the family's own figure, no longer the default. @param {Case} c @param {string} path */
export const touch = (c, path) => { c.defaults = c.defaults.filter((d) => d !== path); };

/** Which of these fields are still at their default. @param {Case} c @param {string[]} paths */
export const atDefault = (c, paths) => paths.filter((p) => c.defaults.includes(p));

/** The case as a file's text. @param {Case} c */
export const caseText = (c) => JSON.stringify(c, null, 1) + "\n";
