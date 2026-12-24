import { test } from "node:test";
import assert from "node:assert/strict";
import { solve, tax } from "../../../docs/engine/index.mjs";
import { R26 } from "../../helpers/tax.mjs";

const near = (a, b, tol = 1) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
const T = (/** @type {any} */ h = {}) => ({ files: [R26], holders: [{ id: "p", kind: "individual", ageBand: "below60", ...h }], owners: { p: 1 } });

/**
 * Required behaviour 9's brute force: the solver's answer works, and no capital in Rs 1,000 steps from
 * `from` up to it does. (A scan can't find the answer itself when it is a single point, as at exactly
 * 12 lakh of interest, where any more interest is inside the relief zone.)
 */
const leastByScan = (/** @type {any} */ s, /** @type {number} */ answer, /** @type {number} */ from) => {
  assert.equal(solve.works(s, answer, s.monthly), true);
  for (let c = from; c < answer - 0.01; c += 1000) assert.equal(solve.works(s, c, s.monthly), false, `Rs ${c} works, below the answer ${answer}`);
};

test("R1-01: Rs 1 lakh a month kept, taxed: the least capital, not the second root, and a Rs 1,000 scan agrees", () => {
  const year = { timing: /** @type {const} */ ("year-end"), yield: 0.09, keep: true, tax: T(), monthly: 100000 };
  const y = solve.solveCapital(year).capital;
  near(y, 13333333.33, 0.05);
  assert.ok(Math.abs(y - 14154818) > 1e5);
  leastByScan(year, y, 12000000);
  // month-end: interest of exactly 12 lakh a tax year, under the rebate
  const month = { ...year, timing: /** @type {const} */ ("month-end") };
  const m = solve.solveCapital(month).capital;
  near(m, 100000 / (1.09 ** (1 / 12) - 1), 0.05);
  leastByScan(month, m, 12500000);
});

test("inside a relief zone a little more capital can fail, which is why bisection alone is not enough", () => {
  const year = { timing: /** @type {const} */ ("year-end"), yield: 0.09, keep: true, tax: T(), monthly: 100000 };
  assert.equal(solve.works(year, solve.solveCapital(year).capital, 100000), true);
  assert.equal(solve.works(year, 13340000, 100000), false);
  assert.equal(solve.works(year, 13600000, 100000), false);          // 12.24 lakh of interest: cess on top of the relief
  assert.equal(solve.works(year, 14300000, 100000), true);
});

test("a holder whose other income already sits near the rebate line: the answer is still the least, by a Rs 1,000 scan", () => {
  const s = { timing: /** @type {const} */ ("year-end"), yield: 0.08, keep: true, tax: T({ otherIncome: { slabOther: 1100000 } }), monthly: 40000 };
  const c = solve.solveCapital(s).capital;
  leastByScan(s, c, 4000000);
  assert.equal(solve.works(s, c - 1, 40000), false);
});

test("the solvers' simple cases: nothing asked needs nothing, and money that shrinks can never be kept", () => {
  assert.equal(solve.solveCapital({ timing: "month-end", years: 5, yield: 0.07, keep: false, tax: false, monthly: 0 }).capital, 0);
  assert.throws(() => solve.solveCapital({ timing: "year-end", years: 5, yield: -0.01, keep: true, tax: false, monthly: 1000 }), /No capital pays/);
  assert.equal(solve.solveIncome({ timing: "month-end", years: 5, yield: 0.07, keep: false, tax: false, capital: 0 }).monthly, 0);
  assert.throws(() => solve.solveCapital({ timing: "month-end", yield: 0.07, keep: false, tax: false, monthly: 1 }), /needs a number of years/);
  assert.throws(() => solve.solveCapital({ timing: "daily", years: 1, yield: 0.07, keep: false, tax: false, monthly: 1 }), /timing/);
  assert.throws(() => solve.solveCapital({ timing: "month-end", years: 0, yield: 0.07, keep: false, tax: false, monthly: 1 }), /years must/);
  assert.throws(() => solve.solveCapital({ timing: "month-end", years: 1, yield: 0.07, keep: false, tax: false, monthly: -1 }), /0 or more/);
  assert.throws(() => solve.solveIncome({ timing: "month-end", years: 1, yield: 0.07, keep: false, tax: false, capital: -1 }), /0 or more/);
});

test("blueprint figures: Rs 50,000 a month used up over 35 years at 7.5%, flat or rising, and kept at 7.394%", () => {
  const use = (/** @type {number} */ g) => solve.solveCapital({ timing: "month-end", years: 35, growth: g, yield: 0.075, keep: false, tax: false, monthly: 50000 }).capital;
  const pv = (/** @type {number} */ g) => { const r = 1.075 ** (1 / 12) - 1; let s = 0; for (let k = 0; k < 420; k++) s += (50000 * (1 + g) ** Math.floor(k / 12)) / (1 + r) ** (k + 1); return s; };
  for (const g of [0, 0.04, 0.06]) near(use(g), pv(g), 0.05);
  assert.equal(Math.round(use(0) / 1e5) / 10, 7.6);                     // "about Rs 76.1 lakh"
  assert.equal(Math.round(use(0.04) / 1e6) / 10, 1.2);                  // "Rs 1.22 crore"
  near(solve.solveCapital({ timing: "month-end", yield: 0.07394, keep: true, tax: false, monthly: 50000 }).capital, 50000 / (1.07394 ** (1 / 12) - 1), 0.05);
});

test("required behaviour 7: with a 6-month emergency fund out of Rs 10 lakh, the fund is 6 x the income and the rest pays it", () => {
  const s = { timing: /** @type {const} */ ("month-end"), yield: 0.09, keep: true, tax: false, capital: 1000000, months: 6 };
  const r = solve.solveWithEmergencyFund(s);
  const g = 1.09 ** (1 / 12) - 1;
  near(r.monthly, (1000000 * g) / (1 + 6 * g), 0.5);
  near(r.emergencyFund, 6 * r.monthly, 1e-9);
  near(r.invested + r.emergencyFund, 1000000, 1e-9);
  assert.equal(solve.works(s, r.invested, r.monthly), true);
  assert.equal(solve.works(s, 1000000 - 6 * (r.monthly + 0.5), r.monthly + 0.5), false);
  assert.equal(solve.solveWithEmergencyFund({ ...s, capital: 0 }).monthly, 0);
  assert.throws(() => solve.solveWithEmergencyFund({ ...s, months: -1 }), /0 or more/);
  const none = solve.solveWithEmergencyFund({ ...s, months: 0 });
  near(none.monthly, 1000000 * g, 0.5);
});

test("gross for net: the least gross in either regime, across the rebate and the old regime's cliff", () => {
  const g = (/** @type {number} */ net, /** @type {"new" | "old"} */ regime) => solve.grossForNet({ targetNet: net, regime, ageBand: "below60" }, R26).gross;
  assert.equal(g(1200000, "new"), 1200000);
  // no gross inside the relief zone nets more than 12 lakh, so the least is where the relief stops binding
  near(g(1200001, "new"), (1200001 + 62400 - 187200) / 0.844, 0.01);
  assert.equal(g(500000, "old"), 500000);
  near(g(500001, "old"), (500001 + 13000 - 104000) / 0.792, 0.01);      // 12,500 + 20% above 5 lakh, with cess
  const big = g(2e7, "new");
  near(big - tax.taxUnder({ kind: "individual", ageBand: "below60", income: { slabOther: big } }, "new", R26).tax, 2e7, 0.01);
  assert.throws(() => solve.grossForNet({ targetNet: -1, regime: "new", ageBand: "below60" }, R26), /0 or more/);
});

test("P6-01: keeping the capital with a rising income needs the years to the plan's end age", () => {
  assert.throws(() => solve.solveCapital({ timing: "month-end", growth: 0.04, yield: 0.09, keep: true, tax: false, monthly: 50000 }), /end age/);
  const c30 = solve.solveCapital({ timing: "month-end", years: 30, growth: 0.04, yield: 0.09, keep: true, tax: false, monthly: 50000 }).capital;
  const c3 = solve.solveCapital({ timing: "month-end", years: 3, growth: 0.04, yield: 0.09, keep: true, tax: false, monthly: 50000 }).capital;
  assert.ok(c30 > c3 * 1.3, `${c30} vs ${c3}`);                        // the longer run needs much more
  assert.equal(solve.solveCapital({ timing: "month-end", yield: 0.09, keep: true, tax: false, monthly: 50000 }).capital > 0, true);   // flat: 3 years is enough
});

test("P6-03: a least root on the rebate's knife edge is flagged with the robust figure beside it, rounded up", () => {
  const month = solve.solveCapital({ timing: "month-end", yield: 0.09, keep: true, tax: T(), monthly: 100000 });
  const e = /** @type {NonNullable<typeof month.edge>} */ (month.edge);
  assert.ok(e);
  near(e.least, 100000 / (1.09 ** (1 / 12) - 1), 0.05);
  assert.equal(Number.isInteger(e.robust), true);
  assert.ok(e.robust > 14700000 && e.robust < 14730000, `${e.robust}`);   // the fault-finder's 10,000-step scan: 1,47,30,000
  for (const d of [0, 1000, 10000, 100000]) assert.equal(solve.works({ timing: "month-end", yield: 0.09, keep: true, tax: T() }, e.robust + d, 100000), true);
  assert.equal(solve.works({ timing: "month-end", yield: 0.09, keep: true, tax: T() }, e.robust - 1000, 100000), false);
  assert.ok(e.shortfallJustAbove > 0);
  assert.match(e.note, /robust/);
  const year = solve.solveCapital({ timing: "year-end", yield: 0.09, keep: true, tax: T(), monthly: 100000 }).edge;
  assert.ok(year && year.robust > 14150000 && year.robust < 14160000);   // the first version's second root, now shown as the safe figure
  // away from any edge there is no flag
  assert.equal(solve.solveCapital({ timing: "month-end", yield: 0.09, keep: true, tax: T(), monthly: 30000 }).edge, null);
  assert.equal(solve.solveCapital({ timing: "month-end", yield: 0.09, keep: true, tax: false, monthly: 30000 }).edge, null);
});

test("P6-04: candidate points use the holder's other income as the tax engine counts it, after the standard deduction", () => {
  // pension of 11,75,000: 11,00,000 after the new regime's 75,000 deduction, so 12 lakh is reached with
  // 1,00,000 of plan interest: at 9%, year end, a capital of 11,11,111.11
  const s = { timing: /** @type {const} */ ("year-end"), yield: 0.09, keep: true, tax: T({ otherIncome: { salaryOrPension: 1175000 } }), monthly: 5000 };
  const c = solve.candidateCapitals(s, 5000, 5e6);
  assert.ok(c.some((x) => Math.abs(x - 1111111.11) < 0.01), "the exact edge is a candidate");
  const r = solve.solveCapital(s).capital;
  leastByScan(s, r, 0);
});
