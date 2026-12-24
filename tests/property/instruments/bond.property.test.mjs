import { test } from "node:test";
import assert from "node:assert/strict";
import { fc, check } from "../../helpers/property.mjs";
import { bond, dates as D, credit } from "../../../docs/engine/index.mjs";

const isoIn = (a, b) => fc.integer({ min: D.toDay(a), max: D.toDay(b) }).map(D.fromDay);
const bondArb = fc.record({
  face: fc.integer({ min: 1000, max: 10_000_000 }),
  coupon: fc.double({ min: 0, max: 0.15, noNaN: true }),
  frequency: fc.constantFrom("monthly", "quarterly", "semiannual", "annual", "maturity"),
  maturity: isoIn("2027-01-01", "2066-12-31"),
});
const settle = "2026-12-24";

test("every bond repays its face exactly once, after settlement, in date order", () => {
  check(fc.property(bondArb, (b) => {
    const f = bond.cashFlows(b, settle);
    assert.equal(f.reduce((a, x) => a + x.principal, 0), b.face);
    assert.ok(f.every((x, i) => x.date > settle && (i === 0 || x.date > f[i - 1].date)));
    assert.equal(f.at(-1).date, b.maturity);
  }));
});

test("price falls as the yield rises, and the yield from the price gives the price back", () => {
  check(fc.property(bondArb, fc.double({ min: 0.001, max: 0.25, noNaN: true }), fc.double({ min: 0.0001, max: 0.05, noNaN: true }), (b, y, dy) => {
    const f = bond.cashFlows(b, settle);
    const p = bond.priceAt(f, settle, y);
    assert.ok(bond.priceAt(f, settle, y + dy) < p);
    const back = bond.yieldFromPrice(f, settle, p);
    assert.ok(Math.abs(bond.priceAt(f, settle, back) - p) <= p * 1e-9);
  }));
});

test("Macaulay duration is positive and never longer than the time to maturity", () => {
  check(fc.property(bondArb, fc.double({ min: 0.001, max: 0.25, noNaN: true }), (b, y) => {
    const r = bond.riskMeasures(bond.cashFlows(b, settle), settle, y);
    const T = D.yearFraction(settle, b.maturity);
    assert.ok(r.macaulay > 0 && r.macaulay <= T + 1e-9);
    assert.ok(r.priceUp1 < r.price && r.priceDown1 > r.price);
  }));
});

test("dates: adding and removing months returns to the start for days up to 28, and tax years conserve totals", () => {
  check(fc.property(isoIn("1950-01-01", "2090-12-28"), fc.integer({ min: -600, max: 600 }), fc.array(fc.tuple(isoIn("2026-01-01", "2066-12-31"), fc.integer({ min: -1e6, max: 1e6 }))), (d, m, fl) => {
    if (Number(d.slice(8)) <= 28) assert.equal(D.addMonths(D.addMonths(d, m), -m), d);
    const flows = fl.map(([date, amount]) => ({ date, amount }));
    assert.equal(D.sumByTaxYear(flows).reduce((a, x) => a + x.amount, 0), flows.reduce((a, x) => a + x.amount, 0));
  }));
});

test("cumulative default never falls as the years lengthen", () => {
  const table = { agency: "T", asOf: "", points: { A: [[1, 0.001], [3, 0.0058], [5, 0.011]] } };
  check(fc.property(fc.double({ min: 0, max: 40, noNaN: true }), fc.double({ min: 0, max: 10, noNaN: true }), (t, dt) => {
    assert.ok(credit.cumulativeDefault(table, "A", t + dt) >= credit.cumulativeDefault(table, "A", t) - 1e-12);
  }));
});
