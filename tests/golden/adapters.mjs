// Maps each golden case's module to the engine function that answers it. A module is added here by the
// plan step that builds it; until then its cases show as "todo" in the test report.
// Each adapter takes the case's inputs and returns an object with the same keys as the case's expected value.
import { readFileSync } from "node:fs";
import { tax } from "../../docs/engine/index.mjs";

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
};

/** Which step of the application plan builds each module ("step n", with its GitHub pull request once open). */
export const plannedIn = {
  "tax/holder": "step 2, tax library (pull request #3)",
  "tax/tds": "step 2, tax library (pull request #3)",
  "tax/age": "step 2, tax library (pull request #3)",
  "instruments/bond": "step 3, dates and bond cash flows (pull request #4)",
  "instruments/scss": "step 4, SCSS, FDs, cash and ownership",
  "protection/term": "step 4, SCSS, FDs, cash and ownership",
  "plan/solve": "step 5, projection and solvers",
  "plan/income": "step 5, projection and solvers",
  "plan/round-trip": "step 5, projection and solvers",
  "solve/gross-for-net": "step 5, projection and solvers",
  "plan/allocate": "step 7, family allocation and stress",
  "plan/family": "step 7, family allocation and stress",
};
