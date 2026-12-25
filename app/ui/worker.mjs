// @ts-check
// Works the plan out off the page's own thread, so the page stays usable while the whole-lot search runs.
// In: { case, offers, overrides }. Out: progress lines, then { result, stress, pool } or { error }.
import { createRegistry, tax } from "../../docs/engine/index.mjs";
import loadHighs from "../../docs/highs.mjs";
import { familySpec, capitalNeeded, incomePossible, withMargin, stressRows } from "../../docs/family/plan.mjs";
import { withOverrides } from "../../docs/family/assumptions.mjs";
import { dates } from "../../docs/engine/index.mjs";
import { pool, widen, START } from "./pool.mjs";

const ready = (async () => {
  const [entries, rulesFile] = await Promise.all(["/docs/data/assumptions.json", "/docs/data/tax/2026-27.json"].map((u) => fetch(u).then((r) => r.json())));
  const rules = tax.validateRules(rulesFile);
  const registry = createRegistry([...entries.entries, ...tax.rulesToEntries(rules)]);
  const highs = await loadHighs({ locateFile: (/** @type {string} */ f) => `/docs/${f}` });
  return { rules, registry, highs };
})();

self.onmessage = async (ev) => {
  const { c, offers, overrides } = ev.data;
  try {
    const { rules, registry, highs } = await ready;
    const reg = withOverrides(registry, overrides ?? {});
    const end = dates.addMonths(c.start, 12 * c.goal.years);
    /** @type {any} */ let result = null;
    let n = START, p = null;
    for (let round = 0; round < 4; round++) {
      p = pool(offers, { settle: c.start, end, corporate: n });
      self.postMessage({ progress: `Searching ${p.offers.length} securities${p.corporate ? `, ${p.corporate} of them corporate bonds from ${p.issuers} issuers` : ""}…` });
      const spec = familySpec(c, c.plan.route, p.offers, reg, rules, { useEquity: c.plan.useEquity });
      result = c.direction === "need" ? capitalNeeded(spec, highs) : incomePossible(spec, highs, c.goal.capital);
      if (result.ok === false && c.direction === "have") throw new Error(result.reason);
      if (!widen(result.plan, p)) break;
      n *= 2;
    }
    // the safety margin on top of the exact plan (Parth's choice of 25 Dec 2026: 30%)
    const margin = typeof c.goal.margin === "number" ? c.goal.margin : 0;
    if (margin > 0) {
      self.postMessage({ progress: `Adding the ${Math.round(margin * 100)}% safety margin…` });
      const spec = familySpec(c, c.plan.route, /** @type {any} */ (p).offers, reg, rules, { useEquity: c.plan.useEquity });
      result = withMargin(spec, highs, result, c.direction, margin);
    } else result = { ...result, margin: 0, exact: c.direction === "need" ? result.capital : result.monthly };
    const names = Object.fromEntries(c.people.map((/** @type {any} */ x) => [x.id, x.label]));
    const stress = stressRows(result.plan, reg, names);
    // the plan object is large and the page needs only what it shows
    const { plan, ...shown } = result;
    self.postMessage({ result: { ...shown, leftover: plan?.pick?.leftover ?? 0, leftoverReason: plan?.pick?.leftoverLine?.reason ?? null }, stress,
      pool: p && { size: p.offers.length, corporate: p.corporate, corporateAvailable: p.corporateAvailable, issuers: p.issuers } });
  } catch (e) {
    self.postMessage({ error: /** @type {Error} */ (e).message });
  }
};
