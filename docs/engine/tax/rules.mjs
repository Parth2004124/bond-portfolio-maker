// @ts-check
// Tax rules by tax year. The figures live in docs/data/tax/<year>.json with their sources; this module
// checks a rules file, picks the file for a tax year, and turns its rules into registry entries.

const REQUIRED = ["new.slabs", "old.exemption", "old.slabs", "rebate.new", "rebate.old", "rebate.slab-tax-only", "rebate.relief-with-gains",
  "surcharge.new", "surcharge.old", "surcharge.gains-cap", "cess", "standard-deduction", "senior-deposit-deduction", "gains.equity-short",
  "gains.equity-long", "gains.bond-long", "gains.unused-exemption-order", "tds.bond", "tds.deposit", "tds.nil-declaration", "advance-tax",
  "age.day-before-birthday", "rounding", "surcharge.relief-cut-order", "tds.government", "residents-only"];

/**
 * @typedef {{ value: any, unit: string, source: string, label: string, reading?: boolean, note?: string }} Rule
 * @typedef {{ taxYear: string, law: string, checked: string, sources: Record<string, {title: string, url?: string, checked: string, level?: string, readBy?: string, singleSource?: boolean}>, rules: Record<string, Rule> }} RulesFile
 */

import { taxYearDates, taxYearOf } from "../core/dates.mjs";
export { taxYearDates, taxYearOf };

/**
 * Check one rules file. Throws with every problem listed.
 * @param {any} file
 * @returns {RulesFile}
 */
export function validateRules(file) {
  const p = [];
  if (!file || typeof file !== "object") throw new Error("Tax rules file is not an object");
  try { taxYearDates(file.taxYear); } catch { p.push(`taxYear ${file.taxYear} is not a tax year`); }
  const rules = file.rules ?? {};
  for (const id of REQUIRED) if (!(id in rules)) p.push(`rule ${id} is missing`);
  for (const [id, r] of Object.entries(rules)) {
    if (!r || typeof r !== "object" || r.value === undefined) { p.push(`rule ${id} has no value`); continue; }
    if (!file.sources?.[r.source]) p.push(`rule ${id} names source ${r.source}, which is not listed`);
    if (typeof r.label !== "string" || typeof r.unit !== "string") p.push(`rule ${id} needs a label and a unit`);
  }
  if (p.length) throw new Error("Invalid tax rules:\n" + p.join("\n"));
  return file;
}

/**
 * The rules for a tax year. A later year with no file of its own uses the latest earlier file, and says so.
 * @param {string} taxYear
 * @param {RulesFile[]} files
 * @returns {RulesFile & { assumedFrom?: string }}
 */
export function rulesFor(taxYear, files) {
  const want = taxYearDates(taxYear).startYear;
  const byYear = files.map((f) => ({ f, y: taxYearDates(f.taxYear).startYear })).sort((a, b) => a.y - b.y);
  const exact = byYear.find((x) => x.y === want);
  if (exact) return exact.f;
  const earlier = byYear.filter((x) => x.y < want).pop();
  if (!earlier) throw new Error(`No tax rules for ${taxYear} or any earlier year`);
  return { ...earlier.f, assumedFrom: earlier.f.taxYear };
}

/**
 * Registry entries for a rules file, so every rule a calculation used can be shown with its source.
 * Ids are "tax.<year>.<rule>"; readings are marked for a CA to confirm.
 * @param {RulesFile} file
 */
export function rulesToEntries(file) {
  return Object.entries(file.rules).map(([id, r]) => {
    const s = file.sources[r.source];
    return {
      id: `tax.${file.taxYear}.${id}`, label: r.label, value: r.value, unit: r.unit,
      kind: r.reading ? "reading" : "source", caPoint: r.reading ? true : undefined,
      source: { title: s.title, url: s.url, checked: s.checked }, sourceLevel: s.level, singleSource: s.singleSource === true ? true : undefined, readBy: s.readBy, note: r.note,
    };
  });
}
