// Maps each golden case's module to the engine function that answers it. A module is added here by the
// pull request that builds it; until then its cases show as "todo" in the test report.
// Each adapter takes the case's inputs and returns an object with the same keys as the case's expected value.

/** @type {Record<string, (inputs: any) => Record<string, unknown>>} */
export const adapters = {};

/** Which pull request in the application plan builds each module. */
export const plannedIn = {
  "tax/holder": "PR 2 (tax library)",
  "tax/tds": "PR 2 (tax library)",
  "tax/age": "PR 2 (tax library)",
  "instruments/bond": "PR 3 (dates and bond cash flows)",
  "instruments/scss": "PR 4 (SCSS, FDs, cash, ownership)",
  "protection/term": "PR 4 (SCSS, FDs, cash, ownership)",
  "plan/solve": "PR 5 (projection and solvers)",
  "plan/income": "PR 5 (projection and solvers)",
  "plan/round-trip": "PR 5 (projection and solvers)",
  "solve/gross-for-net": "PR 5 (projection and solvers)",
  "plan/allocate": "PR 7 (family allocation and stress)",
  "plan/family": "PR 7 (family allocation and stress)",
};
