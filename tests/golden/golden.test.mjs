// Runs every hand-worked case in tests/golden/cases against the engine.
// A case's expected value is changed only in a pull request that says why; CI lists every change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { adapters, plannedIn } from "./adapters.mjs";

const dir = fileURLToPath(new URL("./cases", import.meta.url));
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith(".json") ? [join(d, f)] : []));
export const cases = walk(dir).sort().map((p) => ({ path: relative(dir, p), ...JSON.parse(readFileSync(p, "utf8")) }));

const STATUSES = ["active", "waiting"];
const REQUIRED = ["id", "module", "inputs", "expected", "tolerance", "rounded", "working", "workedBy", "source", "status"];

test("every case file is complete and its id is unique", () => {
  const ids = new Set();
  for (const c of cases) {
    for (const k of REQUIRED) assert.ok(k in c, `${c.path}: ${k} is missing`);
    assert.ok(!ids.has(c.id), `${c.path}: id ${c.id} appears twice`);
    ids.add(c.id);
    assert.equal(c.path.split("/").pop(), `${c.id}.json`, `${c.path}: file name must be the id`);
    assert.ok(STATUSES.includes(c.status), `${c.path}: status must be one of ${STATUSES.join(", ")}`);
    assert.ok(typeof c.tolerance === "number" && c.tolerance >= 0, `${c.path}: tolerance must be a number of 0 or more`);
    assert.equal(typeof c.rounded, "boolean", `${c.path}: rounded must say whether tax rounding to Rs 10 is applied`);
    assert.ok(c.module in plannedIn || c.module in adapters, `${c.path}: module ${c.module} is not planned in any pull request`);
    if (c.status === "active") assert.ok(c.module in adapters, `${c.path}: active, but no engine adapter for ${c.module}`);
    if (c.module in adapters) assert.equal(c.status, "active", `${c.path}: its module is built, so the case must be active`);
  }
  assert.ok(cases.length > 0);
});

/**
 * @param {string} where
 * @param {unknown} got
 * @param {unknown} want
 * @param {number} tol
 */
function check(where, got, want, tol) {
  if (typeof want === "number") {
    assert.equal(typeof got, "number", `${where}: expected a number, got ${got}`);
    assert.ok(Math.abs(/** @type {number} */ (got) - want) <= tol, `${where}: got ${got}, want ${want} (tolerance ${tol})`);
  } else if (want && typeof want === "object" && "min" in want && "max" in want) {
    const w = /** @type {{min:number,max:number}} */ (want);
    assert.ok(typeof got === "number" && got >= w.min && got <= w.max, `${where}: got ${got}, want between ${w.min} and ${w.max}`);
  } else if (Array.isArray(want)) {
    assert.ok(Array.isArray(got) && got.length === want.length, `${where}: expected a list of ${want.length}, got ${JSON.stringify(got)}`);
    want.forEach((w, i) => check(`${where}[${i}]`, /** @type {unknown[]} */ (got)[i], w, tol));
  } else {
    assert.deepEqual(got, want, where);
  }
}

for (const c of cases) {
  if (c.status !== "active") {
    test(`${c.id}`, { todo: `waits for ${c.module}, ${plannedIn[c.module] ?? "not yet planned"}` }, () => {});
    continue;
  }
  test(c.id, () => {
    const got = adapters[c.module](c.inputs);
    for (const [k, v] of Object.entries(c.expected)) check(`${c.id} ${k}`, got[k], v, c.tolerance);
  });
}
