// Maps each golden case's module to the engine function that answers it. A module is added here by the
// plan step that builds it; until then its cases show as "todo" in the test report.
// Each adapter takes the case's inputs and returns an object with the same keys as the case's expected value.
import { readFileSync } from "node:fs";
import { tax, bond, credit, scss, fd, protection, ownership, solve, plan, allocate } from "../../docs/engine/index.mjs";

const rulesFile = (/** @type {string} */ year) =>
  tax.validateRules(JSON.parse(readFileSync(new URL(`../../docs/data/tax/${year}.json`, import.meta.url), "utf8")));

/** @type {Record<string, (inputs: any) => Record<string, unknown>>} */
export const adapters = {
  "tax/holder": (i) => {
    const r = tax.taxUnder({ kind: i.kind, ageBand: i.ageBand, income: i.income }, i.regime, rulesFile(i.taxYear));
    return { tax: r.tax, taxRounded: r.taxRounded };
  },
  "tax/tds": (i) => ({ tds: tax.tdsForYear(i, rulesFile(i.taxYear)).tds }),
  "tax/age": (i) => ({ ageBand: tax.ageBand(i.dob, i.taxYear).ageBand, scssEligibleFrom: tax.scssEligibleFrom(i.dob) }),
  "instruments/bond": (i) => {
    if (i.kind === "tbill") return bond.tbillYield(i);
    if (i.kind === "gsec") return { couponEach: (i.face * i.coupon) / 2, expectedCreditLoss: credit.expectedLoss({ kind: "gsec", exposure: i.face, years: 10 }, {}, 0.3).loss };
    if (i.kind === "gsec-reprice") {
      const f = bond.cashFlows(i, i.settle), o = { basis: /** @type {const} */ ("periods"), perYear: 2 };
      return { price: bond.priceAt(f, i.settle, bond.fromSemiannual(i.quotedYield), o), priceAfterShift: bond.priceAt(f, i.settle, bond.fromSemiannual(i.quotedYield + i.shift), o) };
    }
    const settle = i.settle ?? i.issue, f = bond.cashFlows(i, settle);
    if (i.yield !== undefined) return { macaulayYears: bond.riskMeasures(f, settle, i.yield).macaulay };
    const y = bond.byPlanYear(f, settle, 40);
    return { totalInterest: y.interest.reduce((a, b) => a + b, 0), principalYear: y.principal.findIndex((p) => p > 0) };
  },
  "instruments/fd": (i) => ({ principal: fd.insuredPrincipal(i) }),
  "instruments/scss": (i) => {
    const flows = scss.scssFlows({ deposit: i.deposit, rate: i.rate, open: i.start, termYears: 5, blockYears: 3, extensions: i.extensions, closeOn: i.closeOn, afterDeath: i.afterDeath });
    const y = bond.byPlanYear(flows, i.start, i.years ?? 6);
    return { interestAfterTerm: y.interest[6] ?? 0, interestByYear: y.interest, principalYear: y.principal.findIndex((p) => p > 0),
      ...(i.death ? { outcome: scss.onDeath(i.death).outcome } : {}) };
  },
  "protection/term": (i) => ({ presentValue: protection.coverByNeeds({ yearlySupport: i.yearlySupport, years: i.years, growth: i.growth, discount: i.discount }).presentValue }),
  "protection/emergency": (i) => protection.emergencyFund(i),
  "ownership": (i) => ownership.attribute(i, FAMILY),
  "plan/solve": (i) => ({ capital: solve.solveCapital(spec(i)).capital }),
  "plan/income": (i) => ({ monthly: solve.solveIncome(spec(i)).monthly }),
  "plan/round-trip": (i) => {
    const { capital } = solve.solveCapital(spec(i));
    return { monthly: solve.solveIncome({ ...spec(i), capital }).monthly };
  },
  "solve/gross-for-net": (i) => ({ gross: solve.grossForNet(i, rulesFile(i.taxYear)).gross }),
  "plan/allocate": (i) => ({ scss: allocate.allocate({ capital: i.capital, start: i.start ?? "2026-04-01", useScss: i.useScss,
    holders: i.holders.map((/** @type {any} */ h, /** @type {number} */ k) => ({ id: `h${k}`, kind: "individual", ageBand: h.ageBand, dob: h.dob, share: h.share })) }).scss }),
  "plan/family": (i) => {
    if (i.monthly !== undefined) return { capital: solve.solveCapital({ ...spec(i), equity: { share: i.equityShare, returns: i.equityReturn ?? 0.1, k: i.k ?? 7 } }).capital };
    if (i.holder) {
      // the refill with tax: one holder, a long-term lot, the safe part topped up at the first year's end
      const r = plan.project({ start: i.start, periods: i.months, period: "month", income: { monthly: i.monthlyIncome, keep: false },
        pool: { opening: i.safe, rate: i.safeReturn, owners: { a: 1 } }, holders: [{ id: "a", kind: "individual", ageBand: i.holder.ageBand, otherIncome: i.holder.otherIncome }],
        tax: { files: [rulesFile("2026-27")] }, equity: { lots: [{ holder: "a", bought: i.lot.bought, cost: i.lot.cost, value: i.lot.value }], returns: i.equityReturn, k: i.k } });
      const yearEnd = r.rows[11], sale = /** @type {any[]} */ (r.equitySales)[0];
      return { safeAfterRefill: yearEnd.cash, sold: sale.proceeds, gainsTax: /** @type {any} */ (r.gainsPaid).a["2026-27"], long: sale.long };
    }
    const r = plan.project({ start: "2026-04-01", periods: i.years, period: "year", income: { monthly: i.yearlyIncome / 12, keep: false },
      pool: { opening: i.capital * (1 - i.equityShare), rate: i.safeReturn }, tax: false,
      equity: { lots: [{ cost: i.capital * i.equityShare }], returns: i.equityReturns ?? i.equityReturn, k: i.k } });
    const last = r.rows[r.rows.length - 1];
    return { totalAfterYear2: last.cash + /** @type {number} */ (last.equity), equitySoldYear1: /** @type {number} */ (r.rows[0].equitySold) };
  },
};

/** A plan/* case's inputs as a solver spec: one holder owning all the money, the 2026-27 rules. */
function spec(/** @type {any} */ i) {
  const holders = (i.holders ?? []).map((/** @type {any} */ h, /** @type {number} */ k) => ({ id: `h${k}`, kind: "individual", ageBand: h.ageBand, otherIncome: h.otherIncome ? { slabOther: h.otherIncome } : {} }));
  return { timing: i.timing, years: i.years, growth: i.growth, yield: i.yield, keep: i.keep, monthly: i.monthly, capital: i.capital,
    tax: i.tax ? { files: [rulesFile("2026-27")], holders, owners: Object.fromEntries(holders.map((/** @type {any} */ h) => [h.id, 1 / holders.length])) } : false };
}

/** A family for the ownership cases: Parth, his parents, his wife, a minor child, a sister, a friend and Parth's future HUF. */
const FAMILY = [
  { id: "father", kind: "individual", spouseOf: "mother" }, { id: "mother", kind: "individual", spouseOf: "father" },
  { id: "parth", kind: "individual", parents: ["father", "mother"], spouseOf: "wife" }, { id: "wife", kind: "individual", spouseOf: "parth" },
  { id: "child", kind: "individual", parents: ["parth", "wife"], minor: true }, { id: "huf", kind: "huf", members: ["parth", "wife", "child"] },
  { id: "sister", kind: "individual", parents: ["father", "mother"] }, { id: "friend", kind: "individual" },
];

/** Which step of the application plan builds each module ("step n", with its GitHub pull request once open). */
export const plannedIn = {
  "tax/holder": "step 2, tax library (pull request #3)",
  "tax/tds": "step 2, tax library (pull request #3)",
  "tax/age": "step 2, tax library (pull request #3)",
  "instruments/bond": "step 3, dates and bond cash flows (pull request #4)",
  "instruments/scss": "step 4, SCSS, FDs, cash and ownership",
  "instruments/fd": "step 4, SCSS, FDs, cash and ownership",
  "protection/emergency": "step 4, SCSS, FDs, cash and ownership",
  "ownership": "step 4, SCSS, FDs, cash and ownership",
  "protection/term": "step 4, SCSS, FDs, cash and ownership",
  "plan/solve": "step 5, projection and solvers (pull request #6)",
  "plan/income": "step 5, projection and solvers (pull request #6)",
  "plan/round-trip": "step 5, projection and solvers (pull request #6)",
  "solve/gross-for-net": "step 5, projection and solvers (pull request #6)",
};
