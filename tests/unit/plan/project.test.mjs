import { test } from "node:test";
import assert from "node:assert/strict";
import { plan, solve } from "../../../docs/engine/index.mjs";
import { R26 } from "../../helpers/tax.mjs";

const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
const one = (/** @type {any} */ more = {}) => [{ id: "p", kind: "individual", ageBand: "below60", ...more }];
const base = (/** @type {any} */ x) => ({ period: "month", tax: false, ...x });

test("required behaviour 4: a January start with one bond paying in March draws January and February from the reserve", () => {
  const holdings = [{ id: "b", owner: "p", taxKind: "slabOther", flows: [{ date: "2027-03-15", interest: 60000, principal: 0 }] }];
  const r = plan.project(base({ start: "2027-01-01", periods: 3, income: { monthly: 30000, keep: false }, pool: { opening: 60000, rate: 0 }, holdings }));
  assert.deepEqual(r.rows.map((x) => [x.date, x.income, x.inflow, x.cash]),
    [["2027-01-31", 30000, 0, 30000], ["2027-02-28", 30000, 0, 0], ["2027-03-31", 30000, 60000, 30000]]);
  assert.equal(r.ok, true);
  assert.equal(r.minCash, 0);
});

test("required behaviour 3: the reserve covers every month until the bond pays, and equals the hand-worked gap", () => {
  // 30,000 a month for 12 months from January, cash earning nothing; the bond pays 60,000 in March and
  // 3,00,000 in December. Months 1 to 11 need 3,30,000, less March's 60,000: a reserve of 2,70,000.
  const holdings = [{ id: "b", owner: "p", taxKind: "slabOther", flows: [{ date: "2027-03-15", interest: 60000, principal: 0 }, { date: "2027-12-15", interest: 0, principal: 300000 }] }];
  const { capital, check } = solve.solveCapital({ start: "2027-01-01", timing: "month-end", years: 1, yield: 0, keep: false, tax: false, holdings, monthly: 30000 });
  near(capital, 270000);
  assert.ok(check.rows.every((x) => x.cash >= -0.005));
  assert.equal(check.rows[10].date, "2027-11-30");
  near(check.rows[10].cash, 0);
});

test("cash never goes below zero: a dip mid-plan fails even when the end is positive, and a negative balance earns nothing", () => {
  const holdings = [{ id: "b", owner: "p", taxKind: "slabOther", flows: [{ date: "2027-06-15", interest: 0, principal: 500000 }] }];
  const r = plan.project(base({ start: "2027-01-01", periods: 12, income: { monthly: 30000, keep: false }, pool: { opening: 60000, rate: 0.12 }, holdings }));
  assert.equal(r.ok, false);
  assert.equal(r.firstShortfall, "2027-03-31");
  assert.ok(r.final > 0);
  const neg = r.rows.filter((x) => x.cash < 0);
  for (const row of r.rows) if (neg.some((n) => n.period === row.period - 1)) assert.equal(row.poolInterest, 0);
});

test("the income rises once a year: payments 13 to 24 are 4% higher", () => {
  const r = plan.project(base({ start: "2026-04-01", periods: 25, income: { monthly: 10000, growth: 0.04, keep: false }, pool: { opening: 1e7, rate: 0.08 } }));
  assert.equal(r.rows[11].income, 10000);
  near(r.rows[12].income, 10400, 1e-9);
  near(r.rows[24].income, 10816, 1e-9);
});

test("a mid-month start pays first at the end of the next month, and that period earns interest for its days", () => {
  const r = plan.project(base({ start: "2026-12-24", periods: 2, income: { monthly: 0, keep: false }, pool: { opening: 1e7, rate: 0.09 } }));
  assert.equal(r.rows[0].date, "2027-01-31");
  near(r.rows[0].poolInterest, 1e7 * (1.09 ** (38 / 365) - 1));
  near(r.rows[1].poolInterest, 1e7 * 1.09 ** (38 / 365) * (1.09 ** (1 / 12) - 1));
});

test("required behaviour 8: from a 24 Dec 2026 start, interest to 31 Mar 2027 is taxed in 2026-27 and the rest in 2027-28", () => {
  const r = plan.project({ start: "2026-12-24", periods: 12, period: "month", income: { monthly: 0, keep: false },
    pool: { opening: 2e7, rate: 0.09, owners: { p: 1 } }, holders: one(), tax: { files: [R26] } });
  const to31Mar = 2e7 * (1.09 ** (38 / 365 + 2 / 12) - 1);
  const all = r.rows.reduce((a, x) => a + x.poolInterest, 0);
  const booked = /** @type {any} */ (r).booked.p;
  near(booked["2026-27"].slabOther, to31Mar);
  near(booked["2027-28"].slabOther, all - to31Mar);
  assert.equal(r.taxByHolderYear.p["2026-27"].added, 0);            // 4.4 lakh: under the rebate
  assert.ok(r.taxByHolderYear.p["2027-28"].added > 0);
});

const bonds = (/** @type {Array<[string, string, number]>} */ list) => list.map(([id, date, interest]) => ({ id, owner: "p", taxKind: "slabOther", payer: { id, kind: "bond" }, flows: [{ date, interest, principal: 0 }] }));

test("R1-14: TDS is cut on each payer's own date, and the balance is paid at filing on 31 July", () => {
  const holdings = bonds([["A", "2027-05-10", 8000], ["B", "2027-08-10", 12000], ["C", "2027-11-10", 15000]]);
  const r = plan.project({ start: "2027-04-01", periods: 24, period: "month", income: { monthly: 0, keep: false }, pool: { opening: 0, rate: 0, owners: { p: 1 } },
    holdings, holders: one({ otherIncome: { slabOther: 2500000 } }), tax: { files: [R26] } });   // 30% band
  const y = r.taxByHolderYear.p["2027-28"];
  near(y.tds, 2700);
  near(y.added, 35000 * 0.3 * 1.04);                                  // 10,920
  const taxIn = (/** @type {string} */ d) => r.rows.find((x) => x.date === d)?.tax ?? NaN;
  near(taxIn("2027-05-31"), 0);
  near(taxIn("2027-08-31"), 1200);
  near(taxIn("2027-11-30"), 1500);
  near(taxIn("2028-07-31"), 10920 - 2700);                            // under 10,000 after TDS: no advance tax
  near(r.rows.reduce((a, x) => a + x.tax, 0), 10920);
});

test("R1-23: under 60 with tax after TDS of 10,000 or more pays advance tax on 15 Jun, Sep, Dec and Mar; a senior doesn't", () => {
  const holdings = bonds([["A", "2027-05-10", 200000]]);
  const run = (/** @type {string} */ ageBand) => plan.project({ start: "2027-04-01", periods: 24, period: "month", income: { monthly: 0, keep: false }, pool: { opening: 0, rate: 0, owners: { p: 1 } },
    holdings, holders: one({ ageBand, otherIncome: { slabOther: 2500000 } }), tax: { files: [R26] } });
  const r = run("below60"), added = 200000 * 0.3 * 1.04, left = added - 20000;
  const taxIn = (/** @type {any} */ p, /** @type {string} */ d) => p.rows.find((/** @type {any} */ x) => x.date === d).tax;
  near(taxIn(r, "2027-05-31"), 20000);
  near(taxIn(r, "2027-06-30"), 0.15 * left);
  near(taxIn(r, "2027-09-30"), 0.3 * left);
  near(taxIn(r, "2027-12-31"), 0.3 * left);
  near(taxIn(r, "2028-03-31"), 0.25 * left);
  near(taxIn(r, "2028-07-31"), 0);
  const s = run("60to79");
  near(taxIn(s, "2027-06-30"), 0);
  near(taxIn(s, "2028-07-31"), s.taxByHolderYear.p["2027-28"].added - 20000);
});

test("TDS above the tax due comes back as a refund at the end of the next December", () => {
  const holdings = bonds([["A", "2027-06-15", 500000]]);
  const r = plan.project({ start: "2027-04-01", periods: 24, period: "month", income: { monthly: 0, keep: false }, pool: { opening: 0, rate: 0, owners: { p: 1 } },
    holdings, holders: one(), tax: { files: [R26] } });
  assert.equal(r.taxByHolderYear.p["2027-28"].added, 0);              // under the rebate, but above the basic exemption: no nil declaration
  near(r.rows.find((x) => x.date === "2027-06-30")?.tax ?? NaN, 50000);
  near(r.rows.find((x) => x.date === "2028-12-31")?.tax ?? NaN, -50000);
  near(r.final, 500000);
});

test("tax still owed after the plan ends counts against the money kept", () => {
  const holdings = bonds([["A", "2027-06-15", 300000]]);
  const r = plan.project({ start: "2027-04-01", periods: 12, period: "month", income: { monthly: 0, keep: true, target: 0 }, pool: { opening: 0, rate: 0, owners: { p: 1 } },
    holdings, holders: one({ ageBand: "60to79", otherIncome: { slabOther: 2500000 } }), tax: { files: [R26] } });
  near(r.taxAfterEnd, 300000 * 0.3 * 1.04 - 30000);
  near(r.final, 300000 - 300000 * 0.3 * 1.04);
});

test("required behaviour 1: the tax rounds give the same answer within Rs 1 from any starting guess; unsettled rounds are reported", () => {
  const x = (/** @type {"none" | "high"} */ firstGuess) => ({ start: "2026-12-24", periods: 60, period: /** @type {const} */ ("month"), income: { monthly: 150000, growth: 0.04, keep: false },
    pool: { opening: 3e7, rate: 0.09, owners: { p: 1 } }, holders: one(), tax: { files: [R26], firstGuess } });
  const a = plan.project(x("none")), b = plan.project(x("high"));
  near(a.final, b.final, 1);
  assert.ok(a.rounds <= 50 && b.rounds <= 50);
  assert.equal(a.settled, true);
  const cut = plan.project({ ...x("high"), tax: { files: [R26], firstGuess: "high", maxRounds: 1 } });
  assert.equal(cut.settled, false);
  assert.equal(cut.lastTwo.length, 2);
  assert.equal(cut.final, Math.min(...cut.lastTwo));
});

test("the projection refuses inputs it can't run", () => {
  const ok = base({ start: "2027-01-01", periods: 12, income: { monthly: 1, keep: false }, pool: { opening: 1, rate: 0 } });
  assert.throws(() => plan.project({ ...ok, periods: 0 }), /periods/);
  assert.throws(() => plan.project({ ...ok, period: "week" }), /period must/);
  assert.throws(() => plan.project({ ...ok, income: { monthly: -1, keep: false } }), /monthly income/);
  assert.throws(() => plan.project({ ...ok, pool: { opening: -1, rate: 0 } }), /opening cash/);
  assert.throws(() => plan.project({ ...ok, tax: { files: [R26] }, pool: { opening: 1, rate: 0, owners: { p: 0.5 } }, holders: one() }), /add up to 1/);
  assert.throws(() => plan.project({ ...ok, tax: { files: [R26] }, pool: { opening: 1, rate: 0, owners: { q: 1 } }, holders: one() }), /No holder q/);
});

test("a tax amount flipping across the advance-tax threshold never settles: the plan works only if both schedules work", () => {
  const T = [{ id: "p", kind: "individual", ageBand: "below60", otherIncome: { slabOther: 18 } }];
  const r = plan.project({ start: "2026-04-01", periods: 36, period: "month", income: { monthly: 399982, keep: true },
    pool: { opening: 14981163.777149681, rate: 0.0943738749071842, owners: { p: 1 } }, holders: T, tax: { files: [R26] } });
  assert.equal(r.settled, false);
  assert.equal(r.rounds, 50);
  assert.equal(r.ok, false);
  assert.ok(Math.abs(r.lastTwo[0] - r.lastTwo[1]) > 1);
});

test("P6-02: a kept plan must keep the holdings' value too, not only the opening cash", () => {
  // Rs 1 lakh of cash and a Rs 10 lakh 9% bond paying yearly, Rs 8,500 a month for 36 months
  const bond = { id: "b", owner: "p", taxKind: /** @type {const} */ ("slabOther"), flows: [
    { date: "2027-03-31", interest: 90000, principal: 0 }, { date: "2028-03-31", interest: 90000, principal: 0 },
    { date: "2029-03-31", interest: 90000, principal: 0 }, { date: "2030-03-31", interest: 90000, principal: 1000000 }] };
  const run = (/** @type {number} */ m, /** @type {any} */ h = bond) => plan.project(base({ start: "2026-04-01", periods: 36, income: { monthly: m, keep: true }, pool: { opening: 100000, rate: 0.09 }, holdings: [h] }));
  const r = run(8500);
  assert.equal(r.target, 1100000);
  assert.ok(r.final < r.target);
  assert.equal(r.ok, false);
  assert.equal(run(7000).ok, true);                                    // 84,000 a year out of 90,000 plus the cash's interest
  assert.equal(run(8500, { ...bond, startValue: 950000 }).target, 1050000);   // a bond bought below face counts at its price
  assert.equal(plan.startValue({ start: "2026-04-01", holdings: [bond] }), 1000000);
});
