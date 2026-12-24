import { test } from "node:test";
import assert from "node:assert/strict";
import { fc, check } from "../../helpers/property.mjs";
import { plan, solve } from "../../../docs/engine/index.mjs";
import { R26 } from "../../helpers/tax.mjs";

const yieldA = fc.double({ min: 0.01, max: 0.12, noNaN: true });
const monthly = fc.integer({ min: 0, max: 300000 });
const years = fc.integer({ min: 1, max: 40 });
const T = { files: [R26], holders: [{ id: "p", kind: "individual", ageBand: "below60" }], owners: { p: 1 } };

test("every row adds up: cash = previous cash + interest + inflows - income - tax", () => {
  check(fc.property(yieldA, monthly, fc.integer({ min: 1, max: 120 }), fc.integer({ min: 0, max: 5e7 }), fc.boolean(), (y, m, n, c, taxed) => {
    const r = plan.project({ start: "2026-12-24", periods: n, period: "month", income: { monthly: m, keep: false },
      pool: { opening: c, rate: y, owners: { p: 1 } }, holders: T.holders, tax: taxed ? { files: [R26] } : false });
    let prev = c;
    for (const row of r.rows) {
      assert.ok(Math.abs(row.cash - (prev + row.poolInterest + row.inflow - row.income - row.tax)) <= 1e-6 * Math.max(1, Math.abs(prev)));
      if (prev <= 0) assert.equal(row.poolInterest, 0);
      prev = row.cash;
    }
    assert.equal(r.ok, r.rows.every((x) => x.cash >= -0.005));
  }), { runs: 200 });
});

test("the least capital works and a rupee less doesn't (no tax), and solving back for the income returns it", () => {
  check(fc.property(yieldA, fc.integer({ min: 1, max: 300000 }), years, fc.boolean(), fc.constantFrom("month-end", "year-end"), fc.double({ min: 0, max: 0.06, noNaN: true }),
    (y, m, n, keep, timing, g) => {
      const s = { timing, years: n, yield: y, keep, growth: keep ? 0 : g, tax: /** @type {false} */ (false) };
      const { capital } = solve.solveCapital({ ...s, monthly: m });
      assert.equal(solve.works(s, capital, m), true);
      assert.equal(solve.works(s, capital - 1, m), false);
      const back = solve.solveIncome({ ...s, capital }).monthly;
      assert.ok(Math.abs(back - m) <= 0.01 + 1e-9 * m, `${back} vs ${m}`);
    }), { runs: 200 });
});

test("R1-07: paying monthly needs at least as much capital as paying once at each year's end", () => {
  check(fc.property(yieldA, fc.integer({ min: 1000, max: 300000 }), years, fc.boolean(), (y, m, n, keep) => {
    const s = { years: n, yield: y, keep, tax: /** @type {false} */ (false), monthly: m };
    const mo = solve.solveCapital({ ...s, timing: "month-end" }).capital, yr = solve.solveCapital({ ...s, timing: "year-end" }).capital;
    assert.ok(mo >= yr - 0.01, `${mo} < ${yr}`);
  }), { runs: 200 });
});

test("with tax, the least capital works and capitals Rs 1,000 to Rs 50,000 below it don't", () => {
  check(fc.property(fc.double({ min: 0.05, max: 0.1, noNaN: true }), fc.integer({ min: 50000, max: 400000 }), fc.integer({ min: 0, max: 3000000 }), fc.constantFrom("month-end", "year-end"),
    (y, m, other, timing) => {
      const tax = { ...T, holders: [{ id: "p", kind: /** @type {const} */ ("individual"), ageBand: /** @type {const} */ ("below60"), otherIncome: { slabOther: other } }] };
      const s = { timing, yield: y, keep: true, tax };
      const { capital } = solve.solveCapital({ ...s, monthly: m });
      assert.equal(solve.works(s, capital, m), true);
      for (const d of [1000, 2000, 5000, 10000, 25000, 50000]) assert.equal(solve.works(s, capital - d, m), false, `works at ${capital - d}, below ${capital}`);
    }), { runs: 40 });
});

test("tax rounds settle to the same plan from either starting guess", () => {
  check(fc.property(yieldA, fc.integer({ min: 0, max: 500000 }), fc.integer({ min: 1e6, max: 1e8 }), (y, m, c) => {
    const x = (/** @type {"none" | "high"} */ firstGuess) => plan.project({ start: "2026-12-24", periods: 36, period: "month", income: { monthly: m, keep: false },
      pool: { opening: c, rate: y, owners: { p: 1 } }, holders: T.holders, tax: { files: [R26], firstGuess } });
    const a = x("none"), b = x("high");
    assert.ok(Math.abs(a.final - b.final) <= 1, `${a.final} vs ${b.final}`);
  }), { runs: 60 });
});
