import { test } from "node:test";
import assert from "node:assert/strict";
import { picker, bond } from "../../../docs/engine/index.mjs";
import { highs, base, corp, holder } from "../../helpers/picker.mjs";

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
/** IRR of dated amounts against a cost, worked in the test itself. */
const irr = (/** @type {Array<[number, number]>} */ flows, /** @type {number} */ cost) => {
  let lo = -0.5, hi = 1;
  for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (flows.reduce((a, [t, v]) => a + v / (1 + m) ** t, 0) > cost) lo = m; else hi = m; }
  return (lo + hi) / 2;
};

// Two 2-year bonds bought on a coupon date with the same 9% yield: one at par with a 9% coupon, one below
// face with a 7% coupon.
const par = corp("PAR", "Par Co", 0.09, "2028-12-24", { frequency: "annual", lotFace: 100000 });
const flows7 = bond.cashFlows({ face: 100, coupon: 0.07, frequency: "annual", maturity: "2028-12-24" }, "2026-12-24");
const y9 = bond.yieldFromPrice(bond.cashFlows({ face: 100, coupon: 0.09, frequency: "annual", maturity: "2028-12-24" }, "2026-12-24"), "2026-12-24", 100);
const disc = corp("DISC", "Disc Co", 0.07, "2028-12-24", { frequency: "annual", lotFace: 100000, price: bond.priceAt(flows7, "2026-12-24", y9) });

test("required behaviour 2: equal yields rank alike for a 0% holder; for a 31.2% holder the ranking follows their after-tax yields", () => {
  const zero = holder("z", 0), thirty = holder("t", 0.312);
  near(picker.afterTaxYield(par, zero, "2026-12-24"), picker.afterTaxYield(disc, zero, "2026-12-24"), 1e-9);
  // by hand: coupons at 31.2%; the gain on 100 - P, held to maturity, at the costlier of 13% (12.5% + cess) and
  // the holder's 31.2% slab until a CA confirms (blueprint rev 242): 31.2% here
  const P = disc.price, t1 = 365 / 365, t2 = 731 / 365;
  const handPar = irr([[t1, 9 * 0.688], [t2, 9 * 0.688 + 100]], 100);
  const handDisc = irr([[t1, 7 * 0.688], [t2, 7 * 0.688 + 100 - (100 - P) * 0.312]], P);
  near(picker.afterTaxYield(par, thirty, "2026-12-24"), handPar, 1e-9);
  near(picker.afterTaxYield(disc, thirty, "2026-12-24"), handDisc, 1e-9);
  near(handPar, 0.061835, 1e-6);
  near(handDisc, 0.061998, 1e-6);                                       // the fault-finder's 6.1998%: the edge is only the tax deferred to maturity
  // for a 10% slab holder the 13% gain rate is the costlier reading, so the gain is taxed at 13%
  const ten = { ...holder("ten", 0.104), bondGainRate: 0.13 };
  near(picker.netFlows(disc, ten, "2026-12-24").at(-1).amount / 1000, 7 * (1 - 0.104) + 100 - (100 - P) * 0.13);   // per 100 of face
  // a 0% and a 30% holder with Rs 75,000 each, five lots of each bond on offer and a third bond so the 50%
  // limit can hold: the discount bond goes to the 30% holder, where its after-tax edge is, so the two hold
  // different bonds
  const small = (/** @type {any} */ b) => ({ ...b, lotFace: 10000, maxLots: 5 });
  const third = small(corp("THIRD", "Third Co", 0.085, "2028-12-24", { frequency: "annual" }));
  const pick = picker.pickBonds(base({ offers: [small(par), small(disc), third], money: 150000, holders: [{ ...zero, money: 75000 }, { ...thirty, money: 75000 }] }), highs);
  const got = (/** @type {string} */ id, /** @type {string} */ h) => pick.holdings.find((x) => x.id === id && x.holder === h)?.lots ?? 0;
  assert.equal(got("DISC", "t"), 5, JSON.stringify(pick.holdings));
  assert.equal(got("PAR", "z"), 5);
  assert.ok(got("DISC", "t") > got("PAR", "t"));
  assert.ok(picker.lotValue(disc, thirty, base()) / picker.lotCost(disc) > picker.lotValue(par, thirty, base()) / picker.lotCost(par));
});

test("accrued interest is paid on top of the price, and the first coupon is taxed in full (the costlier reading)", () => {
  const b = corp("ACC", "Acc Co", 0.12, "2027-12-24", { frequency: "annual", lotFace: 100, accrued: 3 });
  assert.equal(picker.lotCost(b), 103);
  const f = picker.netFlows(b, holder("t", 0.3), "2026-12-24");
  near(f[0].amount, 12 + 100 - 12 * 0.3);
  const tb = { id: "TB", issuer: "Government of India", kind: /** @type {const} */ ("tbill"), lotFace: 100, price: 98, coupon: null, frequency: /** @type {const} */ ("maturity"), maturity: "2027-06-24" };
  near(picker.netFlows(tb, holder("t", 0.3), "2026-12-24")[0].amount, 100 - 2 * 0.3);   // a T-bill's discount at slab
  const prem = corp("PREM", "Prem Co", 0.12, "2028-12-24", { frequency: "annual", lotFace: 100, price: 104 });
  near(picker.netFlows(prem, holder("t", 0.3), "2026-12-24").at(-1).amount, 12 * 0.7 + 100);   // no relief for the premium
});

test("vetoes: late maturity, an HUF and government paper, a low rating, an unverified rating without a haircut", () => {
  const x = base({ horizon: "2028-12-31", minRating: "AA" });
  const huf = { ...holder("h", 0.3), kind: /** @type {const} */ ("huf") };
  assert.match(String(picker.veto(corp("L", "L Co", 0.1, "2030-01-01"), holder("a", 0), x)), /matures after/);
  assert.match(String(picker.veto(corp("M", "M Co", 0.1, "2026-01-01"), holder("a", 0), x)), /already matured/);
  assert.match(String(picker.veto({ ...corp("G", "GoI", 0.07, "2028-01-01"), kind: "gsec" }, huf, x)), /Retail Direct/);
  assert.match(String(picker.veto(corp("A", "A Co", 0.1, "2028-01-01", { rating: "CRISIL A" }), holder("a", 0), x)), /below AA/);
  assert.match(String(picker.veto(corp("U", "U Co", 0.1, "2028-01-01", { rating: "CARE AA", agency: "CARE" }), holder("a", 0), x)), /unverified/);
  assert.match(String(picker.veto(corp("Z", "Z Co", 0.1, "2028-01-01", { price: 0 }), holder("a", 0), x)), /no price/);
  assert.equal(picker.veto(corp("U", "U Co", 0.1, "2028-01-01", { rating: "CARE AA", agency: "CARE" }), holder("a", 0), { ...x, unverifiedHaircut: 0.05 }), null);
  assert.equal(picker.veto(corp("C", "C Co", 0.1, "2028-01-01"), huf, x), null);
});

/** Six issuers, two bonds each, plus government paper. */
const MANY = [
  ...["Ana", "Bel", "Cor", "Dun", "Esk", "Fen", "Gar", "Hol", "Ivo", "Jun", "Kel", "Lom"].flatMap((n, i) => [
    corp(`${n}1`, `${n} Finance`, 0.095 + 0.002 * i, "2029-12-24"), corp(`${n}2`, `${n} Finance`, 0.1 + 0.002 * i, "2030-06-24")]),
  { id: "G1", issuer: "Government of India", kind: "gsec", lotFace: 10000, price: 99.5, coupon: 0.0726, frequency: "semiannual", maturity: "2031-12-24" },
  { id: "S1", issuer: "Maharashtra", state: "Maharashtra", kind: "sdl", lotFace: 10000, price: 100, coupon: 0.078, frequency: "semiannual", maturity: "2031-06-24" },
  { id: "S2", issuer: "Karnataka", state: "Karnataka", kind: "sdl", lotFace: 10000, price: 100, coupon: 0.079, frequency: "semiannual", maturity: "2031-06-24" },
];

for (const money of [150000, 800000, 3000000, 12000000]) {
  test(`limits, whole lots and the budget hold at Rs ${money.toLocaleString("en-IN")}, in the band the solver chose`, () => {
    const x = base({ offers: MANY, money, holders: [holder("a", 0.312)] });
    const r = picker.pickBonds(x, highs);
    const { cols } = picker.columns(x);
    const lots = cols.map((c) => r.holdings.find((h) => h.id === c.o.id && h.holder === c.h.id)?.lots ?? 0);
    assert.ok(r.band);
    assert.equal(picker.keepsLimits(cols, lots, x, r.band), true);
    assert.ok(r.spent <= money + 1e-6);
    near(r.spent + r.leftover, money, 1e-6);
    const corpMoney = r.holdings.filter((h) => h.kind === "corporate").reduce((a, h) => a + h.amount, 0);
    assert.ok(corpMoney >= r.band.lo && corpMoney < r.band.hi);
    for (const st of ["Maharashtra", "Karnataka"]) assert.ok(r.holdings.filter((h) => h.id === (st === "Maharashtra" ? "S1" : "S2")).reduce((a, h) => a + h.amount, 0) <= 0.2 * money + 1e-6);
    if (money >= 12000000) assert.equal(r.band.lp, corpMoney >= 5000000);
  });
}

test("unverified ratings, with a haircut given, stay within 5% per issuer and 10% in all", () => {
  const offers = [...MANY.slice(0, 6), ...["Ua", "Ub", "Uc"].map((n) => corp(n, `${n} Ltd`, 0.14, "2029-12-24", { rating: "CARE AA", agency: "CARE" }))];
  const r = picker.pickBonds(base({ offers, money: 1000000, unverifiedHaircut: 0.02, holders: [holder("a", 0)] }), highs);
  const unv = r.holdings.filter((h) => ["Ua", "Ub", "Uc"].includes(h.id));
  assert.ok(unv.length > 0);
  assert.ok(unv.reduce((a, h) => a + h.amount, 0) <= 100000 + 1e-6);
  for (const h of unv) assert.ok(h.amount <= 50000 + 1e-6);
});

test("each holder's own money is a ceiling, an HUF gets no government paper, and money left is reported", () => {
  const huf = { ...holder("huf", 0.3), kind: /** @type {const} */ ("huf"), money: 200000 };
  const r = picker.pickBonds(base({ offers: MANY, money: 1000000, holders: [holder("a", 0, { money: 300000 }), huf] }), highs);
  assert.ok(r.holdings.filter((h) => h.holder === "a").reduce((s, h) => s + h.amount, 0) <= 300000 + 1e-6);
  assert.ok(r.holdings.filter((h) => h.holder === "huf").every((h) => h.kind === "corporate"));
  assert.ok(r.leftover >= 500000 - 1e-6);
  assert.ok(r.excluded.some((e) => e.holder === "huf" && /Retail Direct/.test(e.reason)));
});

test("lots on offer cap the purchase; nothing to buy leaves all the money over; bad input is refused", () => {
  const few = [corp("ONE", "One Co", 0.11, "2029-12-24", { maxLots: 2 }), corp("TWO", "Two Co", 0.11, "2029-12-24", { maxLots: 2 })];
  const r = picker.pickBonds(base({ offers: few, money: 1000000, holders: [holder("a", 0)] }), highs);
  assert.ok(r.holdings.every((h) => h.lots <= 2));
  const none = picker.pickBonds(base({ offers: [], money: 50000, holders: [holder("a", 0)] }), highs);
  assert.equal(none.spent, 0);
  assert.equal(none.leftover, 50000);
  const poor = picker.pickBonds(base({ offers: [corp("LOW", "Low Co", 0.02, "2029-12-24")], money: 50000, holders: [holder("a", 0)] }), highs);
  assert.match(poor.excluded[0].reason, /worth less/);
  assert.throws(() => picker.pickBonds(base({ offers: [], money: -1, holders: [] }), highs), /0 or more/);
});

test("the bands: the LP switch splits the band it falls in", () => {
  const runs = picker.bandRuns(base().limits);
  assert.deepEqual(runs.map((r) => [r.lo, r.hi, r.lp]), [[0, 200000, false], [200000, 1000000, false], [1000000, 5000000, false], [5000000, Infinity, true]]);
});

test("each broken limit is named, and repair takes lots off where they mend it", () => {
  const offers = [corp("A1", "Ana Finance", 0.11, "2029-12-24"), corp("B1", "Bel Finance", 0.105, "2029-12-24"), corp("C1", "Cor Finance", 0.1, "2029-12-24"),
    { id: "S1", issuer: "Maharashtra", state: "Maharashtra", kind: "sdl", lotFace: 10000, price: 100, coupon: 0.08, frequency: "semiannual", maturity: "2031-06-24" },
    corp("U1", "Upsilon Ltd", 0.14, "2029-12-24", { rating: "CARE AA", agency: "CARE" })];
  const x = base({ offers, money: 150000, unverifiedHaircut: 0.02, holders: [holder("a", 0, { money: 140000 })] });
  const { cols } = picker.columns(x);
  const band = picker.bandRuns(x.limits)[0];
  const at = (/** @type {Record<string, number>} */ m) => cols.map((c) => m[c.o.id] ?? 0);
  const broken = (/** @type {Record<string, number>} */ m) => picker.limitBroken(cols, at(m), x, band)?.limit;
  assert.equal(broken({ A1: 2, B1: 2, C1: 1 }), undefined);
  assert.match(String(broken({ A1: 1.5 })), /whole lots/);
  assert.match(String(broken({ A1: 5, B1: 5, C1: 5 })), /money of a/);
  assert.match(String(broken({ A1: 4, B1: 1, C1: 1 })), /one bond \(A1\)/);
  assert.match(String(broken({ A1: 2, B1: 2, C1: 1, S1: 4 })), /one state/);
  assert.match(String(broken({ A1: 2, B1: 2, C1: 1, U1: 2 })), /unverified/);
  assert.match(String(picker.limitBroken(cols, at({ A1: 2, B1: 2, C1: 1 }), x, picker.bandRuns(x.limits)[1])?.limit), /foot of the band/);
  assert.match(String(picker.limitBroken(cols, at({ A1: 8, B1: 8, C1: 8 }), { ...x, money: 1e6, holders: [holder("a", 0)] }, band)?.limit), /top of the band/);
  assert.match(String(picker.limitBroken(cols, at({ A1: 8, B1: 8, C1: 8 }), { ...x, money: 1e5, holders: [holder("a", 0)] }, band)?.limit), /budget/);
  const fixed = /** @type {number[]} */ (picker.repair(cols, at({ A1: 4.2, B1: 1, C1: 1, U1: 3, S1: 5 }), x, band));
  assert.ok(fixed);
  assert.equal(picker.keepsLimits(cols, fixed, x, band), true);
  assert.equal(picker.repair(cols, at({}), x, picker.bandRuns(x.limits)[1]), null);   // nothing can lift money to the next band
});

test("required behaviour 5: Rs 8,000 of bond money buys no Rs 10,000 lot and shows as an FD or cash line", () => {
  const r = picker.pickBonds(base({ offers: MANY, money: 8000, holders: [holder("a", 0)] }), highs);
  assert.equal(r.spent, 0);
  assert.deepEqual(r.leftoverLine, { amount: 8000, to: "FD or cash", reason: "less than the smallest lot of any bond that passed the checks" });
  assert.match(String(picker.pickBonds(base({ offers: [], money: 5000, holders: [holder("a", 0)] }), highs).leftoverLine?.reason), /no bond passed/);
  const full = picker.pickBonds(base({ offers: MANY, money: 155000, holders: [holder("a", 0.312)] }), highs);
  assert.ok(full.leftoverLine === null || /limits|smallest/.test(full.leftoverLine.reason));
});

test("required behaviour 6: sectors come only from sourced data; an issuer without one is counted as not known", () => {
  const offers = [{ ...corp("A1", "Ana Finance", 0.11, "2029-12-24"), sector: { name: "Non-bank lender", source: "RBI NBFC register" } },
    corp("B1", "Bel Finance", 0.105, "2029-12-24"), { ...corp("C1", "Cor Power", 0.1, "2029-12-24"), sector: { name: "Power" } }];
  const s = picker.sectorSummary([{ id: "A1", amount: 50000, kind: "corporate" }, { id: "B1", amount: 30000, kind: "corporate" }, { id: "C1", amount: 20000, kind: "corporate" },
    { id: "G1", amount: 90000, kind: "gsec" }], offers);
  assert.deepEqual(s.bySector, { "Non-bank lender": 50000, "sector not known": 50000 });   // a sector with no source counts as not known
  assert.equal(s.unknownIssuers, 2);
  near(s.shares["Non-bank lender"], 0.5);
  assert.deepEqual(picker.sectorSummary([], []).shares, {});
});

test("a discount bond maturing on the same date a year on is short-term: its gain at slab, not 12.5% (P8-01)", () => {
  const o = corp("Z1", "Zeta Finance", 0, "2027-12-24", { price: 90, frequency: "annual" });
  const h = holder("p", 0.312, { bondGainRate: 0.13 });
  // a 31.2% holder pays the costlier of 13% and slab on a long gain, and slab on a short one: so compare a 5% holder
  const low = holder("q", 0.052, { bondGainRate: 0.13 });
  const at = (/** @type {string} */ m) => picker.netFlows({ ...o, maturity: m }, low, "2026-12-24").at(-1)?.amount;
  assert.equal(at("2027-12-24"), 10000 - 1000 * 0.052);          // the same date a year on: short-term, slab
  assert.equal(at("2027-12-25"), 10000 - 1000 * 0.13);           // a day later: long-term, the costlier 13%
  assert.ok(picker.netFlows(o, h, "2026-12-24").length === 1);
});
