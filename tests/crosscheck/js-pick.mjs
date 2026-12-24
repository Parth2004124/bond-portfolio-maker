// Runs the JavaScript picker on one cross-check case and prints its result as JSON, for
// tests/test_picker_crosscheck.py to compare with the Python cross-check (bondmaker/picker_check.py).
import { readFileSync } from "node:fs";
import loadHighs from "../../docs/highs.mjs";
import { picker } from "../../docs/engine/index.mjs";

const x = JSON.parse(readFileSync(process.argv[2], "utf8"));
const highs = await loadHighs({ locateFile: (/** @type {string} */ f) => new URL(`../../docs/${f}`, import.meta.url).pathname });
const r = picker.pickBonds(x, highs);
const { cols } = picker.columns(x);
console.log(JSON.stringify({ value: r.value, spent: r.spent, proven: r.proven, holdings: r.holdings,
  lotValues: Object.fromEntries(cols.map((c) => [`${c.o.id}|${c.h.id}`, c.value])) }));
