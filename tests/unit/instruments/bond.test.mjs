import { test } from "node:test";
import assert from "node:assert/strict";
import { bond } from "../../../docs/engine/index.mjs";

const near = (got, want, tol = 1e-6) => assert.ok(Math.abs(got - want) <= tol, `got ${got}, want ${want}`);
const B = (over = {}) => ({ face: 100000, coupon: 0.09, frequency: "quarterly", maturity: "2029-12-24", ...over });

test("cash flows run back from maturity, skip what is already paid, and repay face at the end", () => {
  const f = bond.cashFlows(B(), "2027-01-10");
  assert.equal(f[0].date, "2027-03-24");
  assert.equal(f.length, 12);
  assert.ok(f.every((x) => x.interest === 2250));
  assert.equal(f.at(-1).principal, 100000);
  assert.deepEqual(bond.cashFlows(B(), "2029-12-24"), []);
  assert.equal(bond.cashFlows(B({ frequency: "monthly" }), "2029-09-24").length, 3);
});

test("a given first coupon date sets the schedule forward", () => {
  const f = bond.cashFlows(B({ frequency: "annual", firstCoupon: "2027-06-30", maturity: "2029-12-24" }), "2026-12-24");
  assert.deepEqual(f.map((x) => x.date), ["2027-06-30", "2028-06-30", "2029-06-30", "2029-12-24"]);
});

test("bad bonds are refused, and a bond with no known coupon must use the coupon range", () => {
  assert.throws(() => bond.cashFlows(B({ face: 0 }), "2026-12-24"), /face value/);
  assert.throws(() => bond.cashFlows(B({ frequency: "weekly" }), "2026-12-24"), /frequency/);
  assert.throws(() => bond.cashFlows(B({ coupon: null }), "2026-12-24"), /couponRange/);
  assert.throws(() => bond.cashFlows(B({ coupon: -0.01 }), "2026-12-24"), /0 or more/);
  const r = bond.couponRange(0.095);
  assert.equal(r.flagged, "coupon not known");
  near(r.coupons[0], 0.085); near(r.coupons[2], 0.105);
  assert.equal(bond.couponRange(0.005).coupons[0], 0);
});

test("price and yield invert each other, and price falls when yields rise", () => {
  const f = bond.cashFlows(B(), "2026-12-24");
  const p = bond.priceAt(f, "2026-12-24", 0.093);
  near(bond.yieldFromPrice(f, "2026-12-24", p), 0.093, 1e-9);
  assert.ok(bond.priceAt(f, "2026-12-24", 0.10) < p);
  assert.equal(bond.priceAt([], "2026-12-24", 0.09), 0);
  assert.throws(() => bond.priceAt(f, "2026-12-24", -1), /above -100%/);
  assert.throws(() => bond.yieldFromPrice([], "2026-12-24", 100), /future flows/);
  assert.throws(() => bond.yieldFromPrice(f, "2026-12-24", 1e12), /No yield/);
  assert.throws(() => bond.times(f, "2026-12-24", { basis: "periods" }), /perYear/);
});

test("on the periods basis a G-sec on a coupon date at its own yield is worth par, and between coupons it carries accrued interest", () => {
  const o = { basis: "periods", perYear: 2 };
  const f = bond.cashFlows({ face: 100, coupon: 0.07, frequency: "semiannual", maturity: "2031-12-24" }, "2026-12-24");
  near(bond.priceAt(f, "2026-12-24", bond.fromSemiannual(0.07), o), 100, 1e-9);
  const mid = bond.cashFlows({ face: 100, coupon: 0.07, frequency: "semiannual", maturity: "2031-12-24" }, "2027-03-24");
  const dirty = bond.priceAt(mid, "2027-03-24", bond.fromSemiannual(0.07), o);
  assert.ok(dirty > 100 && dirty < 103.5, `dirty price ${dirty}`);
});

test("duration and convexity: a zero-coupon bond's duration is its term; a coupon bond's is shorter", () => {
  const z = bond.cashFlows({ face: 100, coupon: 0, frequency: "maturity", maturity: "2031-12-24" }, "2026-12-24");
  const rz = bond.riskMeasures(z, "2026-12-24", 0.08);
  near(rz.macaulay, 1826 / 365);
  near(rz.modified, rz.macaulay / 1.08);
  const c = bond.riskMeasures(bond.cashFlows(B({ maturity: "2031-12-24" }), "2026-12-24"), "2026-12-24", 0.09);
  assert.ok(c.macaulay < 5 && c.macaulay > 3.5);
  assert.ok(c.priceDown1 - c.price > c.price - c.priceUp1, "convexity: a fall in yield gains more than a rise loses");
  assert.ok(c.convexity > 0);
  assert.throws(() => bond.riskMeasures([], "2026-12-24", 0.09), /No future flows/);
  assert.equal(c.shiftOn, "effective annual yield");
});

test("for a G-sec the 1-point stress moves the half-yearly quoted yield, as the blueprint's figures do", () => {
  const o = { basis: "periods", perYear: 2 };
  const f = bond.cashFlows({ face: 100, coupon: 0.0726, frequency: "semiannual", maturity: "2036-12-24" }, "2026-12-24");
  const r = bond.riskMeasures(f, "2026-12-24", bond.fromSemiannual(0.0726), o);
  assert.equal(r.shiftOn, "half-yearly quoted yield");
  near(r.priceUp1, 93.28, 0.005);  // 8.26% quoted, which is 8.43% effective
  near(bond.toSemiannual(bond.fromSemiannual(0.0726)), 0.0726, 1e-12);
});

test("by plan year, interest and principal land in the year their payment ends", () => {
  const f = bond.cashFlows({ face: 100000, coupon: 0.09, frequency: "annual", maturity: "2029-12-24" }, "2026-12-24");
  const y = bond.byPlanYear(f, "2026-12-24", 3);
  assert.deepEqual(y.interest, [0, 9000, 9000, 9000]);
  assert.deepEqual(y.principal, [0, 0, 0, 100000]);
  assert.deepEqual(bond.byPlanYear(f, "2026-12-24", 2).principal, [0, 0, 0]);
});

test("T-bill yields and half-yearly conversion", () => {
  near(bond.tbillYield({ face: 100, price: 98.2, days: 91 }).effectiveYield, (100 / 98.2) ** (365 / 91) - 1);
  assert.throws(() => bond.tbillYield({ face: 100, price: 101, days: 91 }), /at or below face/);
  assert.throws(() => bond.tbillYield({ face: 100, price: 95, days: 400 }), /364 days/);
  near(bond.fromSemiannual(0.07262), 0.07394, 1e-5); // the blueprint's 10-year G-sec: 7.262% half-yearly = 7.394% effective
});
