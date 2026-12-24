// The family page's first part (plan step 9): formatting, the case and its checks, and what each screen
// shows. The people and incomes here are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inr, rs, pct, day, esc } from "../../../docs/family/format.mjs";
import { defaultCase, problems, parseCase, caseText, nextMonth, touch, atDefault, DEFAULT_FIELDS } from "../../../docs/family/case.mjs";
import { personFacts, protect, whoseName, holderOf, ownershipPeople } from "../../../docs/family/screens.mjs";
import { createRegistry, tax, protection } from "../../../docs/engine/index.mjs";
import { R26 } from "../../helpers/tax.mjs";

const REG = createRegistry([...JSON.parse(readFileSync(new URL("../../../docs/data/assumptions.json", import.meta.url), "utf8")).entries, ...tax.rulesToEntries(R26)]);
const A = { reinvest: /** @type {number} */ (REG.get("plan.reinvest-rate").value) };

/** A filled case: two parents over 60 with no other income, Parth on a salary. */
function filled(more = {}) {
  const c = defaultCase("2026-12-24");
  c.people[0].dob = "1958-06-10";
  c.people[1].dob = "1962-02-01";
  c.people[2].dob = "2004-01-01";
  c.people[2].otherIncome = { salaryOrPension: 1100000 };
  return Object.assign(c, more);
}

test("rupees in lakh and crore with Indian grouping", () => {
  assert.equal(inr(1234567.4), "12,34,567");
  assert.equal(inr(999), "999");
  assert.equal(inr(-100000), "-1,00,000");
  assert.equal(inr(NaN), "-");
  assert.equal(rs(53950), "₹53,950");
  assert.equal(rs(7467553), "₹74.68 lakh");
  assert.equal(rs(12200000), "₹1.22 crore");
  assert.equal(rs(-300000), "-₹3 lakh");
  assert.equal(rs(Infinity), "-");
  assert.equal(pct(0.07394), "7.39%");
  assert.equal(pct(0.04, 1), "4%");
  assert.equal(pct(NaN), "-");
  assert.equal(day("2027-01-01"), "1 Jan 2027");
  assert.equal(esc(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
});

test("a new case starts next month with dates of birth asked for, not guessed", () => {
  const c = defaultCase("2026-12-24");
  assert.equal(c.start, "2027-01-01");
  assert.equal(nextMonth("2026-01-31"), "2026-02-01");
  assert.deepEqual(problems(c).map((p) => p.field), ["father.dob", "mother.dob", "self.dob"]);
  assert.deepEqual(problems(filled()), []);
});

test("each field's problem is named, and a saved case comes back as it was", () => {
  const c = filled();
  c.people[0].dob = "2030-01-01";
  c.people[1].dob = "1962-02-30";
  c.people[2].otherIncome.slabOther = -1;
  c.goal.years = 0;
  c.goal.growth = 0.2;
  c.protect.months = 40;
  c.protect.monthlyExpenses = -1;
  c.protect.shareToOthers = 2;
  c.self.hufFormedOn = "soon";
  c.start = "";
  const fields = problems(c).map((p) => p.field);
  for (const f of ["start", "mother.dob", "self.slabOther", "goal.years", "goal.growth", "protect.months", "protect.monthlyExpenses", "protect.shareToOthers", "self.hufFormedOn"]) assert.ok(fields.includes(f), f);
  const have = filled({ direction: "have" });
  assert.deepEqual(problems(have).map((p) => p.field), ["goal.capital"]);
  assert.deepEqual(problems({ ...filled(), version: 2 }).map((p) => p.field), ["version"]);
  assert.deepEqual(problems(filled({ goal: { ...filled().goal, monthly: 0 } })).map((p) => p.field), ["goal.monthly"]);
  assert.match(problems((() => { const x = filled(); x.people[0].dob = "2030-01-01"; return x; })())[0].message, /before the start/);
  const back = parseCase(caseText(filled()));
  assert.ok(back.ok);
  assert.deepEqual(back.ok && back.case, filled());
  assert.deepEqual(parseCase("not json"), { ok: false, reason: "The file isn't a saved case (it isn't JSON)" });
  assert.equal(parseCase(JSON.stringify({ version: 1 })).ok, false);
});

test("a saved file needs exactly one row each for the father, the mother and Parth (P11-03)", () => {
  const c = filled();
  const without = (/** @type {string} */ role) => ({ ...c, people: c.people.filter((p) => p.role !== role) });
  assert.deepEqual(parseCase(JSON.stringify(without("self"))), { ok: false, reason: "The file must have exactly one row for Parth; it has 0" });
  assert.match(String(/** @type {any} */ (parseCase(JSON.stringify(without("mother")))).reason), /one row for the mother; it has 0/);
  const twice = { ...c, people: [...c.people, { ...c.people[0], id: "father2" }] };
  assert.match(String(/** @type {any} */ (parseCase(JSON.stringify(twice))).reason), /one row for the father; it has 2/);
  const sameId = { ...c, people: c.people.map((p) => ({ ...p, id: "x" })) };
  assert.match(String(/** @type {any} */ (parseCase(JSON.stringify(sameId))).reason), /each once/);
  const noDob = { ...c, people: c.people.map((p, i) => (i === 2 ? { ...p, dob: undefined } : p)) };
  assert.match(String(/** @type {any} */ (parseCase(JSON.stringify(noDob))).reason), /missing its name, date of birth or other income/);
  assert.match(String(/** @type {any} */ (parseCase(JSON.stringify({ ...c, defaults: "all" }))).reason), /default figures/);
  // a file saved before the default marks counts every figure as the family's own
  const { defaults, ...old } = c;
  const back = parseCase(JSON.stringify(old));
  assert.ok(back.ok && back.case.defaults.length === 0);
});

test("every figure the page fills in is marked as a default until it is changed (P11-01)", () => {
  const c = defaultCase("2026-12-24");
  assert.deepEqual(c.defaults, DEFAULT_FIELDS);
  for (const f of ["goal.monthly", "protect.monthlyExpenses", "protect.yearlySupport", "protect.supportYears", "protect.shareToOthers", "protect.yearsToRetirement"]) assert.ok(c.defaults.includes(f), f);
  touch(c, "goal.monthly");
  assert.deepEqual(atDefault(c, ["goal.monthly", "goal.years"]), ["goal.years"]);
});

test("the family screen: tax band, SCSS and the super-senior band follow from the date of birth", () => {
  const c = filled();
  const f = personFacts(c.people[0], c.start);
  assert.equal(f.ageBand, "60to79");
  assert.equal(f.scss, "can open SCSS from the start");
  assert.equal(f.superSenior, "super-senior band from the 2038-39 tax year");
  assert.ok(f.uses.every((u) => REG.has(u)));
  const p = personFacts(c.people[2], c.start);
  assert.equal(p.band, "below 60");
  assert.equal(p.scss, "can open SCSS from 2064-01-01");
  const old = personFacts({ ...c.people[0], dob: "1940-01-01" }, c.start);
  assert.equal(old.superSenior, null);
  assert.deepEqual(holderOf(c.people[2], "2026-27"), { kind: "individual", ageBand: "below60", income: { salaryOrPension: 1100000 }, oldRegimeDeductions: 0 });
});

test("rent is house-property income: 70% of it is taxed, after the 30% standard deduction (P11-02)", () => {
  const c = filled();
  c.people[0].otherIncome = { rent: 100000, slabOther: 20000 };
  assert.deepEqual(holderOf(c.people[0], "2026-27").income, { slabOther: 90000 });
  c.people[1].otherIncome = { rent: 100000 };
  assert.deepEqual(holderOf(c.people[1], "2026-27").income, { slabOther: 70000 });
  const w = whoseName(c, R26, A);
  assert.ok(w.uses.includes("tax.house-property-deduction") && REG.get("tax.house-property-deduction").kind === "reading");
  assert.ok(!whoseName(filled(), R26, A).uses.includes("tax.house-property-deduction"));
});

test("protect first: the emergency fund, term cover by both methods, the health premium as a yearly cost", () => {
  const c = filled();
  const p = protect(c, A);
  assert.equal(p.emergencyFund.amount, 300000);
  assert.equal(p.stop, false);
  const needs = protection.coverByNeeds({ yearlySupport: 600000, years: 25, growth: 0.04, discount: A.reinvest, loans: 0, setAside: 0, existingCover: 0 });
  assert.equal(p.cover.needs, needs.cover);
  assert.equal(p.cover.income, protection.coverByIncome({ income: 1100000, shareToOthers: 0.5, yearsToRetirement: 30, growth: 0.04, discount: A.reinvest }).cover);
  assert.deepEqual(p.health, []);
  for (const u of p.uses) assert.ok(REG.has(u), u);
  // each result names the default figures it is built from, until the family's own are entered (P11-01)
  assert.deepEqual(p.defaultsIn.emergencyFund, ["protect.months", "protect.monthlyExpenses"]);
  assert.ok(p.defaultsIn.needs.includes("protect.yearlySupport") && p.defaultsIn.income.includes("protect.shareToOthers"));
  const own = filled();
  for (const f of DEFAULT_FIELDS) touch(own, f);
  assert.deepEqual(protect(own, A).defaultsIn, { emergencyFund: [], needs: [], income: [] });
  // capital held smaller than the fund: the plan stops here
  const small = protect(filled({ direction: "have", goal: { ...c.goal, capital: 200000 } }), A);
  assert.equal(small.stop, true);
  assert.match(String(small.emergencyFund.reason), /takes all of the capital/);
  // no salary: no cover by income
  const noPay = filled();
  noPay.people[2].otherIncome = {};
  assert.equal(protect(noPay, A).cover.income, null);
  const health = filled();
  health.protect.healthPremium = 40000;
  const h = protect(health, A).health;
  assert.equal(h.length, 5);
  assert.equal(h[1].date, "2028-01-01");
  assert.ok(Math.abs(h[1].amount - 41600) < 1e-6);
});

test("whose name: the parents by gift, Parth, and the HUF not open yet, with the reasons and readings", () => {
  const w = whoseName(filled(), R26, A);
  assert.equal(w.taxYear, "2026-27");
  assert.equal(w.yearly, 600000);
  assert.deepEqual(w.defaultsIn, ["goal.monthly"]);
  const [gift, self, huf] = w.columns;
  // Rs 3 lakh each to two parents over 60 with nothing else: within the new regime's rebate, no tax
  assert.equal(gift.tax, 0);
  assert.deepEqual(gift.holders?.map((h) => [h.label, h.income]), [["Father", 300000], ["Mother", 300000]]);
  assert.ok(gift.holders?.every((h) => h.reasons.some((r) => /lineal descendant/.test(r)) && h.readings.includes("ownership.no-clubbing-clause")));
  // Parth: the tax the same Rs 6 lakh adds to his salary, by the engine's own added-tax rule
  const own = tax.addedTax({ kind: "individual", ageBand: "below60", income: { salaryOrPension: 1100000 } }, { slabOther: 600000 }, R26).added;
  assert.equal(self.tax, own);
  assert.ok(own > 100000);
  assert.equal(huf.open, false);
  assert.equal(huf.tax, null);
  assert.match(String(huf.why), /Can't be formed yet/);
  for (const u of w.uses) assert.ok(REG.has(u), u);
  // married and formed: the HUF's own tax, with the note on where its money must come from
  const formed = whoseName(filled({ self: { married: true, hufFormedOn: "2027-01-01" } }), R26, A).columns[2];
  assert.equal(formed.open, true);
  assert.equal(formed.tax, tax.bestRegime({ kind: "huf", income: { slabOther: 600000 } }, R26).chosen.tax);
  assert.match(String(formed.note), /outside its members/);
  assert.match(String(whoseName(filled({ self: { married: true } }), R26, A).columns[2].why), /Can be formed now/);
  // capital held: the income is the capital after the emergency fund at the reinvestment rate
  const have = whoseName(filled({ direction: "have", goal: { ...filled().goal, capital: 10300000 } }), R26, A);
  assert.ok(Math.abs(have.yearly - 10000000 * A.reinvest) < 1e-6);
  assert.deepEqual(ownershipPeople(filled()).find((p) => p.id === "self"), { id: "self", kind: "individual", parents: ["father", "mother"] });
});
