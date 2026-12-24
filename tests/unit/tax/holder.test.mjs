// Unit tests for one holder's tax. Expected figures are worked by hand in each comment; the blueprint's
// own cases are in tests/golden/cases/tax.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tax } from "../../../docs/engine/index.mjs";
import { R26, ind, huf } from "../../helpers/tax.mjs";

const T = (h, regime = "new") => tax.taxUnder(h, regime, R26).tax;
const near = (got, want, tol = 0.5) => assert.ok(Math.abs(got - want) <= tol, `got ${got}, want ${want}`);

test("bad holders and incomes are refused with a reason", () => {
  assert.throws(() => T({ kind: "trust", income: {} }), /individual or an HUF/);
  assert.throws(() => T({ kind: "individual", ageBand: "70", income: {} }), /Unknown age band/);
  assert.throws(() => T(ind(-1)), /0 or more/);
  assert.throws(() => T(ind(NaN)), /0 or more/);
  assert.throws(() => T({ kind: "individual", ageBand: "below60", income: { wages: 1 } }), /Unknown income field/);
  assert.throws(() => T({ kind: "huf", income: { salaryOrPension: 1 } }), /no salary/);
  assert.throws(() => T({ ...ind(1), oldRegimeDeductions: -5 }), /0 or more/);
  assert.throws(() => tax.taxUnder(ind(1), /** @type {any} */ ("middle"), R26), /Unknown regime/);
});

test("zero income pays nothing in either regime, for every kind of holder", () => {
  for (const h of [ind(0), ind(0, "60to79"), ind(0, "80plus"), huf(0), { kind: "individual", ageBand: "below60", income: {} }]) {
    assert.equal(T(h, "new"), 0);
    assert.equal(T(h, "old"), 0);
  }
});

test("version 1 refuses a non-resident holder, and says why", () => {
  assert.equal(T(ind(1200000)), 0);
  assert.throws(() => T({ ...ind(1200000), resident: false }), /resident holders only/);
});

test("standard deduction is capped at the pension, and the seniors' deduction only applies to seniors in the old regime", () => {
  assert.equal(tax.taxUnder({ kind: "individual", ageBand: "60to79", income: { salaryOrPension: 40000 } }, "old", R26).slabIncome, 0);
  const dep = (band) => ({ kind: "individual", ageBand: band, income: { seniorDepositInterest: 600000 } });
  assert.equal(tax.taxUnder(dep("60to79"), "old", R26).slabIncome, 550000);
  assert.equal(tax.taxUnder(dep("below60"), "old", R26).slabIncome, 600000);
  assert.equal(tax.taxUnder(dep("60to79"), "new", R26).slabIncome, 600000);
  // old-regime deductions apply in the old regime only
  assert.equal(tax.taxUnder({ ...ind(700000), oldRegimeDeductions: 150000 }, "old", R26).slabIncome, 550000);
  assert.equal(tax.taxUnder({ ...ind(700000), oldRegimeDeductions: 150000 }, "new", R26).slabIncome, 700000);
});

test("unused basic exemption absorbs gains, the lowest-rate gains first", () => {
  // 2L interest, new regime: 2L of shortfall below the 4L exemption absorbs 2L of short-term equity gain.
  assert.equal(T(ind(200000, "below60", { equityShort: 200000 })), 0);
  // With 3L of short-term gain, 1L is left at 20% = 20,000; the rebate offsets slab tax only, so x 1.04.
  assert.equal(T(ind(200000, "below60", { equityShort: 300000 })), 20800);
  // 2.5L interest leaves 1.5L of shortfall: it clears the 1L of long-term gain above 1.25L first, then 0.5L of
  // the 2L short-term gain; 1.5L x 20% = 30,000, x 1.04.
  assert.equal(T(ind(250000, "below60", { equityLong: 225000, equityShort: 200000 })), 31200);
  // The first 1.25L of long-term equity gain is exempt; bond gains have no such exemption.
  assert.equal(T(ind(500000, "below60", { equityLong: 125000 })), 0);
  near(T(ind(1300000, "below60", { bondLong: 100000 })), (60000 + 0.15 * 100000 + 12500) * 1.04);
});

test("surcharge relief at 50 lakh takes the excess off the gains first (the costlier reading)", () => {
  // 49L interest + 1.1L short-term equity gain = 50.1L. Slab 10,50,000 + gains 22,000 = 10,72,000; 10% surcharge
  // makes 11,79,200. At 50L the 10,000 comes off the gain first, leaving 1L of gain: 10,50,000 + 20,000 = 10,70,000
  // with no surcharge, so tax plus surcharge is held to 10,80,000; x 1.04 = 11,23,200. (Taking it off slab income
  // first would give 11,22,160.)
  near(T(ind(4900000, "below60", { equityShort: 110000 })), 1123200);
  // The fault-finder's case: 49.5L interest + 2L long-term equity gain. Taking the 1.5L off the gain first leaves
  // 10,65,000 at the threshold, so 10,74,375 + 10% = 11,81,812.50 is below the ceiling and no relief binds:
  // x 1.04 = 12,29,085. Slab first would give 12,26,550.
  near(T(ind(4950000, "below60", { equityLong: 200000 })), 1229085);
  assert.ok(tax.taxUnder(ind(4950000, "below60", { equityLong: 200000 }), "new", R26).uses.includes("tax.2026-27.surcharge.relief-cut-order"));
});

test("surcharge on gains is capped at 15% while slab tax takes 25%", () => {
  const r = tax.taxUnder(ind(5000000, "below60", { equityShort: 20000000 }), "new", R26);
  // slab 10,80,000; gains 2Cr x 20% = 40,00,000; surcharge 25% and 15%
  near(r.surcharge, 1080000 * 0.25 + 4000000 * 0.15);
  assert.ok(r.uses.includes("tax.2026-27.surcharge.gains-cap"));
});

test("an HUF gets no rebate and starts at Rs 2.5 lakh in the old regime", () => {
  assert.equal(T(huf(250000), "old"), 0);
  assert.equal(T(huf(400000), "new"), 0);
  assert.equal(T(huf(800000), "new"), 20800);
});

test("the costliest relief reading is used, and recorded, when gains push income past 12 lakh", () => {
  const r = tax.taxUnder({ kind: "individual", ageBand: "below60", income: { salaryOrPension: 1100000, equityLong: 200000 } }, "new", R26);
  assert.equal(r.rebate, 0);
  assert.ok(r.uses.includes("tax.2026-27.rebate.relief-with-gains"));
  assert.ok(!tax.taxUnder(ind(1210000), "new", R26).uses.includes("tax.2026-27.rebate.relief-with-gains"));
});

test("rounding to Rs 10 is offered beside the exact figure, on total income including gains", () => {
  const r = tax.taxUnder(ind(501000), "old", R26);
  assert.equal(r.tax, 13208);
  assert.equal(r.taxRounded, 13210);
  assert.equal(tax.taxUnder(ind(1210004), "new", R26).taxRounded % 10, 0);
  // 5,01,004 rounds down to 5,01,000 total income; with no slab income the difference goes to the largest gain
  assert.equal(tax.taxUnder(ind(0, "below60", { equityShort: 500004, bondLong: 1 }), "new", R26).taxRounded,
    tax.taxUnder(ind(0, "below60", { equityShort: 500000 }), "new", R26).taxRounded);
});

test("the cheaper regime is chosen per holder, and the plan's added tax is the difference", () => {
  const senior = { kind: "individual", ageBand: "60to79", income: { seniorDepositInterest: 600000 } };
  const b = tax.bestRegime(senior, R26);
  assert.equal(b.new.tax, 0);           // 6L is within the 12L rebate
  assert.equal(b.old.tax, 20800);
  assert.equal(b.chosen.regime, "new");
  const withDeductions = { kind: "individual", ageBand: "60to79", income: { slabOther: 1500000 }, oldRegimeDeductions: 600000 };
  // old: 9L taxable at 60-79 = 10,000 + 80,000 = 90,000 x 1.04 = 93,600; new: 15L = 1,05,000 x 1.04 = 1,09,200
  assert.equal(tax.bestRegime(withDeductions, R26).chosen.regime, "old");
  assert.equal(tax.bestRegime(withDeductions, R26).old.tax, 93600);
  const a = tax.addedTax(ind(1100000), { slabOther: 200000 }, R26);
  near(a.added, (60000 + 0.15 * 100000) * 1.04);  // 0 before, 78,000 after
  assert.equal(tax.addedTax(ind(0), {}, R26).added, 0);
});

test("surcharge relief at a threshold doesn't recurse for ever when subtraction leaves income a hair above it", () => {
  // found by the family property test: these amounts once overflowed the stack at the Rs 1 crore threshold
  const r = tax.bestRegime({ kind: "individual", ageBand: "below60", income: { slabOther: 1271604.4479999999, equityLong: 12122754.912 } }, R26);
  assert.ok(Number.isFinite(r.chosen.tax) && r.chosen.tax > 0);
  // and the result is continuous across the threshold: a rupee more income costs at most about a rupee more tax
  const more = tax.bestRegime({ kind: "individual", ageBand: "below60", income: { slabOther: 1271605.4479999999, equityLong: 12122754.912 } }, R26);
  assert.ok(more.chosen.tax - r.chosen.tax >= 0 && more.chosen.tax - r.chosen.tax < 2);
});
