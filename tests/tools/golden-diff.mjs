// Lists every hand-worked case whose expected value, tolerance or status changed against a base branch,
// so the reviewer sees each change without opening the files. Usage: node tests/tools/golden-diff.mjs [base]
// In GitHub Actions the table is also written to the job summary.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const base = process.argv[2] ?? process.env.GOLDEN_BASE ?? "origin/main";
const git = (...a) => execFileSync("git", a, { encoding: "utf8" });
const changed = git("diff", "--name-status", `${base}...HEAD`, "--", "tests/golden/cases").trim().split("\n").filter(Boolean);
const show = (ref, p) => { try { return JSON.parse(git("show", `${ref}:${p}`)); } catch { return null; } };
const fmt = (v) => (v === undefined || v === null ? "" : "`" + JSON.stringify(v) + "`");

const rows = [];
for (const line of changed) {
  const [st, ...paths] = line.split("\t");
  const p = paths[paths.length - 1];
  const before = st.startsWith("A") ? null : show(base, paths[0]);
  const after = st.startsWith("D") ? null : existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
  const what = !before ? "added" : !after ? "removed" : null;
  if (what) { rows.push([(after ?? before).id, what, fmt(before?.expected), fmt(after?.expected), ""]); continue; }
  const diffs = ["expected", "tolerance", "status", "rounded"].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  if (diffs.length) rows.push([after.id, diffs.join(", ") + " changed", fmt(before.expected), fmt(after.expected), diffs.includes("status") ? `${before.status} to ${after.status}` : ""]);
}
const out = rows.length
  ? ["### Hand-worked cases changed in this pull request", "", "| Case | Change | Expected before | Expected after | Status |", "|---|---|---|---|---|",
     ...rows.map((r) => `| ${r.join(" | ")} |`), ""].join("\n")
  : "### Hand-worked cases\n\nNo expected value, tolerance or status changed.\n";
console.log(out);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + "\n");
