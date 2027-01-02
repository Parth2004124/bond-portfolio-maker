// @ts-check
// The family planner's screens. Every figure comes from the engine (docs/engine) and the plan modules
// (docs/family); every bond, G-sec and T-bill comes from the app's own data feeds (/api/universe). The family
// gives only family facts: dates of birth, income, the goal. The case is kept in this browser and can be
// saved to a file.
import { createRegistry, tax } from "../../docs/engine/index.mjs";
import { defaultCase, problems, parseCase, caseText, touch, STORE_KEY } from "../../docs/family/case.mjs";
import { personFacts, protect, whoseName } from "../../docs/family/screens.mjs";
import { rs, pct, esc, day } from "../../docs/family/format.mjs";
import { assumptionRows, withOverrides } from "../../docs/family/assumptions.mjs";
import { nextSteps, mainRisks, staleFigures } from "../../docs/family/report.mjs";

const KEY = /** @type {HTMLMetaElement} */ (document.querySelector('meta[name="planner-key"]')).content;
const main = /** @type {HTMLElement} */ (document.getElementById("main"));
const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

const [entries, rulesFile] = await Promise.all(["/docs/data/assumptions.json", "/docs/data/tax/2026-27.json"].map((u) => fetch(u).then((r) => r.json())));
const rules = tax.validateRules(rulesFile);
const registry = createRegistry([...entries.entries, ...tax.rulesToEntries(rules)]);
const reg = () => withOverrides(registry, c.overrides);

const VIEWS = [["overview", "Overview"], ["family", "Family"], ["goal", "Goal"], ["protect", "Protect first"], ["whose", "Whose name"],
  ["plan", "Plan"], ["bonds", "Bonds today"], ["stress", "What could go wrong"], ["assumptions", "Assumptions"], ["report", "Report"], ["data", "Data and prices"]];
const KIND = { corporate: "Corporate bond", gsec: "G-sec", sdl: "State loan", tbill: "T-bill", scss: "SCSS", fd: "Bank FD", fund: "Index fund" };
const COLORS = { "Emergency fund": "var(--c7)", SCSS: "var(--c4)", "T-bills": "var(--c6)", "G-secs and state loans": "var(--c2)", "Bank FDs": "var(--c5)",
  "Listed corporate bonds": "var(--c3)", "Cash, held until it is paid out": "#56606E", "Nifty 50 index fund": "var(--c1)" };

/** @type {import("../../docs/family/case.mjs").Case} */
let c = load();
/** @type {any} */ let universe = null;
let universeError = "";
/** @type {null | { forCase: string, result: any, stress: any, pool: any, direction: string, error?: string }} */
let last = loadLast();
let working = "";
/** @type {Record<string, any>} */ let linkState = {};
const bondsView = { kind: "all", status: "buyable", q: "", page: 0 };

function load() {
  try { const r = parseCase(localStorage.getItem(STORE_KEY) ?? ""); if (r.ok) return r.case; } catch { /* storage off */ }
  return defaultCase(today);
}
function loadLast() {
  try { const l = JSON.parse(localStorage.getItem("family-planner-last-v2") ?? "null"); return l && l.result ? l : null; } catch { return null; }
}
function save() {
  try { localStorage.setItem(STORE_KEY, caseText(c)); if (last) localStorage.setItem("family-planner-last-v2", JSON.stringify(last)); } catch { /* storage off */ }
}

const get = (/** @type {string} */ path) => path.split(".").reduce((o, k) => (o == null ? o : o[k]), /** @type {any} */ (c));
function set(/** @type {string} */ path, /** @type {unknown} */ v) {
  const keys = path.split("."), lastKey = /** @type {string} */ (keys.pop());
  /** @type {any} */ let o = c;
  for (const k of keys) o = o[k] ??= {};
  if (v === undefined) delete o[lastKey]; else o[lastKey] = v;
}
const mark = (/** @type {string} */ kind) => `<span class="mark ${kind}">${{ reading: "Reading, CA to confirm", default: "default", source: "source", input: "your figure" }[kind] ?? esc(kind)}</span>`;
/** @param {string} path @param {string} label @param {{ type?: string, pct?: boolean, hint?: string, step?: string }} [o] */
function field(path, label, o = {}) {
  const v = get(path), type = o.type ?? "number";
  const shown = o.pct ? +(100 * (v ?? 0)).toFixed(4) : v ?? "";
  const err = problems(c).find((p) => p.field === path || p.field === path.replace(/^people\.\d+\./, `${c.people[+path.split(".")[1]]?.id}.`));
  return `<div><label class="f" for="f-${path}">${esc(label)} ${c.defaults.includes(path) ? mark("default") : ""}</label>
    <input id="f-${path}" data-k="${path}" type="${type}" ${o.pct ? "data-pct" : ""} ${type === "number" ? `min="0" step="${o.step ?? "any"}" inputmode="decimal"` : ""} value="${esc(shown)}">
    ${o.hint ? `<div class="hint">${esc(o.hint)}</div>` : ""}${err ? `<div class="problem">${esc(err.message)}</div>` : ""}</div>`;
}
/** @param {string} path @param {Array<[string, string]>} options */
const seg = (path, options) => `<div class="seg" role="radiogroup">${options.map(([v, l]) => `<label><input type="radio" name="${path}" data-k="${path}" value="${v}" ${String(get(path)) === v ? "checked" : ""}>${esc(l)}</label>`).join("")}</div>${c.defaults.includes(path) ? ` ${mark("default")}` : ""}`;
const panel = (/** @type {string} */ title, /** @type {string} */ body, /** @type {string} */ sub = "", cls = "") => `<section class="panel ${cls}"><div class="ph"><span>${esc(title)}</span>${sub ? `<span class="sub">${sub}</span>` : ""}</div><div class="pb">${body}</div></section>`;
const label = (/** @type {string} */ id) => c.people.find((p) => p.id === id)?.label ?? (id === "huf" ? "The HUF" : id);
/** The line under the plan's headline figure that says the safety margin is in it. @param {any} r @param {string} direction */
const marginLine = (r, direction) => !(r?.margin > 0) ? "" : direction === "need"
  ? `includes a ${pct(r.margin)} safety margin; ${rs(r.exact)} exactly`
  : `keeps a ${pct(r.margin)} safety margin; ${rs(r.exact)} a month with none`;
const lakh = (/** @type {number} */ n) => (Math.abs(n) >= 1e7 ? `₹${(n / 1e7).toFixed(2)} cr` : `₹${(n / 1e5).toFixed(2)} lakh`);

// ---------- data ----------
async function loadUniverse(refresh = false) {
  try {
    const r = await fetch(`/api/universe${refresh ? "?refresh=1" : ""}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    universe = await r.json();
    universeError = "";
  } catch (e) { universeError = `The data could not be read: ${/** @type {Error} */ (e).message}`; }
  render();
}
const offersById = () => new Map((universe?.offers ?? []).map((/** @type {any} */ o) => [o.id, o]));

// ---------- the plan, in a worker ----------
let worker = /** @type {Worker | null} */ (null);
function workOut() {
  if (!universe) return;
  const forCase = caseText(c);
  worker?.terminate();
  worker = new Worker("/app/ui/worker.mjs", { type: "module" });
  working = "Starting…";
  render();
  worker.onmessage = (ev) => {
    const d = ev.data;
    if (d.progress) { working = d.progress; paintProgress(); return; }
    working = "";
    last = d.error
      ? { forCase, result: null, stress: null, pool: null, direction: c.direction,
        error: `No plan works with today's options: ${d.error}.` }
      : { forCase, result: d.result, stress: d.stress, pool: d.pool, direction: c.direction };
    worker?.terminate(); worker = null;
    save();
    location.hash = "#plan";
    render();
    checkLinks();
  };
  worker.postMessage({ c: JSON.parse(forCase), offers: universe.offers, overrides: c.overrides });
}
function paintProgress() { for (const el of document.querySelectorAll(".progress")) el.textContent = working; }

/** The planned buys, joined to the day's offers for their names, ratings and where to buy them. */
function buys() {
  if (!last?.result) return [];
  const by = offersById();
  return last.result.buy.map((/** @type {any} */ b) => {
    const o = by.get(b.id);
    const scss = b.kind === "scss";
    return { ...b, offer: o, name: scss ? "Senior Citizens Savings Scheme" : o?.name ?? b.id, rating: scss ? "Government scheme" : o?.kind === "corporate" ? o.rating : o ? "Sovereign" : "",
      coupon: scss ? reg().get("scss.rate").value : o?.coupon, maturity: o?.maturity, availableOn: scss ? scssLinks() : o?.availableOn ?? [] };
  });
}
const scssLinks = () => [{ platform: "India Post (SCSS at a post office)", url: "https://www.indiapost.gov.in/", kind: "search", search: "Senior Citizens Savings Scheme" },
  { platform: "A bank that offers SCSS", url: null, kind: "search", search: "Senior Citizens Savings Scheme" }];
const fundLinks = () => [{ platform: "Zerodha Coin", url: "https://coin.zerodha.com/", kind: "search", search: "Nifty 50 index fund direct growth" },
  { platform: "Groww mutual funds", url: "https://groww.in/mutual-funds", kind: "search", search: "Nifty 50 index fund direct growth" }];

async function checkLinks() {
  const urls = [...new Set(buys().flatMap((/** @type {any} */ b) => b.availableOn.filter((/** @type {any} */ l) => l.kind === "direct" && !l.noCheck).map((/** @type {any} */ l) => l.url)))].filter((u) => !(u in linkState));
  if (!urls.length) return;
  try {
    const r = await fetch("/api/links", { method: "POST", headers: { "Content-Type": "application/json", "X-Planner": KEY }, body: JSON.stringify({ urls }) });
    if (r.ok) { Object.assign(linkState, await r.json()); render(); }
  } catch { /* the links stay unchecked */ }
}

/** One "Available on" cell. @param {any[]} links */
function availCell(links) {
  if (!links.length) return `<span class="hint">-</span>`;
  return `<div class="avail">${links.map((l) => {
    const st = l.kind === "direct" ? linkState[l.url] : null;
    if (st && st.kind === "search") return `<a class="search" href="${esc(st.url)}" target="_blank" rel="noopener noreferrer" title="The platform's page for this ISIN didn't open: search there for ${esc(l.url.split("/").filter(Boolean).pop())}">${esc(l.platform)} <i>search on platform</i></a>`;
    if (l.kind === "direct" && l.noCheck) return `<a class="direct" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" title="Built from the issuer's name and the ISIN. The planner doesn't open ${esc(l.platform)}'s pages, so it may not exist if ${esc(l.platform)} doesn't sell this bond">${esc(l.platform)} <i>direct, not checked</i></a>`;
    if (l.kind === "direct") return `<a class="direct" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" title="${st?.checked ? "Opened and checked" : "Not checked yet"}">${esc(l.platform)} <i>${st?.checked ? "✓ direct" : "direct"}</i></a>`;
    return l.url ? `<a class="search" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" title="Search for ${esc(l.search ?? "")}">${esc(l.platform)} <i>search on platform</i></a>`
      : `<span title="Search for ${esc(l.search ?? "")}">${esc(l.platform)}</span>`;
  }).join("")}</div>`;
}

// ---------- header ----------
function header() {
  const r = last?.result, stale = last && last.forCase !== caseText(c);
  const ok = (universe?.sources ?? []).filter((/** @type {any} */ s) => s.ok).length, all = (universe?.sources ?? []).length;
  /** @type {HTMLElement} */ (document.getElementById("kpis")).innerHTML = [
    ["Capital needed", r && last?.direction === "need" ? lakh(r.capital) : "-"],
    ["Income a month", r ? (last?.direction === "need" ? rs(c.goal.monthly) : rs(r.monthly)) : "-"],
    ["Plan", !r ? "not worked out" : stale ? "inputs changed" : "up to date"],
    ["Data", universe ? `${ok} of ${all} live` : "reading…"],
    ["Prices", universe?.upstox?.signedIn ? "Upstox live" : "Upstox off"],
  ].map(([k, v]) => `<div class="kpi"><small>${k}</small><b class="${v === "inputs changed" || v === "Upstox off" ? "amb" : ""}">${esc(v)}</b></div>`).join("");
  const at = location.hash.slice(1) || "overview";
  /** @type {HTMLElement} */ (document.getElementById("tabs")).innerHTML = VIEWS.map(([id, t], i) => `<a href="#${id}" class="${id === at ? "on" : ""}"><span class="n">${String(i).padStart(2, "0")}</span>${esc(t)}</a>`).join("");
  /** @type {HTMLElement} */ (document.getElementById("asof")).textContent = universeError || (universe
    ? `Data read ${universe.builtAt.slice(0, 16).replace("T", " ")} IST · ${universe.offers.length} securities buyable today` : "Reading today's data…");
}

// ---------- screens ----------
function vOverview() {
  const bad = problems(c), r = last?.result;
  const pr = protect(c, { reinvest: /** @type {number} */ (reg().get("plan.reinvest-rate").value) });
  const setup = bad.filter((b) => /dob|start|goal/.test(b.field));
  const plan = r ? `
    <div class="stats">
      <div><small>${last?.direction === "need" ? "Capital needed" : "Income it can pay"}</small><b class="pos">${last?.direction === "need" ? rs(r.capital) : `${rs(r.monthly)} a month`}</b>${marginLine(r, last?.direction ?? "need") ? `<div class="hint">${esc(marginLine(r, last?.direction ?? "need"))}</div>` : ""}</div>
      <div><small>Income</small><b>${rs(last?.direction === "need" ? c.goal.monthly : r.monthly)} a month</b></div>
      <div><small>For</small><b>${c.goal.years} years, +${pct(c.goal.growth)} a year</b></div>
      <div><small>Held by</small><b>${{ parents: "the parents", self: "Parth", huf: "the HUF" }[c.plan.route]}</b></div>
    </div>
    ${allocBar(r.lines)}
    ${last && last.forCase !== caseText(c) ? `<div class="note">The inputs have changed since this plan was worked out.</div>` : ""}` : `<ol class="steps"><li><span><a href="#family">Family</a>: each person's date of birth and income ${setup.some((b) => /dob/.test(b.field)) ? "" : "✓"}</span></li>
      <li><span><a href="#goal">Goal</a>: the income wanted, or the money held (defaults are marked)</span></li>
      <li><span>Work out the plan: it searches today's ${universe ? universe.offers.length : ""} buyable securities</span></li></ol>`;
  const risks = last?.stress ? mainRisks(last.stress).slice(0, 4) : [];
  return `<div class="grid2"><div class="col">
    ${panel("Your plan at a glance", `${plan}
      <div class="toolbar noprint" style="margin-top:12px"><button class="go" data-act="plan" ${bad.length || !universe || working ? "disabled" : ""}>${r ? "Work it out again" : "Work out the plan"}</button>
      ${working ? `<div class="progress">${esc(working)}</div>` : ""}</div>
      ${setup.length ? `<p class="problem">${esc(setup.map((b) => b.message).join("; "))}. <a href="#family">Open Family</a></p>` : ""}`, last?.pool ? `${last.pool.size} securities searched` : "")}
    ${panel("Protect first", `<div class="stats"><div><small>Emergency fund</small><b>${rs(pr.emergencyFund.amount)}</b></div>
      <div><small>Term cover, by needs</small><b>${rs(pr.cover.needs)}</b></div><div><small>Term cover, by income</small><b>${pr.cover.income !== null ? rs(pr.cover.income) : "enter salary"}</b></div>
      <div><small>Parents' health cover</small><b>${c.protect.healthPremium > 0 ? `${rs(c.protect.healthPremium)} a year` : "to arrange"}</b></div></div>`, `<a href="#protect">change</a>`)}
  </div><div class="col">
    ${panel("Data today", sourcesList(true), `<a href="#data">details</a>`)}
    ${r ? panel("Next steps", `<ol class="steps">${nextSteps(c, r).slice(0, 6).map((x) => `<li><span>${esc(x.text)} ${x.ca ? mark("reading") : ""}</span></li>`).join("")}</ol>`, `<a href="#report">full report</a>`) : ""}
    ${risks.length ? panel("Main risks", `<table class="stack"><tbody>${risks.map((x) => `<tr><td data-l="Case">${esc(x.id === "worst" ? "Worst case, all together" : x.label)}</td><td class="n ${x.ok ? "pos" : "neg"}" data-l="Result">${x.ok ? `survives, ${rs(x.margin ?? 0)} spare` : x.firstShortfall ? `short from ${esc(day(x.firstShortfall))}` : `${rs(-(x.margin ?? 0))} short`}</td></tr>`).join("")}</tbody></table>`, `<a href="#stress">all cases</a>`) : ""}
  </div></div>`;
}
/** @param {Array<{ label: string, amount: number }>} lines */
function allocBar(lines) {
  const tot = lines.reduce((s, l) => s + l.amount, 0) || 1;
  return `<div class="alloc" role="img" aria-label="Where the money goes">${lines.map((l) => `<i style="width:${(100 * l.amount / tot).toFixed(2)}%;background:${COLORS[/** @type {keyof typeof COLORS} */ (l.label)] ?? "var(--c7)"}" title="${esc(l.label)}: ${rs(l.amount)}"></i>`).join("")}</div>
    <div class="legend">${lines.map((l) => `<span style="--c:${COLORS[/** @type {keyof typeof COLORS} */ (l.label)] ?? "var(--c7)"}">${esc(l.label)} <b class="num">${lakh(l.amount)}</b> <span class="hint">${(100 * l.amount / tot).toFixed(0)}%</span></span>`).join("")}</div>`;
}
function sourcesList(short = false) {
  if (!universe) return universeError ? `<div class="stop">${esc(universeError)}</div>` : `<p class="progress">Reading NSDL, the exchanges and CCIL…</p>`;
  return `<div class="src">${universe.sources.map((/** @type {any} */ s) => `<span class="dot ${s.ok ? "ok" : /not connected/.test(s.detail) ? "wait" : "bad"}"></span>
    <span>${esc(s.name)}${short ? "" : s.url ? ` <a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" class="hint">source</a>` : ""}<br><span class="hint">${esc(s.detail)}</span></span>
    <span class="hint">${s.asOf ? esc(s.asOf.slice(0, 16).replace("T", " ")) : ""}</span>`).join("")}</div>
    <p class="hint" style="margin-top:8px">${universe.offers.length} securities can be bought today. ${(universe.leftOut["no market price yet: connect Upstox"] ?? 0).toLocaleString("en-IN")} listed corporate bonds wait for a market price.
    Bank FDs aren't in the buy list until an automatic source for FD rates exists.</p>`;
}

function vFamily() {
  const bad = problems(c), who = c.people.every((p) => !bad.some((b) => b.field === `${p.id}.dob`)) ? whoseName(c, rules, { reinvest: /** @type {number} */ (reg().get("plan.reinvest-rate").value) }) : null;
  return `<div class="grid3">${c.people.map((p, i) => panel(p.label, `<div class="fields" style="grid-template-columns:1fr">
      ${field(`people.${i}.dob`, "Date of birth", { type: "date" })}
      ${field(`people.${i}.otherIncome.salaryOrPension`, "Salary or pension a year (₹)", { step: "1000" })}
      ${field(`people.${i}.otherIncome.slabOther`, "Other interest a year (₹)", { step: "1000" })}
      ${field(`people.${i}.otherIncome.rent`, "Rent received a year (₹)", { step: "1000", hint: "after municipal taxes; 30% is deducted" })}
      ${field(`people.${i}.oldRegimeDeductions`, "Old-regime deductions (₹)", { step: "1000", hint: "if any" })}</div>${factsLine(p)}`, "", "person")).join("")}</div>
    ${panel("An HUF, later", `<label class="check"><input type="checkbox" data-k="self.married" ${c.self.married ? "checked" : ""}> Parth is married</label>
      ${c.self.married ? `<div class="fields" style="margin-top:8px">${field("self.hufFormedOn", "Date the HUF was formed", { type: "date", hint: "leave empty until it is" })}</div>` : ""}
      <p class="facts">${esc(who ? (who.columns[2].why ?? "") : "Parth can form his own HUF after marriage, once more dependants join.")}</p>`)}
    <p class="hint">Only family facts are asked for. Every bond, G-sec and T-bill comes from the day's data feeds.</p>`;
}
/** @param {import("../../docs/family/case.mjs").Person} p */
function factsLine(p) {
  try { const f = personFacts(p, c.start); return `<p class="facts">${esc(`${f.band} in ${tax.taxYearOf(c.start)}; ${f.scss}${f.superSenior ? `; ${f.superSenior}` : ""}`)}</p>`; }
  catch { return ""; }
}

function vGoal() {
  return `<div class="grid2"><div class="col">${panel("What the money should do", `
    <label class="f">Which way round?</label>${seg("direction", [["need", "We need an income: how much money?"], ["have", "We have money: how much income?"]])}
    <div class="fields" style="margin-top:12px">
    ${c.direction === "need" ? field("goal.monthly", "Income wanted each month, after tax (₹)", { step: "1000" }) : field("goal.capital", "Capital held (₹)", { step: "10000" })}
    ${field("start", "Start date", { type: "date", hint: "next month by default" })}
    ${field("goal.years", "For how many years", { step: "1" })}
    ${field("goal.growth", "Rise each year (%)", { pct: true, step: "0.5", hint: "4%, Parth's choice of 23 Dec" })}
    ${field("goal.margin", "Safety margin (%)", { pct: true, step: "5", hint: c.direction === "need" ? "this much more money than the plan needs exactly; 30%, Parth's choice of 25 Dec" : "the income is what the money less this share pays; 30%, Parth's choice of 25 Dec" })}</div>
    <div class="fields" style="margin-top:12px"><div><label class="f">At the end</label>${seg("goal.keep", [["true", "Capital still intact"], ["false", "Capital used up"]])}</div>
    <div><label class="f">Paid</label>${seg("goal.frequency", [["monthly", "Every month"], ["quarterly", "Every quarter"]])}</div></div>`)}</div>
    <div class="col">${panel("In words", `<p>${c.direction === "need" ? `${rs(c.goal.monthly)} a month after tax` : `Whatever ${rs(c.goal.capital)} can pay`}, from ${esc(day(c.start))}, for ${c.goal.years} years,
      rising ${pct(c.goal.growth)} a year, ${c.goal.keep ? "keeping the capital intact" : "using the capital up by the end"}.</p>
      ${c.goal.frequency === "quarterly" ? `<p class="hint" style="margin-top:8px">The plan pays monthly; a quarterly payout gets the same money later, so a plan that works monthly works quarterly too.</p>` : ""}`)}</div></div>`;
}

function vProtect() {
  const reinvest = /** @type {number} */ (reg().get("plan.reinvest-rate").value), pr = protect(c, { reinvest });
  return `<div class="grid3">
    ${panel("Emergency fund", `<div class="fields" style="grid-template-columns:1fr">${field("protect.months", "Months of expenses", { step: "1" })}${field("protect.monthlyExpenses", "Household expenses a month (₹)", { step: "1000" })}</div>
      <p class="big" style="margin-top:10px">${rs(pr.emergencyFund.amount)}</p><p class="hint">Set aside before anything is invested.</p>
      ${pr.stop ? `<div class="stop">${esc(pr.emergencyFund.reason)}</div>` : ""}`)}
    ${panel("Term cover on Parth's life", `<div class="fields" style="grid-template-columns:1fr 1fr">
      ${field("protect.yearlySupport", "Support a year (₹)", { step: "10000" })}${field("protect.supportYears", "For how many years", { step: "1" })}
      ${field("protect.loans", "Loans to clear (₹)", { step: "10000" })}${field("protect.setAside", "Money set aside (₹)", { step: "10000" })}
      ${field("protect.existingCover", "Cover already held (₹)", { step: "100000" })}${field("protect.shareToOthers", "Share of salary to family (%)", { pct: true, step: "5" })}
      ${field("protect.yearsToRetirement", "Years to retirement", { step: "1" })}</div>
      <div class="stats" style="margin-top:10px"><div><small>By needs</small><b>${rs(pr.cover.needs)}</b></div><div><small>By income</small><b>${pr.cover.income !== null ? rs(pr.cover.income) : "enter salary"}</b></div></div>
      <p class="hint" style="margin-top:6px">Today's value at ${pct(reinvest)} a year. No premiums are quoted.</p>`)}
    ${panel("Health cover for the parents", `<div class="fields" style="grid-template-columns:1fr">${field("protect.healthPremium", "Yearly premium (₹)", { step: "1000", hint: "0 if not arranged yet" })}${field("protect.healthRenewal", "Next renewal", { type: "date" })}</div>
      <p class="hint" style="margin-top:8px">${pr.health.length ? `The plan pays it each year, rising ${pct(c.goal.growth)}: ${pr.health.slice(0, 3).map((h) => `${rs(h.amount)} on ${day(h.date)}`).join(", ")}…` : "The parents need health cover; enter the premium and the plan pays it as a yearly cost."}</p>`)}</div>`;
}

function vWhose() {
  const bad = problems(c), dobOk = c.people.every((p) => !bad.some((b) => b.field === `${p.id}.dob`));
  const w = dobOk ? whoseName(c, rules, { reinvest: /** @type {number} */ (reg().get("plan.reinvest-rate").value) }) : null;
  const table = w ? `<p class="lead">The same ${rs(w.yearly)} a year held three ways, with the tax it adds in ${esc(w.taxYear)}, each holder on their cheaper regime. Taken as wholly taxable interest, the most it can be.</p>
    <table class="stack"><thead><tr><th>Held by</th><th class="n">Tax a year</th><th>How</th></tr></thead><tbody>${w.columns.map((col) => `<tr><td data-l="Held by"><b>${esc(col.label)}</b></td>
      <td class="n" data-l="Tax a year">${col.open && col.tax !== null ? rs(/** @type {number} */ (col.tax)) : "not open yet"}</td><td data-l="How">${col.id === "huf" ? esc(col.why ?? "")
      : (col.holders ?? []).map((h) => `${esc(h.label)}: ${rs(h.income)}, ${rs(h.tax)} tax (${h.regime})`).join("<br>")}</td></tr>`).join("")}</tbody></table>`
    : `<div class="empty"><b>Dates of birth first</b><a href="#family">Enter them in Family</a> to compare.</div>`;
  return `<div class="grid2"><div class="col">${panel("Whose name the money is held in", table)}</div><div class="col">${panel("Choose", `
    ${seg("plan.route", [["parents", "Each parent, by gift"], ["self", "Parth"], ["huf", "The HUF"]])}
    ${bad.some((b) => b.field === "plan.route") ? `<div class="problem">${esc(bad.find((b) => b.field === "plan.route")?.message ?? "")}</div>` : ""}
    <label class="check" style="margin-top:12px"><input type="checkbox" data-k="plan.useEquity" ${c.plan.useEquity ? "checked" : ""}> Put what is left after ${reg().get("plan.safe-years").value} years of income in a Nifty 50 index fund ${c.defaults.includes("plan.useEquity") ? mark("default") : ""}</label>
    <p class="hint" style="margin-top:8px">Giving each parent their share directly, with a gift deed and a bank transfer, keeps its income theirs ${mark("reading")}</p>`)}</div></div>`;
}

function vPlan() {
  if (working) return panel("Working out the plan", `<p class="progress">${esc(working)}</p><p class="hint" style="margin-top:6px">This searches every whole-lot mix of today's securities; it can take a minute or two.</p>`);
  if (!last) return panel("The plan", `<div class="empty"><b>Not worked out yet</b>Fill in Family and Goal, then press Work out the plan.</div><div class="toolbar" style="margin-top:10px"><button class="go" data-act="plan" ${problems(c).length || !universe ? "disabled" : ""}>Work out the plan</button></div>`);
  if (last.error) return panel("The plan", `<div class="stop">${esc(last.error)}</div><button class="go" data-act="plan">Try again</button>`);
  const r = last.result, list = buys();
  const eq = r.lines.find((/** @type {any} */ l) => l.label === "Nifty 50 index fund");
  const rows = [...list.map((/** @type {any} */ b) => `<tr><td data-l="What"><b>${esc(b.name)}</b><div class="hint">${esc(KIND[/** @type {keyof typeof KIND} */ (b.kind)] ?? b.kind)}${b.offer?.isin ? ` · ${esc(b.offer.isin)}` : ""}${b.offer?.priceKind ? ` · price: ${esc(b.offer.priceKind)}, ${esc(b.offer.source.split(";").pop()?.trim() ?? "")}` : ""}</div>${b.note ? `<div class="hint amb">${esc(b.note)}</div>` : ""}</td>
      <td data-l="Rating">${esc(b.rating ?? "")}</td><td class="n" data-l="Coupon">${b.coupon ? pct(b.coupon) : b.kind === "tbill" ? "discount" : "-"}</td>
      <td data-l="Matures">${b.maturity ? esc(day(b.maturity)) : b.kind === "scss" ? "5 years" : "-"}</td><td data-l="Held by">${esc(label(b.holder))}</td>
      <td class="n" data-l="Lots">${b.lots}</td><td class="n" data-l="Cost">${rs(b.amount)}</td><td data-l="Available on">${availCell(b.availableOn)}</td></tr>`),
    ...(eq ? [`<tr><td data-l="What"><b>Nifty 50 index fund, direct plan, growth</b><div class="hint">Index fund · any fund house's; the plan assumes ${pct(/** @type {number} */ (reg().get("equity.return").value))} a year</div></td><td data-l="Rating">-</td><td class="n" data-l="Coupon">-</td><td data-l="Matures">-</td>
      <td data-l="Held by">${esc({ parents: "the parents", self: "Parth", huf: "the HUF" }[c.plan.route])}</td><td class="n" data-l="Lots">-</td><td class="n" data-l="Cost">${rs(eq.amount)}</td><td data-l="Available on">${availCell(fundLinks())}</td></tr>`] : [])];
  return `${last.forCase !== caseText(c) ? `<div class="note">The inputs have changed since this plan was worked out. <button class="ghost" data-act="plan">Work it out again</button></div>` : ""}
    <div class="stats"><div><small>${last.direction === "need" ? "Capital needed" : "Income it can pay"}</small><b class="pos">${last.direction === "need" ? rs(r.capital) : `${rs(r.monthly)} a month`}</b>${marginLine(r, last.direction) ? `<div class="hint">${esc(marginLine(r, last.direction))}</div>` : ""}</div>
      ${r.reserve > 0 ? `<div><small>Cash reserve, first months</small><b>${rs(r.reserve)}</b></div>` : ""}
      <div><small>Securities searched</small><b>${last.pool?.size ?? "-"}</b></div><div><small>Corporate bonds in the search</small><b>${!last.pool ? "-" : last.pool.corporateAvailable ? `${last.pool.corporate} of ${last.pool.corporateAvailable}` : "none priced yet"}</b></div>
      <div><small>Left as cash by the limits</small><b>${rs(r.leftover ?? 0)}</b></div></div>
    ${r.warnings.map((/** @type {string} */ w) => `<div class="note">${esc(w)}</div>`).join("")}
    ${!universe?.upstox?.signedIn ? `<div class="note">Corporate bonds aren't in this plan: they need today's market price, which comes from Upstox. <a href="#data">Connect Upstox</a> and the next plan searches them too.</div>` : ""}
    ${panel("Recommendations", `<table class="stack"><thead><tr><th>What</th><th>Rating</th><th class="n">Coupon</th><th>Matures</th><th>Held by</th><th class="n">Lots</th><th class="n">Cost</th><th>Available on</th></tr></thead><tbody>${rows.join("")}</tbody></table>
      <p class="hint" style="margin-top:8px">A direct link opens the platform's page for that ISIN; ✓ means the app opened it and found the bond. "Not checked" marks Wint and Grip links, built from the issuer's name and the ISIN: the app doesn't open those sites, and a bond the platform doesn't sell may show a page saying so. "Search on platform" means the platform has no public page per bond (RBI Retail Direct, Zerodha, Upstox): search there for the name or ISIN.</p>`, `${list.length + (eq ? 1 : 0)} lines`)}
    <div class="grid2"><div class="col">${panel("Where the money goes", allocBar(r.lines) + `<table style="margin-top:10px"><tbody>${r.lines.map((/** @type {any} */ l) => `<tr><td>${esc(l.label)}</td><td class="n">${rs(l.amount)}</td></tr>`).join("")}</tbody></table>`)}</div>
    <div class="col">${panel("Year by year", yearsChart(r.years) + `<details style="margin-top:8px"><summary>The figures</summary><table class="stack"><thead><tr><th>Year</th><th class="n">Income paid</th><th class="n">Tax</th><th class="n">Cash at end</th><th class="n">Index fund at end</th></tr></thead><tbody>${r.years.map((/** @type {any} */ y) =>
      `<tr><td data-l="Year">${y.year}</td><td class="n" data-l="Income">${rs(y.income)}</td><td class="n" data-l="Tax">${rs(y.tax)}</td><td class="n" data-l="Cash">${rs(y.cash)}</td><td class="n" data-l="Index fund">${rs(y.equity)}</td></tr>`).join("")}</tbody></table></details>`)}</div></div>`;
}
/** Income paid each year (bars) and what is left (cash plus index fund, line). @param {any[]} years */
function yearsChart(years) {
  if (!years.length) return "";
  const W = 560, H = 190, pad = 34, n = years.length, bw = (W - pad - 8) / n;
  const maxI = Math.max(...years.map((y) => y.income)), maxL = Math.max(...years.map((y) => y.cash + y.equity), 1);
  const yI = (/** @type {number} */ v) => H - 20 - (v / maxI) * (H - 40), yL = (/** @type {number} */ v) => H - 20 - (v / maxL) * (H - 40);
  const bars = years.map((y, i) => `<rect x="${pad + i * bw + 1}" y="${yI(y.income)}" width="${Math.max(1, bw - 2)}" height="${H - 20 - yI(y.income)}" fill="#5B9BFA88"><title>Year ${y.year}: ${rs(y.income)} paid</title></rect>`).join("");
  const line = years.map((y, i) => `${i ? "L" : "M"}${pad + i * bw + bw / 2},${yL(y.cash + y.equity)}`).join(" ");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Income each year and what is left"><line x1="${pad}" y1="${H - 20}" x2="${W - 8}" y2="${H - 20}" stroke="#242E3B"/>${bars}
    <path d="${line}" fill="none" stroke="#21C7A8" stroke-width="2"/><text x="${pad}" y="12">bars: income paid a year (top ${lakh(maxI)}) · line: cash and index fund left (top ${lakh(maxL)})</text>
    <text x="${pad}" y="${H - 5}">year 1</text><text x="${W - 50}" y="${H - 5}">year ${n}</text></svg>`;
}

function vBonds() {
  if (!universe) return panel("Bonds today", sourcesList());
  const v = bondsView, rows = universe.explorer.filter((/** @type {any} */ b) => (v.kind === "all" || b.kind === v.kind)
    && (v.status === "all" || (v.status === "buyable" ? !b.reason : v.status === "price" ? b.reason === "no market price yet: connect Upstox" : b.reason && b.reason !== "no market price yet: connect Upstox"))
    && (!v.q || `${b.name} ${b.issuer ?? ""} ${b.isin ?? ""}`.toLowerCase().includes(v.q.toLowerCase())));
  const per = 50, page = Math.min(v.page, Math.max(0, Math.ceil(rows.length / per) - 1)), shown = rows.slice(page * per, page * per + per);
  const lo = universe.leftOut;
  return `<div class="stats"><div><small>Buyable today</small><b class="pos">${universe.offers.length}</b></div>
    <div><small>Waiting for a price (Upstox)</small><b class="amb">${(lo["no market price yet: connect Upstox"] ?? 0).toLocaleString("en-IN")}</b></div>
    <div><small>Left out by the checks</small><b>${Object.entries(lo).filter(([k]) => k !== "no market price yet: connect Upstox").reduce((s, [, n]) => s + /** @type {number} */ (n), 0).toLocaleString("en-IN")}</b></div>
    <div><small>NSDL list dated</small><b>${esc(universe.sources.find((/** @type {any} */ s) => s.name === "NSDL debt list")?.asOf ?? "-")}</b></div></div>
    ${panel("Every listed bond, G-sec, state loan and T-bill", `<div class="toolbar">
      <div><label class="f" for="bk">Kind</label><select id="bk" data-bv="kind">${[["all", "All"], ["corporate", "Corporate bonds"], ["gsec", "G-secs"], ["sdl", "State loans"], ["tbill", "T-bills"]].map(([k, t]) => `<option value="${k}" ${v.kind === k ? "selected" : ""}>${t}</option>`).join("")}</select></div>
      <div><label class="f" for="bs">Showing</label><select id="bs" data-bv="status">${[["buyable", "Buyable today"], ["price", "Waiting for a price"], ["out", "Left out, with why"], ["all", "Everything"]].map(([k, t]) => `<option value="${k}" ${v.status === k ? "selected" : ""}>${t}</option>`).join("")}</select></div>
      <div style="flex:1"><label class="f" for="bq">Search</label><input id="bq" data-bv="q" value="${esc(v.q)}" placeholder="Issuer, name or ISIN"></div></div>
      <table class="stack"><thead><tr><th>Name</th><th>Issuer</th><th>Rating</th><th class="n">Coupon</th><th>Matures</th><th class="n">Price</th><th>Status</th></tr></thead><tbody>${shown.map((/** @type {any} */ b) => `<tr>
        <td data-l="Name">${esc(b.name)}<div class="hint">${esc(b.isin ?? "")}${b.exchange ? ` · ${esc(b.exchange)}` : ""}</div></td><td data-l="Issuer">${esc(b.issuer ?? "")}</td>
        <td data-l="Rating">${esc(b.rating ?? "")}${b.ratedOn ? `<div class="hint">${esc(day(b.ratedOn))}</div>` : ""}</td><td class="n" data-l="Coupon">${typeof b.coupon === "number" ? pct(b.coupon) : "-"}</td>
        <td data-l="Matures">${b.maturity ? esc(day(b.maturity)) : "-"}</td><td class="n" data-l="Price">${b.price ? b.price.toFixed(2) : "-"}</td>
        <td data-l="Status">${b.reason ? `<span class="tag ${b.reason.startsWith("no market price") ? "wait" : "bad"}">${esc(b.reason)}</span>` : `<span class="tag ok">buyable</span>`}</td></tr>`).join("")}</tbody></table>
      <div class="pager">${rows.length.toLocaleString("en-IN")} shown in all · page ${page + 1} of ${Math.max(1, Math.ceil(rows.length / per))}
        <button class="ghost" data-act="prev" ${page ? "" : "disabled"}>Previous</button><button class="ghost" data-act="next" ${(page + 1) * per < rows.length ? "" : "disabled"}>Next</button></div>`)}
    ${panel("Why bonds are left out", `<table><tbody>${Object.entries(lo).map(([k, n]) => `<tr><td>${esc(k)}</td><td class="n">${/** @type {number} */ (n).toLocaleString("en-IN")}</td></tr>`).join("")}</tbody></table>`)}`;
}

function vStress() {
  if (!last?.stress) return panel("What could go wrong", `<div class="empty"><b>Work out the plan first</b>Each stress case runs month by month on the plan.</div>`);
  const s = last.stress, appl = s.rows.filter((/** @type {any} */ x) => x.applies), maxAbs = Math.max(1, ...appl.map((/** @type {any} */ x) => Math.abs(x.margin ?? 0)));
  return panel("What could go wrong", `<p class="lead">Each case is run month by month on the same plan. The bar is what is left at the end against the target: right of the line is spare, left is short.</p>
    <table class="stack"><thead><tr><th>Case</th><th>Survives</th><th></th><th class="n">Against the target</th><th>First month short</th></tr></thead><tbody>${s.rows.map((/** @type {any} */ x) => `<tr>
      <td data-l="Case">${esc(x.label)}</td><td data-l="Survives">${x.applies ? `<span class="tag ${x.ok ? "ok" : "bad"}">${x.ok ? "yes" : "no"}</span>` : `<span class="hint">does not apply: ${esc(x.why ?? "")}</span>`}</td>
      <td style="min-width:140px" data-l="">${x.applies ? `<svg viewBox="0 0 100 10" style="width:140px;height:10px"><line x1="50" y1="0" x2="50" y2="10" stroke="#8792A2"/><rect x="${x.margin < 0 ? 50 - 50 * Math.abs(x.margin) / maxAbs : 50}" y="2" width="${50 * Math.abs(x.margin ?? 0) / maxAbs}" height="6" fill="${x.margin < 0 ? "#D95B6D" : "#21C7A8"}"/></svg>` : ""}</td>
      <td class="n ${x.applies && x.margin < 0 ? "neg" : ""}" data-l="Against the target">${x.applies ? rs(x.margin) : "-"}</td><td data-l="First month short">${x.firstShortfall ? esc(day(x.firstShortfall)) : "-"}</td></tr>`).join("")}</tbody></table>`);
}

function assumptionIds() {
  return [...(last?.result?.uses ?? []), ...(last?.stress?.uses ?? []), "plan.reinvest-rate", "equity.return", "scss.rate", "credit.recovery", "plan.safe-years", "picker.limits", "picker.min-line", "credit.crisil-fy2026", "credit.icra-fy2025", "credit.care-fy2021", "credit.indra-fy2021"];
}
function vAssumptions() {
  const rows = assumptionRows(reg(), assumptionIds(), today);
  const asPct = (/** @type {any} */ r) => /a year|share|rate/.test(r.unit) && Math.abs(r.raw) < 1;
  return panel("Assumptions and sources", `<p class="lead">Every figure the plan uses. A default or a sourced figure can be changed here; it is then marked as your figure. Work the plan out again after a change.</p>
    <table class="stack"><thead><tr><th>Figure</th><th>Value</th><th>Kind</th><th>Source</th></tr></thead><tbody>${rows.map((r) => `<tr>
    <td data-l="Figure">${esc(r.label)}${r.stale ? ` <span class="mark reading">out of date since ${esc(day(/** @type {string} */ (r.validTo)))}</span>` : ""}</td>
    <td data-l="Value">${r.editable ? `<input type="number" step="any" style="max-width:120px" data-ov="${esc(r.id)}" ${asPct(r) ? "data-pct" : ""} aria-label="${esc(r.label)}" value="${asPct(r) ? +(r.raw * 100).toFixed(4) : r.raw}">${asPct(r) ? " %" : ""}` : esc(r.value)}
      <div class="hint">${esc(r.unit)}${r.replaces ? `; was ${esc(r.replaces)} <button class="ghost" data-reset="${esc(r.id)}">Use the default</button>` : ""}</div></td>
    <td data-l="Kind">${mark(r.kind)}</td>
    <td data-l="Source">${r.source ? (r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.source)}</a>` : esc(r.source)) : esc(r.why ?? "")}${r.checked ? `<div class="hint">checked ${esc(day(r.checked))}</div>` : ""}</td></tr>`).join("")}</tbody></table>`);
}

function vReport() {
  if (!last?.result) return panel("Report", `<div class="empty"><b>Work out the plan first</b></div>`);
  const r = last.result, steps = nextSteps(c, r), risks = mainRisks(last.stress), list = buys();
  const stale = staleFigures(assumptionRows(reg(), assumptionIds(), today));
  const who = { parents: "each parent, by Parth's gift", self: "Parth's own name", huf: "the HUF" }[c.plan.route];
  return panel("Report", `<p class="noprint"><button class="ghost" data-act="print">Print or save as PDF</button></p>
    <p class="hint">Family Investment Planner, ${esc(day(today))}. Draft, not reviewed: not tax or legal advice. Data read ${esc(universe?.builtAt?.slice(0, 16).replace("T", " ") ?? "-")} IST.</p>
    <p class="big g" style="margin:8px 0">${last.direction === "need" ? `Capital needed: ${rs(r.capital)}` : `Income it can pay: ${rs(r.monthly)} a month`}</p>
    ${marginLine(r, last.direction) ? `<p class="hint">${esc(marginLine(r, last.direction))[0].toUpperCase()}${esc(marginLine(r, last.direction)).slice(1)}.</p>` : ""}
    <p>${last.direction === "need" ? `For ${rs(c.goal.monthly)} a month after tax` : `From ${rs(c.goal.capital)}`}, for ${c.goal.years} years, ${c.goal.keep ? "keeping the capital" : "using the capital up"}, rising ${pct(c.goal.growth)} a year, held in ${esc(who)}.</p>
    ${stale.length ? `<div class="stop">Out of date: ${stale.map((x) => `${esc(x.label)} (good to ${esc(day(x.validTo))})`).join("; ")}.</div>` : ""}
    <h3 style="margin:12px 0 6px">What to buy</h3><table><thead><tr><th>What</th><th>Held by</th><th class="n">Cost</th><th>Available on</th></tr></thead><tbody>${list.map((/** @type {any} */ b) => `<tr><td>${esc(b.name)}${b.offer?.isin ? ` <span class="hint">${esc(b.offer.isin)}</span>` : ""}</td><td>${esc(label(b.holder))}</td><td class="n">${rs(b.amount)}</td><td>${esc(b.availableOn.map((/** @type {any} */ l) => l.platform).join(", "))}</td></tr>`).join("")}</tbody></table>
    <h3 style="margin:12px 0 6px">Where the money goes</h3><table><tbody>${r.lines.map((/** @type {any} */ l) => `<tr><td>${esc(l.label)}</td><td class="n">${rs(l.amount)}</td></tr>`).join("")}</tbody></table>
    <h3 style="margin:12px 0 6px">Main risks</h3>${risks.length ? `<ul style="padding-left:18px">${risks.slice(0, 5).map((x) => `<li>${esc(x.id === "worst" ? "Worst case, all together" : x.label)}: ${x.ok ? `survives, ${rs(x.margin ?? 0)} to spare` : x.firstShortfall ? `cash runs short from ${esc(day(x.firstShortfall))}` : `ends ${rs(-(x.margin ?? 0))} short`}</li>`).join("")}</ul>` : "<p>The plan survives every stress case.</p>"}
    <h3 style="margin:12px 0 6px">Next steps</h3><ol class="steps">${steps.map((x) => `<li><span>${esc(x.text)} ${x.ca ? mark("reading") : ""}</span></li>`).join("")}</ol>`);
}

function vData() {
  const up = universe?.upstox;
  return `<div class="grid2"><div class="col">${panel("Where today's data comes from", `${sourcesList()}
    <div class="toolbar" style="margin-top:10px"><button class="ghost" data-act="refresh">Read the sources again</button></div>
    <p class="hint">Read by this computer from each source's public page: NSDL's debt list (every bond's coupon, dates, rating and default flag), NSE's and BSE's listings through Upstox's public instrument files, and CCIL's NDS-OM trades for G-secs, state loans and T-bills. Nothing is typed in.</p>`)}</div>
    <div class="col">${panel("Live bond prices: Upstox", up?.analytics ? `<div class="okbox">Upstox analytics token saved${up.analyticsSavedOn ? ` on ${esc(day(up.analyticsSavedOn))}` : ""}. It lasts a year from when Upstox made it, and corporate bonds are priced from its quotes.</div><button class="ghost" data-act="forget">Remove the Upstox token and keys</button>`
    : up?.signedIn ? `<div class="okbox">Signed in to Upstox today. Corporate bonds are priced from its quotes.</div><button class="ghost" data-act="forget">Remove the Upstox keys</button>`
    : `<p class="lead">Corporate bonds need today's market price. It comes from Upstox's free API with an analytics token, one time:</p>
      <ol class="steps"><li><span>In Upstox's Developer Apps page, open the Analytics tab and press Generate Token.</span></li>
      <li><span>Paste the token here. It stays in your user folder on this computer, lasts a year, and can only read market data: no orders, funds or holdings.</span></li></ol>
      <div class="fields" style="margin-top:10px;grid-template-columns:1fr"><div><label class="f" for="utok">Analytics token</label><input id="utok" type="password" autocomplete="off"></div></div>
      <div class="toolbar" style="margin-top:10px"><button class="go" data-act="analytics">Save the token</button></div>
      <details style="margin-top:12px"><summary>Or sign in to Upstox each day instead</summary>
      ${up?.keys ? `<p style="margin-top:8px">The keys are saved. Sign in to Upstox once a day (its sign-in ends at 3:30 a.m.).</p><div class="toolbar"><a class="go" style="display:inline-block;padding:9px 16px;background:var(--g);color:#06261F;text-decoration:none;border-radius:3px" href="/upstox/login">Sign in to Upstox</a><button class="ghost" data-act="forget">Remove the keys</button></div>`
      : `<ol class="steps" style="margin-top:8px"><li><span>In Upstox's Developer Apps page, create an app and set its redirect URL to <code>${esc(up?.redirect ?? "")}</code></span></li>
      <li><span>Paste the app's API key and secret here, then press Sign in to Upstox.</span></li></ol>
      <div class="fields" style="margin-top:10px"><div><label class="f" for="ukey">API key</label><input id="ukey" autocomplete="off"></div><div><label class="f" for="usec">API secret</label><input id="usec" type="password" autocomplete="off"></div></div>
      <div class="toolbar" style="margin-top:10px"><button class="go" data-act="keys">Save the keys</button></div>`}</details>`)}
    ${panel("Your case", `<p class="hint">Kept in this browser. Save it to a file to move it to another computer.</p><div class="toolbar" style="margin-top:8px">
      <button class="ghost" data-act="export">Save to a file</button><label class="ghost" style="border:1px solid var(--ln);padding:6px 10px;border-radius:3px;cursor:pointer">Open a saved file<input type="file" id="importCase" accept=".json" hidden></label><button class="ghost" data-act="clear">Start again</button></div>`)}</div></div>`;
}

const RENDER = { overview: vOverview, family: vFamily, goal: vGoal, protect: vProtect, whose: vWhose, plan: vPlan, bonds: vBonds, stress: vStress, assumptions: vAssumptions, report: vReport, data: vData };
// Replacing the screen removes a focused input, and Chromium then fires its change (and blur) event in the
// middle of the replacement; a second render from that event fails. So a render started while one is running
// is skipped: the running one already reflects the case.
let rendering = false;
function render() {
  if (rendering) return;
  rendering = true;
  try {
    const at = /** @type {keyof typeof RENDER} */ (location.hash.slice(1) || "overview");
    const fn = RENDER[at] ?? vOverview;
    header();
    main.innerHTML = `<div class="view on" id="v-${at}">${fn()}</div>`;
  } finally { rendering = false; }
}

// ---------- events ----------
window.addEventListener("hashchange", () => { render(); window.scrollTo(0, 0); });
main.addEventListener("click", async (e) => {
  const t = /** @type {HTMLElement} */ (e.target).closest("[data-act],[data-reset]");
  if (!(t instanceof HTMLElement)) return;
  if (t.dataset.reset) { delete c.overrides[t.dataset.reset]; save(); render(); return; }
  const act = t.dataset.act;
  if (act === "plan") workOut();
  else if (act === "refresh") { universe = null; render(); loadUniverse(true); }
  else if (act === "print") window.print();
  else if (act === "prev") { bondsView.page = Math.max(0, bondsView.page - 1); render(); }
  else if (act === "next") { bondsView.page++; render(); }
  else if (act === "export") {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([caseText(c)], { type: "application/json" })); a.download = `family-plan-${today}.json`; a.click(); URL.revokeObjectURL(a.href);
  } else if (act === "clear") { try { localStorage.removeItem(STORE_KEY); localStorage.removeItem("family-planner-last-v2"); } catch { /* */ } c = defaultCase(today); last = null; render(); }
  else if (act === "keys" || act === "forget" || act === "analytics") {
    const val = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ (document.getElementById(id)).value;
    const body = act === "keys" ? { apiKey: val("ukey"), apiSecret: val("usec") } : act === "analytics" ? { token: val("utok") } : {};
    const r = await fetch(`/api/upstox/${act}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Planner": KEY }, body: JSON.stringify(body) });
    const d = await r.json();
    if (!r.ok) { alert(d.error ?? "Not saved"); return; }
    if (universe) universe.upstox = d;
    render();
    // a saved token prices corporate bonds: read the sources again
    if (act === "analytics") await loadUniverse(true);
  }
});
main.addEventListener("input", (e) => {
  const t = /** @type {HTMLInputElement} */ (e.target);
  if (t.dataset.bv === "q") { bondsView.q = t.value; bondsView.page = 0; const pos = t.selectionStart; render(); const q = /** @type {HTMLInputElement} */ (document.getElementById("bq")); q.focus(); q.setSelectionRange(pos, pos); }
});
main.addEventListener("change", async (e) => {
  const t = /** @type {HTMLInputElement} */ (e.target), path = t.dataset.k;
  if (rendering) return;
  if (t.dataset.bv && t.dataset.bv !== "q") { /** @type {any} */ (bondsView)[t.dataset.bv] = t.value; bondsView.page = 0; render(); return; }
  if (t.id === "importCase") { const f = t.files?.[0]; if (f) { const r = parseCase(await f.text()); if (r.ok) { c = r.case; save(); render(); } else alert(r.reason); } return; }
  if (t.dataset.ov) {
    const v = Number(t.value) / ("pct" in t.dataset ? 100 : 1);
    if (t.value !== "" && Number.isFinite(v)) c.overrides[t.dataset.ov] = v; else delete c.overrides[t.dataset.ov];
    save(); render(); return;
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

render();
loadUniverse();
