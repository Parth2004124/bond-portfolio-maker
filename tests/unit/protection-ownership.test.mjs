import { test } from "node:test";
import assert from "node:assert/strict";
import { protection as P, ownership as O } from "../../docs/engine/index.mjs";

const near = (got, want, tol = 0.5) => assert.ok(Math.abs(got - want) <= tol, `got ${got}, want ${want}`);

test("the emergency fund comes off the capital first, and is refused when it takes all of it", () => {
  assert.deepEqual(P.emergencyFund({ months: 6, monthlyExpenses: 50000, capital: 1000000 }), { amount: 300000, ok: true, left: 700000 });
  assert.equal(P.emergencyFund({ months: 6, monthlyExpenses: 50000 }).left, undefined);
  assert.equal(P.emergencyFund({ months: 6, monthlyExpenses: 50000, capital: 300000 }).ok, false);
  assert.throws(() => P.emergencyFund({ months: -1, monthlyExpenses: 1 }), /0 or more/);
});

test("growing annuities: the closed form, the g = d limit, and zero years", () => {
  // 3,00,000 rising 5% for 3 years at 8%: 3,00,000/1.08 + 3,15,000/1.08^2 + 3,30,750/1.08^3
  near(P.pvGrowing(300000, 3, 0.05, 0.08), 300000 / 1.08 + 315000 / 1.08 ** 2 + 330750 / 1.08 ** 3, 1e-6);
  near(P.pvGrowing(300000, 20, 0.07, 0.07), 5607476.64, 0.01);
  assert.equal(P.pvGrowing(300000, 0, 0.05, 0.08), 0);
  assert.throws(() => P.pvGrowing(1, -1, 0, 0.05), /0 or more/);
});

test("term cover by needs and by income, never below zero", () => {
  const n = P.coverByNeeds({ yearlySupport: 600000, years: 25, growth: 0.04, discount: 0.07394, loans: 500000, goals: 0, setAside: 2000000, existingCover: 1000000 });
  near(n.cover, n.presentValue + 500000 - 2000000 - 1000000, 1e-6);
  assert.equal(P.coverByNeeds({ yearlySupport: 100000, years: 5, growth: 0, discount: 0.07, setAside: 1e7 }).cover, 0);
  near(P.coverByIncome({ income: 1000000, shareToOthers: 0.5, yearsToRetirement: 30, growth: 0.05, discount: 0.07394 }).cover, P.pvGrowing(500000, 30, 0.05, 0.07394), 1e-6);
  assert.throws(() => P.coverByIncome({ income: 1, shareToOthers: 1.5, yearsToRetirement: 1, growth: 0, discount: 0.07 }), /between 0 and 1/);
});

test("health premiums are yearly costs rising at the stated rate, dated by renewal", () => {
  const h = P.healthPremiums({ premium: 40000, renewal: "2027-04-10", years: 3, rise: 0.1 });
  assert.deepEqual(h.map((x) => x.date), ["2027-04-10", "2028-04-10", "2029-04-10"]);
  near(h[2].amount, 48400, 1e-9);
  assert.throws(() => P.healthPremiums({ premium: -1, renewal: "2027-04-10", years: 1, rise: 0 }), /0 or more/);
});

const FAMILY = [
  { id: "father", kind: "individual", spouseOf: "mother" }, { id: "mother", kind: "individual", spouseOf: "father" },
  { id: "parth", kind: "individual", parents: ["father", "mother"] }, { id: "friend", kind: "individual" },
  { id: "grandma", kind: "individual" }, { id: "huf", kind: "huf", members: ["parth"] },
];
FAMILY[0].parents = ["grandma"];

test("gifts: relatives up and down the line are exempt; others are taxed above Rs 50,000", () => {
  assert.equal(O.attribute({ holder: "parth", source: { from: "grandma", how: "gift" } }, FAMILY).giftTaxable, false);
  const f = O.attribute({ holder: "parth", source: { from: "friend", how: "gift" } }, FAMILY);
  assert.equal(f.giftTaxable, true);
  assert.equal(f.taxedIn, "parth");
  assert.equal(O.attribute({ holder: "huf", source: { from: "friend", how: "gift" } }, FAMILY).giftTaxable, true);
  assert.equal(O.attribute({ holder: "parth", source: { from: "father", how: "inheritance" } }, FAMILY).giftTaxable, false);
});

test("own money stays its owner's, and a parent's gift to a child is not clubbed (a reading)", () => {
  assert.equal(O.attribute({ holder: "father", source: { from: "father", how: "own" } }, FAMILY).taxedIn, "father");
  const g = O.attribute({ holder: "parth", source: { from: "father", how: "gift" } }, FAMILY);
  assert.equal(g.taxedIn, "parth");
  assert.deepEqual(g.readings, ["ownership.no-clubbing-clause"]);
  assert.match(g.reasons.at(-1), /lineal ascendant/);
  assert.throws(() => O.attribute({ holder: "nobody", source: { from: "father", how: "gift" } }, FAMILY), /Unknown holder/);
  assert.throws(() => O.attribute({ holder: "parth", source: { from: "nobody", how: "gift" } }, FAMILY), /Unknown giver/);
});

test("a minor's own-skill income, or a minor with a disability, is not clubbed", () => {
  const fam = [{ id: "a", kind: "individual" }, { id: "kid", kind: "individual", parents: ["a"], minor: true, ownSkillIncome: true },
    { id: "kid2", kind: "individual", parents: ["a"], minor: true, disability: true }, { id: "kid3", kind: "individual", minor: true }];
  assert.equal(O.attribute({ holder: "kid", source: { from: "a", how: "gift" } }, fam).taxedIn, "kid");
  assert.equal(O.attribute({ holder: "kid2", source: { from: "a", how: "gift" } }, fam).taxedIn, "kid2");
  assert.equal(O.attribute({ holder: "kid3", source: { from: "kid3", how: "own" } }, fam).taxedIn, "kid3");
});

test("an HUF of Parth's own can be formed after marriage, and counts only from the date he forms it", () => {
  const single = O.ownHufStatus({ id: "parth", kind: "individual" }, FAMILY);
  assert.equal(single.canBeFormed, false);
  assert.equal(single.formed, false);
  assert.match(single.reason, /unmarried/);
  const fam = [...FAMILY, { id: "wife", kind: "individual" }];
  const married = O.ownHufStatus({ id: "parth", kind: "individual", spouseOf: "wife" }, fam);
  assert.equal(married.canBeFormed, true);
  assert.equal(married.formed, false);
  assert.match(married.reason, /Can be formed/);
  const formed = O.ownHufStatus({ id: "parth", kind: "individual", spouseOf: "wife" }, fam, "2030-05-01");
  assert.equal(formed.formed, true);
  assert.equal(formed.formedOn, "2030-05-01");
});

/** A wider family to walk s.92(5)(g)(i)'s list. */
const WIDE = [
  { id: "gp", kind: "individual" }, { id: "dad", kind: "individual", parents: ["gp"], spouseOf: "mum" }, { id: "mum", kind: "individual", spouseOf: "dad" },
  { id: "uncle", kind: "individual", parents: ["gp"], spouseOf: "aunt" }, { id: "aunt", kind: "individual", spouseOf: "uncle" },
  { id: "me", kind: "individual", parents: ["dad", "mum"], spouseOf: "wife" }, { id: "sis", kind: "individual", parents: ["dad", "mum"], spouseOf: "bil" },
  { id: "bil", kind: "individual", spouseOf: "sis" }, { id: "wife", kind: "individual", parents: ["fil"], spouseOf: "me", siblings: ["wbro"] },
  { id: "fil", kind: "individual" }, { id: "wbro", kind: "individual" }, { id: "kid", kind: "individual", parents: ["me", "wife"] },
  { id: "kidspouse", kind: "individual", spouseOf: "kid" }, { id: "cousin", kind: "individual", parents: ["uncle"] }, { id: "friend", kind: "individual" },
];
WIDE.find((p) => p.id === "kid").spouseOf = "kidspouse";

test("relatives for gifts follow s.92(5)(g)(i) in full; anyone else is not a relative", () => {
  const by = new Map(WIDE.map((p) => [p.id, p]));
  const as = (/** @type {string} */ g, /** @type {string} */ r) => O.relativeAs(/** @type {any} */ (by.get(g)), /** @type {any} */ (by.get(r)), by);
  assert.equal(as("wife", "me"), "spouse");
  assert.equal(as("sis", "me"), "brother or sister");
  assert.equal(as("wbro", "me"), "spouse's brother or sister");
  assert.equal(as("uncle", "me"), "parent's brother or sister");
  assert.equal(as("gp", "me"), "lineal ascendant");
  assert.equal(as("kid", "me"), "lineal descendant");
  assert.equal(as("fil", "me"), "spouse's lineal ascendant");
  assert.equal(as("dad", "wife"), "spouse's lineal ascendant");
  assert.equal(as("bil", "me"), "spouse of a brother or sister");
  assert.equal(as("aunt", "me"), "spouse of a parent's brother or sister");
  assert.equal(as("kidspouse", "me"), "spouse of a lineal descendant");
  assert.equal(as("cousin", "me"), null);
  assert.equal(as("friend", "me"), null);
  assert.equal(as("me", "wbro"), "spouse of a brother or sister");   // a sibling listed on one side only still counts
});

test("a sister's gift is exempt and not clubbed; a father-in-law's gift is exempt but clubbed; marriage gifts are exempt", () => {
  const sis = O.attribute({ holder: "me", source: { from: "sis", how: "gift" } }, WIDE);
  assert.deepEqual([sis.taxedIn, sis.giftTaxable, sis.readings], ["me", false, ["ownership.no-clubbing-clause"]]);
  const fil = O.attribute({ holder: "me", source: { from: "dad", how: "gift" } }, WIDE);
  assert.equal(fil.giftTaxable, false);
  const toWife = O.attribute({ holder: "wife", source: { from: "dad", how: "gift" } }, WIDE);
  assert.deepEqual([toWife.taxedIn, toWife.giftTaxable], ["dad", false]);
  assert.ok(toWife.readings.includes("ownership.income-on-clubbed-income"));
  const wed = O.attribute({ holder: "me", source: { from: "friend", how: "gift", onMarriage: true } }, WIDE);
  assert.equal(wed.giftTaxable, false);
  assert.match(wed.reasons[0], /marriage/);
  assert.equal(O.attribute({ holder: "me", source: { from: "cousin", how: "gift" } }, WIDE).giftTaxable, true);
  const nonRel = O.attribute({ holder: "me", source: { from: "cousin", how: "gift" } }, WIDE);
  assert.match(nonRel.reasons.at(-1), /not a relative/);
});
