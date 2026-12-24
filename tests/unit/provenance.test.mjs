import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRegistry, createContext, validateEntry } from "../../docs/engine/index.mjs";

const scss = { id: "scss.rate", label: "SCSS interest rate", value: 0.082, unit: "per year", kind: "source",
  source: { title: "Ministry of Finance memorandum", asOf: "2026-09-30", checked: "2026-12-23" }, validTo: "2026-12-31" };
const eq = { id: "equity.return", label: "Equity return", value: 0.101, unit: "per year", kind: "default", reason: "Two index funds' 5-year return after costs" };
const rd = { id: "gift.parents.clubbing", label: "Gift to a parent is not clubbed", value: true, unit: "yes or no", kind: "reading",
  source: { title: "Income-tax Act 2025, s.99" }, caPoint: true };

test("a valid entry of each kind passes", () => {
  for (const e of [scss, eq, rd, { id: "user.capital", label: "Capital", value: 100000, unit: "rupees", kind: "input" }]) assert.deepEqual(validateEntry(e), []);
});

test("each kind's own requirement is enforced", () => {
  assert.match(validateEntry({ ...scss, source: { title: "x" } }).join(), /needs source.title and source.checked/);
  assert.match(validateEntry({ ...eq, reason: "" }).join(), /needs a reason/);
  assert.match(validateEntry({ ...rd, caPoint: false }).join(), /caPoint: true/);
  assert.match(validateEntry({ ...eq, kind: "guess" }).join(), /kind must be one of/);
});

test("bad shapes are reported, not accepted", () => {
  assert.deepEqual(validateEntry(null), ["entry is not an object"]);
  const p = validateEntry({ id: "Bad Id", label: "", value: NaN, unit: "", kind: "default", reason: "r", validFrom: "2027-01-01", validTo: "2026-01-01" }).join("\n");
  for (const m of ["id must be", "label is missing", "not a finite number", "unit is missing", "validFrom is after validTo"]) assert.match(p, new RegExp(m));
  assert.match(validateEntry({ ...eq, validTo: "31/12/2026" }).join(), /validTo must be an ISO date/);
  assert.match(validateEntry({ ...scss, source: { title: "t", checked: "yesterday" } }).join(), /source.checked must be an ISO date/);
  assert.match(validateEntry({ ...scss, source: { title: "" } }).join(), /source needs a title/);
  assert.match(validateEntry({ id: "x", label: "x", unit: "u", kind: "input" }).join(), /value is missing/);
});

test("a registry refuses duplicates and invalid entries", () => {
  assert.throws(() => createRegistry([scss, scss]), /appears twice/);
  assert.throws(() => createRegistry([{ ...eq, reason: undefined }]), /needs a reason/);
  assert.throws(() => createRegistry(/** @type {any} */ ("x")), /must be a list/);
});

test("the context records every entry read, and flags stale ones", () => {
  const reg = createRegistry([eq, scss, rd]);
  const ctx = createContext(reg, { today: "2027-01-05" });
  assert.equal(ctx.value("scss.rate"), 0.082);
  assert.equal(ctx.entry("equity.return").kind, "default");
  ctx.value("scss.rate");
  assert.deepEqual(ctx.uses(), ["equity.return", "scss.rate"]);
  assert.deepEqual(ctx.stale(), ["scss.rate"]);
  assert.deepEqual(createContext(reg, { today: "2026-12-24" }).stale(), []);
  assert.throws(() => ctx.value("nope"), /Unknown assumption: nope/);
  assert.throws(() => createContext(reg, { today: "24 Dec" }), /ISO date/);
});

test("a user override is marked as theirs and keeps what it replaced", () => {
  const reg = createRegistry([eq]);
  const mine = reg.override("equity.return", 0.08).override("equity.return", 0.07);
  assert.equal(mine.get("equity.return").value, 0.07);
  assert.equal(mine.get("equity.return").kind, "input");
  assert.deepEqual(mine.get("equity.return").replaces, { value: 0.101, kind: "default" });
  assert.equal(reg.get("equity.return").value, 0.101, "the original registry is unchanged");
  assert.throws(() => reg.override("equity.return", NaN), /finite/);
  assert.throws(() => reg.override("nope", 1), /Unknown assumption/);
  assert.deepEqual(mine.list().map((e) => e.id), ["equity.return"]);
  assert.ok(mine.has("equity.return") && !mine.has("x"));
  assert.throws(() => reg.get("x"), /Unknown/);
});

test("the shipped registry file is valid", () => {
  const file = JSON.parse(readFileSync(new URL("../../docs/data/assumptions.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(file.entries));
  createRegistry(file.entries);
});
