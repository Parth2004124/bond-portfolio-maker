// Settings shared by every property test: a fixed number of runs, and a seed that is printed on failure
// so any failure can be replayed with FC_SEED=<seed>.
import * as fc from "fast-check";

const seed = process.env.FC_SEED ? Number(process.env.FC_SEED) : Date.now() % 2147483647;
export const params = { numRuns: Number(process.env.FC_RUNS ?? 500), seed };

/**
 * @param {import("fast-check").IProperty<any>} prop
 * @param {{ runs?: number }} [opts] fewer runs for a slow property; FC_RUNS still overrides
 */
export function check(prop, opts = {}) {
  fc.assert(prop, { ...params, numRuns: process.env.FC_RUNS ? params.numRuns : (opts.runs ?? params.numRuns) });
}
export { fc };
