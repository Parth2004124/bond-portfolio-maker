import { test } from "node:test";
import assert from "node:assert/strict";
import { tax, createRegistry } from "../../../docs/engine/index.mjs";
import { R26 } from "../../helpers/tax.mjs";

test("tax year dates and the tax year of a date", () => {
  assert.deepEqual(tax.taxYearDates("2026-27"), { start: "2026-04-01", end: "2027-03-31", startYear: 2026 });
  assert.equal(tax.taxYearDates("2099-00").end, "2100-03-31");
  assert.throws(() => tax.taxYearDates("2026-28"), /Not a tax year/);
  assert.throws(() => tax.taxYearDates("FY27"), /Not a tax year/);
  assert.equal(tax.taxYearOf("2027-03-31"), "2026-27");
  assert.equal(tax.taxYearOf("2027-04-01"), "2027-28");
  assert.equal(tax.taxYearOf("2026-12-24"), "2026-27");
  assert.throws(() => tax.taxYearOf("soon"), /ISO date/);
});

test("the 2026-27 rules file is complete and every rule names a listed source", () => {
  assert.equal(R26.taxYear, "2026-27");
  assert.throws(() => tax.validateRules(null), /not an object/);
  assert.throws(() => tax.validateRules({ taxYear: "2026-27", sources: {}, rules: {} }), /rule new.slabs is missing/);
  const broken = structuredClone(R26);
  broken.rules.cess.source = "nowhere";
  broken.rules.extra = { unit: "x", label: "y", source: "dossier.m1" };
  delete broken.rules.rounding.label;
  broken.taxYear = "2026";
  const msg = (() => { try { tax.validateRules(broken); return ""; } catch (e) { return e.message; } })();
  for (const m of ["names source nowhere", "rule extra has no value", "rounding needs a label", "taxYear 2026 is not"]) assert.match(msg, new RegExp(m));
});

test("a later tax year with no file uses the latest earlier rules and says so", () => {
  assert.equal(tax.rulesFor("2026-27", [R26]).assumedFrom, undefined);
  assert.equal(tax.rulesFor("2030-31", [R26]).assumedFrom, "2026-27");
  assert.throws(() => tax.rulesFor("2025-26", [R26]), /No tax rules for 2025-26/);
});

test("every rule becomes a valid registry entry, readings marked for the CA", () => {
  const entries = tax.rulesToEntries(R26);
  const reg = createRegistry(entries);
  assert.equal(reg.get("tax.2026-27.cess").value, 0.04);
  assert.equal(reg.get("tax.2026-27.rebate.relief-with-gains").kind, "reading");
  assert.equal(reg.get("tax.2026-27.rebate.relief-with-gains").caPoint, true);
  assert.equal(reg.get("tax.2026-27.new.slabs").kind, "source");
  assert.equal(reg.get("tax.2026-27.new.slabs").sourceLevel, "primary");
  // the one rule resting on a single secondary source says so, so the page can ask for confirmation
  assert.equal(reg.get("tax.2026-27.standard-deduction").singleSource, true);
  assert.equal(reg.get("tax.2026-27.cess").singleSource, undefined);
});
