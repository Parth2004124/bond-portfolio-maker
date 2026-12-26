// The family page's plan and stress steps (plan step 10): the offer list, the spec the engine is given,
// and the plan as the page shows it. People, incomes and offers are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { defaultCase, parseCase, caseText } from "../../../docs/family/case.mjs";
import { readOffers, creditTables, holdersFor, familySpec, summarise, capitalNeeded, incomePossible, withMargin, stressRows } from "../../../docs/family/plan.mjs";
import { createRegistry, tax, familySolve, credit } from "../../../docs/engine/index.mjs";
import { highs } from "../../helpers/picker.mjs";
import { R26 } from "../../helpers/tax.mjs";

const REG = createRegistry([...JSON.parse(readFileSync(new URL("../../../docs/data/assumptions.json", import.meta.url), "utf8")).entries, ...tax.rulesToEntries(R26)]);
const OFFERS = readOffers(readFileSync(new URL("../../fixtures/made-up-offers.json", import.meta.url), "utf8")).offers;

function filled() {
  const c = defaultCase("2026-12-24");
  c.people[0].dob = "1958-06-10";
  c.people[1].dob = "1962-02-01";
  c.people[2].dob = "2004-01-01";
  c.people[0].otherIncome = { rent: 100000 };
  Object.assign(c.goal, { years: 5, growth: 0, monthly: 40000 });
  return c;
}

test("the offer list is read in the browser, and an offer that fails a check is left out with the reason", () => {
  assert.ok(OFFERS.length >= 5);
  const r = readOffers(JSON.stringify([
    { id: "ok", issuer: "Alpha", kind: "corporate", rating: "CRISIL AA", agency: "CRISIL", lotFace: 10000, price: 100, coupon: 0.09, frequency: "annual", maturity: "2030-01-01" },
    { id: "ok", issuer: "Alpha", kind: "corporate", rating: "CRISIL AA", agency: "CRISIL", lotFace: 10000, price: 100, coupon: 0.09, frequency: "annual", maturity: "2030-01-01" },
    { id: "w", issuer: "W", kind: "warrant", lotFace: 1, price: 1, coupon: 0, frequency: "annual", maturity: "2030-01-01" },
    { id: "np", issuer: "P", kind: "fd", lotFace: 1000, price: 0, coupon: 0.07, frequency: "quarterly", maturity: "2030-01-01" },
    { id: "nm", issuer: "M", kind: "fd", lotFace: 1000, price: 100, coupon: 0.07, frequency: "quarterly" },
    { id: "nf", issuer: "F", kind: "fd", lotFace: 1000, price: 100, coupon: 0.07, frequency: "weekly", maturity: "2030-01-01" },
    { id: "tb", issuer: "GoI", kind: "tbill", lotFace: 10000, price: 97, coupon: 0.07, frequency: "maturity", maturity: "2027-06-01" },
    { id: "pc", issuer: "C", kind: "fd", lotFace: 1000, price: 100, coupon: 7, frequency: "quarterly", maturity: "2030-01-01" },
    { id: "nr", issuer: "R", kind: "corporate", lotFace: 10000, price: 100, coupon: 0.09, frequency: "annual", maturity: "2030-01-01" },
    { id: "ns", issuer: "S", kind: "sdl", lotFace: 10000, price: 100, coupon: 0.075, frequency: "semiannual", maturity: "2030-01-01" },
    { id: "", issuer: "X" }, { kind: "fd" }, 5,
  ]));
  assert.deepEqual(r.offers.map((o) => o.id), ["ok"]);
  assert.deepEqual(r.refused.map((x) => x.reason), ["the same id twice", "kind must be one of corporate, gsec, sdl, tbill, fd", "no lot size or price", "no maturity date",
    "frequency must be one of monthly, quarterly, semiannual, annual, maturity", "a T-bill pays no coupon", "the coupon must be a yearly rate such as 0.09",
    "a corporate bond needs its rating and agency", "a state loan needs its state", "no id", "no id", "not an offer"]);
  assert.match(String(readOffers("nope").error), /isn't JSON/);
  assert.match(String(readOffers("{}").error), /no list of offers/);
});

test("the credit tables: the blueprint's CRISIL points with AAA at AA's rates, and ICRA, CARE and India Ratings from their own studies", () => {
  const all = creditTables(REG), t = all.CRISIL;
  assert.deepEqual(t.points.AAA, t.points.AA);
  assert.deepEqual(t.points.A, [[3, 0.0058]]);
  assert.deepEqual(Object.keys(all), ["CRISIL", "ICRA", "CARE", "India Ratings"]);
  for (const [agency, id] of [["ICRA", "credit.icra-fy2025"], ["CARE", "credit.care-fy2021"], ["India Ratings", "credit.indra-fy2021"]]) {
    const pts = all[agency].points, e = REG.get(id);
    assert.equal(e.kind, "source");
    assert.ok(e.source.url.startsWith("https://") && e.source.checked === "2026-12-25");
    for (const band of ["AAA", "AA", "A", "BBB"]) {
      assert.deepEqual(pts[band].map((p) => p[0]), [1, 2, 3], `${agency} ${band}`);
      assert.ok(pts[band].every((p, i, a) => p[1] > 0 && p[1] < 0.2 && (i === 0 || p[1] >= a[i - 1][1])), `${agency} ${band} rises`);
    }
    // a lower grade defaults more often over three years
    assert.ok(pts.BBB[2][1] > pts.A[2][1] && pts.A[2][1] > pts.AA[2][1] * 0.5, agency);
  }
  // the figures as each study prints them
  assert.deepEqual(all.ICRA.points.BBB[2], [3, 0.042]);
  assert.deepEqual(all.CARE.points.A[2], [3, 0.03]);
  assert.deepEqual(all["India Ratings"].points.AA[2], [3, 0.0115]);
  // an ICRA-rated bond now has an expected loss from ICRA's own table, not "unverified"
  const icra = credit.expectedLoss({ kind: "corporate", rating: "ICRA AA", agency: "ICRA", exposure: 100000, years: 3 }, all, 0.3);
  assert.equal(icra.unverified, false);
  assert.ok(Math.abs(icra.loss - 100000 * 0.005 * 0.7) < 1e-6, `${icra.loss}`);
  const acuite = credit.expectedLoss({ kind: "corporate", rating: "ACUITE AA", agency: "Acuite", exposure: 100000, years: 3 }, all, 0.3);
  assert.equal(acuite.unverified, true);
});

test("the spec: holders for each route, each person's rent after its deduction, and the health premium as yearly costs", () => {
  const c = filled();
  assert.deepEqual(holdersFor(c, "parents").map((h) => [h.id, h.otherIncome]), [["father", { slabOther: 70000 }], ["mother", {}]]);
  assert.deepEqual(holdersFor(c, "self").map((h) => h.id), ["self"]);
  assert.deepEqual(holdersFor(c, "huf"), [{ id: "huf", kind: "huf", otherIncome: {} }]);
  c.protect.healthPremium = 30000;
  const s = familySpec(c, "parents", OFFERS, REG, R26);
  assert.equal(s.months, 60);
  assert.equal(s.scssRate, 0.082);
  assert.equal(s.reinvest, REG.get("plan.reinvest-rate").value);
  assert.equal(s.picker.limits.dicgc, 500000);
  assert.deepEqual(s.outflows.map((o) => o.date), ["2028-01-01", "2029-01-01", "2030-01-01", "2031-01-01"]);
  assert.ok(s.outflows.every((o) => o.label === "Health premium"));
  // a file saved before the plan step gets the default route
  const { plan, ...old } = c;
  const back = parseCase(caseText(/** @type {any} */ (old)));
  assert.ok(back.ok && back.case.plan.route === "parents" && back.case.plan.useEquity);
});

test("capital needed: the engine's least capital, the money's places adding up to it, and the income back from it", () => {
  const spec = familySpec(filled(), "parents", OFFERS, REG, R26);
  const r = capitalNeeded(spec, highs);
  // the whole-lot search has a time limit (registry picker.mip-gap), so a second solve on a busy machine can
  // stop a search at a slightly different mix: the two capitals agree to within 0.1%
  const again = familySolve.solveFamilyCapital(spec, highs).capital;
  assert.ok(Math.abs(r.capital - again) <= 0.001 * again, `${r.capital} vs ${again}`);
  assert.equal(r.ok, true);
  const placed = r.lines.reduce((s, l) => s + l.amount, 0);
  assert.ok(Math.abs(placed - r.capital) < 1, `${placed} vs ${r.capital}`);
  assert.equal(r.years.length, 5);
  assert.ok(Math.abs(r.years[0].income - 12 * 40000) < 1);
  assert.ok(r.buy.length > 0 && r.buy.every((b) => b.lots > 0));
  for (const u of r.uses) assert.ok(REG.has(u), u);
  // the other way round: that capital pays at least the income wanted, to within Rs 100
  const back = incomePossible(spec, highs, r.capital);
  assert.ok(back.monthly >= 40000 - 100 && back.monthly < 40000 * 1.05, `${back.monthly}`);
  // what could go wrong, on the same plan
  const st = stressRows(r.plan);
  assert.ok(st.rows.some((x) => x.id === "largest-default" && x.applies));
  assert.ok(st.rows.find((x) => x.id === "equity-fall")?.applies === false);
  assert.deepEqual(stressRows(null), { rows: [], uses: [] });
  // the one-parent case (R1-21): each parent in turn, with two parents holding the money
  const withDeath = stressRows(r.plan, REG, { father: "Father", mother: "Mother" });
  const deaths = withDeath.rows.filter((x) => x.id.startsWith("one-parent-"));
  assert.deepEqual(deaths.map((x) => x.id), ["one-parent-father", "one-parent-mother"]);
  assert.ok(deaths.every((x) => x.applies && typeof x.ok === "boolean" && Number.isFinite(x.margin)));
  assert.match(deaths[0].label, /Father dies on 1 Jan 2028; Mother holds everything from then/);
  assert.ok(withDeath.rows.findIndex((x) => x.id === "one-parent-mother") < withDeath.rows.findIndex((x) => x.id === "worst"));
  assert.ok(withDeath.uses.includes("plan.death-case") && withDeath.uses.every((u) => REG.has(u)));
  // one holder: the case doesn't apply, and says why
  const solo = capitalNeeded(familySpec(filled(), "self", OFFERS, REG, R26), highs);
  assert.equal(stressRows(solo.plan, REG).rows.find((x) => x.id === "one-parent")?.why, "the money isn't held by two parents");
});

test("no income needs only the emergency fund, and very small and very large capitals give finite answers", () => {
  const spec = familySpec(filled(), "parents", OFFERS, REG, R26);
  const none = capitalNeeded({ ...spec, monthly: 0 }, highs);
  assert.ok(Math.abs(none.capital - 6 * 50000) <= 1, `the emergency fund alone: ${none.capital}`);
  for (const capital of [400000, 500000000]) {
    const r = incomePossible(spec, highs, capital);
    assert.ok(Number.isFinite(r.monthly) && r.monthly >= 0, `${capital}: ${r.monthly}`);
  }
});

test("a capital that pays nothing says so", () => {
  const spec = familySpec(filled(), "parents", [], REG, R26);
  const r = incomePossible(spec, highs, 100000);
  assert.equal(r.ok, false);
  assert.match(String(r.reason), /No income/);
  assert.equal(summarise({ ok: false, allocation: {}, warnings: undefined }, spec).lines.length, 0);
});

test("the safety margin: 30% more capital on the same income, or the income of the money less the margin", () => {
  const spec = familySpec(filled(), "parents", OFFERS, REG, R26);
  const exact = capitalNeeded(spec, highs);
  const m = withMargin(spec, highs, exact, "need", 0.3);
  assert.equal(m.margin, 0.3);
  assert.equal(m.exact, exact.capital);
  assert.equal(m.capital, Math.ceil(exact.capital * 1.3 / 1000) * 1000);
  assert.equal(m.ok, true);
  const placed = m.lines.reduce((s, l) => s + l.amount, 0);
  assert.ok(Math.abs(placed - m.capital) < 1, `${placed} vs ${m.capital}`);
  assert.ok(m.uses.includes("plan.margin") && m.uses.every((u) => REG.has(u)));
  // more money on the same income leaves more at the end in the base case
  assert.ok(m.plan.run.final >= exact.plan.run.final, `${m.plan.run.final} vs ${exact.plan.run.final}`);
  // no margin: the exact plan, unchanged
  const none = withMargin(spec, highs, exact, "need", 0);
  assert.equal(none.capital, exact.capital);
  assert.equal(none.margin, 0);
  // money held: the income is what the capital less the margin pays, built on the whole capital
  const have = incomePossible(spec, highs, exact.capital);
  const hm = withMargin(spec, highs, have, "have", 0.3);
  assert.equal(hm.capital, exact.capital);
  assert.equal(hm.exact, have.monthly);
  assert.ok(hm.monthly < have.monthly && hm.monthly > 0, `${hm.monthly} vs ${have.monthly}`);
  // a failed result passes through
  const failed = withMargin(spec, highs, { ok: false, reason: "x" }, "have", 0.3);
  assert.equal(failed.ok, false);
});
