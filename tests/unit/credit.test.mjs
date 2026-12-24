import { test } from "node:test";
import assert from "node:assert/strict";
import { credit } from "../../docs/engine/index.mjs";

const near = (got, want, tol = 1e-9) => assert.ok(Math.abs(got - want) <= tol, `got ${got}, want ${want}`);
// A test table, not a real study: only the 3-year AA, A and BBB points are the blueprint's CRISIL FY2026 figures.
const T = { CRISIL: { agency: "CRISIL", asOf: "FY2026", points: { AA: [[1, 0.0005], [3, 0.0014]], A: [[3, 0.0058]], BBB: [[3, 0.0197]] } } };

test("rating bands drop the notch and any outlook", () => {
  assert.equal(credit.ratingBand("AA-"), "AA");
  assert.equal(credit.ratingBand("crisil a+"), "A");
  assert.equal(credit.ratingBand("BBB (Stable)"), "BBB");
  assert.equal(credit.ratingBand("D"), "D");
  assert.equal(credit.ratingBand(""), null);
  assert.equal(credit.ratingBand("Unrated"), null);
});

test("cumulative default: straight line between table years, in proportion beyond the last, never above 1", () => {
  near(credit.cumulativeDefault(T.CRISIL, "AA", 0.5), 0.00025);
  near(credit.cumulativeDefault(T.CRISIL, "AA", 2), 0.00095);
  near(credit.cumulativeDefault(T.CRISIL, "AA", 6), 0.0028);
  near(credit.cumulativeDefault(T.CRISIL, "BBB", 3), 0.0197);
  assert.equal(credit.cumulativeDefault({ agency: "X", asOf: "", points: { B: [[1, 0.5]] } }, "B", 5), 1);
  assert.throws(() => credit.cumulativeDefault(T.CRISIL, "AAA", 1), /no default rates for AAA/);
  assert.throws(() => credit.cumulativeDefault(T.CRISIL, "AA", -1), /0 or more/);
});

test("expected loss uses the bond's own agency, gives government paper none, and borrows no table", () => {
  const el = credit.expectedLoss({ kind: "corporate", rating: "A+", agency: "CRISIL", exposure: 100000, years: 3 }, T, 0.3);
  near(el.loss, 100000 * 0.0058 * 0.7);
  assert.equal(el.unverified, false);
  assert.equal(credit.expectedLoss({ kind: "sdl", exposure: 1e6, years: 10 }, T, 0.3).loss, 0);
  const care = credit.expectedLoss({ kind: "corporate", rating: "AA", agency: "CARE", exposure: 1e5, years: 3 }, T, 0.3);
  assert.equal(care.loss, null);
  assert.equal(care.unverified, true);
  assert.match(care.reason, /no default table loaded for CARE/);
  assert.equal(credit.expectedLoss({ kind: "corporate", rating: null, agency: "CRISIL", exposure: 1, years: 1 }, T, 0.3).reason, "no rating found");
  assert.match(credit.expectedLoss({ kind: "corporate", rating: "AA", exposure: 1, years: 1 }, T, 0.3).reason, /unnamed agency/);
  near(credit.expectedLoss({ kind: "corporate", rating: "D", agency: "CRISIL", exposure: 1000, years: 1 }, T, 0.3).loss, 700);
  assert.throws(() => credit.expectedLoss({ kind: "corporate", rating: "AA", agency: "CRISIL", exposure: 1, years: 1 }, T, 1.2), /between 0 and 1/);
});

test("the government curve is interpolated and flat beyond its ends; spread is yield less the curve", () => {
  const curve = [[1, 0.06], [5, 0.068], [10, 0.0726]];
  near(credit.curveAt(curve, 3), 0.064);
  near(credit.curveAt(curve, 0.25), 0.06);
  near(credit.curveAt(curve, 30), 0.0726);
  near(credit.spread(0.09, curve, 5), 0.022);
  assert.throws(() => credit.curveAt([], 1), /no points/);
});

test("the largest holding's default stops its income and recovers 30% of it", () => {
  const r = credit.largestHoldingDefault([
    { name: "G-sec", exposure: 9e5, yearlyIncome: 65000, kind: "gsec" },
    { name: "Bond A", exposure: 3e5, yearlyIncome: 27000, kind: "corporate" },
    { name: "Bond B", exposure: 2e5, yearlyIncome: 19000, kind: "corporate" },
  ], { recovery: 0.3, stopYears: 3 });
  assert.deepEqual(r, { name: "Bond A", incomeLostPerYear: 27000, yearsWithoutIncome: 3, capitalStuck: 3e5, recovered: 90000, lost: 210000 });
  assert.equal(credit.largestHoldingDefault([{ name: "G-sec", exposure: 1, yearlyIncome: 1, kind: "gsec" }], { recovery: 0.3, stopYears: 3 }), null);
});
