import { test } from "node:test";
import assert from "node:assert/strict";
import { fc, check } from "../helpers/property.mjs";
import { createRegistry, createContext } from "../../docs/engine/index.mjs";

const entry = fc.record({
  id: fc.stringMatching(/^[a-z0-9]{1,8}(\.[a-z0-9]{1,8}){0,2}$/),
  value: fc.double({ noNaN: true, noDefaultInfinity: true }),
});

test("reading values is recorded once each, in sorted order, whatever the order of reads", () => {
  check(fc.property(fc.uniqueArray(entry, { selector: (e) => e.id, minLength: 1, maxLength: 20 }), fc.array(fc.nat()), (es, picks) => {
    const reg = createRegistry(es.map((e) => ({ ...e, label: e.id, unit: "x", kind: "input" })));
    const ctx = createContext(reg, { today: "2026-12-24" });
    const read = picks.map((i) => es[i % es.length].id);
    for (const id of read) assert.equal(ctx.value(id), es.find((e) => e.id === id)?.value);
    assert.deepEqual(ctx.uses(), [...new Set(read)].sort());
  }));
});
