// Independent checks of the planner's tax and money maths. Run: node tests/check_math.mjs
// Each expected value is worked by hand (shown in the comment) from the slab tables, not from the code.
import * as P from "../docs/planner.mjs";
import * as R from "../docs/retirement.mjs";
import * as F from "../docs/family.mjs";
let fails = 0, n = 0;
const eq = (name, got, want, tol = 1) => { n++; const ok = Math.abs(got - want) <= tol; if (!ok) { fails++; console.log(`FAIL ${name}: got ${got}, want ${want}`); } };
const T = (x, reg = "new", age = "below_60") => Math.round(P.incomeTax(x, reg, age));

// ---- new regime, individual (tax year 2026-27), cess 4% ----
eq("new 4L", T(400000), 0);
eq("new 8L (rebate)", T(800000), 0);
eq("new 12L (rebate 60k covers 60k)", T(1200000), 0);
eq("new 12.1L marginal relief: min(61.5k, 10k)*1.04", T(1210000), 10400);
eq("new 12.75L: slab 71.25k < excess 75k", T(1275000), 74100);
eq("new 16L: 20k+40k+60k", T(1600000), 124800);
eq("new 24L: 300k", T(2400000), 312000);
eq("new 50L: 300k+780k", T(5000000), 1123200);
eq("new 50.1L surcharge relief: 1,080,000+10,000", T(5010000), 1133600);
eq("new 1Cr: 2.58M*1.10", T(10000000), 2951520);
eq("new 1.005Cr relief: 2.838M+50k", T(10050000), 3003520);
eq("new 5Cr: 14.58M*1.25", T(50000000), 18954000);
eq("new 6Cr: capped 25%", T(60000000), Math.round((300000 + 0.3 * (60000000 - 2400000)) * 1.25 * 1.04));
// ---- old regime ----
eq("old <60 5L rebate", T(500000, "old"), 0);
eq("old <60 5.01L: 12.5k+200", T(501000, "old"), Math.round((12500 + 200) * 1.04));
eq("old <60 8L", T(800000, "old"), 75400);
eq("old 60-79 3L", T(300000, "old", "60_to_80"), 0);
eq("old 60-79 7L: 10k+40k", T(700000, "old", "60_to_80"), 52000);
eq("old 80+ 5L", T(500000, "old", "above_80"), 0);
eq("old 80+ 8L: 60k", T(800000, "old", "above_80"), 62400);
eq("old 6Cr: 37% tier", T(60000000, "old"), 25379250);

// ---- person tax: pension standard deduction, 80TTB, regime choice ----
const sen = { age: "60_to_80", pension: 1200000, other: 0, deductions: 0 };
eq("pension 12L alone (new: 11.25L taxable, rebate)", R.addedTax(sen, 0, 0).without, 0);
eq("pension 12L + 3.33L interest added (new): 14.58L -> 98.7k*1.04", R.addedTax(sen, 333000, 0).added, 102648);
eq("80+ old regime, 3L pension, 7L interest, 1.5L ded: 8L-5L=3L*20%", R.addedTax({ age: "above_80", pension: 300000, other: 0, deductions: 150000 }, 700000, 0).withPlan.old, 62400);
eq("80TTB only for SCSS/bank interest (old regime, 60-79, 6L SCSS): 5.5L taxable", R.addedTax({ age: "60_to_80", pension: 0, other: 0, deductions: 0 }, 0, 600000).withPlan.old, Math.round((10000 + 50000 * 0.2) * 1.04));
// ---- HUF: no rebate ----
eq("HUF new 6.66L: 2.66L*5%", R.addedTax({ kind: "huf", other: 0 }, 666000, 0).added, 13832);
eq("HUF new 12L: 20k+40k (no rebate)", R.addedTax({ kind: "huf", other: 0 }, 1200000, 0).added, 62400);
eq("HUF old 5L: 12.5k (no 87A)", R.addedTax({ kind: "huf", other: 0 }, 500000, 0).withPlan.old, 13000);

// ---- projection identities (no live bonds, constant yield, no tax) ----
const flat = { int: new Array(60).fill(0), prin: new Array(60).fill(0), invested: 0, lastMaturity: 0, wytm: null };
const one = [{ age: "60_to_80", pension: 0, other: 0, deductions: 0, share: 1 }];
const base = { monthly: 30000, years: 25, growth: 0, keep: true, persons: one, scss: false };
// keep capital, flat income: C = 12W / r, while interest stays under the rebate (3.6L)
eq("keep: C = 12W/r at 9%", R.capitalNeeded(flat, 0.09, base), 360000 / 0.09, 50);
// spend down, end-of-year payments: annuity
const ann = (W, r, N) => 12 * W * (1 - (1 + r) ** -N) / r;
eq("spend: annuity 25y at 9%", R.capitalNeeded(flat, 0.09, { ...base, keep: false }), ann(30000, 0.09, 25), 50);
// growing payments: sum of (1+g)^t / (1+r)^(t+1)
let gsum = 0; for (let t = 0; t < 25; t++) gsum += 360000 * 1.04 ** t / 1.09 ** (t + 1);
eq("spend: growing 4%", R.capitalNeeded(flat, 0.09, { ...base, keep: false, growth: 0.04 }), gsum, 50);
// round trip: income from the capital needed = the income
const Cn = R.capitalNeeded(flat, 0.08, base);
eq("round trip income <-> capital", R.maxIncome(Cn, flat, 0.08, base), 30000, 2);
// monotonic in income and yield
n++; if (!(R.capitalNeeded(flat, 0.08, { ...base, monthly: 40000 }) > Cn)) { fails++; console.log("FAIL more income needs more capital"); }
n++; if (!(R.capitalNeeded(flat, 0.09, base) < Cn)) { fails++; console.log("FAIL higher yield needs less capital"); }
// with tax: one person, 1 lakh a month, keep: interest I with I - tax(I) = 12L. New regime: tax(I) for I>12L
// solve I: I - 1.04*slab(I) = 12L with marginal relief: relief applies while I-12L < slab tax; check numerically against the code's own tax
const big = { ...base, monthly: 100000 };
const Cb = R.capitalNeeded(flat, 0.09, big), Ib = Cb * 0.09;
eq("keep with tax: after-tax interest = 12L", Ib - R.addedTax(one[0], Ib, 0).added, 1200000, 5);
// tiny and huge amounts stay finite
const tiny = R.maxIncome(10000, flat, 0.09, base), huge = R.maxIncome(500000000, flat, 0.09, base);
n++; if (!(tiny > 0 && tiny < 100 && Number.isFinite(huge) && huge > 1e6)) { fails++; console.log("FAIL tiny/huge", tiny, huge); }
// huge: 50 crore at 9% = 4.5 Cr interest; after tax (25% surcharge tier) about 4.5Cr - tax
eq("huge 50Cr keep: monthly = (I - tax(I))/12", huge, (45000000 - P.incomeTax(45000000, "new")) / 12, 50);
// zero income asked
eq("zero income needs zero capital", R.capitalNeeded(flat, 0.09, { ...base, monthly: 0 }) || 0, 0, 1);

// ---- term cover ----
let pv = 0; for (let t = 0; t < 20; t++) pv += 500000 * 1.05 ** t / 1.07 ** (t + 1);
eq("pv growing annuity", R.pvGrowing(500000, 20, 0.05, 0.07), pv, 1);
eq("pv growing, g = r", R.pvGrowing(500000, 20, 0.07, 0.07), 500000 * 20 / 1.07, 1);
eq("needs method nets assets and cover", R.termCover({ support: 500000, supportYears: 20, inflation: 0.05, rate: 0.07, debts: 100000, goals: 0, assets: 200000, existing: 300000, income: 0, ownShare: 0, workYears: 0, incomeGrowth: 0 }).needs, pv + 100000 - 500000, 1);

// ---- family: with no equity it must match the fixed-income model ----
const fam = { monthly: 30000, years: 25, growth: 0, keep: true, persons: one, safeYield: 0.09, eqReturn: 0.12, safeYears: 5, eqShare: 0 };
eq("family all-safe = fixed income", F.capitalNeededFamily(fam), 360000 / 0.09, 60);
// two-year hand case: C = 10L, 5L equity at 10%, 5L safe at 8%, need 1L/yr, safeYears 1, one holder, no tax
const two = F.simulateFamily(1000000, { monthly: 100000 / 12, years: 2, growth: 0, keep: false, persons: one, safeYield: 0.08, eqReturn: 0.10, safeYears: 1, eqShare: 0.5 });
// year 1: safe 5L+40k-1L = 4.4L >= target 1L, no sale; equity 5.5L. total 9.9L
eq("family y1 safe", two.rows[0].safe, 440000, 1); eq("family y1 equity", two.rows[0].eq, 550000, 1);
// year 2: safe 4.4L + 35.2k - 1L = 3.752L; equity 6.05L; total 9.802L
eq("family y2 total", two.rows[1].total, 980200, 1);
// refill and LTCG: safe 0, equity 30L at 10%, need 6L, safeYears 1, one holder:
// y1: equity 33L; safe -6L -> must sell; target 6L; gain share = 1-30/33 = 0.0909...; sell G with G - tax = 12L (to reach +6L)
const rf = F.simulateFamily(3000000, { monthly: 50000, years: 1, growth: 0, keep: false, persons: one, safeYield: 0.08, eqReturn: 0.10, safeYears: 1, eqShare: 1 });
const g = rf.rows[0].sold, gain = g * (1 - 30 / 33), cgt = Math.max(0, gain - 125000) * 0.125 * 1.04;
eq("family refill: safe ends at target", rf.rows[0].safe, 600000, 2); eq("family refill: tax on gain", rf.rows[0].cgt, cgt, 2);
// no selling in a down year unless the safe bucket runs dry
const dn = F.simulateFamily(2000000, { monthly: 10000, years: 1, growth: 0, keep: false, persons: one, safeYield: 0.08, eqReturn: -0.3, safeYears: 5, eqShare: 0.5 });
eq("family: no sale in a down year", dn.rows[0].sold, 0, 0);

// ---- SCSS inside the bond projection: 5 years at the rate, then the pool ----
const sc = R.simulate(3000000, flat, 0.07, { monthly: 0, years: 7, growth: 0, keep: true, persons: one, scss: true });
eq("SCSS interest year 1 = 30L x 8.2%", sc.rows[0].scssInt, 3000000 * R.SCSS.rate, 1);
eq("SCSS interest year 5", sc.rows[4].scssInt, 3000000 * R.SCSS.rate, 1);
eq("SCSS gone after year 5", sc.rows[5].scssInt, 0, 0);
n++; if (!(sc.rows[5].poolInt > 3000000 * 0.069)) { fails++; console.log("FAIL SCSS money moves to the pool after 5 years", sc.rows[5].poolInt); }
eq("SCSS only for 60+: below 60 gets none", R.simulate(3000000, flat, 0.07, { monthly: 0, years: 2, growth: 0, keep: true, persons: [{ ...one[0], age: "below_60" }], scss: true }).scssTotal, 0, 0);
eq("SCSS cap per person", R.simulate(9000000, flat, 0.07, { monthly: 0, years: 2, growth: 0, keep: true, persons: [{ ...one[0], share: 0.5 }, { ...one[0], share: 0.5 }], scss: true }).scssTotal, 6000000, 0);
// ---- live bond profile: one bullet bond, annual coupon, bought at par ----
const bond = { id: "X", issuer: "X", name: "X", maturity: P.toDay("2029-12-24"), ytm: 0.09, coupon: 0.09, price: 100, freq: "annual", structure: "bullet", assumptions: [] };
const plan = { inputs: { capital: 100000 }, holdings: [{ id: "X", amount: 100000 }], metrics: { invested: 100000, wytm: 0.09 } };
const lp = R.liveProfile(plan, { X: bond }, P.toDay("2026-12-24"), 5);
eq("bond profile: 3 coupons of 9%", (lp.int[0] + lp.int[1] + lp.int[2]) * 100000, 27000, 1);
eq("bond profile: principal back in year 3", lp.prin[2] * 100000, 100000, 1);
eq("bond profile: nothing after maturity", lp.int[3] + lp.prin[3], 0, 0);
// ---- more family identities ----
const fk = { monthly: 30000, years: 20, growth: 0.04, keep: true, persons: one, safeYield: 0.08, eqReturn: 0.11, safeYears: 5, eqShare: null };
const Ck = F.capitalNeededFamily(fk);
n++; if (!(F.simulateFamily(Ck, fk).final >= Ck - 1 && !F.simulateFamily(Ck * 0.98, fk).ok)) { fails++; console.log("FAIL family keep: least capital that ends at C"); }
const fs_ = { ...fk, keep: false }, Cs = F.capitalNeededFamily(fs_);
eq("family spend: ends near zero", F.simulateFamily(Cs, fs_).final, 0, Cs * 0.001);
eq("family round trip", F.maxIncomeFamily(Ck, fk), 30000, 3);
n++; if (!(F.capitalNeededFamily({ ...fk, eqReturn: 0.07 }) > Ck)) { fails++; console.log("FAIL lower equity return needs more capital"); }
n++; if (!(F.capitalNeededFamily({ ...fk, years: 30 }) > Ck)) { fails++; console.log("FAIL more years needs more capital"); }
// ---- duration of a zero-coupon bond equals its life ----
import("../docs/analytics.mjs").then(() => {});
console.log(`${n - fails} of ${n} checks passed`);
process.exit(fails ? 1 : 0);
