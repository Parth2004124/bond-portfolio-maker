import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("vetoes: late maturity, an HUF and SDLs or small government lots, a low rating, an unverified rating without a haircut", () => {
  const x = base({ horizon: "2028-12-31", minRating: "AA" });
  const huf = { ...holder("h", 0.3), kind: /** @type {const} */ ("huf") };
  assert.match(String(picker.veto(corp("L", "L Co", 0.1, "2030-01-01"), holder("a", 0), x)), /matures after/);
  assert.match(String(picker.veto(corp("M", "M Co", 0.1, "2026-01-01"), holder("a", 0), x)), /already matured/);
  // an HUF buys T-bills and G-secs by an exchange bid (P9-04), but not SDLs, and not below Rs 10,000 face a lot
  assert.equal(picker.veto({ ...corp("G", "GoI", 0.07, "2028-01-01"), kind: "gsec", lotFace: 10000 }, huf, x), null);
  assert.match(String(picker.veto({ ...corp("S", "Kerala", 0.075, "2028-01-01"), kind: "sdl", lotFace: 10000 }, huf, x)), /not SDLs/);
  assert.match(String(picker.veto({ ...corp("T", "GoI", 0, "2027-01-01"), kind: "tbill", lotFace: 100 }, huf, x)), /starts at Rs 10,000 face/);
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

test("each holder's own money is a ceiling, an HUF's G-secs carry the broker note and no SDLs, and money left is reported", () => {
  const huf = { ...holder("huf", 0.3), kind: /** @type {const} */ ("huf"), money: 200000 };
  const r = picker.pickBonds(base({ offers: MANY, money: 1000000, holders: [holder("a", 0, { money: 300000 }), huf] }), highs);
  assert.ok(r.holdings.filter((h) => h.holder === "a").reduce((s, h) => s + h.amount, 0) <= 300000 + 1e-6);
  assert.ok(r.holdings.filter((h) => h.holder === "huf").every((h) => h.kind === "corporate" || h.kind === "gsec"));
  for (const h of r.holdings) assert.equal(/** @type {any} */ (h).note === picker.HUF_BID.note, h.holder === "huf" && h.kind === "gsec");
  assert.ok(r.leftover >= 500000 - 1e-6);
  assert.ok(r.excluded.some((e) => e.holder === "huf" && /not SDLs/.test(e.reason)));
  // an HUF alone, with only a G-sec on offer: held up to Rs 2 crore face of that security
  const big = picker.pickBonds(base({ offers: [MANY.find((o) => o.id === "G1")], money: 30000000, holders: [{ ...holder("huf", 0.3), kind: /** @type {const} */ ("huf") }],
    limits: { ...base().limits, bands: [{ from: 0, perBond: 1, perIssuer: 1 }] } }), highs);
  assert.equal(big.holdings[0]?.lots, 2000);
  assert.ok(big.uses.includes("picker.huf-exchange-bid"));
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

test("cash needed by date (P9-02): a short option is bought to pay a date that a long bond can't", () => {
  const tbill = { id: "TB", issuer: "Government of India", kind: /** @type {const} */ ("tbill"), lotFace: 10000, price: 98, coupon: null, frequency: /** @type {const} */ ("maturity"), maturity: "2027-03-24" };
  const long = corp("L1", "Long Co", 0.1, "2030-12-24", { frequency: "annual" });
  const needs = [{ date: "2027-03-31", amount: 100000 }];
  const x = base({ offers: [tbill, long, corp("L2", "Long Two", 0.1, "2030-12-24", { frequency: "annual" }), corp("L3", "Long Three", 0.1, "2030-12-24", { frequency: "annual" })],
    holders: [holder("p", 0)], money: 300000, needs });
  const r = picker.pickBonds(x, highs);
  const t = r.holdings.find((h) => h.id === "TB");
  assert.ok(t && t.lots >= 10, "the T-bill pays the March need");
  assert.equal(r.needsMet, true);
  assert.ok(r.uses.includes("picker.cash-needs"));
  // without the need, the picker takes only the better-paying long bonds
  const free = picker.pickBonds({ ...x, needs: undefined }, highs);
  assert.ok(!free.holdings.some((h) => h.id === "TB"));
  // the table: the need less the T-bill's maturity grown to the date, start cash capped to needs before the first repayment
  const { cols } = picker.columns(x);
  const nt = /** @type {any} */ (picker.needsTable(cols, x));
  assert.equal(nt.rows.length, 1);
  assert.equal(nt.firstPayment, "2027-03-24");
  assert.equal(nt.cap, 0);
  assert.equal(picker.cashNeeded(nt, cols.map((c) => (c.o.id === "TB" ? 10 : 0))), 0);
  assert.equal(picker.cashNeeded(nt, cols.map(() => 0)), Infinity);
  assert.equal(picker.cashNeeded(null, []), 0);
  const broken = picker.limitBroken(cols, cols.map(() => 0), x, { lo: 0, hi: Infinity, perBond: 1, perIssuer: 1 });
  assert.equal(broken?.limit, "cash needed by date");
  // with the cap lifted, start cash can pay it instead, and idle cash still costs the objective
  const lifted = picker.pickBonds({ ...x, offers: [long], cashCap: Infinity }, highs);
  assert.equal(lifted.needsMet, true);
  assert.ok(/** @type {number} */ (lifted.startCash) >= 100000 / 1.1);
  // too little money for the need: no pick meets it
  const none = picker.pickBonds({ ...x, money: 50000 }, highs);
  assert.equal(none.needsMet, false);
});

test("an SCSS deposit is an option for its own holder only, paid on the scheme's quarter dates", () => {
  const s = { id: "scss-p", issuer: "SCSS", kind: /** @type {const} */ ("scss"), onlyFor: "p", lotFace: 1000, price: 100, coupon: 0.082, frequency: /** @type {const} */ ("quarterly"), maturity: "2031-12-24", maxLots: 3000 };
  const f = picker.offerFlows(s, "2026-12-24");
  assert.equal(f[0].date, "2027-01-01");
  assert.equal(f.at(-1)?.principal, 1000);
  assert.equal(picker.veto(s, holder("q", 0), base()), "only its own holder may hold it");
  assert.equal(picker.veto(s, holder("p", 0), base()), null);
  assert.equal(picker.lotLoss(s, base()), 0);
  const r = picker.pickBonds(base({ offers: [s], holders: [holder("p", 0), holder("q", 0)], money: 5000000 }), highs);
  assert.deepEqual(r.holdings.map((h) => [h.holder, h.lots]), [["p", 3000]]);
});

test("fixed inflows beside the picker count towards each date after their holder's tax", () => {
  const long = corp("L1", "Long Co", 0.1, "2030-12-24", { frequency: "annual" });
  const x = base({ offers: [long], holders: [holder("p", 0.3)], money: 100000, needs: [{ date: "2027-01-31", amount: 7000 }],
    fixedInflows: [{ date: "2027-01-01", interest: 10000, principal: 0, holder: "p" }, { date: "2027-01-02", interest: 1000, principal: 0, holder: "nobody" }] });
  const { cols } = picker.columns(x);
  const nt = /** @type {any} */ (picker.needsTable(cols, x));
  // 7,000 needed less 7,000 (10,000 after 30%) and 700 (an unknown holder at the highest rate), grown to the date
  assert.ok(nt.rows[0].rhs < 0 && nt.rows[0].rhs > -800);
  assert.equal(nt.firstPayment, "2027-01-01");
});

test("a search stopped by its node limit keeps a whole-lot plan, marked not proven (P12-01, the real solver)", () => {
  const offers = Array.from({ length: 14 }, (_, i) => corp(`B${i}`, `Issuer ${i}`, 0.088 + 0.001 * i, `20${29 + (i % 3)}-03-31`));
  const x = base({ offers, holders: [holder("a", 0.312), holder("b", 0.312)], money: 3456789 });
  const full = picker.pickBonds(x, highs);
  assert.equal(full.proven, true);
  // with no search nodes allowed, HiGHS stops at once and reports "Unknown" with every lot 0; the band's
  // linear programme, rounded down and repaired, stands in rather than the band being dropped
  /** @type {string[]} */
  const statuses = [];
  const watch = { solve: (/** @type {string} */ lp, /** @type {any} */ o) => { const r = highs.solve(lp, o); statuses.push(r.Status); return r; } };
  const r = picker.pickBonds({ ...x, searchNodes: 0, searchSeconds: 20 }, watch);
  assert.ok(statuses.includes("Unknown"));
  assert.equal(r.proven, false);
  assert.ok(r.value > 0.99 * full.value, `${r.value} vs ${full.value}`);
  assert.ok(r.leftover < 0.01 * x.money, `left ${r.leftover}`);
  assert.equal(r.band?.lo, full.band?.lo, "the same band is kept");
});

test("the fault-finder's probe: a node-limit stop is searched again and spends the money (P12-01, the real solver)", () => {
  const f = JSON.parse(readFileSync(new URL("./fixtures/p12-01-probe.json", import.meta.url), "utf8"));
  /** @type {string[]} */
  const statuses = [];
  const watch = { solve: (/** @type {string} */ lp, /** @type {any} */ o) => { const r = highs.solve(lp, o); if (/\nGeneral/.test(lp)) statuses.push(r.Status); return r; } };
  // the probe ran with the old limits (2,000 nodes, 20 seconds), which are no longer the default: they are
  // set here so the search-again path stays tested; with the 1-second default a slow machine stops on time first
  const r = picker.pickBonds({ ...f.input, searchNodes: 2000, searchSeconds: 20 }, watch);
  const e = f.expected;
  assert.ok(statuses.includes("Unknown"), statuses.join(","));
  assert.deepEqual([r.band?.lo, r.band?.hi], [e.band.lo, e.band.hi]);
  assert.ok(r.value >= e.valueAtLeast - 0.01, `value ${r.value}`);
  assert.ok(Math.abs(r.spent - e.spentAbout) < 20000, `spent ${r.spent}`);
  assert.ok(r.leftover <= e.leftoverAtMost, `left ${r.leftover}`);
  assert.equal(r.proven, e.proven);
});

test("above Rs 50 lakh the round-down repair keeps the band: share caps are mended by adding lots, not cut down (P12-01 follow-up)", () => {
  // 20 made-up AA bonds with the linear programme's answer at the 10% cap on several: rounding down lowered the
  // corporate total and every cap with it, and the cuts ran below Rs 50 lakh, so the plan fell to the lower band
  const offers = Array.from({ length: 20 }, (_, i) => corp("b" + i, "Iss" + i, 0.085 + (i % 5) * 0.0011, ["2029-03-31", "2030-03-31", "2031-03-31"][i % 3],
    { lotFace: 13333 + (i % 3) * 3333 }));
  const money = 8765432;
  const x = base({ offers, money, holders: [holder("a", 0.312, { money: money / 2 }), holder("b", 0.312, { money: money / 2 })] });
  const r = picker.pickBonds(x, highs);
  assert.equal(r.band?.lo, 5000000);
  assert.equal(r.band?.lp, true);
  assert.ok(r.leftover < 20000, `left ${r.leftover}`);
  assert.ok(r.value > 345000, `value ${r.value}`);
  assert.ok(picker.keepsLimits(picker.columns(x).cols, picker.columns(x).cols.map((c) => r.holdings.find((h) => h.id === c.o.id && h.holder === c.h.id)?.lots ?? 0), x, r.band));
});

test("by default the whole-lot search has a time limit and no node limit, and a time-limit stop keeps its lots (25 Dec 2026)", () => {
  const f = JSON.parse(readFileSync(new URL("./fixtures/p12-01-probe.json", import.meta.url), "utf8"));
  /** @type {Array<{ status: string, opts: any }>} */
  const seen = [];
  const watch = { solve: (/** @type {string} */ lp, /** @type {any} */ o) => { const r = highs.solve(lp, o); if (/\nGeneral/.test(lp)) seen.push({ status: r.Status, opts: o }); return r; } };
  const t = Date.now();
  const r = picker.pickBonds(f.input, watch);
  assert.ok(seen.length > 0 && seen.every((s) => s.opts.time_limit === 1 && s.opts.mip_max_nodes === undefined), JSON.stringify(seen.map((s) => s.opts)));
  assert.ok(!seen.some((s) => s.status === "Unknown"), seen.map((s) => s.status).join(","));
  assert.ok(Date.now() - t < 1000 * seen.length + 5000, `${Date.now() - t} ms`);
  const e = f.expected;
  assert.ok(r.value >= e.valueAtLeast * 0.995, `value ${r.value}`);
  assert.ok(r.leftover <= e.leftoverAtMost, `left ${r.leftover}`);
  // a short limit stops the search with the best mix found so far, marked not proven
  const quick = picker.pickBonds({ ...f.input, searchSeconds: 0.05 }, highs);
  assert.ok(quick.value > 0 && quick.spent > 0);
});

test("the smallest holding (picker.min-line, 2 Jan 2027): each line is none or at least Rs 25,000, in the search and in the repair", () => {
  const min = { ...base().limits, minLine: 25000 };
  // a Rs 10,000 lot needs 3 lots to reach Rs 25,000; a Rs 1,00,000 lot is bought whole
  assert.equal(picker.minLotsOf({ cost: 10000 }, base({ limits: min })), 3);
  assert.equal(picker.minLotsOf({ cost: 100000 }, base({ limits: min })), 1);
  assert.equal(picker.minLotsOf({ cost: 10000 }, base()), 1);
  // with Rs 1,40,000 over four good bonds and two holders, no line falls below Rs 25,000
  const offers = [corp("A1", "Ana Finance", 0.11, "2029-12-24"), corp("B1", "Bel Finance", 0.105, "2029-12-24"), corp("C1", "Cor Finance", 0.1, "2029-12-24"), corp("D1", "Del Finance", 0.098, "2029-12-24")];
  const x = base({ offers, money: 140000, holders: [holder("a", 0), holder("b", 0.312)], limits: min });
  const r = picker.pickBonds(x, highs);
  assert.ok(r.holdings.length > 0);
  for (const h of r.holdings) assert.ok(h.amount >= 25000 - 1e-6, `${h.id} for ${h.holder}: ${h.amount}`);
  assert.ok(r.uses.includes("picker.min-line"));
  assert.ok(!picker.pickBonds(base({ offers, money: 140000, holders: [holder("a", 0)] }), highs).uses.includes("picker.min-line"));
  // a line below it is a broken limit that only that line can mend, and the repair clears it
  const { cols } = picker.columns(x);
  const band = picker.bandRuns(x.limits)[0];
  const lots = cols.map(() => 0);
  lots[0] = 3; lots[1] = 2;
  const b = picker.limitBroken(cols, lots, x, band);
  assert.match(String(b?.limit), /smallest holding/);
  assert.equal(b?.cut(cols[1]), true);
  assert.equal(b?.cut(cols[0]), false);
  const fixed = /** @type {number[]} */ (picker.repair(cols, lots, x, band));
  assert.ok(fixed.every((n, j) => n === 0 || n * cols[j].cost >= 25000));
  // a line whose lots on offer can't reach it is left out; Rs 20,000 of money buys nothing
  const two = [corp("ONE", "One Co", 0.11, "2029-12-24", { maxLots: 2 })];
  assert.equal(picker.pickBonds(base({ offers: two, money: 1000000, holders: [holder("a", 0)], limits: { ...min, bands: [{ from: 0, perBond: 1, perIssuer: 1 }] } }), highs).spent, 0);
  assert.equal(picker.pickBonds(base({ offers, money: 20000, holders: [holder("a", 0)], limits: min }), highs).spent, 0);
  // above the LP switch (round-down repair) new lines start at their fewest lots
  const many = Array.from({ length: 30 }, (_, i) => corp(`M${i}`, `Issuer ${i}`, 0.1 + i / 10000, "2029-12-24"));
  const big = picker.pickBonds(base({ offers: many, money: 6000000, holders: [holder("a", 0)], limits: min }), highs);
  for (const h of big.holdings) assert.ok(h.amount >= 25000 - 1e-6, `${h.id}: ${h.amount}`);
});
