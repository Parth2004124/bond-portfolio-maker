// The refill rule (blueprint module 6), checked on random plans: nothing is sold after a fall unless cash
// would run dry; after a refill the safe part holds its k years whenever there was equity enough; cash
// never goes below zero while any equity is left; and with tax a refill never sells a lot held 12 months or less.
import { test } from "node:test";
import assert from "node:assert/strict";
import { check, fc } from "../../helpers/property.mjs";
import { plan, equity } from "../../../docs/engine/index.mjs";
import { R26 } from "../../helpers/tax.mjs";

const arbPlan = fc.record({
  years: fc.integer({ min: 1, max: 12 }),
  returns: fc.array(fc.double({ min: -0.6, max: 0.4, noNaN: true }), { minLength: 1, maxLength: 12 }),
  safeRate: fc.double({ min: 0, max: 0.1, noNaN: true }),
  yearly: fc.integer({ min: 0, max: 2000000 }),
  growth: fc.double({ min: 0, max: 0.08, noNaN: true }),
  k: fc.integer({ min: 0, max: 8 }),
  cash: fc.integer({ min: 0, max: 20000000 }),
  equity: fc.integer({ min: 0, max: 20000000 }),
});

test("the refill rule holds on random year-end plans", () => {
  check(fc.property(arbPlan, (p) => {
    const r = plan.project({ start: "2026-04-01", periods: p.years, period: "year", income: { monthly: p.yearly / 12, growth: p.growth, keep: false },
      pool: { opening: p.cash, rate: p.safeRate }, tax: false, equity: { lots: [{ cost: p.equity }], returns: p.returns, k: p.k } });
    const sales = /** @type {any[]} */ (r.equitySales);
    r.rows.forEach((row, y) => {
      const ret = p.returns[Math.min(y, p.returns.length - 1)];
      const mine = sales.filter((s) => s.date === row.date);
      if (ret < 0) assert.ok(mine.every((s) => s.reason === "dry"), `year ${y + 1} fell but sold to refill`);
      const next = y + 1 < p.years ? p.yearly * (1 + p.growth) ** (y + 1) : 0;
      if (ret >= 0 && /** @type {number} */ (row.equity) > 0.01) assert.ok(row.cash >= p.k * next - 0.05, `year ${y + 1}: cash ${row.cash} below ${p.k * next}`);
      if (/** @type {number} */ (row.equity) > 0.01) assert.ok(row.cash >= -0.005, `year ${y + 1}: cash below zero with equity left`);
    });
  }), { runs: 300 });
});

test("with tax, a refill never sells a lot held 12 months or less, and gains tax is set aside only on gains", () => {
  check(fc.property(arbPlan, (p) => {
    const r = plan.project({ start: "2026-04-01", periods: 12 * Math.min(p.years, 4), period: "month", income: { monthly: p.yearly / 12, keep: false },
      pool: { opening: p.cash, rate: p.safeRate, owners: { a: 1 } }, holders: [{ id: "a", kind: "individual", ageBand: "below60", otherIncome: { slabOther: 600000 } }],
      tax: { files: [R26] }, equity: { lots: [{ holder: "a", cost: p.equity }], returns: p.returns, k: p.k } });
    for (const s of /** @type {any[]} */ (r.equitySales)) if (s.reason === "refill") assert.ok(s.long && equity.isLongTerm(s.bought, s.date), `refill sold a lot held ${s.days} days`);
    for (const v of Object.values(/** @type {any} */ (r.gainsPaid).a ?? {})) assert.ok(/** @type {number} */ (v) >= -1e-6);
  }), { runs: 40 });
});
