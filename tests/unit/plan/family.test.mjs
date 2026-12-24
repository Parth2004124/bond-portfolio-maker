import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { plan, equity, allocate as al, family, stress, solve, pickerFamily } from "../../../docs/engine/index.mjs";
import { R26 } from "../../helpers/tax.mjs";

const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
const REG = new Set(JSON.parse(readFileSync(new URL("../../../docs/data/assumptions.json", import.meta.url), "utf8")).entries.map((/** @type {any} */ e) => e.id));
const inRegistry = (/** @type {string[]} */ uses) => { for (const u of uses) assert.ok(REG.has(u), `${u} is not in the registry`); };
const rich = (/** @type {string} */ id, /** @type {any} */ more = {}) => ({ id, kind: "individual", ageBand: "below60", otherIncome: { slabOther: 3000000 }, ...more });
const tax = { files: [R26] };

test("equity lots: returns by year, opening, and the 12-month line by calendar date (P8-01)", () => {
  assert.equal(equity.returnFor(0.1, 5), 0.1);
  assert.equal(equity.returnFor([0.1, -0.2, 0.05], 1), -0.2);
  assert.equal(equity.returnFor([0.1, -0.2, 0.05], 9), 0.05);
  assert.throws(() => equity.returnFor([], 0), /rate or a list/);
  assert.throws(() => equity.openLots([{ cost: -1 }], "2026-04-01"), /0 or more/);
  assert.throws(() => equity.openLots([{ cost: 1, bought: "2026-05-01" }], "2026-04-01"), /on or before/);
  assert.equal(equity.isLongTerm("2026-03-31", "2027-03-31"), false);   // the same date a year on
  assert.equal(equity.isLongTerm("2026-03-30", "2027-03-31"), true);
  // leap years: a year on is the same date, 365 or 366 days later
  assert.equal(equity.isLongTerm("2027-01-31", "2028-01-31"), false);   // 365 days, across 29 Feb 2028
  assert.equal(equity.isLongTerm("2028-01-31", "2029-01-31"), false);   // 366 days
  assert.equal(equity.isLongTerm("2027-01-31", "2028-02-01"), true);
  assert.equal(equity.isLongTerm("2028-02-29", "2029-02-28"), false);
  assert.equal(equity.isLongTerm("2028-02-29", "2029-03-01"), true);
  assert.throws(() => equity.sellOldestFirst([], -1, "2026-04-01", 1), /0 or more/);
});

test("lots are sold oldest first, young lots can be left alone, and a dry run changes nothing", () => {
  const lots = equity.openLots([{ holder: "a", bought: "2026-01-01", cost: 100 }, { holder: "b", bought: "2025-01-01", cost: 100, value: 150 }], "2026-04-01");
  const dry = equity.sellOldestFirst(lots, 400, "2026-06-01", 2, { dryRun: true });
  assert.deepEqual(dry.sales.map((s) => [s.holder, s.long]), [["b", true], ["a", false]]);
  near(lotsValue(lots, 2), 500);
  const kept = equity.sellOldestFirst(lots, 1000, "2026-06-01", 2, { longOnly: true });
  assert.deepEqual(kept.sales.map((s) => s.holder), ["b"]);
  near(kept.proceeds, 300);
  near(kept.sales[0].gain, 200);
  near(lotsValue(lots, 2), 200);
  function lotsValue(/** @type {any} */ l, /** @type {number} */ lv) { return equity.lotsValue(l, lv); }
});

test("a sale on the same date a year on is short-term at 20%; a day later, long-term at 12.5% (P8-01)", () => {
  const run = (/** @type {string} */ bought) => plan.project({ start: "2027-03-01", periods: 1, period: "month", income: { monthly: 400000, keep: false },
    pool: { opening: 0, rate: 0, owners: { a: 1 } }, holders: [rich("a")], tax, equity: { lots: [{ holder: "a", bought, cost: 100000, value: 1000000 }], returns: 0, k: 1 } });
  const short = run("2026-03-31"), long = run("2026-03-30");
  const sShort = /** @type {any[]} */ (short.equitySales)[0], sLong = /** @type {any[]} */ (long.equitySales)[0];
  assert.equal(sShort.days, 365); assert.equal(sShort.long, false);
  assert.equal(sLong.days, 366); assert.equal(sLong.long, true);
  // across a leap year, 366 days to the same date is still short-term
  const leap = plan.project({ start: "2029-01-01", periods: 1, period: "month", income: { monthly: 400000, keep: false },
    pool: { opening: 0, rate: 0, owners: { a: 1 } }, holders: [rich("a")], tax, equity: { lots: [{ holder: "a", bought: "2028-01-31", cost: 100000, value: 1000000 }], returns: 0, k: 1 } });
  const sLeap = /** @type {any[]} */ (leap.equitySales)[0];
  assert.equal(sLeap.days, 366); assert.equal(sLeap.long, false);
  // 30% slab income elsewhere, so each gain is taxed at its own rate with 4% cess (and no surcharge below Rs 50 lakh)
  near(/** @type {any} */ (short.gainsPaid).a["2026-27"], 0.2 * 1.04 * sShort.gain);
  near(/** @type {any} */ (long.gainsPaid).a["2026-27"], 0.125 * 1.04 * (sLong.gain - 125000));
  // the cash is left at 0 after the tax set aside: a dry sale sells just enough
  near(short.rows[0].cash, 0); near(long.rows[0].cash, 0);
  assert.equal(short.ok, true);
  inRegistry(short.uses);
});

test("after a fall nothing is sold unless cash would run dry; a dry month sells even a young lot", () => {
  const x = (/** @type {number} */ opening) => plan.project({ start: "2026-04-01", periods: 12, period: "month", income: { monthly: 10000, keep: false },
    pool: { opening, rate: 0, owners: { a: 1 } }, holders: [rich("a")], tax, equity: { lots: [{ holder: "a", cost: 500000 }], returns: -0.3, k: 7 } });
  const enough = x(200000);
  assert.equal(/** @type {any[]} */ (enough.equitySales).length, 0);
  const dry = x(50000);
  const sales = /** @type {any[]} */ (dry.equitySales);
  assert.ok(sales.length > 0 && sales.every((s) => s.reason === "dry" && !s.long));
  assert.ok(dry.rows.every((r) => r.cash >= -0.005));
  assert.equal(dry.ok, true);
});

test("with tax, the first year's refill waits for lots held more than 12 months; the second year's goes ahead", () => {
  const r = plan.project({ start: "2026-04-01", periods: 36, period: "month", income: { monthly: 10000, keep: false },
    pool: { opening: 300000, rate: 0, owners: { a: 1 } }, holders: [rich("a")], tax, equity: { lots: [{ holder: "a", cost: 800000 }], returns: 0.1, k: 5 } });
  const sales = /** @type {any[]} */ (r.equitySales);
  // on 31 Mar 2027 the lot is under a year old: below its 5-year target of Rs 6 lakh, but nothing is sold
  assert.equal(r.rows[11].equitySold, 0);
  near(r.rows[11].cash, 180000);
  assert.ok(sales.length === 1 && sales[0].date === "2028-03-31" && sales[0].long && sales[0].reason === "refill");
  // a year later the refill tops the cash up to 5 x Rs 1,20,000 after the tax set aside
  near(r.rows[23].cash, 600000, 0.02);
});

test("dated outflows leave on their dates and count in the refill's target when due within k years", () => {
  const outflows = [{ date: "2028-06-15", amount: 300000, label: "college fees" }];
  const base = { start: "2026-04-01", periods: 3, period: /** @type {const} */ ("year"), income: { monthly: 100000 / 12, keep: false }, pool: { opening: 500000, rate: 0 }, tax: /** @type {const} */ (false) };
  const r = plan.project({ ...base, outflows, equity: { lots: [{ cost: 500000 }], returns: 0, k: 2 } });
  // year 1 end: cash 4L, target 2 x 1L + 3L of fees = 5L, so 1L is sold
  near(r.rows[0].equitySold, 100000);
  assert.equal(r.rows[2].outflow, 300000);
  assert.throws(() => plan.project({ ...base, outflows: [{ date: "2027-01-01", amount: -1, label: "x" }] }), /0 or more/);
  assert.throws(() => plan.project({ ...base, equity: { lots: [], returns: 0, k: -1 } }), /k years/);
});

test("a kept plan counts the equity at the start, and the equity left at the end less the tax on selling it", () => {
  const r = plan.project({ start: "2026-04-01", periods: 12, period: "month", income: { monthly: 0, keep: true },
    pool: { opening: 0, rate: 0, owners: { a: 1 } }, holders: [rich("a")], tax, equity: { lots: [{ holder: "a", cost: 1000000 }], returns: 0.2, k: 0 } });
  assert.equal(r.target, 1000000);
  near(/** @type {number} */ (r.equityLeft), 1200000, 0.5);
  // sold on the last day, less than 12 months held: 20% of the Rs 2 lakh gain with cess
  near(/** @type {number} */ (r.equityEndTax), 0.2 * 1.04 * (/** @type {number} */ (r.equityLeft) - 1000000), 0.5);
  near(r.final, /** @type {number} */ (r.equityLeft) - /** @type {number} */ (r.equityEndTax));
});

test("a discount bond's gain held to maturity is taxed at the costlier of the two readings in the projection", () => {
  const flows = [{ date: "2028-03-31", interest: 0, principal: 100000, gain: 20000 }];
  const run = (/** @type {any} */ h) => plan.project({ start: "2026-04-01", periods: 24, period: "month", income: { monthly: 0, keep: false },
    pool: { opening: 0, rate: 0, owners: { a: 1 } }, holders: [h], tax, holdings: [{ id: "z", owner: "a", taxKind: "slabOther", flows }] }).taxByHolderYear.a["2027-28"].added;
  // a 30% holder: slab costs more than 12.5%
  near(run(rich("a")), 20000 * 0.3 * 1.04);
  // a holder with no other income: the rebate covers slab tax only, so the long-term reading costs more
  near(run({ id: "a", kind: "individual", ageBand: "below60" }), 0);
  // just under the rebate line: as slab income the rebate covers it, as a long-term gain it pays 12.5% with cess
  near(run({ id: "a", kind: "individual", ageBand: "below60", otherIncome: { slabOther: 1150000 } }), 20000 * 0.125 * 1.04);
});

test("allocation: the emergency fund first, k years of income safe with SCSS first, the rest in equity", () => {
  const holders = [{ id: "f", kind: /** @type {const} */ ("individual"), dob: "1960-05-01" }, { id: "m", kind: /** @type {const} */ ("individual"), dob: "1970-05-01" }];
  const a = al.allocate({ capital: 20000000, start: "2026-04-01", monthly: 100000, holders });
  assert.equal(a.ok, true);
  assert.equal(a.emergencyFund, 600000);
  assert.equal(a.safe, 7 * 12 * 100000);
  near(/** @type {number} */ (a.equity), 20000000 - 600000 - 8400000);
  assert.equal(a.perHolder?.f.scss, 3000000);
  assert.equal(a.perHolder?.m.scss, 0);
  assert.match(String(a.perHolder?.m.scssNote), /under 60/);
  assert.equal(a.capBase, a.safe);
  inRegistry(a.uses);
});

test("allocation: refusals, an HUF, a fixed equity share, and warnings", () => {
  const p = [{ id: "p", kind: /** @type {const} */ ("individual"), ageBand: /** @type {const} */ ("60to79") }];
  assert.equal(al.allocate({ capital: 500000, start: "2026-04-01", monthly: 100000, holders: p }).ok, false);
  const huf = al.allocate({ capital: 5000000, start: "2026-04-01", holders: [{ id: "h", kind: "huf" }] });
  assert.equal(huf.scss, 0); assert.match(String(huf.perHolder?.h.scssNote), /HUF/);
  const short = al.allocate({ capital: 2000000, start: "2026-04-01", monthly: 50000, holders: p });
  assert.equal(short.equity, 0);
  assert.ok(short.warnings?.some((w) => /doesn't cover 7 years/.test(w)) && short.warnings.some((w) => /age band/.test(w)));
  const fixed = al.allocate({ capital: 10000000, start: "2026-04-01", monthly: 100000, holders: p, equityShare: 0.5, emergencyMonths: 0 });
  assert.equal(fixed.equity, 5000000);
  assert.ok(fixed.warnings?.some((w) => /less than 7 years/.test(w)));
  const none = al.allocate({ capital: 10000000, start: "2026-04-01", monthly: 10000, holders: p, useEquity: false, useScss: false });
  assert.equal(none.equity, 0); assert.equal(none.scss, 0);
  assert.throws(() => al.allocate({ capital: 1, start: "2026-04-01", holders: p, equityShare: 2 }), /from 0 to 1/);
  assert.throws(() => al.allocate({ capital: -1, start: "2026-04-01", holders: p }), /0 or more/);
  assert.throws(() => al.allocate({ capital: 1, start: "2026-04-01", holders: [] }), /at least one/);
  assert.throws(() => al.allocate({ capital: 1, start: "2026-04-01", holders: [{ ...p[0], share: 0.5 }] }), /add up to 1/);
  const nodob = al.allocate({ capital: 1000000, start: "2026-04-01", holders: [{ id: "q", kind: "individual" }] });
  assert.match(String(nodob.perHolder?.q.scssNote), /date of birth/);
});

test("the plan runs to the youngest person's 100th birthday (R1-22)", () => {
  const h = family.planHorizon({ start: "2026-04-01", holders: [{ id: "f", kind: "individual", dob: "1960-05-01" }, { id: "m", kind: "individual", dob: "1966-01-15" }, { id: "huf", kind: "huf" }] });
  assert.equal(h.youngest, "m");
  assert.equal(h.endDate, "2066-01-14");
  assert.equal(h.months, 478);
  assert.equal(h.years, 40);
  inRegistry(h.uses);
  assert.throws(() => family.planHorizon({ start: "2026-04-01", holders: [{ id: "h", kind: "huf" }] }), /no end age/);
  assert.throws(() => family.planHorizon({ start: "2026-04-01", holders: [{ id: "f", kind: "individual" }] }), /date of birth/);
  assert.throws(() => family.planHorizon({ start: "2026-04-01", holders: [{ id: "f", kind: "individual", dob: "1920-01-01" }] }), /100 or over/);
});

const OFFERS = /** @type {any[]} */ ([
  { id: "c1", issuer: "Alpha Finance", kind: "corporate", lotFace: 100000, price: 100, coupon: 0.09, frequency: "annual", maturity: "2029-04-01" },
  { id: "d1", issuer: "Beta Housing", kind: "corporate", lotFace: 100000, price: 80, coupon: 0, frequency: "annual", maturity: "2029-04-01" },
  { id: "t1", issuer: "Government of India", kind: "tbill", lotFace: 100000, price: 93.2, coupon: null, frequency: "maturity", maturity: "2027-03-31" },
  { id: "s1", issuer: "Gamma Leasing", kind: "corporate", lotFace: 100000, price: 95, coupon: 0.05, frequency: "annual", maturity: "2026-12-31" },
]);

test("picked bonds become holdings: coupons, a T-bill's discount, and a long-held discount gain at maturity", () => {
  const h = family.pickToHoldings([{ id: "c1", holder: "f", lots: 2, amount: 200000 }, { id: "d1", holder: "m", lots: 1, amount: 80000 },
    { id: "t1", holder: "f", lots: 1, amount: 93200 }, { id: "s1", holder: "m", lots: 1, amount: 95000 }], OFFERS, "2026-04-01");
  assert.equal(h[0].flows.length, 3);
  near(h[0].flows[0].interest, 18000);
  assert.equal(h[0].payer?.kind, "bond");
  const zero = h[1].flows[h[1].flows.length - 1];
  assert.equal(zero.gain, 20000); assert.equal(zero.principal, 100000);
  assert.deepEqual(h[2].flows, [{ date: "2027-03-31", interest: 6800, principal: 93200 }]);
  assert.equal(h[2].payer?.kind, "government");
  // held under 12 months: the gain is slab income, booked with the interest
  const last = h[3].flows[h[3].flows.length - 1];
  near(last.interest, 5000 + 5000); near(last.principal, 95000); assert.equal(last.gain, undefined);
  assert.throws(() => family.pickToHoldings([{ id: "nope", holder: "f", lots: 1, amount: 1 }], OFFERS, "2026-04-01"), /No offer/);
});

/** A two-parent family plan: father 66, mother 60 from 15 Jan 2026, Rs 2 crore, Rs 1 lakh a month. */
function twoParents(/** @type {any} */ more = {}) {
  const holders = [{ id: "f", kind: /** @type {const} */ ("individual"), dob: "1960-05-01" }, { id: "m", kind: /** @type {const} */ ("individual"), dob: "1966-01-15" }];
  const allocation = /** @type {any} */ (al.allocate({ capital: 20000000, start: "2026-04-01", monthly: 100000, holders, emergencyMonths: 0 }));
  const bonds = family.pickToHoldings([{ id: "c1", holder: "f", lots: 10, amount: 1000000 }, { id: "c1", holder: "m", lots: 10, amount: 1000000 }], OFFERS, "2026-04-01");
  return family.familyProjection({ allocation, start: "2026-04-01", months: 60, monthly: 100000, keep: false, scssRate: 0.082, bonds, reinvest: 0.07394,
    equityReturn: 0.101, holders, tax: { files: [R26] }, ...more });
}

test("the family projection holds SCSS for each parent, the picked bonds, the cash and the equity", () => {
  const x = twoParents();
  assert.equal(x.holdings?.filter((h) => h.kind === "scss").length, 2);
  near(x.pool.opening, 8400000 - 6000000 - 2000000);
  assert.deepEqual(x.pool.owners, { f: 0.5, m: 0.5 });
  assert.equal(x.equity?.lots.length, 2);
  const r = plan.project(x);
  assert.equal(r.ok, true);
  assert.ok(r.taxByHolderYear.f["2026-27"].added >= 0);
  assert.throws(() => family.familyProjection(/** @type {any} */ ({ allocation: { ok: false } })), /must have worked/);
});

test("stress cases run through the projection, and the largest issuer's default stops its income for 3 years", () => {
  const x = twoParents();
  const s = stress.stressCases(x);
  inRegistry(s.uses);
  const by = Object.fromEntries(s.cases.map((c) => [c.id, c]));
  assert.ok(["equity-lower", "equity-fall", "equity-both", "reinvest-lower", "largest-default", "worst", "reinvest-5", "reinvest-9"].every((id) => by[id].applies));
  assert.equal(by["inflation-high"].applies, false);
  assert.equal(by["largest-default"].issuer, "Alpha Finance");
  assert.ok(/** @type {number} */ (by["equity-both"].final) <= /** @type {number} */ (by["equity-fall"].final));
  assert.ok(/** @type {number} */ (by["reinvest-5"].final) < /** @type {number} */ (by["reinvest-9"].final));
  const d = stress.largestIssuerDefaults(x, { recovery: 0.3, stopYears: 3 });
  const hit = d.x.holdings?.filter((h) => h.issuer === "Alpha Finance") ?? [];
  assert.deepEqual(hit.map((h) => h.flows), [[{ date: "2029-04-01", interest: 0, principal: 300000 }], [{ date: "2029-04-01", interest: 0, principal: 300000 }]]);
  // the worst case carries every disputed input's worse value, and the projection's own readings are at their costlier side (P8-03)
  assert.deepEqual(s.worstCovers.readings, ["tax.rebate.relief-with-gains", "picker.discount-gain", "picker.accrued-setoff", "equity.losses"]);
  inRegistry(s.worstCovers.readings.filter((id) => !id.startsWith("tax.")));
  assert.ok("rebate.relief-with-gains" in R26.rules);
  const lowScss = { id: "scss-rate", label: "SCSS at 7.4% after 31 Dec", apply: (/** @type {any} */ p) => ({ ...p, holdings: p.holdings.map((/** @type {any} */ h) => h.kind === "scss" ? { ...h, flows: h.flows.map((/** @type {any} */ f) => ({ ...f, interest: (f.interest * 0.074) / 0.082 })) } : h) }) };
  const withDisputed = stress.stressCases(x, { disputed: [lowScss] });
  const w = Object.fromEntries(withDisputed.cases.map((c) => [c.id, c]));
  assert.ok(w["disputed-scss-rate"].applies);
  assert.ok(/** @type {number} */ (w["disputed-scss-rate"].final) < /** @type {number} */ (by["reinvest-lower"].final + 1e9));
  assert.ok(/** @type {number} */ (w.worst.final) < /** @type {number} */ (by.worst.final));
  assert.deepEqual(withDisputed.worstCovers.disputed, ["scss-rate"]);
  const plain = { ...x, equity: undefined, holdings: x.holdings?.filter((h) => h.kind !== "corporate") };
  const none = stress.stressCases(plain).cases;
  assert.ok(none.filter((c) => !c.applies).map((c) => c.id).join(",") === "equity-lower,equity-fall,equity-both,inflation-high,largest-default");
  assert.equal(stress.largestIssuerDefaults(plain, { recovery: 0.3, stopYears: 3 }).issuer, null);
  const rising = stress.incomeGrowthAt({ ...x, income: { ...x.income, growth: 0.04 } }, 0.06);
  assert.equal(rising.income.growth, 0.06);
  assert.equal(stress.equityLower(plain, 0.04), plain);
  assert.equal(stress.equityFallFirstYear(plain, 0.59), plain);
});

test("one parent from a date (R1-21): the survivor holds everything, SCSS is repaid to the nominee, one rebate is lost", () => {
  const holders = [{ id: "f", kind: /** @type {const} */ ("individual"), dob: "1960-05-01", otherIncome: { salaryOrPension: 700000 } }, { id: "m", kind: /** @type {const} */ ("individual"), dob: "1966-01-15" }];
  const x = twoParents({ months: 36, holders });
  const d = stress.oneParentFrom(x, { deceased: "m", survivor: "f", date: "2027-06-10", savingsRate: 0.04, claimDays: 180, cap: 3000000 });
  inRegistry(d.uses);
  assert.equal(d.scssContinued, false);
  const scss = d.x.holdings?.find((h) => h.id === "scss@m");
  const last = scss?.flows[scss.flows.length - 1];
  assert.equal(last?.principal, 3000000);
  assert.equal(last?.date, "2027-12-07");
  const base = plan.project(x), died = plan.project(d.x);
  assert.equal(died.taxByHolderYear.m?.["2028-29"], undefined);
  assert.ok(died.taxByHolderYear.f["2028-29"].added > base.taxByHolderYear.f["2028-29"].added);
  // SCSS 2019 para 7(3): a spouse with an account of their own can't continue the deceased's, whatever the cap (P8-02)
  const cont = stress.oneParentFrom(x, { deceased: "m", survivor: "f", date: "2027-06-10", savingsRate: 0.04, claimDays: 180, cap: 6000000, survivorMayContinue: true });
  assert.equal(cont.scssContinued, false);
  assert.ok(cont.notes.some((n) => /account of their own/.test(n)));
  assert.equal(cont.x.holdings?.find((h) => h.id === "scss@m")?.flows.at(-1)?.date, "2027-12-07");
  // a survivor with no account of their own may continue it within the cap
  const noOwn = { ...x, holdings: x.holdings?.filter((h) => h.id !== "scss@f") };
  const roomy = stress.oneParentFrom(noOwn, { deceased: "m", survivor: "f", date: "2027-06-10", savingsRate: 0.04, claimDays: 180, cap: 3000000, survivorMayContinue: true });
  assert.equal(roomy.scssContinued, true);
  assert.deepEqual(roomy.x.holdings?.find((h) => h.id === "scss@m")?.flows, x.holdings?.find((h) => h.id === "scss@m")?.flows);
  const over = stress.oneParentFrom(noOwn, { deceased: "m", survivor: "f", date: "2027-06-10", savingsRate: 0.04, claimDays: 180, cap: 2000000, survivorMayContinue: true });
  assert.equal(over.scssContinued, false);
  assert.ok(over.notes.some((n) => /past the SCSS cap/.test(n)));
  assert.equal(plan.ownerAt(d.x, "m", "2027-06-09"), "m");
  assert.equal(plan.ownerAt(d.x, "m", "2027-06-10"), "f");
  assert.throws(() => plan.project({ ...x, transfers: [{ from: "m", to: "nobody", date: "2027-01-01" }] }), /No holder nobody/);
});

test("the capital solver with an equity share: share 0 is the fixed-income plan, and a share needs no more capital at a higher return", () => {
  const s = { timing: /** @type {const} */ ("month-end"), years: 10, yield: 0.07, keep: false, tax: /** @type {const} */ (false), monthly: 50000 };
  const fixed = solve.solveCapital(s).capital;
  near(solve.solveCapital({ ...s, equity: { share: 0, returns: 0.1, k: 7 } }).capital, fixed);
  assert.ok(solve.solveCapital({ ...s, equity: { share: 0.2, returns: 0.12, k: 7 } }).capital < fixed);
  const t = { ...s, tax: { files: [R26], holders: [rich("a")], owners: { a: 1 } } };
  const withTax = solve.solveCapital({ ...t, equity: { share: 0.2, returns: 0.12, k: 7 } });
  assert.equal(withTax.check.ok, true);
});

test("the split search counts a salaried holder's other income after the standard deduction (fault-finder note on P7-01)", () => {
  const x = /** @type {any} */ ({ settle: "2026-12-24", files: [R26] });
  assert.equal(pickerFamily.otherTotal(x, { id: "s", kind: "individual", ageBand: "below60", otherIncome: { salaryOrPension: 800000 } }), 725000);
  assert.equal(pickerFamily.otherTotal(x, { id: "s", kind: "individual", dob: "1960-01-01", otherIncome: { salaryOrPension: 800000, slabOther: 10000 } }), 735000);
  assert.equal(pickerFamily.otherTotal(x, { id: "n", kind: "individual" }), 0);
  assert.equal(pickerFamily.otherTotal(x, { id: "u", kind: "individual", otherIncome: { slabOther: 50000 } }), 50000);
});
