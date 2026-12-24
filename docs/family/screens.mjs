// @ts-check
// What each of the first five screens shows, worked out from the case with the engine. No page code here,
// so each screen's figures can be tested in Node. Every figure lists the registry entries it used.
import { tax, protection, ownership, dates } from "../engine/index.mjs";

/** @typedef {import("./case.mjs").Case} Case @typedef {import("./case.mjs").Person} Person */
/**
 * @typedef {{ id: string, label: string, income: number, tax: number, regime: "new" | "old", reasons: string[], readings: string[] }} HeldBy
 * @typedef {{ id: string, label: string, open: boolean, tax: number | null, holders?: HeldBy[], why?: string, readings?: string[], note?: string }} Column
 */
/** @typedef {{ taxYear: string, rules: Record<string, any> }} RulesFile */

/**
 * What follows from a person's age: their tax band in the start's tax year, when they may open SCSS,
 * and when they reach the super-senior band.
 * @param {Person} p @param {string} start
 */
export function personFacts(p, start) {
  const ty = dates.taxYearOf(start);
  const { ageBand } = tax.ageBand(p.dob, ty);
  const from = tax.scssEligibleFrom(p.dob);
  const eighty = tax.reachesAge(p.dob, 80);
  return {
    ageBand,
    band: { below60: "below 60", "60to79": "60 to 79 (senior)", "80plus": "80 or over (super senior)" }[ageBand],
    scss: from <= start ? "can open SCSS from the start" : `can open SCSS from ${from}`,
    superSenior: ageBand === "80plus" ? null : `super-senior band from the ${dates.taxYearOf(eighty)} tax year`,
    uses: [`tax.${ty}.age.day-before-birthday`],
  };
}

/** The 30% deduction on rent, s.22(1)(a) of the Income-tax Act, 2025 (registry tax.house-property-deduction). */
export const RENT_DEDUCTION = 0.3;

/**
 * A person as the tax engine's holder, in a tax year. Rent is house-property income: 70% of it, after the
 * 30% deduction of s.22(1)(a), joins the slab income (fault-finder P11-02).
 * @param {Person} p @param {string} taxYear
 */
export function holderOf(p, taxYear) {
  const { rent = 0, ...rest } = p.otherIncome;
  /** @type {Record<string, number>} */
  const income = Object.fromEntries(Object.entries(rest).filter(([, v]) => (v ?? 0) > 0).map(([k, v]) => [k, /** @type {number} */ (v)]));
  if (rent > 0) income.slabOther = (income.slabOther ?? 0) + rent * (1 - RENT_DEDUCTION);
  return { kind: /** @type {const} */ ("individual"), ageBand: tax.ageBand(p.dob, taxYear).ageBand, income, oldRegimeDeductions: p.oldRegimeDeductions ?? 0 };
}

/**
 * Protect first: the emergency fund, term cover on Parth's life by both methods, and the parents' health
 * premium as a yearly cost. Stops the plan when the emergency fund takes all the capital.
 * @param {Case} c @param {{ reinvest: number }} a  reinvest: the reinvestment rate, effective a year (registry plan.reinvest-rate)
 */
export function protect(c, a) {
  const pr = c.protect;
  const ef = protection.emergencyFund({ months: pr.months, monthlyExpenses: pr.monthlyExpenses, ...(c.direction === "have" ? { capital: c.goal.capital } : {}) });
  const self = c.people.find((p) => p.role === "self");
  const needs = protection.coverByNeeds({ yearlySupport: pr.yearlySupport, years: pr.supportYears, growth: c.goal.growth, discount: a.reinvest,
    loans: pr.loans, setAside: pr.setAside, existingCover: pr.existingCover });
  const salary = self?.otherIncome.salaryOrPension ?? 0;
  const income = salary > 0 ? protection.coverByIncome({ income: salary, shareToOthers: pr.shareToOthers, yearsToRetirement: pr.yearsToRetirement, growth: c.goal.growth, discount: a.reinvest }) : null;
  const health = pr.healthPremium > 0 ? protection.healthPremiums({ premium: pr.healthPremium, renewal: pr.healthRenewal, years: Math.min(c.goal.years, 5), rise: c.goal.growth }) : [];
  // the figures still at the planner's default that each result is built from (fault-finder P11-01)
  const from = (/** @type {string[]} */ paths) => paths.filter((x) => c.defaults.includes(x));
  return { emergencyFund: ef, stop: !ef.ok, cover: { needs: needs.cover, income: income?.cover ?? null, presentValue: needs.presentValue },
    defaultsIn: { emergencyFund: from(["protect.months", "protect.monthlyExpenses"]),
      needs: from(["protect.yearlySupport", "protect.supportYears", "goal.growth", "protect.loans", "protect.setAside", "protect.existingCover"]),
      income: from(["protect.shareToOthers", "protect.yearsToRetirement", "goal.growth"]) },
    health, uses: ["emergency.months", "plan.reinvest-rate"] };
}

/**
 * Whose name: the same yearly income held three ways, with the tax it adds in the start's tax year under
 * each holder's cheaper regime. The income is taken as wholly taxable interest at slab rates, which is the
 * most it can be; the plan (next part of the page) works out the real split by holding and year.
 * @param {Case} c @param {RulesFile} rules @param {{ reinvest: number }} a
 */
export function whoseName(c, rules, a) {
  const ty = rules.taxYear;
  const yearly = c.direction === "need" ? c.goal.monthly * 12 : Math.max(0, c.goal.capital - c.protect.months * c.protect.monthlyExpenses) * a.reinvest;
  const self = /** @type {Person} */ (c.people.find((p) => p.role === "self"));
  const parents = c.people.filter((p) => p.role !== "self");
  const people = ownershipPeople(c);
  /** @type {Set<string>} */
  const used = new Set(["plan.reinvest-rate", "ownership.relatives", ...(c.people.some((p) => (p.otherIncome.rent ?? 0) > 0) ? ["tax.house-property-deduction"] : [])]);
  const added = (/** @type {Person} */ p, /** @type {number} */ amount) => {
    const t = tax.addedTax(holderOf(p, ty), { slabOther: amount }, rules);
    for (const u of [...t.withPlan.chosen.uses, ...t.without.chosen.uses]) used.add(u);
    return t;
  };
  const share = parents.length ? yearly / parents.length : 0;
  const byGift = parents.map((p) => /** @returns {HeldBy} */ {
    const t = added(p, share), who = ownership.attribute({ holder: p.id, source: { from: self.id, how: "gift" } }, people);
    for (const r of who.readings) used.add(r);
    return { id: p.id, label: p.label, income: share, tax: t.added, regime: t.withPlan.chosen.regime, reasons: who.reasons, readings: who.readings };
  });
  const own = added(self, yearly);
  const huf = ownership.ownHufStatus({ id: self.id, kind: "individual", ...(c.self.married ? { spouseOf: "spouse" } : {}) },
    [{ id: self.id, kind: "individual" }, ...(c.self.married ? [{ id: "spouse", kind: /** @type {const} */ ("individual"), spouseOf: self.id }] : [])], c.self.hufFormedOn);
  const hufTax = huf.formed ? tax.bestRegime({ kind: "huf", income: { slabOther: yearly } }, rules).chosen.tax : null;
  for (const r of huf.readings) used.add(r);
  return {
    taxYear: ty, yearly, defaultsIn: c.direction === "need" ? c.defaults.filter((x) => x === "goal.monthly") : [],
    /** @type {Column[]} */
    columns: [
      { id: "gift", label: "Each parent, by your gift", open: parents.length > 0, tax: byGift.reduce((s, x) => s + x.tax, 0), holders: byGift },
      { id: "self", label: `${self.label}, in your own name`, open: true, tax: own.added, holders: [{ id: self.id, label: self.label, income: yearly, tax: own.added, regime: own.withPlan.chosen.regime, reasons: [], readings: [] }] },
      { id: "huf", label: "An HUF with you as Karta", open: huf.formed, tax: hufTax, why: huf.reason, readings: huf.readings,
        ...(huf.formed ? { note: "The HUF's money must come from outside its members, such as your parents' will in its favour (a Reading); your own money put in is taxed as yours (s.99(3))" } : {}) },
    ],
    uses: [...used],
  };
}

/** The family as the ownership rules see it: Parth's parents are married and are his parents. @param {Case} c */
export function ownershipPeople(c) {
  const f = c.people.find((p) => p.role === "father"), m = c.people.find((p) => p.role === "mother"), s = c.people.find((p) => p.role === "self");
  return c.people.map((p) => ({ id: p.id, kind: /** @type {const} */ ("individual"),
    ...(p === f && m ? { spouseOf: m.id } : p === m && f ? { spouseOf: f.id } : {}),
    ...(p === s ? { parents: /** @type {string[]} */ ([f?.id, m?.id].filter((x) => !!x)) } : {}) }));
}
