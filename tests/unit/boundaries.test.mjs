// Code-layout rules from the application plan: the engine is pure, and page code reads only the engine's entry point.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const walk = (dir) => (existsSync(dir) ? readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : p.endsWith(".mjs") ? [p] : [];
}) : []);
const code = (p) => readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("engine modules use no page, network or clock", () => {
  const files = walk(join(root, "docs/engine"));
  assert.ok(files.length > 0);
  for (const f of files) {
    const src = code(f);
    for (const [name, re] of [["document", /\bdocument\./], ["window", /\bwindow\./], ["fetch", /\bfetch\s*\(/], ["localStorage", /\blocalStorage\b/],
      ["Date.now", /\bDate\.now\s*\(/], ["new Date()", /new Date\(\s*\)/], ["Math.random", /\bMath\.random\b/]]) {
      assert.ok(!re.test(src), `${relative(root, f)} uses ${name}`);
    }
    for (const m of src.matchAll(/\bfrom\s+["']([^"']+)["']/g)) {
      const target = relative(root, join(f, "..", m[1]));
      assert.ok(m[1].startsWith(".") && target.startsWith("docs/engine/"), `${relative(root, f)} imports ${m[1]}; the engine imports only its own files`);
    }
  }
});

test("page modules import only the engine's entry point and their own helpers", () => {
  for (const f of walk(join(root, "docs/family"))) {
    for (const m of code(f).matchAll(/\bfrom\s+["']([^"']+)["']/g)) {
      const target = relative(root, join(f, "..", m[1]));
      const ok = target === "docs/engine/index.mjs" || target.startsWith("docs/family/") || target === "docs/highs.mjs";
      assert.ok(ok, `${relative(root, f)} imports ${m[1]}`);
    }
  }
});
