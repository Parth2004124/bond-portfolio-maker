import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { familySolve, family, plan, picker, allocate as al } from "../../../docs/engine/index.mjs";
import { highs, LIMITS, TABLES, corp, base, holder } from "../../helpers/picker.mjs";
import { R26 } from "../../helpers/tax.mjs";

const REG = new Set(JSON.parse(readFileSync(new URL("../../../docs/data/assumptions.json", import.meta.url), "utf8")).entries.map((/** @type {any} */ e) => e.id));
/** Fictional offers: made-up issuers, not any platform's listings. */
const OFFERS = /** @type {any[]} */ ([
  corp("a1", "Alpha Finance", 0.095, "2031-03-31"), corp("b1", "Beta Housing", 0.092, "2030-03-31"), corp("c1", "Gamma Leasing", 0.09, "2031-03-31"),
  corp("d1", "Delta Capital", 0.088, "2029-03-31"), corp("e1", "Epsilon Infra", 0.087, "2030-09-30"),
  { id: "g1", issuer: "Government of India", kind: "gsec", lotFace: 10000, price: 100, coupon: 0.0694, frequency: "semiannual", maturity: "2031-03-31" },
  { id: "f1", issuer: "Kappa Bank", kind: "fd", lotFace: 1000, price: 100, coupon: 0.0705, frequency: "quarterly", maturity: "2031-04-01" },
]);
const spec = (/** @type {any[]} */ holders, /** @type {any} */ more = {}) => /** @type {any} */ ({ start: "2026-04-01", months: 60, monthly: 50000, keep: false, holders,
  scssRate: 0.082, reinvest: 0.07394, equityReturn: 0.101, tax: { files: [R26] },
  picker: { offers: OFFERS, creditTables: TABLES, recovery: 0.3, limits: { ...LIMITS, dicgc: 500000 } }, ...more });
const PARENT = [{ id: "f", kind: "individual", dob: "1960-05-01" }];
const HUF30 = [{ id: "h", kind: "huf", otherIncome: { slabOther: 3000000 } }];

test("required behaviour 1: first guesses of 5%, 9% and 15% give the same capital within Rs 1", () => {
  for (const [s, expected] of /** @type {Array<[any, number]>} */ ([[spec(PARENT, { keep: true }), 7405933], [spec(HUF30), 2946494]])) {
    const got = [0.05, 0.09, 0.15].map((guess) => familySolve.solveFamilyCapital(s, highs, { guess }));
    for (const r of got) {
      assert.ok(Math.abs(r.capital - got[0].capital) <= 1, `${r.capital} vs ${got[0].capital}`);
      assert.equal(r.settled, true);
      assert.equal(r.plan.ok, true);
      assert.ok(r.plan.run?.rows.every((row) => row.cash >= -0.005));
      for (const u of r.uses) assert.ok(REG.has(u), u);
    }
    // the figure each converges to, kept so a change in it shows in review
    assert.equal(got[0].capital, expected);
  }
});

test("the parent's kept plan: SCSS to the cap, the rest in bonds, and Rs 1 less doesn't work", () => {
  const s = spec(PARENT, { keep: true });
  const r = familySolve.solveFamilyCapital(s, highs, { guess: 0.09 });
  assert.equal(r.plan.allocation.scss, 3000000);
  assert.ok(/** @type {any} */ (r.plan.pick).holdings.length >= 3);
  const less = familySolve.withReserve(s, highs, r.capital - 1).plan;
  assert.equal(less.ok, false);
});

test("a use-up plan that starts with no cash holds a reserve for the months before SCSS pays (required behaviour 3)", () => {
  const r = familySolve.solveFamilyCapital(spec(PARENT), highs, { guess: 0.09 });
  assert.ok(r.reserve > 0);
  assert.equal(r.plan.allocation.reserve, r.reserve);
  assert.equal(r.plan.allocation.perHolder.f.cash, r.reserve);
  // with the reserve, no month runs short; without it, the first month does
  const bare = familySolve.buildFamilyPlan(spec(PARENT), highs, r.capital, 0);
  assert.equal(bare.run?.firstShortfall, "2026-04-30");
  assert.ok(familySolve.reserveNeeded(/** @type {any} */ (bare.projection)) > 0);
  assert.equal(familySolve.reserveNeeded(/** @type {any} */ (r.plan.projection)), 0);
});

test("a loop cut short says it didn't settle and gives the last two capitals", () => {
  const r = familySolve.solveFamilyCapital(spec(HUF30), highs, { guess: 0.15, maxRounds: 1 });
  assert.equal(r.settled, false);
  assert.equal(r.lastTwo?.length, 2);
  assert.equal(r.plan.ok, true);
});

test("a plan the emergency fund swallows is refused with the reason", () => {
  const p = familySolve.buildFamilyPlan(spec(PARENT), highs, 200000);
  assert.equal(p.ok, false);
  assert.match(String(p.reason), /emergency fund/);
});

test("scaling a plan scales the cash, holdings, SCSS deposits and equity, and nothing else", () => {
  const allocation = /** @type {any} */ (al.allocate({ capital: 10000000, start: "2026-04-01", monthly: 50000, holders: PARENT, emergencyMonths: 0 }));
  const x = family.familyProjection({ allocation, start: "2026-04-01", months: 24, monthly: 50000, keep: false, scssRate: 0.082, reinvest: 0.07, equityReturn: 0.1, tax: false,
    bonds: [{ id: "z", owner: "f", taxKind: "slabOther", flows: [{ date: "2027-04-01", interest: 0, principal: 100000, gain: 10000 }], startValue: 90000 }] });
  const y = familySolve.scalePlan(x, 2);
  assert.equal(y.pool.opening, 2 * x.pool.opening);
  assert.equal(y.holdings?.[0].scss?.deposit, 6000000);
  assert.deepEqual(y.holdings?.[1].flows, [{ date: "2027-04-01", interest: 0, principal: 200000, gain: 20000 }]);
  assert.equal(y.holdings?.[1].startValue, 180000);
  assert.equal(y.equity?.lots[0].cost, 2 * /** @type {any} */ (x.equity).lots[0].cost);
  assert.equal(y.income.monthly, 50000);
});

test("FDs are picker options: within deposit insurance per holder per bank, open to an HUF, taxed as deposit interest", () => {
  const fd = (/** @type {string} */ id, /** @type {string} */ bank) => ({ id, issuer: bank, kind: "fd", lotFace: 1000, price: 100, coupon: 0.08, frequency: "quarterly", maturity: "2031-12-24" });
  const x = base({ offers: [fd("k", "Kappa Bank"), fd("l", "Lambda Bank")], holders: [holder("p", 0), holder("q", 0, { kind: "huf" })], money: 3000000, reinvest: 0.06,
    limits: { ...LIMITS, dicgc: 500000 } });
  const r = picker.pickBonds(x, highs);
  const room = 500000 / (1 + 0.08 / 4);
  const at = (/** @type {string} */ h, /** @type {string} */ id) => r.holdings.filter((q) => q.holder === h && q.id === id).reduce((a, q) => a + q.amount, 0);
  for (const h of ["p", "q"]) for (const id of ["k", "l"]) { assert.ok(at(h, id) <= room + 0.01); assert.ok(at(h, id) > room - 1000); }
  assert.ok(r.uses.includes("dicgc.limit"));
  assert.equal(picker.lotLoss(/** @type {any} */ (fd("k", "Kappa Bank")), x), 0);
  assert.equal(picker.veto(/** @type {any} */ (fd("k", "Kappa Bank")), holder("p", 0), { ...x, limits: LIMITS }), "no deposit insurance limit given for FDs");
  const broken = picker.limitBroken([{ o: /** @type {any} */ (fd("k", "Kappa Bank")), h: holder("p", 0), cost: 1000, unv: false }], [500], x, { lo: 0, hi: Infinity, perBond: 1, perIssuer: 1 });
  assert.match(String(broken?.limit), /deposit insurance \(p at Kappa Bank\)/);
  const [h] = family.pickToHoldings([{ id: "k", holder: "p", lots: 10, amount: 10000 }], /** @type {any[]} */ ([fd("k", "Kappa Bank")]), "2026-12-24");
  assert.equal(h.taxKind, "seniorDepositInterest");
  assert.deepEqual(h.payer, { id: "Kappa Bank", kind: "deposit" });
  void plan;
});

test("a reserve larger than the safe part comes out of equity", () => {
  const a = al.allocate({ capital: 10000000, start: "2026-04-01", monthly: 10000, holders: PARENT, emergencyMonths: 0, reserve: 2000000 });
  assert.equal(a.safe, 2000000);
  assert.equal(a.reserve, 2000000);
  assert.equal(a.equity, 8000000);
  assert.equal(a.scss, 0);
});
