import { test } from "node:test";
import assert from "node:assert/strict";
import { pickerFamily, pickerTax, picker } from "../../../docs/engine/index.mjs";
import { R26 } from "../../helpers/tax.mjs";
import { highs, base, corp } from "../../helpers/picker.mjs";

const near = (a, b, tol = 1) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
const g = (/** @type {string} */ id, /** @type {number} */ c, /** @type {string} */ mat) => ({ id, issuer: "Government of India", kind: /** @type {const} */ ("gsec"), lotFace: 10000, price: 100, coupon: c, frequency: /** @type {const} */ ("semiannual"), maturity: mat });
const GSECS = [g("G75", 0.075, "2034-12-24"), g("G76", 0.076, "2035-12-24")];
const ind = (/** @type {string} */ id, /** @type {any} */ other = {}, /** @type {number | undefined} */ money = undefined) =>
  ({ tax: { id, kind: /** @type {const} */ ("individual"), ageBand: /** @type {const} */ ("below60"), otherIncome: other }, ...(money !== undefined ? { money } : {}) });

test("P7-01: Rs 3 crore between two holders with no other income is split, not put on one holder", () => {
  const x = base({ offers: GSECS, money: 30000000, files: [R26], holders: [ind("a"), ind("b")] });
  const r = pickerFamily.pickForFamily(x, highs);
  assert.equal(r.usable, true);
  near(/** @type {any} */ (r).split.a, 15000000, 0.011 * 30000000);
  for (const h of ["a", "b"]) near(/** @type {any} */ (r).addedTax[h]["2027-28"], 0, 1);   // each holder's 11.25 lakh is under the rebate
  // all on one holder (the picker takes the 7.6% bond): Rs 22.8 lakh of interest a year, tax
  // (20,000 + 40,000 + 60,000 + 80,000 + 70,000) x 1.04 = 2,80,800; the review's 22.5 lakh at 7.5% gives 2,73,000
  const corner = pickerTax.pickWithTax({ ...x, holders: [ind("a", {}, 30000000), ind("b", {}, 0)] }, highs);
  const t = pickerFamily.addedTax(x, /** @type {any} */ (corner.holdings));
  const interest = pickerFamily.incomeByYear(x, /** @type {any} */ (corner.holdings)).a["2027-28"].slabOther;
  near(interest, 2280000, 1);
  near(t.a["2027-28"], 280800, 1);
  assert.ok(/** @type {any} */ (r).familyValue > pickerFamily.familyValue(x, /** @type {any} */ (corner.holdings)) + 1e6);
});

test("P7-01: the holders' order doesn't change the answer", () => {
  const run = (/** @type {any[]} */ hs) => pickerFamily.pickForFamily(base({ offers: GSECS, money: 4000000, files: [R26], holders: hs }), highs);
  const a = run([ind("sal", { salaryOrPension: 1100000 }), ind("none")]), b = run([ind("none"), ind("sal", { salaryOrPension: 1100000 })]);
  near(/** @type {any} */ (a).familyValue, /** @type {any} */ (b).familyValue, 1);
  // with 15 lakh of salary the second holder should take nearly all of it
  const c = run([ind("sal", { salaryOrPension: 1500000 }), ind("none")]);
  assert.ok(/** @type {any} */ (c).split.none >= 0.79 * 4000000, JSON.stringify(/** @type {any} */ (c).split));
});

test("a holder given money keeps exactly that ceiling; the rest is split among the others", () => {
  const r = pickerFamily.pickForFamily(base({ offers: GSECS, money: 3000000, files: [R26], holders: [ind("own", {}, 1000000), ind("a"), ind("b")] }), highs);
  assert.equal(r.usable, true);
  near(/** @type {any} */ (r).split.a + /** @type {any} */ (r).split.b, 2000000, 1);
  assert.equal("own" in /** @type {any} */ (r).split, false);
  assert.ok(/** @type {any} */ (r).holdings.filter((/** @type {any} */ h) => h.holder === "own").reduce((s, /** @type {any} */ h) => s + h.amount, 0) <= 1000000 + 1e-6);
  const solo = pickerFamily.pickForFamily(base({ offers: GSECS, money: 500000, files: [R26], holders: [ind("only")] }), highs);
  assert.equal(solo.usable, true);
});

test("a pick whose rates don't settle is never the plan", () => {
  const offers = ["Na", "Ob", "Pe"].map((n, i) => corp(n, `${n} Finance`, 0.11 + 0.002 * i, "2029-12-24"));
  const x = base({ offers, money: 190000, horizon: "2030-12-31", files: [R26], maxRounds: 1, holders: [ind("p", { slabOther: 1190000 })] });
  const once = pickerTax.pickWithTax(x, highs);
  assert.equal(once.usable, false);
  assert.ok(once.lastTwoRates);
  const r = pickerFamily.pickForFamily(x, highs);
  assert.equal(r.usable, false);
  assert.match(String(/** @type {any} */ (r).reason), /settled/);
});

test("rev 242: the gain on a bond held to maturity takes the costlier reading, holder by holder", () => {
  const disc = corp("D", "Disc Co", 0.07, "2028-12-24", { frequency: "annual", lotFace: 100000, price: 96 });
  const x = base({ offers: [disc], money: 0, files: [R26], holders: [ind("rich", { slabOther: 3000000 }), ind("low", { slabOther: 600000 })] });
  const hold = (/** @type {string} */ h) => [{ id: "D", holder: h, lots: 1 }];
  // 30% slab: the 4,000 gain at 30% + cess, not 12.5%
  near(pickerFamily.addedTax(x, hold("rich")).rich["2028-29"], (7000 + 4000) * 0.3 * 1.04, 1);
  // 6 lakh of slab income: as slab income the 11,000 is under the rebate, but as a long-term gain the 4,000 is
  // taxed at 12.5% + cess, since the rebate covers slab tax only; the costlier reading is the gain's 520
  near(pickerFamily.addedTax(x, hold("low")).low["2028-29"], 4000 * 0.125 * 1.04, 1);
});

test("the state-loan and unrated caps share the fixed cap base when one is given", () => {
  const sdl = { id: "S", issuer: "State", state: "Goa", kind: /** @type {const} */ ("sdl"), lotFace: 10000, price: 100, coupon: 0.09, frequency: /** @type {const} */ ("semiannual"), maturity: "2031-06-24" };
  const h = [{ id: "a", kind: /** @type {const} */ ("individual"), slabRate: { default: 0 }, bondGainRate: 0 }];
  const small = picker.pickBonds(base({ offers: [sdl], money: 500000, holders: h }), highs);
  const big = picker.pickBonds(base({ offers: [sdl], money: 500000, capBase: 2000000, holders: h }), highs);
  assert.equal(small.spent, 100000);    // 20% of the bond money
  assert.equal(big.spent, 400000);      // 20% of the 20 lakh safe part
});
