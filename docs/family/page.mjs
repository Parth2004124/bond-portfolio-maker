// @ts-check
// The family planner page, first part: start, the family, the goal, protect first and whose name. Drawing
// and input only: every figure comes from screens.mjs and the engine. The case is kept in this browser
// (localStorage) and can be saved to a file; nothing is sent anywhere.
import { createRegistry, tax } from "../engine/index.mjs";
import loadHighs from "../highs.mjs";
import { defaultCase, problems, parseCase, caseText, touch, STORE_KEY } from "./case.mjs";
import { personFacts, protect, whoseName } from "./screens.mjs";
import { rs, pct, esc, day } from "./format.mjs";
import { readOffers, familySpec, capitalNeeded, incomePossible, stressRows } from "./plan.mjs";
import { assumptionRows, withOverrides } from "./assumptions.mjs";
import { nextSteps, mainRisks, staleFigures } from "./report.mjs";

const app = /** @type {HTMLElement} */ (document.getElementById("app"));
const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

const [entries, rulesFile] = await Promise.all(["../data/assumptions.json", "../data/tax/2026-27.json"].map((u) => fetch(u).then((r) => r.json())));
const rules = tax.validateRules(rulesFile);
const registry = createRegistry([...entries.entries, ...tax.rulesToEntries(rules)]);
/** The registry with the family's own figures from step 8 in place of the defaults they changed. */
const reg = () => withOverrides(registry, c.overrides);
const highs = await loadHighs({ locateFile: (/** @type {string} */ f) => new URL(`../${f}`, import.meta.url).href });

/** The family's own offer list, read from their file and kept only while the page is open. */
let offers = { list: /** @type {any[]} */ ([]), name: "", refused: /** @type {Array<{ id: string, reason: string }>} */ ([]), error: "" };
/** The last plan worked out, and the case it was worked out for. */
let last = /** @type {null | { forCase: string, result: any, stress: any, direction: string, error?: string }} */ (null);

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
  const list = [...new Set(ids)].filter((id) => reg().has(id)).map((id) => reg().get(id));
  return `<details class="based"><summary>Based on ${list.length} assumption${list.length === 1 ? "" : "s"}</summary><ul>${list.map((e) =>
    `<li>${esc(e.label)} ${mark(e.kind)}${e.source?.checked ? ` <span class="src">checked ${day(e.source.checked)}</span>` : ""}</li>`).join("")}</ul></details>`;
}

function render() {
  const bad = problems(c), people = c.people, dobOk = people.every((p) => !bad.some((b) => b.field === `${p.id}.dob`));
  const reinvest = /** @type {number} */ (reg().get("plan.reinvest-rate").value);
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
      Both are today's value at ${pct(reinvest)} a year ${mark(reg().get("plan.reinvest-rate").kind)}. No premiums are quoted.</p>
    <h3>Health cover for the parents</h3><div class="fields">
    ${field("protect.healthPremium", "Yearly premium (₹)", { step: "1000", hint: "0 if not entered yet" })}
    ${field("protect.healthRenewal", "Next renewal", { type: "date" })}</div>
    <p class="hint">${pr.health.length ? `The plan pays it as a yearly cost, rising ${pct(c.goal.growth)} a year: ${pr.health.slice(0, 3).map((h) => `${rs(h.amount)} on ${day(h.date)}`).join(", ")}…` : "A reminder: the parents need health cover. Enter the premium and the plan pays it as a yearly cost."}</p>
    ${based(pr.uses)}</section>

  <section class="step panel" id="s-whose"><h2>5. Whose name</h2>
    ${who ? whoseTable(who) : `<p class="empty"><b>Dates of birth first</b>Enter each person's date of birth in step 2 to compare.</p>`}</section>

  <section class="step panel" id="s-plan"><h2>6. The plan</h2>
    <label class="f">Whose name the money is held in</label>
    ${seg("plan.route", [["parents", "Each parent, by your gift"], ["self", "Parth"], ["huf", "The HUF"]])}
    ${bad.some((b) => b.field === "plan.route") ? `<div class="problem">${esc(bad.find((b) => b.field === "plan.route")?.message ?? "")}</div>` : ""}
    <label class="check"><input type="checkbox" data-k="plan.useEquity" ${c.plan.useEquity ? "checked" : ""}> Put what is left after ${reg().get("plan.safe-years").value} years of income in a Nifty 50 index fund ${c.defaults.includes("plan.useEquity") ? mark("default") : ""}</label>
    <label class="f" for="offerFile">Your list of offers <span class="hint">bonds, T-bills, G-secs and FDs you can buy; read in this browser only</span></label>
    <input type="file" id="offerFile" accept=".json,application/json">
    <p class="hint">${offers.error ? esc(offers.error) : offers.name ? `${offers.list.length} offers from ${esc(offers.name)}${offers.refused.length ? `; ${offers.refused.length} left out: ${esc(offers.refused.map((r) => `${r.id} (${r.reason})`).join("; "))}` : ""}.` : "No list loaded: the plan can use SCSS, cash and the index fund only."}</p>
    ${c.goal.frequency === "quarterly" ? `<p class="hint">The plan pays the income every month; a quarterly payout gets the same money later, so a plan that works monthly works quarterly too.</p>` : ""}
    <button type="button" class="primary" id="planGo" ${bad.length ? "disabled" : ""}>Work out the plan</button>
    ${bad.length ? `<p class="problem">Fill in the steps above first: ${esc(bad.map((b) => b.message).join("; "))}.</p>` : ""}
    <div id="planOut">${planOut()}</div></section>

  <section class="step panel" id="s-stress"><h2>7. What could go wrong</h2><div id="stressOut">${stressOut()}</div></section>

  <section class="step panel" id="s-assumptions"><h2>8. Assumptions and sources</h2>
    <p class="lead">Every figure the results above used. A default or a sourced figure can be changed here; it is then marked as your figure wherever it is used. Work the plan out again after a change.</p>
    ${assumptionsTable([...pr.uses, ...(who?.uses ?? []), ...(last?.result?.uses ?? []), ...(last?.stress?.uses ?? []), "plan.reinvest-rate", "equity.return", "scss.rate", "credit.recovery", "plan.safe-years"])}</section>

  <section class="step panel report" id="s-report"><h2>9. Report and next steps</h2>${reportOut()}</section>`;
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

/** The plan's results, or a note that the case changed since they were worked out. */
function planOut() {
  if (!last) return "";
  const stale = last.forCase !== caseText(c) ? `<div class="stop">The case has changed since this plan was worked out: work it out again.</div>` : "";
  if (last.error) return stale + `<div class="stop">${esc(last.error)}</div>`;
  const r = last.result;
  const head = last.direction === "need"
    ? `<p class="bigfig">Capital needed: ${rs(r.capital)}</p>${r.settled ? "" : `<p class="hint">The search didn't settle on one figure; its last two were ${r.lastTwo?.map(rs).join(" and ")}, and this is the least that works.</p>`}`
    : `<p class="bigfig">Income it can pay: ${rs(r.monthly)} a month</p>`;
  return `${stale}${head}${r.reserve > 0 ? `<p>Including a cash reserve of ${rs(r.reserve)} for the months before the holdings first pay.</p>` : ""}
    ${r.warnings.map((/** @type {string} */ w) => `<div class="notes"><div class="note">${esc(w)}</div></div>`).join("")}
    <h3>Where the money goes</h3><table class="t"><tbody>${r.lines.map((/** @type {any} */ l) => `<tr><td>${esc(l.label)}</td><td class="r num">${rs(l.amount)}</td></tr>`).join("")}</tbody></table>
    <h3>What to buy now</h3>${r.buy.length ? `<div class="scroll"><table class="t"><thead><tr><th>Held by</th><th>What</th><th class="r">Lots</th><th class="r">Cost</th></tr></thead><tbody>${r.buy.map((/** @type {any} */ b) =>
      `<tr><td>${esc(label(b.holder))}</td><td>${esc(b.kind === "scss" ? "SCSS deposit" : `${b.issuer} (${b.id})`)}${b.note ? `<div class="hint">${esc(b.note)}</div>` : ""}</td><td class="r num">${b.lots}</td><td class="r num">${rs(b.amount)}</td></tr>`).join("")}</tbody></table></div>` : "<p>Nothing to buy: the safe part is held as cash.</p>"}
    <h3>Year by year</h3><div class="scroll"><table class="t"><thead><tr><th>Year</th><th>To</th><th class="r">Income paid</th><th class="r">Tax paid</th><th class="r">Cash at the end</th><th class="r">Index fund at the end</th></tr></thead><tbody>${r.years.map((/** @type {any} */ y) =>
      `<tr><td>${y.year}</td><td>${day(y.to)}</td><td class="r num">${rs(y.income)}</td><td class="r num">${rs(y.tax)}</td><td class="r num">${rs(y.cash)}</td><td class="r num">${rs(y.equity)}</td></tr>`).join("")}</tbody></table></div>
    ${r.excluded.length ? `<details class="based"><summary>${r.excluded.length} offer and holder pairs left out</summary><ul>${r.excluded.map((/** @type {any} */ e) => `<li>${esc(e.id)} for ${esc(label(e.holder))}: ${esc(e.reason)}</li>`).join("")}</ul></details>` : ""}
    ${based(r.uses ?? [])}`;
}
/** The assumptions table, with an input for each figure that can be changed. @param {string[]} ids */
function assumptionsTable(ids) {
  const rows = assumptionRows(reg(), ids, today);
  const asPct = (/** @type {any} */ r) => /a year|share|rate/.test(r.unit) && Math.abs(r.raw) < 1;
  return `<div class="scroll"><table class="t"><thead><tr><th>Figure</th><th>Value</th><th>Kind</th><th>Source</th></tr></thead><tbody>${rows.map((r) => `<tr>
    <td>${esc(r.label)}${r.stale ? ` <span class="mark reading">out of date since ${esc(day(/** @type {string} */ (r.validTo)))}</span>` : ""}</td>
    <td>${r.editable ? `<input type="number" step="any" data-ov="${esc(r.id)}" ${asPct(r) ? "data-pct" : ""} aria-label="${esc(r.label)}" value="${asPct(r) ? +(r.raw * 100).toFixed(4) : r.raw}">${asPct(r) ? " %" : ""}` : esc(r.value)}
      <div class="hint">${esc(r.unit)}${r.replaces ? `; was ${esc(r.replaces)} <button type="button" class="ghost" data-reset="${esc(r.id)}">Use the default</button>` : ""}</div></td>
    <td>${mark(r.kind)}</td>
    <td>${r.source ? (r.url ? `<a href="${esc(r.url)}" rel="noopener">${esc(r.source)}</a>` : esc(r.source)) : esc(r.why ?? "")}${r.checked ? `<div class="src">checked ${esc(day(r.checked))}</div>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
}

/** The report: a summary for the family, for the browser's print to PDF. */
function reportOut() {
  if (!last || last.error || !last.result) return `<p class="hint">Work out the plan first.</p>`;
  const r = last.result, steps = nextSteps(c, r), risks = mainRisks(last.stress);
  const stale = staleFigures(assumptionRows(reg(), [...(r.uses ?? []), ...(last.stress?.uses ?? []), "plan.reinvest-rate", "equity.return", "scss.rate", "credit.recovery", "plan.safe-years"], today));
  const riskLine = (/** @type {any} */ x) => `${esc(x.id === "worst" ? `Worst case, all together (${x.label.replace(/^Worst case: /, "")})` : x.label)}: ${
    x.ok ? `the plan survives, with ${rs(x.margin ?? 0)} to spare` : x.firstShortfall ? `cash runs short from ${esc(day(x.firstShortfall))}` : `ends ${rs(-(x.margin ?? 0))} short of the target`}`;
  const who = { parents: "each parent, by Parth's gift", self: "Parth's own name", huf: "the HUF" }[c.plan.route];
  return `<p><button type="button" class="ghost" id="printReport">Print or save as PDF</button></p>
    <div class="printable">
    <p class="hint">Family Investment Planner, ${esc(day(today))}. Draft, not reviewed: not tax or legal advice.</p>
    <p class="bigfig">${last.direction === "need" ? `Capital needed: ${rs(r.capital)}` : `Income it can pay: ${rs(r.monthly)} a month`}</p>
    <p>${last.direction === "need" ? `For ${rs(c.goal.monthly)} a month after tax` : `From ${rs(c.goal.capital)}`}, for ${c.goal.years} years, ${c.goal.keep ? "keeping the capital" : "using the capital up"}${c.goal.growth > 0 ? `, rising ${pct(c.goal.growth)} a year` : ""}, held in ${esc(who)}.</p>
    ${last.forCase !== caseText(c) ? `<div class="stop">The case has changed since this plan was worked out.</div>` : ""}
    <h3>Where the money goes</h3><table class="t"><tbody>${r.lines.map((/** @type {any} */ l) => `<tr><td>${esc(l.label)}</td><td class="r num">${rs(l.amount)}</td></tr>`).join("")}</tbody></table>
    ${stale.length ? `<div class="stop">Out of date on ${esc(day(today))}: ${stale.map((x) => `${esc(x.label)} (good to ${esc(day(x.validTo))})`).join("; ")}. Enter the current figure in step 8 and work the plan out again.</div>` : ""}
    <h3>Main risks</h3>${risks.length ? `<ul class="reasons">${risks.slice(0, 5).map((x) => `<li>${riskLine(x)}</li>`).join("")}</ul>` : "<p>The plan survives every stress case.</p>"}
    <h3>Next steps</h3><ol class="reasons">${steps.map((x) => `<li>${esc(x.text)}${x.ca ? ` ${mark("reading")}` : ""}</li>`).join("")}</ol>
    </div>`;
}

/** @param {string} id */
const label = (id) => c.people.find((p) => p.id === id)?.label ?? (id === "huf" ? "The HUF" : id);

function stressOut() {
  if (!last || last.error || !last.stress) return `<p class="hint">Work out the plan first.</p>`;
  const s = last.stress;
  return `<p class="lead">Each case is run month by month on the same plan. "Short" means a month whose cash would run out.</p>
    <div class="scroll"><table class="t"><thead><tr><th>Case</th><th>Survives</th><th class="r">Left at the end, against the target</th><th>First month short</th></tr></thead><tbody>${s.rows.map((/** @type {any} */ x) =>
      `<tr><td>${esc(x.label)}</td><td>${x.applies ? (x.ok ? "Yes" : "No") : `does not apply: ${esc(x.why ?? "")}`}</td><td class="r num ${x.applies && x.margin < 0 ? "neg" : ""}">${x.applies ? rs(x.margin) : "-"}</td><td>${x.firstShortfall ? day(x.firstShortfall) : "-"}</td></tr>`).join("")}</tbody></table></div>
    ${based(s.uses)}`;
}

function workOut() {
  const forCase = caseText(c);
  try {
    const spec = familySpec(c, c.plan.route, offers.list, reg(), rules, { useEquity: c.plan.useEquity });
    /** @type {any} */
    const result = c.direction === "need" ? capitalNeeded(spec, highs) : incomePossible(spec, highs, c.goal.capital);
    if (result.ok === false && c.direction === "have") throw new Error(result.reason);
    last = { forCase, result, stress: stressRows(result.plan, reg(), Object.fromEntries(c.people.map((p) => [p.id, p.label]))), direction: c.direction };
  } catch (e) {
    last = { forCase, result: null, stress: null, direction: c.direction,
      error: `No plan works with these options: ${/** @type {Error} */ (e).message}. With only SCSS and cash, the safe part can't pay a rising income until SCSS repays after 5 years; a list with bonds, FDs or T-bills maturing through the first ${reg().get("plan.safe-years").value} years helps.` };
  }
  render();
  document.getElementById("s-plan")?.scrollIntoView();
}

app.addEventListener("click", (e) => {
  const t = /** @type {HTMLElement} */ (e.target);
  if (t.id === "printReport") { window.print(); return; }
  if (t.dataset.reset) { delete c.overrides[t.dataset.reset]; save(); render(); return; }
  if (t.id !== "planGo") return;
  const b = /** @type {HTMLButtonElement} */ (t);
  b.disabled = true;
  b.textContent = "Working it out… this can take half a minute";
  setTimeout(workOut, 30);
});

app.addEventListener("change", async (e) => {
  const t = /** @type {HTMLInputElement} */ (e.target), path = t.dataset.k;
  if (t.dataset.ov) {
    const v = Number(t.value) / ("pct" in t.dataset ? 100 : 1);
    if (t.value !== "" && Number.isFinite(v)) c.overrides[t.dataset.ov] = v; else delete c.overrides[t.dataset.ov];
    save(); render();
    return;
  }
  if (t.id === "offerFile") {
    const f = t.files?.[0];
    if (f) { const r = readOffers(await f.text()); offers = { list: r.offers, name: f.name, refused: r.refused, error: r.error ?? "" }; render(); }
    return;
  }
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
