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
  assert.deepEqual(g.readings, ["ownership.gift-to-parent-not-clubbed"]);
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

test("an HUF of Parth's own opens only with a spouse", () => {
  assert.equal(O.ownHufOpen({ id: "parth", kind: "individual" }, FAMILY).open, false);
  assert.match(O.ownHufOpen({ id: "parth", kind: "individual" }, FAMILY).reason, /unmarried/);
  assert.equal(O.ownHufOpen({ id: "parth", kind: "individual", spouseOf: "wife" }, [...FAMILY, { id: "wife", kind: "individual" }]).open, true);
});
