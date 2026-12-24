import { test } from "node:test";
import assert from "node:assert/strict";
import { tax } from "../../../docs/engine/index.mjs";

test("age bands follow the day-before-birthday rule", () => {
  assert.equal(tax.reachesAge("1967-04-01", 60), "2027-03-31");
  assert.equal(tax.ageBand("1967-04-01", "2026-27").ageBand, "60to79");
  assert.equal(tax.ageBand("1967-04-02", "2026-27").ageBand, "below60");
  assert.equal(tax.ageBand("1967-04-02", "2027-28").ageBand, "60to79");
  assert.equal(tax.ageBand("1947-03-01", "2026-27").ageBand, "80plus");
  assert.equal(tax.ageBand("1947-04-02", "2026-27").ageBand, "60to79");
  assert.deepEqual(tax.ageBand("1990-01-01", "2026-27").uses, ["tax.2026-27.age.day-before-birthday"]);
});

test("a 57-year-old moves into the senior band in the year they reach 60", () => {
  // born 10 Jun 1969: reaches 60 on 9 Jun 2029, in tax year 2029-30
  const bands = ["2026-27", "2027-28", "2028-29", "2029-30"].map((y) => tax.ageBand("1969-06-10", y).ageBand);
  assert.deepEqual(bands, ["below60", "below60", "below60", "60to79"]);
});

test("SCSS eligibility starts on the 60th birthday, and dates are checked", () => {
  assert.equal(tax.scssEligibleFrom("1967-02-15"), "2027-02-15");
  assert.equal(tax.scssEligibleFrom("1964-02-29"), "2024-02-29");
  assert.equal(tax.reachesAge("1964-02-29", 61), "2025-02-28");
  assert.throws(() => tax.ageBand("1963-02-29", "2026-27"), /not a real date/);
  assert.throws(() => tax.scssEligibleFrom("15/02/1967"), /ISO date/);
  assert.throws(() => tax.reachesAge("1967", 60), /ISO date/);
});
