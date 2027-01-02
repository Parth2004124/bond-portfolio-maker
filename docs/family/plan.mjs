// @ts-check
// The plan and what could go wrong (application plan, steps 6 and 7): the case and the family's own offer
// list turned into the engine's family spec, solved, and summed for the page. No page code here.
import { familySolve, stress, protection, dates, plan as projection } from "../engine/index.mjs";
import { holderOf } from "./screens.mjs";
import { day } from "./format.mjs";

/** @typedef {import("./case.mjs").Case} Case @typedef {import("./case.mjs").Person} Person */
/** @typedef {"parents" | "self" | "huf"} Route */
/** @typedef {{ get: (id: string) => { value: any } }} Registry */

const KINDS = ["corporate", "gsec", "sdl", "tbill", "fd"];
const FREQ = ["monthly", "quarterly", "semiannual", "annual", "maturity"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The family's own offer list, read from their file in this browser (bond offers are entered by hand: no
 * platform offers a public feed, and Wint's terms bar republishing). Each offer is checked; one that fails
 * is left out with the reason, and the rest are used.
 * @param {string} text
 * @returns {{ offers: any[], refused: Array<{ id: string, reason: string }>, error?: string }}
 */
export function readOffers(text) {
  let d;
  try { d = JSON.parse(text); } catch { return { offers: [], refused: [], error: "The file isn't an offer list (it isn't JSON)" }; }
  const list = Array.isArray(d) ? d : d?.offers;
  if (!Array.isArray(list)) return { offers: [], refused: [], error: "The file has no list of offers" };
  const offers = [], refused = [], seen = new Set();
  for (const o of list) {
    const id = String(o?.id ?? "?");
    const why = !o || typeof o !== "object" ? "not an offer"
      : typeof o.id !== "string" || !o.id ? "no id"
      : seen.has(o.id) ? "the same id twice"
      : !KINDS.includes(o.kind) ? `kind must be one of ${KINDS.join(", ")}`
      : typeof o.issuer !== "string" || !o.issuer ? "no issuer"
      : !(o.lotFace > 0) || !(o.price > 0) ? "no lot size or price"
      : !ISO.test(o.maturity ?? "") ? "no maturity date"
      : !FREQ.includes(o.frequency) ? `frequency must be one of ${FREQ.join(", ")}`
      : o.kind === "tbill" ? (o.coupon ? "a T-bill pays no coupon" : null)
      : !(typeof o.coupon === "number" && o.coupon >= 0 && o.coupon < 0.3) ? "the coupon must be a yearly rate such as 0.09"
      : o.kind === "corporate" && !o.rating ? "a corporate bond needs its rating and agency"
      : o.kind === "sdl" && !o.state ? "a state loan needs its state"
      : null;
    if (why) refused.push({ id, reason: why }); else { offers.push({ ...o, coupon: o.kind === "tbill" ? null : o.coupon }); seen.add(o.id); }
  }
  return { offers, refused };
}

/**
 * The credit table the page uses: CRISIL's FY2026 3-year cumulative default rates from the blueprint, with
 * AAA taken at AA's rates (registry credit.aaa-as-aa), the cautious side.
 * @param {Registry} reg
 */
export function creditTables(reg) {
  const pts = (/** @type {string} */ id) => /** @type {Record<string, Array<[number, number]>>} */ (reg.get(id).value);
  const crisil = pts("credit.crisil-fy2026");
  // ICRA, CARE and India Ratings have their own tables, AAA included (Parth's choice of 25 Dec 2026)
  return {
    CRISIL: { agency: "CRISIL", asOf: "FY2026", points: { AAA: crisil.AA, ...crisil } },
    ICRA: { agency: "ICRA", asOf: "FY2025", points: pts("credit.icra-fy2025") },
    CARE: { agency: "CARE", asOf: "FY2021", points: pts("credit.care-fy2021") },
    "India Ratings": { agency: "India Ratings", asOf: "FY2021", points: pts("credit.indra-fy2021") },
  };
}

/** Who holds the money on each route. @param {Case} c @param {Route} route */
export function holdersFor(c, route) {
  const ty = dates.taxYearOf(c.start);
  const asHolder = (/** @type {Person} */ p) => ({ id: p.id, kind: /** @type {const} */ ("individual"), dob: p.dob, otherIncome: holderOf(p, ty).income });
  if (route === "parents") return c.people.filter((p) => p.role !== "self").map(asHolder);
  if (route === "self") return c.people.filter((p) => p.role === "self").map(asHolder);
  return [{ id: "huf", kind: /** @type {const} */ ("huf"), otherIncome: {} }];
}

/**
 * The engine's family spec for this case, route and offer list.
 * @param {Case} c @param {Route} route @param {any[]} offers @param {Registry} reg @param {any} rules
 * @param {{ useEquity?: boolean, monthly?: number }} [o]
 */
export function familySpec(c, route, offers, reg, rules, o = {}) {
  const v = (/** @type {string} */ id) => reg.get(id).value;
  const pr = c.protect;
  // the parents' health premium is a yearly cost the plan pays (decision 8A)
  const outflows = pr.healthPremium > 0
    ? protection.healthPremiums({ premium: pr.healthPremium, renewal: pr.healthRenewal, years: c.goal.years, rise: c.goal.growth })
      .filter((h) => h.date > c.start).map((h) => ({ ...h, label: "Health premium" }))
    : [];
  return {
    start: c.start, months: 12 * c.goal.years, monthly: o.monthly ?? c.goal.monthly, growth: c.goal.growth, keep: c.goal.keep,
    holders: holdersFor(c, route), k: v("plan.safe-years"), emergencyMonths: pr.months, monthlyExpenses: pr.monthlyExpenses, outflows,
    useEquity: o.useEquity ?? true, scssRate: v("scss.rate"), scssCap: v("scss.cap"), reinvest: v("plan.reinvest-rate"), equityReturn: v("equity.return"),
    tax: { files: [rules] },
    picker: { offers, creditTables: creditTables(reg), recovery: v("credit.recovery"),
      limits: { bands: v("picker.limits"), unverified: v("credit.unverified-limits"), sdlPerState: v("picker.sdl-per-state"), lpFrom: v("picker.lp-switch"), dicgc: v("dicgc.limit"), minLine: v("picker.min-line") } },
  };
}

/**
 * A plan as the page shows it: the headline, where the money goes, what to buy now, the years, and the notes.
 * @param {any} plan  a family plan from familySolve.buildFamilyPlan
 * @param {any} spec
 */
export function summarise(plan, spec) {
  const a = plan.allocation, holdings = plan.pick?.holdings ?? [];
  const byKind = (/** @type {string} */ k) => holdings.filter((/** @type {any} */ h) => h.kind === k).reduce((/** @type {number} */ s, /** @type {any} */ h) => s + h.amount, 0);
  const lines = [
    { label: "Emergency fund", amount: a.emergencyFund ?? 0 },
    { label: "SCSS", amount: byKind("scss") },
    { label: "T-bills", amount: byKind("tbill") },
    { label: "G-secs and state loans", amount: byKind("gsec") + byKind("sdl") },
    { label: "Bank FDs", amount: byKind("fd") },
    { label: "Listed corporate bonds", amount: byKind("corporate") },
    { label: "Cash, held until it is paid out", amount: plan.projection?.pool?.opening ?? 0 },
    { label: "Nifty 50 index fund", amount: a.equity ?? 0 },
  ].filter((l) => l.amount > 0.5);
  const rows = plan.run?.rows ?? [];
  const years = [];
  for (let y = 0; y * 12 < rows.length; y++) {
    const r = rows.slice(12 * y, 12 * y + 12), last = r[r.length - 1];
    years.push({ year: y + 1, to: last.date, income: r.reduce((/** @type {number} */ s, /** @type {any} */ x) => s + x.income, 0), tax: r.reduce((/** @type {number} */ s, /** @type {any} */ x) => s + x.tax, 0),
      cash: last.cash, equity: last.equity ?? 0 });
  }
  // tax per holder per tax year, with the regime chosen and whether the nil-tax declaration can be given
  const taxByHolder = Object.entries(plan.run?.taxByHolderYear ?? {}).flatMap(([holder, byKey]) =>
    Object.values(/** @type {Record<string, any>} */ (byKey)).map((t, i) => ({ holder, taxYear: t.taxYear, added: t.added, regime: t.regime, nil: t.nilDeclaration, tds: t.tds, first: i === 0 })));
  return {
    ok: plan.ok, capital: plan.capital, lines, years, warnings: plan.warnings ?? [], taxByHolder,
    buy: holdings.map((/** @type {any} */ h) => ({ id: h.id, holder: h.holder, issuer: h.issuer, kind: h.kind, lots: h.lots, amount: h.amount, ...(h.note ? { note: h.note } : {}) })),
    excluded: plan.pick?.excluded ?? [], firstShortfall: plan.run?.firstShortfall ?? null,
    quarterlyNote: null,
  };
}

/**
 * Capital needed for the income wanted, solved with the bond choice (familySolve.solveFamilyCapital).
 * @param {any} spec @param {any} highs
 */
export function capitalNeeded(spec, highs) {
  const r = familySolve.solveFamilyCapital(spec, highs);
  return { ...summarise(r.plan, spec), capital: r.capital, reserve: r.reserve, settled: r.settled, lastTwo: r.lastTwo ?? null, plan: r.plan, uses: r.uses };
}

/**
 * The plan with a safety margin on top (Parth's choice of 25 Dec 2026: 30%). The engine sizes a plan to work
 * exactly in the base case, so most stress cases run short; the margin is that much more capital.
 * - need: the capital is the exact capital times (1 + margin), rounded up to the next Rs 1,000, and the plan is
 *   built at that capital for the same income (the engine places the extra, today in the index fund).
 * - have: the income is what the capital less the margin pays, and the plan is built at the whole capital.
 * With no margin the plan is the exact one. `exact` keeps the figure before the margin, so the page can say it.
 * @param {any} spec @param {any} highs @param {any} r  the exact result (capitalNeeded or incomePossible)
 * @param {"need" | "have"} direction @param {number} margin
 */
export function withMargin(spec, highs, r, direction, margin) {
  if (!(margin > 0) || r.ok === false || !r.plan) return { ...r, margin: 0, exact: direction === "need" ? r.capital : r.monthly };
  if (direction === "need") {
    const capital = Math.ceil(r.capital * (1 + margin) / 1000) * 1000;
    const w = familySolve.withReserve(spec, highs, capital);
    if (!w.plan.ok) return { ...r, margin: 0, exact: r.capital };
    return { ...summarise(w.plan, spec), capital, reserve: w.reserve, plan: w.plan, margin, exact: r.capital, uses: [...(r.uses ?? []), "plan.margin"] };
  }
  const capital = r.capital, less = incomePossible(spec, highs, capital / (1 + margin));
  if (less.ok === false) return { ...r, margin: 0, exact: r.monthly };
  const w = familySolve.withReserve({ ...spec, monthly: less.monthly }, highs, capital);
  if (!w.plan.ok) return { ...r, margin: 0, exact: r.monthly };
  return { ...summarise(w.plan, spec), monthly: less.monthly, capital, reserve: w.reserve, plan: w.plan, margin, exact: r.monthly, uses: [...(r.uses ?? []), "plan.margin"] };
}

/**
 * The most income a capital pays: the largest monthly income, to the nearest Rs 100, whose plan built at
 * that capital works. Searched by halving between 0 and an income that fails.
 * @param {any} spec @param {any} highs @param {number} capital
 */
export function incomePossible(spec, highs, capital) {
  const works = (/** @type {number} */ m) => familySolve.withReserve({ ...spec, monthly: m }, highs, capital);
  let lo = 0, hi = Math.max(100, Math.ceil(capital * 0.01 / 100) * 100), best = null;
  for (let i = 0; i < 20; i++) { const w = works(hi); if (!w.plan.ok) break; best = w; lo = hi; hi *= 2; }
  while (hi - lo > 100) {
    const mid = Math.round((lo + hi) / 200) * 100, w = works(mid);
    if (w.plan.ok) { lo = mid; best = w; } else hi = mid;
  }
  if (!best) return { ok: false, monthly: 0, reason: "No income this capital can pay works with these options" };
  return { ...summarise(best.plan, spec), monthly: lo, capital, reserve: best.reserve, plan: best.plan, uses: ["plan.capital-loop", "plan.reserve"] };
}

/**
 * What could go wrong: the blueprint's stress cases run on the plan's projection, and, when two parents
 * hold the money, the one-parent case (R1-21): each parent in turn dies at the start of the plan's second
 * year, the survivor holds everything from then, and the deceased's SCSS is closed and repaid, or continued
 * by a survivor who holds none of their own and stays within the cap (stress.oneParentFrom).
 * @param {any} plan @param {{ get: (id: string) => { value: any } }} [reg] @param {Record<string, string>} [names]
 */
export function stressRows(plan, reg, names = {}) {
  if (!plan?.projection) return { rows: [], uses: [] };
  const s = stress.stressCases(plan.projection);
  const rows = s.cases.map((/** @type {any} */ x) => ({ id: x.id, label: x.label, applies: x.applies, ok: x.ok ?? null,
    margin: x.margin ?? null, firstShortfall: x.firstShortfall?.date ?? x.firstShortfall ?? null, why: x.why ?? null }));
  const uses = [...s.uses];
  const people = (plan.projection.holders ?? []).filter((/** @type {any} */ h) => h.kind === "individual");
  if (reg && people.length === 2) {
    const date = dates.addMonths(plan.projection.start, 12);
    for (const [dead, alive] of [[people[0], people[1]], [people[1], people[0]]]) {
      const d = stress.oneParentFrom(plan.projection, { deceased: dead.id, survivor: alive.id, date, survivorMayContinue: true,
        cap: reg.get("scss.cap").value, savingsRate: reg.get("scss.savings-rate").value, claimDays: reg.get("scss.claim-days").value });
      const r = projection.project(d.x);
      const at = rows.findIndex((x) => x.id === "worst");
      rows.splice(at < 0 ? rows.length : at, 0, { id: `one-parent-${dead.id}`,
        label: `${names[dead.id] ?? dead.id} dies on ${day(date)}; ${names[alive.id] ?? alive.id} holds everything from then`, applies: true, ok: r.ok,
        margin: r.final - r.target, firstShortfall: r.firstShortfall ?? null, why: d.notes.join("; ") });
      uses.push(...d.uses);
    }
  } else rows.push({ id: "one-parent", label: "One parent from the second year", applies: false, ok: null, margin: null, firstShortfall: null, why: "the money isn't held by two parents" });
  return { uses: [...new Set(uses)], rows };
}
