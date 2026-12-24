import { readFileSync } from "node:fs";
import { tax } from "../../docs/engine/index.mjs";
export const R26 = tax.validateRules(JSON.parse(readFileSync(new URL("../../docs/data/tax/2026-27.json", import.meta.url), "utf8")));
/** An individual with slab income only. */
export const ind = (slabOther, ageBand = "below60", more = {}) => ({ kind: "individual", ageBand, income: { slabOther, ...more } });
export const huf = (slabOther) => ({ kind: "huf", income: { slabOther } });
