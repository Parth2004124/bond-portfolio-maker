import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { familySolve, family, plan, picker, stress, allocate as al } from "../../../docs/engine/index.mjs";
import { highs, LIMITS, TABLES, corp, base, holder } from "../../helpers/picker.mjs";
import { R26 } from "../../helpers/tax.mjs";

const REG = new Set(JSON.parse(readFileSync(new URL("../../../docs/data/assumptions.json", import.meta.url), "utf8")).entries.map((/** @type {any} */ e) => e.id));
/** Fictional offers: made-up issuers, not any platform's listings. THIN has five issuers and no short options. */
const THIN = /** @type {any[]} */ ([
  corp("a1", "Alpha Finance", 0.095, "2031-03-31"), corp("b1", "Beta Housing", 0.092, "2030-03-31"), corp("c1", "Gamma Leasing", 0.09, "2031-03-31"),
  corp("d1", "Delta Capital", 0.088, "2029-03-31"), corp("e1", "Epsilon Infra", 0.087, "2030-09-30"),
  { id: "g1", issuer: "Government of India", kind: "gsec", lotFace: 10000, price: 100, coupon: 0.0694, frequency: "semiannual", maturity: "2031-03-31" },
  { id: "f1", issuer: "Kappa Bank", kind: "fd", lotFace: 1000, price: 100, coupon: 0.0705, frequency: "quarterly", maturity: "2031-04-01" },
]);
/** THIN plus three more issuers, T-bills of 91, 182 and 364 days, a short G-sec and a second bank's FD. */
const OFFERS = /** @type {any[]} */ ([
  corp("h1", "Eta Motors", 0.089, "2028-03-31"), corp("i1", "Theta Power", 0.086, "2027-09-30"), corp("j1", "Iota Foods", 0.085, "2029-09-30"),
  { id: "t91", issuer: "Government of India", kind: "tbill", lotFace: 10000, price: 98.4, coupon: null, frequency: "maturity", maturity: "2026-06-30" },
  { id: "t182", issuer: "Government of India", kind: "tbill", lotFace: 10000, price: 96.8, coupon: null, frequency: "maturity", maturity: "2026-09-30" },
  { id: "t364", issuer: "Government of India", kind: "tbill", lotFace: 10000, price: 93.4, coupon: null, frequency: "maturity", maturity: "2027-03-31" },
  { id: "g2", issuer: "Government of India", kind: "gsec", lotFace: 10000, price: 100, coupon: 0.068, frequency: "semiannual", maturity: "2028-03-31" },
  { id: "f2", issuer: "Lambda Bank", kind: "fd", lotFace: 1000, price: 100, coupon: 0.07, frequency: "quarterly", maturity: "2029-04-01" },
  ...THIN,
]);
const spec = (/** @type {any[]} */ holders, /** @type {any} */ more = {}) => /** @type {any} */ ({ start: "2026-04-01", months: 60, monthly: 50000, keep: false, holders,
  scssRate: 0.082, reinvest: 0.07394, equityReturn: 0.101, tax: { files: [R26] },
  picker: { offers: OFFERS, creditTables: TABLES, recovery: 0.3, limits: { ...LIMITS, dicgc: 500000 } }, ...more });
const PARENT = [{ id: "f", kind: "individual", dob: "1960-05-01" }];
const HUF30 = [{ id: "h", kind: "huf", otherIncome: { slabOther: 3000000 } }];
const PARTH = [{ id: "p", kind: "individual", dob: "2004-01-01", otherIncome: { salaryOrPension: 1100000 } }];

test("required behaviour 1: first guesses of 5%, 9% and 15% give the same capital within Rs 1", () => {
  for (const [s, expected, settles] of /** @type {Array<[any, number, boolean]>} */ ([[spec(PARENT, { keep: true }), 7467553, true], [spec(HUF30), 2931199, false]])) {
    const got = [0.05, 0.09, 0.15].map((guess) => familySolve.solveFamilyCapital(s, highs, { guess }));
    for (const r of got) {
      assert.ok(Math.abs(r.capital - got[0].capital) <= 1, `${r.capital} vs ${got[0].capital}`);
      // the HUF's rounds swing between two picks; the page says so and shows both, and the scan down still
      // finds the same least capital from every guess
      assert.equal(r.settled, settles);
      // the HUF buys T-bills by an exchange bid (Parth's decision on P9-04), each line with the broker note
      if (!settles) {
        assert.ok(/** @type {any[]} */ (r.plan.pick?.holdings).some((h) => h.kind === "tbill" && h.note === picker.HUF_BID.note));
        assert.ok(r.plan.warnings.some((/** @type {string} */ w) => /check with your broker first/.test(w)));
        assert.ok(/** @type {number} */ (r.plan.cashShare) < 0.1);
      }
      if (!settles) assert.equal(r.lastTwo?.length, 2);
      assert.equal(r.plan.ok, true);
      assert.ok(r.plan.run?.rows.every((row) => row.cash >= -0.005));
      for (const u of r.uses) assert.ok(REG.has(u), u);
    }
    // the figure each reaches, kept so a change in it shows in review
    assert.equal(got[0].capital, expected);
  }
});

test("the least capital (P9-01): Rs 1 less fails, and no capital on a Rs 50,000 grid from 70% of it works", () => {
  const s = spec(PARTH, { monthly: 30000, months: 120 });
  const r = familySolve.solveFamilyCapital(s, highs, { guess: 0.09 });
  assert.equal(r.capital, 2781608);
  assert.equal(familySolve.withReserve(s, highs, r.capital - 1).plan.ok, false);
  for (let c = Math.ceil(r.capital * 0.7 / 50000) * 50000; c < r.capital; c += 50000) assert.equal(familySolve.withReserve(s, highs, c).plan.ok, false, `Rs ${c} works`);
});

test("a use-up plan is laddered, not left in cash (P9-02): T-bills and bonds pay the income on its dates", () => {
  const r = familySolve.solveFamilyCapital(spec(PARENT, { monthly: 100000 }), highs, { guess: 0.09 });
  assert.equal(r.capital, 5621350);
  assert.ok(r.plan.cashShare < 0.1, `cash ${r.plan.cashShare}`);
  assert.equal(r.reserve, 0);
  const ids = /** @type {any[]} */ (r.plan.pick?.holdings).map((h) => h.id);
  assert.ok(ids.includes("t91") && ids.some((id) => id.startsWith("a1") || id.startsWith("b1")));
  // SCSS would repay a day after the last payment, so it isn't chosen (maturity after need)
  assert.ok(!ids.includes("scss-f"));
  assert.ok(!r.plan.warnings.some((/** @type {string} */ w) => /cash/.test(w)));
  // a parent who keeps the capital holds SCSS through the picker
  const keep = familySolve.buildFamilyPlan(spec(PARENT, { keep: true }), highs, 7467553);
  assert.ok(/** @type {any[]} */ (keep.pick?.holdings).some((h) => h.id === "scss-f" && h.lots > 2000));
  assert.equal(keep.projection?.holdings?.find((h) => h.kind === "scss")?.scss?.deposit, /** @type {any[]} */ (keep.pick?.holdings).find((h) => h.id === "scss-f").amount);
});

test("with too few options to meet the dates, cash fills the gap and the plan says so", () => {
  const p = familySolve.buildFamilyPlan(spec(PARENT, { monthly: 100000, picker: { offers: THIN, creditTables: TABLES, recovery: 0.3, limits: { ...LIMITS, dicgc: 500000 } } }), highs, 6600000);
  // start cash is counted at the savings rate, so with no short options the plan needs about Rs 10 lakh more
  assert.equal(familySolve.buildFamilyPlan(spec(PARENT, { monthly: 100000, picker: { offers: THIN, creditTables: TABLES, recovery: 0.3, limits: { ...LIMITS, dicgc: 500000 } } }), highs, 6400000).ok, false);
  assert.ok(p.warnings?.some((w) => /more is held as cash at the start/.test(w)));
  assert.ok(p.warnings?.some((w) => /of the safe part is cash/.test(w)));
  assert.ok(/** @type {number} */ (p.cashShare) > 0.5);
});

test("the reserve covers only the months before the holdings first pay, and a plan that works keeps none", () => {
  const x = /** @type {any} */ ({ start: "2026-04-01", periods: 12, period: "month", income: { monthly: 10000, keep: false }, pool: { opening: 0, rate: 0 }, tax: false,
    holdings: [{ id: "b", owner: "f", taxKind: "slabOther", flows: [{ date: "2026-06-15", interest: 0, principal: 200000 }] }] });
  assert.equal(familySolve.reserveCap(x), 20000);
  assert.equal(familySolve.reserveNeeded(x), 20000);
  assert.equal(familySolve.reserveNeeded({ ...x, pool: { ...x.pool, opening: 20000 } }), 0);
  assert.equal(familySolve.reserveCap({ ...x, holdings: [] }), 120000);
  const w = familySolve.withReserve(spec(PARENT, { keep: true }), highs, 7467553);
  assert.equal(w.reserve, 0);
  assert.equal(w.plan.ok, true);
});

test("a loop cut short says it didn't settle and gives the last two capitals", () => {
  const r = familySolve.solveFamilyCapital(spec(PARENT, { keep: true }), highs, { guess: 0.15, maxRounds: 1 });
  assert.equal(r.settled, false);
  assert.equal(r.lastTwo?.length, 2);
  assert.equal(r.plan.ok, true);
});

test("a plan the emergency fund swallows is refused with the reason", () => {
  const p = familySolve.buildFamilyPlan(spec(PARENT), highs, 200000);
  assert.equal(p.ok, false);
  assert.match(String(p.reason), /emergency fund/);
});

test("scaling a plan scales the cash, holdings, SCSS deposits and equity, and nothing else", () => {
  const allocation = /** @type {any} */ (al.allocate({ capital: 10000000, start: "2026-04-01", monthly: 50000, holders: PARENT, emergencyMonths: 0 }));
  const x = family.familyProjection({ allocation, start: "2026-04-01", months: 24, monthly: 50000, keep: false, scssRate: 0.082, reinvest: 0.07, equityReturn: 0.1, tax: false,
    bonds: [{ id: "z", owner: "f", taxKind: "slabOther", flows: [{ date: "2027-04-01", interest: 0, principal: 100000, gain: 10000 }], startValue: 90000 }] });
  const y = familySolve.scalePlan(x, 2);
  assert.equal(y.pool.opening, 2 * x.pool.opening);
  assert.equal(y.holdings?.[0].scss?.deposit, 6000000);
  assert.deepEqual(y.holdings?.[1].flows, [{ date: "2027-04-01", interest: 0, principal: 200000, gain: 20000 }]);
  assert.equal(y.holdings?.[1].startValue, 180000);
  assert.equal(y.equity?.lots[0].cost, 2 * /** @type {any} */ (x.equity).lots[0].cost);
  assert.equal(y.income.monthly, 50000);
});

test("FDs are picker options: within deposit insurance per holder per bank, open to an HUF, taxed as deposit interest", () => {
  const fd = (/** @type {string} */ id, /** @type {string} */ bank) => ({ id, issuer: bank, kind: "fd", lotFace: 1000, price: 100, coupon: 0.08, frequency: "quarterly", maturity: "2031-12-24" });
  const x = base({ offers: [fd("k", "Kappa Bank"), fd("l", "Lambda Bank")], holders: [holder("p", 0), holder("q", 0, { kind: "huf" })], money: 3000000, reinvest: 0.06,
    limits: { ...LIMITS, dicgc: 500000 } });
  const r = picker.pickBonds(x, highs);
  const room = 500000 / (1 + 0.08 / 4);
  const at = (/** @type {string} */ h, /** @type {string} */ id) => r.holdings.filter((q) => q.holder === h && q.id === id).reduce((a, q) => a + q.amount, 0);
  for (const h of ["p", "q"]) for (const id of ["k", "l"]) { assert.ok(at(h, id) <= room + 0.01); assert.ok(at(h, id) > room - 1000); }
  assert.ok(r.uses.includes("dicgc.limit"));
  assert.equal(picker.lotLoss(/** @type {any} */ (fd("k", "Kappa Bank")), x), 0);
  assert.equal(picker.veto(/** @type {any} */ (fd("k", "Kappa Bank")), holder("p", 0), { ...x, limits: LIMITS }), "no deposit insurance limit given for FDs");
  const broken = picker.limitBroken([{ o: /** @type {any} */ (fd("k", "Kappa Bank")), h: holder("p", 0), cost: 1000, unv: false }], [500], x, { lo: 0, hi: Infinity, perBond: 1, perIssuer: 1 });
  assert.match(String(broken?.limit), /deposit insurance \(p at Kappa Bank\)/);
  const [h] = family.pickToHoldings([{ id: "k", holder: "p", lots: 10, amount: 10000 }], /** @type {any[]} */ ([fd("k", "Kappa Bank")]), "2026-12-24");
  assert.equal(h.taxKind, "seniorDepositInterest");
  assert.deepEqual(h.payer, { id: "Kappa Bank", kind: "deposit" });
  void plan;
});

test("a reserve larger than the safe part comes out of equity", () => {
  const a = al.allocate({ capital: 10000000, start: "2026-04-01", monthly: 10000, holders: PARENT, emergencyMonths: 0, reserve: 2000000 });
  assert.equal(a.safe, 2000000);
  assert.equal(a.reserve, 2000000);
  assert.equal(a.equity, 8000000);
  assert.equal(a.scss, 0);
});

test("with equity, the safe part alone pays k years of income through a 59% fall in year 1 (P9-03)", () => {
  const r = familySolve.solveFamilyCapital(spec(PARENT, { keep: true, months: 120 }), highs, { guess: 0.09 });
  assert.equal(r.plan.ok, true);
  assert.ok(/** @type {number} */ (r.plan.allocation.equity) > 0, "the plan holds equity");
  const p = /** @type {any} */ (r.plan.projection);
  const fall = plan.project(stress.equityFallFirstYear(p, 0.59));
  // no month runs short and no equity is sold to pay the income: the refill waits for a year that gains
  assert.equal(fall.firstShortfall ?? null, null);
  assert.ok(fall.rows.every((row) => row.cash >= -0.005));
  assert.equal(/** @type {any[]} */ (fall.equitySales).filter((v) => v.reason === "dry").length, 0);
  assert.ok(/** @type {any[]} */ (fall.equitySales).every((v) => v.date > "2027-03-31"));
  // the stress case reports the kept capital's shortfall at the end, which the page shows
  const c = stress.stressCases(p).cases.find((q) => q.id === "equity-fall");
  assert.equal(c?.applies, true);
  assert.equal(c?.firstShortfall ?? null, null);
});
