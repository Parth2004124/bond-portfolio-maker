import { test } from "node:test";
import assert from "node:assert/strict";
import { credit } from "../../docs/engine/index.mjs";

const near = (got, want, tol = 1e-9) => assert.ok(Math.abs(got - want) <= tol, `got ${got}, want ${want}`);
// A test table, not a real study: only the 3-year AA, A and BBB points are the blueprint's CRISIL FY2026 figures.
const T = { CRISIL: { agency: "CRISIL", asOf: "FY2026", points: { AA: [[1, 0.0005], [3, 0.0014]], A: [[3, 0.0058]], BBB: [[3, 0.0197]] } } };

test("rating bands drop the notch and any outlook", () => {
  assert.equal(credit.ratingBand("AA-"), "AA");
  assert.equal(credit.ratingBand("crisil a+"), "A");
  assert.equal(credit.ratingBand("BBB (Stable)"), "BBB");
  assert.equal(credit.ratingBand("D"), "D");
  assert.equal(credit.ratingBand(""), null);
  assert.equal(credit.ratingBand("Unrated"), null);
  // a credit-enhanced or structured rating keeps its suffix: it is not the plain rating
  assert.equal(credit.ratingBand("CRISIL AA(CE)"), "AA(CE)");
  assert.equal(credit.ratingBand("A+ (SO)"), "A(SO)");
  // each agency's own way of writing a rating and its outlook
  assert.equal(credit.ratingBand("CRISIL AA/Stable"), "AA");
  assert.equal(credit.ratingBand("IND AA-/Negative"), "AA");
  assert.equal(credit.ratingBand("[ICRA]AA+ (Stable)"), "AA");
  assert.equal(credit.ratingBand("CARE A; Stable"), "A");
  assert.equal(credit.ratingBand("CRISIL AA+(CE)/Stable"), "AA(CE)");
  assert.equal(credit.ratingBand("ACUITE BBB+ | Positive"), "BBB");
});

test("agency names are normalised, so a variant spelling still finds the table", () => {
  assert.equal(credit.agencyName("Crisil Ratings Limited"), "CRISIL");
  assert.equal(credit.agencyName("CareEdge"), "CARE");
  assert.equal(credit.agencyName("Ind-Ra"), "India Ratings");
  assert.equal(credit.agencyName("  Some New Agency "), "Some New Agency");
  assert.equal(credit.agencyName(""), null);
  assert.equal(credit.expectedLoss({ kind: "corporate", rating: "AA", agency: "Crisil Ratings", exposure: 1e5, years: 3 }, T, 0.3).unverified, false);
});

test("cumulative default: straight line between table years, in proportion beyond the last, never above 1", () => {
  near(credit.cumulativeDefault(T.CRISIL, "AA", 0.5), 0.00025);
  near(credit.cumulativeDefault(T.CRISIL, "AA", 2), 0.00095);
  near(credit.cumulativeDefault(T.CRISIL, "AA", 6), 0.0028);
  near(credit.cumulativeDefault(T.CRISIL, "BBB", 3), 0.0197);
  assert.equal(credit.cumulativeDefault({ agency: "X", asOf: "", points: { B: [[1, 0.5]] } }, "B", 5), 1);
  assert.throws(() => credit.cumulativeDefault(T.CRISIL, "AAA", 1), /no default rates for AAA/);
  assert.throws(() => credit.cumulativeDefault(T.CRISIL, "AA", -1), /0 or more/);
});

test("expected loss uses the bond's own agency, gives government paper none, and borrows no table", () => {
  const el = credit.expectedLoss({ kind: "corporate", rating: "A+", agency: "CRISIL", exposure: 100000, years: 3 }, T, 0.3);
  near(el.loss, 100000 * 0.0058 * 0.7);
  assert.equal(el.unverified, false);
  assert.equal(credit.expectedLoss({ kind: "sdl", exposure: 1e6, years: 10 }, T, 0.3).loss, 0);
  const care = credit.expectedLoss({ kind: "corporate", rating: "AA", agency: "CARE", exposure: 1e5, years: 3 }, T, 0.3);
  assert.equal(care.loss, null);
  assert.equal(care.unverified, true);
  assert.match(care.reason, /no default table loaded for CARE/);
  assert.equal(credit.expectedLoss({ kind: "corporate", rating: null, agency: "CRISIL", exposure: 1, years: 1 }, T, 0.3).reason, "no rating found");
  assert.match(credit.expectedLoss({ kind: "corporate", rating: "AA", exposure: 1, years: 1 }, T, 0.3).reason, /unnamed agency/);
  near(credit.expectedLoss({ kind: "corporate", rating: "D", agency: "CRISIL", exposure: 1000, years: 1 }, T, 0.3).loss, 700);
  assert.throws(() => credit.expectedLoss({ kind: "corporate", rating: "AA", agency: "CRISIL", exposure: 1, years: 1 }, T, 1.2), /between 0 and 1/);
  const ce = credit.expectedLoss({ kind: "corporate", rating: "AA(CE)", agency: "CRISIL", exposure: 1e5, years: 3 }, T, 0.3);
  assert.equal(ce.unverified, true);
  assert.match(ce.reason, /no default rates for AA\(CE\)/);
});

test("the government curve is interpolated, flat beyond its ends, and converted from half-yearly before spreads", () => {
  const eff = { basis: "effective", points: [[1, 0.06], [5, 0.068], [10, 0.0726]] };
  near(credit.curveAt(eff, 3), 0.064);
  near(credit.curveAt(eff, 0.25), 0.06);
  near(credit.curveAt(eff, 30), 0.0726);
  near(credit.spread(0.09, eff, 5), 0.022);
  // CCIL's 10-year 7.262% is quoted half-yearly: 7.394% effective, so a 9% bond's spread is 1.606 points, not 1.738
  const ccil = { basis: "semiannual", points: [[5, 0.069], [10, 0.07262]] };
  near(credit.curveAt(ccil, 10), (1 + 0.07262 / 2) ** 2 - 1);
  near(credit.spread(0.09, ccil, 10), 0.09 - 0.073938, 1e-5);
  assert.throws(() => credit.curveAt({ basis: "effective", points: [] }, 1), /no points/);
  assert.throws(() => credit.curveAt({ basis: "quarterly", points: [[1, 0.06]] }, 1), /basis/);
});

test("the largest issuer's default stops every bond of that issuer and recovers 30% of their capital", () => {
  const r = credit.largestIssuerDefault([
    { name: "G-sec", issuer: "Government of India", exposure: 9e5, yearlyIncome: 65000, kind: "gsec" },
    { name: "Bond A", issuer: "Lender X", exposure: 3e5, yearlyIncome: 27000, kind: "corporate" },
    { name: "Bond B1", issuer: "Lender Y", exposure: 2e5, yearlyIncome: 19000, kind: "corporate" },
    { name: "Bond B2", issuer: "Lender Y", exposure: 2e5, yearlyIncome: 18000, kind: "corporate" },
  ], { recovery: 0.3, stopYears: 3 });
  // Lender Y holds 4L across two bonds, more than Lender X's single 3L bond
  assert.deepEqual(r, { issuer: "Lender Y", bonds: ["Bond B1", "Bond B2"], incomeLostPerYear: 37000, yearsWithoutIncome: 3, capitalStuck: 4e5, recovered: 120000, lost: 280000 });
  assert.equal(credit.largestIssuerDefault([{ name: "G-sec", issuer: "GoI", exposure: 1, yearlyIncome: 1, kind: "gsec" }], { recovery: 0.3, stopYears: 3 }), null);
  assert.throws(() => credit.largestIssuerDefault([{ name: "B", issuer: "", exposure: 1, yearlyIncome: 1 }], { recovery: 0.3, stopYears: 3 }), /no issuer or ISIN/);
});

test("bonds are grouped by the ISIN's issuer code, or by a cleaned-up name without an ISIN", () => {
  assert.equal(credit.issuerKey({ isin: "INE549K07JC1", issuer: "Muthoot Fincorp" }), "INE549K");
  assert.equal(credit.issuerKey({ issuer: "Muthoot Fincorp Ltd." }), credit.issuerKey({ issuer: "MUTHOOT FINCORP LIMITED" }));
  assert.equal(credit.issuerKey({ isin: "bad", issuer: "X Pvt Ltd" }), "name:x");
  assert.equal(credit.issuerKey({}), null);
  // same issuer code, names written differently: one issuer
  const r = credit.largestIssuerDefault([
    { name: "MF 2029", issuer: "Muthoot Fincorp", isin: "INE549K07JC1", exposure: 2e5, yearlyIncome: 18000 },
    { name: "MF 2028", issuer: "Muthoot Fincorp Limited", isin: "INE549K07IZ5", exposure: 2e5, yearlyIncome: 17000 },
    { name: "Other", issuer: "Lender X", isin: "INE123A07AB1", exposure: 3e5, yearlyIncome: 27000 },
  ], { recovery: 0.3, stopYears: 3 });
  assert.deepEqual([r.issuer, r.bonds, r.capitalStuck], ["Muthoot Fincorp", ["MF 2029", "MF 2028"], 4e5]);
});
