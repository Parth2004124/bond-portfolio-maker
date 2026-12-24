// @ts-check
// The family planner page, first part: start, the family, the goal, protect first and whose name. Drawing
// and input only: every figure comes from screens.mjs and the engine. The case is kept in this browser
// (localStorage) and can be saved to a file; nothing is sent anywhere.
import { createRegistry, tax } from "../engine/index.mjs";
import { defaultCase, problems, parseCase, caseText, touch, STORE_KEY } from "./case.mjs";
import { personFacts, protect, whoseName } from "./screens.mjs";
import { rs, pct, esc, day } from "./format.mjs";

const app = /** @type {HTMLElement} */ (document.getElementById("app"));
const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

const [entries, rulesFile] = await Promise.all(["../data/assumptions.json", "../data/tax/2026-27.json"].map((u) => fetch(u).then((r) => r.json())));
const rules = tax.validateRules(rulesFile);
const registry = createRegistry([...entries.entries, ...tax.rulesToEntries(rules)]);
const reinvest = /** @type {number} */ (registry.get("plan.reinvest-rate").value);

/** @type {import("./case.mjs").Case} */
let c = load();

function load() {
  try {
    const saved = localStorage.getItem(STORE_KEY);
    const r = saved ? parseCase(saved) : null;
    if (r && r.ok) return r.case;
  } catch { /* storage off: start fresh */ }
  return defaultCase(today);
}
function save() {
  try { localStorage.setItem(STORE_KEY, caseText(c)); } catch { /* storage off: the file export still works */ }
}

/** Read and write a case field by its path, such as "goal.monthly" or "people.0.dob". */
const get = (/** @type {string} */ path) => path.split(".").reduce((o, k) => (o == null ? o : o[k]), /** @type {any} */ (c));
function set(/** @type {string} */ path, /** @type {unknown} */ v) {
  const keys = path.split("."), last = /** @type {string} */ (keys.pop());
  /** @type {any} */ let o = c;
  for (const k of keys) o = o[k] ??= {};
  if (v === undefined) delete o[last]; else o[last] = v;
}

/** @param {string} path @param {string} label @param {{ type?: string, pct?: boolean, hint?: string, step?: string }} [o] */
function field(path, label, o = {}) {
  const v = get(path), type = o.type ?? "number";
  const shown = o.pct ? +(100 * (v ?? 0)).toFixed(4) : v ?? "";
  const err = problems(c).find((p) => p.field === path);
  const dflt = c.defaults.includes(path) ? ` ${mark("default")}` : "";
  return `<div><label class="f" for="f-${path}">${esc(label)}${dflt}${o.hint ? ` <span class="hint">${esc(o.hint)}</span>` : ""}</label>
    <input id="f-${path}" data-k="${path}" type="${type}" ${o.pct ? "data-pct" : ""} ${type === "number" ? `min="0" step="${o.step ?? "any"}" inputmode="decimal"` : ""} value="${esc(shown)}">
    ${err ? `<div class="problem">${esc(err.message)}</div>` : ""}</div>`;
}
/** @param {string} path @param {Array<[string, string]>} options */
const seg = (path, options) => `${c.defaults.includes(path) ? `<div class="hint">${mark("default")}</div>` : ""}<div class="seg">${options.map(([v, l]) => `<label><input type="radio" name="${path}" data-k="${path}" value="${v}" ${String(get(path)) === v ? "checked" : ""}>${esc(l)}</label>`).join("")}</div>`;
const mark = (/** @type {string} */ kind) => `<span class="mark ${kind === "reading" ? "reading" : kind === "default" ? "default" : "source"}">${{ reading: "Reading, CA to confirm", default: "default", source: "source", input: "your figure" }[kind] ?? kind}</span>`;

/** The line under a result that names what it was based on. @param {string[]} ids */
function based(ids) {
  const list = [...new Set(ids)].filter((id) => registry.has(id)).map((id) => registry.get(id));
  return `<details class="based"><summary>Based on ${list.length} assumption${list.length === 1 ? "" : "s"}</summary><ul>${list.map((e) =>
    `<li>${esc(e.label)} ${mark(e.kind)}${e.source?.checked ? ` <span class="src">checked ${day(e.source.checked)}</span>` : ""}</li>`).join("")}</ul></details>`;
}

function render() {
  const bad = problems(c), people = c.people, dobOk = people.every((p) => !bad.some((b) => b.field === `${p.id}.dob`));
  const pr = protect(c, { reinvest });
  const who = dobOk ? whoseName(c, rules, { reinvest }) : null;
  app.innerHTML = `
  <section class="step panel" id="s-start"><h2>1. Start</h2>
    <p class="lead">Which way round?</p>
    ${seg("direction", [["need", "We need an income: how much money does it take?"], ["have", "We have money: how much can it pay each month?"]])}
    <p class="hint">The planner places no orders, signs in nowhere, and is not tax or legal advice.</p></section>

  <section class="step panel" id="s-family"><h2>2. The family</h2>
    <p class="lead">One row for each person. Other yearly income is income outside this plan. Each person's regime is whichever costs less.</p>
    ${people.map((p, i) => `<fieldset class="person"><legend>${esc(p.label)}</legend><div class="fields">
      ${field(`people.${i}.dob`, "Date of birth", { type: "date" })}
      ${field(`people.${i}.otherIncome.salaryOrPension`, "Salary or pension a year (₹)", { step: "1000" })}
      ${field(`people.${i}.otherIncome.slabOther`, "Other interest a year (₹)", { step: "1000" })}
      ${field(`people.${i}.otherIncome.rent`, "Rent received a year (₹)", { step: "1000", hint: "after municipal taxes; 30% is deducted" })}
      ${field(`people.${i}.oldRegimeDeductions`, "Old-regime deductions (₹)", { step: "1000", hint: "if any" })}</div>
      ${dobOk || !bad.some((b) => b.field === `${p.id}.dob`) ? factsLine(p) : ""}</fieldset>`).join("")}
    <fieldset class="person"><legend>An HUF, later</legend>
      <label class="check"><input type="checkbox" data-k="self.married" ${c.self.married ? "checked" : ""}> Parth is married</label>
      ${c.self.married ? `<div class="fields">${field("self.hufFormedOn", "Date the HUF was formed", { type: "date", hint: "leave empty until it is" })}</div>` : ""}
      <p class="facts">${esc(who ? (who.columns[2].why ?? "") : "Parth can form his own HUF after marriage, once more dependants join.")}</p></fieldset></section>

  <section class="step panel" id="s-goal"><h2>3. The goal</h2><div class="fields">
    ${c.direction === "need" ? field("goal.monthly", "Income wanted each month, after tax (₹)", { step: "1000" }) : field("goal.capital", "Capital held (₹)", { step: "10000" })}
    ${field("start", "Start date", { type: "date", hint: "next month" })}
    ${field("goal.years", "For how many years", { step: "1" })}
    ${field("goal.growth", "Rise each year (%)", { pct: true, step: "0.5", hint: "4%, Parth's choice of 23 Dec" })}</div>
    <label class="f">At the end</label>${seg("goal.keep", [["true", "Capital still intact"], ["false", "Capital used up"]])}
    <label class="f">Paid</label>${seg("goal.frequency", [["monthly", "Every month"], ["quarterly", "Every quarter"]])}</section>

  <section class="step panel" id="s-protect"><h2>4. Protect first</h2>
    <p class="lead">Set aside before anything is invested.</p><div class="fields">
    ${field("protect.months", "Emergency fund, months of expenses", { step: "1" })}
    ${field("protect.monthlyExpenses", "Household expenses a month (₹)", { step: "1000" })}</div>
    <p><b>Emergency fund: ${rs(pr.emergencyFund.amount)}</b>${pr.emergencyFund.left !== undefined && pr.emergencyFund.ok ? `, leaving ${rs(pr.emergencyFund.left)} to invest` : ""}.${fromDefaults(pr.defaultsIn.emergencyFund)}</p>
    ${pr.stop ? `<div class="stop">${esc(pr.emergencyFund.reason)}. The plan stops here until the capital is larger or the fund smaller.</div>` : ""}
    <h3>Term cover on Parth's life</h3><div class="fields">
    ${field("protect.yearlySupport", "Support the family needs a year (₹)", { step: "10000" })}
    ${field("protect.supportYears", "For how many years", { step: "1" })}
    ${field("protect.loans", "Loans to clear (₹)", { step: "10000" })}
    ${field("protect.setAside", "Money already set aside for them (₹)", { step: "10000" })}
    ${field("protect.existingCover", "Cover already held (₹)", { step: "100000" })}
    ${field("protect.shareToOthers", "Share of salary that goes to the family (%)", { pct: true, step: "5" })}
    ${field("protect.yearsToRetirement", "Years to retirement", { step: "1" })}</div>
    <p>By the family's needs: <b>${rs(pr.cover.needs)}</b>.${fromDefaults(pr.defaultsIn.needs)} ${pr.cover.income !== null ? `By income: <b>${rs(pr.cover.income)}</b>.${fromDefaults(pr.defaultsIn.income)}` : "By income: enter Parth's salary in step 2."}
      Both are today's value at ${pct(reinvest)} a year ${mark("default")}. No premiums are quoted.</p>
    <h3>Health cover for the parents</h3><div class="fields">
    ${field("protect.healthPremium", "Yearly premium (₹)", { step: "1000", hint: "0 if not entered yet" })}
    ${field("protect.healthRenewal", "Next renewal", { type: "date" })}</div>
    <p class="hint">${pr.health.length ? `The plan pays it as a yearly cost, rising ${pct(c.goal.growth)} a year: ${pr.health.slice(0, 3).map((h) => `${rs(h.amount)} on ${day(h.date)}`).join(", ")}…` : "A reminder: the parents need health cover. Enter the premium and the plan pays it as a yearly cost."}</p>
    ${based(pr.uses)}</section>

  <section class="step panel" id="s-whose"><h2>5. Whose name</h2>
    ${who ? whoseTable(who) : `<p class="empty"><b>Dates of birth first</b>Enter each person's date of birth in step 2 to compare.</p>`}</section>`;
}

/** A note that a result is built from figures still at the planner's default. @param {string[]} paths */
function fromDefaults(paths) {
  if (!paths.length) return "";
  const names = { "protect.months": "months", "protect.monthlyExpenses": "expenses", "protect.yearlySupport": "support a year", "protect.supportYears": "years of support",
    "goal.growth": "yearly rise", "protect.loans": "loans", "protect.setAside": "money set aside", "protect.existingCover": "cover held",
    "protect.shareToOthers": "share of salary", "protect.yearsToRetirement": "years to retirement", "goal.monthly": "income wanted" };
  return ` <span class="hint">Built from default figures (${paths.map((p) => /** @type {Record<string, string>} */ (names)[p] ?? p).join(", ")}): enter the family's own.</span>`;
}

/** @param {import("./case.mjs").Person} p */
function factsLine(p) {
  try { const f = personFacts(p, c.start); return `<p class="facts">${esc(`${f.band} in ${tax.taxYearOf(c.start)}; ${f.scss}${f.superSenior ? `; ${f.superSenior}` : ""}`)}</p>`; }
  catch { return ""; }
}

/** @param {ReturnType<typeof whoseName>} w */
function whoseTable(w) {
  const cols = w.columns;
  return `<p class="lead">The same ${rs(w.yearly)} a year held three ways, with the tax it adds in ${w.taxYear} under each holder's cheaper regime.
    It is taken as wholly taxable interest, the most it can be; the plan in the next part splits it by holding and year.${fromDefaults(w.defaultsIn)}</p>
    <div class="scroll"><table class="t"><thead><tr><th>Held by</th><th class="r">Tax a year</th><th>How</th></tr></thead><tbody>
    ${cols.map((col) => `<tr><td><b>${esc(col.label)}</b></td><td class="r num">${col.open && col.tax !== null ? rs(/** @type {number} */ (col.tax)) : "not open yet"}</td><td>${
      col.id === "huf" ? `${esc(col.why ?? "")} ${(col.readings ?? []).length ? mark("reading") : ""}${col.note ? `<div class="hint">${esc(col.note)}</div>` : ""}`
      : (col.holders ?? []).map((h) => `${esc(h.label)}: ${rs(h.income)} a year, ${rs(h.tax)} tax (${h.regime} regime)${h.readings.length ? ` ${mark("reading")}` : ""}${
        h.reasons.length ? `<ul class="reasons">${h.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}`).join("<br>")}</td></tr>`).join("")}
    </tbody></table></div>
    <p class="hint">Over the plan: shown with the plan, year by year, in the next part. Give each parent their share directly, with a gift deed and a bank transfer ${mark("reading")}.</p>
    ${based(w.uses)}`;
}

app.addEventListener("change", (e) => {
  const t = /** @type {HTMLInputElement} */ (e.target), path = t.dataset.k;
  if (!path) return;
  if (t.type === "checkbox") set(path, t.checked);
  else if (t.type === "radio") set(path, t.value === "true" ? true : t.value === "false" ? false : t.value);
  else if (t.type === "number") set(path, t.value === "" ? (path.includes("otherIncome") || path.endsWith("Deductions") ? undefined : 0) : Number(t.value) / ("pct" in t.dataset ? 100 : 1));
  else set(path, t.value || (path === "self.hufFormedOn" ? undefined : ""));
  if (path === "self.married" && !t.checked) delete c.self.hufFormedOn;
  touch(c, path);
  save();
  const keep = t.id;
  render();
  document.getElementById(keep)?.focus();
});

document.getElementById("exportCase")?.addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([caseText(c)], { type: "application/json" }));
  a.download = `family-plan-${today}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});
document.getElementById("importCase")?.addEventListener("change", async (e) => {
  const f = /** @type {HTMLInputElement} */ (e.target).files?.[0];
  if (!f) return;
  const r = parseCase(await f.text());
  if (!r.ok) { alertLine(r.reason); return; }
  c = r.case; save(); render();
});
document.getElementById("clearCase")?.addEventListener("click", () => {
  try { localStorage.removeItem(STORE_KEY); } catch { /* nothing kept */ }
  c = defaultCase(today); render();
});
/** @param {string} text */
function alertLine(text) { app.insertAdjacentHTML("afterbegin", `<div class="stop" role="alert">${esc(text)}</div>`); }

render();
