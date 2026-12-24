// Settings shared by every property test: a fixed number of runs, and a seed that is printed on failure
// so any failure can be replayed with FC_SEED=<seed>.
import * as fc from "fast-check";

const seed = process.env.FC_SEED ? Number(process.env.FC_SEED) : Date.now() % 2147483647;
export const params = { numRuns: Number(process.env.FC_RUNS ?? 500), seed };

/** @param {import("fast-check").IProperty<any>} prop */
export function check(prop) {
  fc.assert(prop, params);
}
export { fc };
