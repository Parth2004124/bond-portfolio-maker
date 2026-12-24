// @ts-check
// Step 8, assumptions and sources: every figure a result used, in one table, each with its kind, source and
// dates; a default or source figure can be changed here, and is then marked as the family's own figure
// wherever it appears (application plan, How every number shows its assumptions).

/** @typedef {ReturnType<typeof import("../engine/index.mjs").createRegistry>} Registry */

/** A registry entry's value as text. @param {unknown} v @param {string} unit */
export function shownValue(v, unit) {
  if (typeof v === "number") return /a year|share|rate/.test(unit) && Math.abs(v) < 1 ? `${+(v * 100).toFixed(3)}%` : v.toLocaleString("en-IN");
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

/** Only a single number can be changed on the page. @param {{ value: unknown, kind: string }} e */
export const editable = (e) => typeof e.value === "number" && e.kind !== "reading";

/**
 * The registry with the family's own figures in place of the defaults they changed.
 * @param {Registry} reg @param {Record<string, number>} overrides
 */
export function withOverrides(reg, overrides) {
  let r = reg;
  for (const [id, v] of Object.entries(overrides)) if (r.has(id) && editable(r.get(id)) && Number.isFinite(v)) r = r.override(id, v);
  return r;
}

/**
 * The rows of the assumptions table for these ids: value, kind, source, dates, and whether the figure is
 * out of date on `today` (past its validTo).
 * @param {Registry} reg @param {string[]} ids @param {string} today
 */
export function assumptionRows(reg, ids, today) {
  return [...new Set(ids)].filter((id) => reg.has(id)).sort().map((id) => {
    const e = /** @type {any} */ (reg.get(id));
    return { id, label: e.label, value: shownValue(e.value, e.unit), unit: e.unit, kind: e.kind, editable: editable(e), raw: e.value,
      source: e.source?.title ?? null, url: e.source?.url ?? null, checked: e.source?.checked ?? null, validTo: e.validTo ?? null,
      stale: !!e.validTo && e.validTo < today, replaces: e.replaces ? shownValue(e.replaces.value, e.unit) : null, why: e.reason ?? e.note ?? null };
  });
}
