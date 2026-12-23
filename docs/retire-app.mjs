// Retirement and HUF planner: the large-capital side, on its own page.
// Plans only; never contacts Wint Wealth or places orders.
import loadHighs from "./highs.mjs";
import * as P from "./planner.mjs";
import * as A from "./analytics.mjs";
import * as R from "./retirement.mjs";
import * as F from "./family.mjs";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const rs = (x) => "₹" + Math.round(x).toLocaleString("en-IN");
const pct = (x, d = 2) => (x * 100).toFixed(d) + "%";
const dt = (n) => P.fromDay(n).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const mon = (n) => P.fromDay(n).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
function ratingClass(r) { const k = P.ratingRank(r); if (k === null) return "r-un"; if (k <= 3) return "r-aa"; if (k <= 6) return "r-a"; if (k <= 9) return "r-bbb"; return "r-low"; }
const chip = (r) => `<span class="chip ${ratingClass(r)}">${esc(P.ratingRank(r) === null ? "No rating found" : r)}</span>`;
const today = P.toDay(new Date().toISOString().slice(0, 10));

document.querySelectorAll("#tabs button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("on", x === b));
  ["retire", "protect", "sources"].forEach((t) => ($("tab-" + t).hidden = t !== b.dataset.tab));
}));

let highs, catalogue = [], readOn = "", bm = null;
const recovery = () => Math.min(100, Math.max(0, Number($("rRecovery").value || 30)));
function bondsById() { const m = {}; catalogue.map(P.bondFromRow).forEach((b) => (m[b.id] = b)); return m; }
async function loadData() {
  const [data, b] = await Promise.all([
    fetch("catalogue.json?t=" + Date.now(), { cache: "no-store" }).then((r) => r.json()),
    fetch("benchmarks.json?t=" + Date.now(), { cache: "no-store" }).then((r) => r.json()),
  ]);
  catalogue = Array.isArray(data) ? data : data.bonds;
  readOn = Array.isArray(data) ? (catalogue[0]?.data_read_on || "") : data.read_on;
  bm = b; if (bm.scss) R.setScss(bm.scss);
  $("fresh").textContent = `${catalogue.length} Wint bonds read ${dt(P.toDay(readOn))} · G-sec ${dt(P.toDay(bm.gsec.as_of))} · SCSS ${pct(R.SCSS.rate, 1)} (${R.SCSS.period})`;
  $("rScssLabel").textContent = `Put up to ₹30 lakh per person aged 60+ in the Senior Citizens Savings Scheme (${pct(R.SCSS.rate, 1)}, government-backed, 5 years)`;
  if ($("tRate").value === "") $("tRate").value = (A.gsecAt(bm, 10) * 100).toFixed(2);
  if ($("fEqRet").value === "") $("fEqRet").value = bm.equity.cagr_5y_pct;
  if ($("fFd").value === "") $("fFd").value = bm.fd.rate_pct;
  $("fEqNote").textContent = `Nifty 50 TRI, 5 years to ${dt(P.toDay(bm.equity.as_of))}`;
  $("fFdNote").textContent = `SBI senior, 5-10 years, ${dt(P.toDay(bm.fd.as_of))}`;
  drawSources(); drawTerm(); drawLifeNotes(); drawHuf();
}
$("refreshBtn").addEventListener("click", () => { $("refreshPanel").hidden = false; $("reloadMsg").textContent = ""; });
$("closeRefresh").addEventListener("click", () => { $("refreshPanel").hidden = true; });
$("reloadBtn").addEventListener("click", async () => {
  const before = readOn + "|" + bm.gsec.as_of + "|" + R.SCSS.period;
  try {
    await loadData();
    $("reloadMsg").textContent = before === readOn + "|" + bm.gsec.as_of + "|" + R.SCSS.period
      ? "No newer data yet. The job may still be running; GitHub also takes a minute or two to publish the update."
      : "Updated. Press Make the plan to use the new figures.";
  } catch (e) { $("reloadMsg").textContent = "Couldn't reload: " + e.message; }
});

// =================== retirement income ===================
$("rStart").value = P.iso(today + 1);
const NBFC = new Set(["IIFL Finance", "Indostar Capital Finance", "Muthoot Fincorp", "CreditAccess Grameen", "Capri Global", "Piramal Finance",
  "U GRO Capital", "Navi Finserv", "Manba Finance", "Wint Capital (Ambium Finserve)", "Muthoot MCred"]);
const lakh = (x) => (Math.abs(x) >= 1e7 ? "₹" + (x / 1e7).toFixed(2) + " crore" : Math.abs(x) >= 1e5 ? "₹" + (x / 1e5).toFixed(1) + " lakh" : rs(x));
let rLimitsTouched = false, rLast = null;
["rMaxBond", "rMaxIssuer"].forEach((id) => $(id).addEventListener("input", () => (rLimitsTouched = true)));
const WHO_NOTE = {
  parents: "A gift from you to a parent isn't taxed (parents are 'relatives' under section 92 of the Income-tax Act, 2025), and the clubbing rules in section 99 cover a spouse, a son's wife and minor children, not parents. So the interest is taxed as your parents' income. Give each parent their share directly: if one parent passes money to the other, that part is taxed back to the giver.",
  me: "The interest is added to your own income and taxed at your slab. Set your own income below.",
  huf: "An HUF is taxed like an individual but gets no rebate (section 156 is for individuals). If you put your own money into it, section 99(3) taxes the income as yours, so this option assumes the HUF's money came from outside, such as an inheritance. See the Insurance and HUF tab.",
};
function rSync() {
  const dir = document.querySelector("input[name=rdir]:checked").value, who = document.querySelector("input[name=rwho]:checked").value;
  $("rIncomeBox").hidden = dir !== "need";
  $("rCapLabel").textContent = dir === "need" ? "Capital you have (Rs)" : "Capital to invest (Rs)";
  $("rCapHint").textContent = dir === "need" ? "optional, to see the gap" : "including the emergency fund";
  $("rParents").hidden = who !== "parents";
  $("rWhoNote").textContent = WHO_NOTE[who];
}
document.querySelectorAll("input[name=rdir], input[name=rwho]").forEach((e) => e.addEventListener("change", rSync));
$("p1share").addEventListener("input", () => ($("p2share").value = Math.max(0, 100 - Number($("p1share").value))));
$("p2share").addEventListener("input", () => ($("p1share").value = Math.max(0, 100 - Number($("p2share").value))));
rSync();

function rHolders(n) {
  const person = (k) => ({ label: `Parent ${k}`, age: $(`p${k}age`).value, pension: n(`p${k}pension`), other: n(`p${k}other`), deductions: n(`p${k}ded`), share: n(`p${k}share`) / 100 });
  const parents = [person(1), person(2)].filter((p) => p.share > 0);
  const tot = parents.reduce((a, p) => a + p.share, 0) || 1; parents.forEach((p) => (p.share /= tot));
  return {
    parents: parents.length ? parents : [{ ...person(1), share: 1 }],
    me: [{ label: "You", age: "below_60", pension: 0, other: n("rMeIncome"), deductions: 0, share: 1 }],
    huf: [{ label: "HUF", kind: "huf", other: 0, deductions: 0, share: 1 }],
  };
}
function rRead() {
  const n = (id) => Number($(id).value || 0);
  const who = document.querySelector("input[name=rwho]:checked").value;
  const holders = rHolders(n);
  return {
    who, holders, persons: holders[who], efMonths: n("rEfMonths"), efExp: $("rEfExp").value === "" ? null : n("rEfExp"),
    dir: document.querySelector("input[name=rdir]:checked").value, monthly: n("rMonthly"), capital: $("rCapital").value ? n("rCapital") : null,
    years: Math.max(1, Math.min(40, Math.round(n("rYears")) || 25)), growth: n("rGrowth") / 100, keep: document.querySelector("input[name=rend]:checked").value === "keep",
    scss: $("rScss").checked, floor: document.querySelector("input[name=rrisk]:checked").value,
    reinv: $("rReinv").value === "" ? null : n("rReinv") / 100, cash: n("rCash") / 100, start: P.toDay($("rStart").value),
  };
}
// Pick today's bonds for a given amount of bond money. Waiting cash at the cash rate, held to the last maturity,
// so the optimiser prefers bonds that lock in yields for longer.
function rSelect(bondMoney, floor, lim, q) {
  const byId = bondsById();
  const fr = P.ratingRank(floor);
  const elig = Object.values(byId).filter((b) => b.enabled && b.maturity > q.start + 30 && (P.ratingRank(b.rating) ?? 99) <= fr);
  if (bondMoney < 10000 || !elig.length) return { plan: null, live: { int: new Array(q.years + 1).fill(0), prin: new Array(q.years + 1).fill(0), invested: 0, lastMaturity: q.start, wytm: null }, lim };
  const horizon = Math.max(...elig.map((b) => b.maturity));
  const p = P.simpleInputs({ capital: Math.round(bondMoney), start: P.iso(q.start), repayDate: P.iso(horizon), maxBond: lim.maxBond, maxIssuer: lim.maxIssuer,
    cashRate: q.cash, minRating: floor, allowUnverified: false, regime: "new", age: q.persons[0].age });
  const plan = P.buildPlan(highs, catalogue.map(P.bondFromRow), p);
  return { plan, live: R.liveProfile(plan, byId, q.start, q.years + 1), lim };
}
const cfgOf = (q, over = {}) => ({ monthly: q.monthly, years: q.years, growth: q.growth, keep: q.keep, persons: q.persons, scss: q.scss, ...over });
const scssOf = (C, q, scss = q.scss) => (scss ? q.persons.reduce((a, p) => a + (p.kind !== "huf" && p.age !== "below_60" ? Math.min(R.SCSS.cap, p.share * C) : 0), 0) : 0);
function limitsFor(bondMoney) {
  if (rLimitsTouched) return { maxBond: Number($("rMaxBond").value) / 100, maxIssuer: Number($("rMaxIssuer").value) / 100 };
  const l = R.retirementLimits(bondMoney); $("rMaxBond").value = Math.round(l.maxBond * 100); $("rMaxIssuer").value = Math.round(l.maxIssuer * 100); return l;
}
const fallbackYield = () => (bm ? A.gsecAt(bm, 10) : 0.07);
// One full solve: returns capital, monthly income, the simulation and the bonds bought.
function rSolve(q, over = {}) {
  const Q = { ...q, ...over };
  const lim0 = over.lim;
  let EF = Q.dir === "need" ? Q.efMonths * (Q.efExp ?? Q.monthly) : Q.efMonths * (Q.efExp ?? 0);
  let C = Q.dir === "income" ? Q.capital - EF : Q.monthly * 12 / 0.09 * (Q.keep ? 1 : 0.9), sel, r, W = Q.monthly;
  if (Q.dir === "income" && C < 10000) return { fail: true, why: "The emergency fund takes all of the capital, so nothing is left to invest." };
  for (let k = 0; k < 4; k++) {
    const bondMoney = C - scssOf(C, Q);
    sel = rSelect(bondMoney, Q.floor, lim0 || limitsFor(bondMoney), Q);
    r = Q.reinv ?? sel.live.wytm ?? fallbackYield();
    if (Q.dir === "income") {
      W = R.maxIncome(C, sel.live, r, cfgOf(Q));
      if (Q.efExp === null) {          // emergency fund sized on the income itself: settle both together
        for (let j = 0; j < 6; j++) { EF = Q.efMonths * W; C = Math.max(0, Q.capital - EF); W = R.maxIncome(C, sel.live, r, cfgOf(Q)); }
      }
      break;
    }
    const C2 = R.capitalNeeded(sel.live, r, cfgOf(Q));
    if (C2 === null) return { fail: true };
    const done = Math.abs(C2 - C) / C < 0.05; C = C2; if (done) break;
  }
  const sim = R.simulate(C, sel.live, r, cfgOf(Q, { monthly: W }));
  return { Q, C, W, r, sel, sim, EF, total: C + EF };
}

$("rGo").addEventListener("click", () => {
  $("rErr").textContent = "";
  const q = rRead();
  if (q.dir === "need" && !(q.monthly > 0)) { $("rErr").textContent = "Enter the income wanted each month."; return; }
  if (q.dir === "income" && !(q.capital >= 10000)) { $("rErr").textContent = "Enter the capital to invest (at least ₹10,000)."; return; }
  $("rGo").disabled = true; $("rGo").textContent = "Working it out…";
  setTimeout(() => {
    try { const res = rSolve(q); if (res.fail && res.why) throw new Error(res.why); if (res.fail) throw new Error("No amount of capital works with these settings: the income needed grows faster than the money can earn. Lower the yearly raise or the years."); rRender(res); fRender(fSolve(q, res)); drawHuf(); }
    catch (e) { $("rErr").textContent = e.message; console.error(e); }
    finally { $("rGo").disabled = false; $("rGo").textContent = "Make the plan"; }
  }, 20);
});

function rRender(res) {
  rLast = res;
  const { Q: q, C, W, r, sel, sim, EF, total } = res;
  $("rEmpty").hidden = true; $("rOut").hidden = false;
  const plan = sel.plan, live = sel.live, hold = plan ? plan.holdings : [];
  const bondMoney = sim.B, scale = plan ? bondMoney / plan.inputs.capital : 0;
  const maxIss = plan ? Math.max(0, ...[...new Set(hold.map((h) => h.issuer))].map((i) => hold.filter((h) => h.issuer === i).reduce((a, h) => a + h.amount * scale, 0))) : 0;
  const issuers = new Set(hold.map((h) => h.issuer)).size;
  const liveEnd = live.lastMaturity, liveYears = Math.max(0, (liveEnd - q.start) / 365.25);
  const capNote = q.keep ? "with the capital still intact at the end" : `using up the capital over ${q.years} years`;
  const raise = q.growth ? `, rising ${(q.growth * 100).toFixed(1)}% a year,` : "";
  const scssAmt = sim.scssTotal;
  const pf = plan && bm ? A.portfolio(bm, bondsById(), hold.map((h) => ({ ...h, amount: h.amount * scale })), q.start, recovery()) : null;
  // ----- alternatives -----
  const alts = [{ name: "This plan", note: `${{ parents: "your parents' names", me: "your name", huf: "an HUF" }[q.who]}, ${q.floor} and up, ${q.keep ? "capital kept" : "capital used up"}${q.scss ? ", with SCSS" : ""}`, res }];
  const altRun = (name, note, over) => { try { const a = rSolve(q, { lim: sel.lim, ...over }); if (!a.fail) alts.push({ name, note, res: a }); } catch (e) { console.error(e); } };
  altRun(q.keep ? "Use the capital up" : "Keep the capital", q.keep ? `nothing left after ${q.years} years` : "capital intact at the end", { keep: !q.keep });
  if (q.persons.some((p) => p.kind !== "huf" && p.age !== "below_60")) altRun(q.scss ? "Without SCSS" : "SCSS first, then bonds", q.scss ? "all in bonds" : `up to ₹30 lakh each at ${pct(R.SCSS.rate, 1)}, then bonds`, { scss: !q.scss });
  altRun(q.growth ? "Flat income" : "Income rising 4% a year", q.growth ? "same rupees every year" : "keeps pace with RBI's inflation target", { growth: q.growth ? 0 : 0.04 });
  if (q.floor === "AA-") altRun("Bonds rated A and up", "higher yields, weaker issuers", { floor: "A-" });
  if (q.floor !== "AA-") altRun("Bonds rated AA and up", "lower yields, stronger issuers", { floor: "AA-" });
  const WHO_NAME = { parents: ["Gifted to your parents", "taxed as their income"], me: ["In your name", "taxed at your slab"], huf: ["In an HUF", "money from outside it; no rebate"] };
  Object.keys(WHO_NAME).filter((w) => w !== q.who).forEach((w) => altRun(WHO_NAME[w][0], WHO_NAME[w][1], { who: w, persons: q.holders[w] }));
  if (q.who === "parents" && q.persons.length === 2) altRun("All with one parent", "taxed as one parent's income", { persons: [{ ...q.persons[0], share: 1 }] });

  // ----- summary -----
  const yr1 = sim.rows[0];
  let gapLine = "";
  if (q.dir === "need" && q.capital) {
    const canPay = R.maxIncome(Math.max(0, q.capital - EF), sel.live, r, cfgOf(q));
    gapLine = q.capital >= total ? ` You have ${lakh(q.capital)}, which is ${lakh(q.capital - total)} more than that.`
      : ` You have ${lakh(q.capital)}, so the gap is <b>${lakh(total - q.capital)}</b>; on the same terms, ${lakh(q.capital)} pays about ${rs(canPay)} a month.`;
  }
  const head = q.dir === "need"
    ? `To pay <b>${rs(W)} a month after tax</b>${raise} for ${q.years} years, ${capNote}, the plan needs about <b>${lakh(total)}</b>${EF ? `: ${lakh(C)} to invest and a ${lakh(EF)} emergency fund kept aside first` : ""}.${gapLine}`
    : `<b>${lakh(q.capital)}</b> can pay about <b>${rs(W)} a month after tax</b>${raise} for ${q.years} years, ${capNote}${EF ? `, after keeping ${lakh(EF)} aside as an emergency fund` : ""}.`;
  const buyLine = plan ? `Start with ${hold.length} Wint bond${hold.length > 1 ? "s" : ""} from ${issuers} issuer${issuers > 1 ? "s" : ""} rated ${q.floor} or better, ${lakh(plan.metrics.invested * scale)} in all at an average yield of ${pct(plan.metrics.wytm)} before tax${scssAmt ? `, and ${lakh(scssAmt)} in SCSS at ${pct(R.SCSS.rate, 1)}` : ""}. The planner prefers bonds that lock in today's yields for longer, because what the money earns after they mature is the biggest unknown.` : `Today's Wint list has no bonds rated ${q.floor} or better that fit, so this plan rests on SCSS and the assumed yield.`;
  const idle = plan ? bondMoney - plan.metrics.invested * scale : 0;
  const idleLine = idle > bondMoney * 0.02 ? ` ${lakh(idle)} can't go into today's bonds within the spread limits, so the plan assumes it earns the reinvestment yield; raising the limits or the rating range would place it.` : "";
  const whoLine = { parents: "With the money gifted to your parents and held in their names, the interest is taxed as their income.", me: "With the money in your name, the interest is taxed at your slab.", huf: "With the money in an HUF, the interest is taxed as the HUF's income, with no rebate." }[q.who];
  const taxLine = whoLine + " " + (yr1.tax < 1 ? `No tax is due on it in the first year: ${q.persons.length === 2 ? "each parent's" : "the"} income stays within the new regime's rebate.` : `The plan adds about ${rs(yr1.tax)} of tax in the first year (${(yr1.tax / yr1.gross * 100).toFixed(1)}% of its income), already allowed for.`);
  const reinvShare = sim.rows.length ? sim.rows[Math.min(q.years - 1, Math.ceil(liveYears))].poolInt / Math.max(1, sim.rows[Math.min(q.years - 1, Math.ceil(liveYears))].gross) : 0;
  const lowR = Math.max(0.05, r - 0.02);
  const atLow0 = q.dir === "need" ? R.capitalNeeded(sel.live, lowR, cfgOf(q)) : R.maxIncome(C, sel.live, lowR, cfgOf(q));
  const atLow = atLow0 === null ? null : q.dir === "need" ? atLow0 + EF : atLow0;
  const riskLine = `Today's bonds all mature by ${dt(liveEnd)}, so from about year ${Math.ceil(liveYears) + 1} most of the income depends on the assumed ${pct(r)} yield. If yields are 2 points lower then, the plan would ${q.dir === "need" ? `need ${atLow ? lakh(atLow) : "far more"}` : `pay about ${rs(atLow)} a month`}.`;
  $("rSummary").innerHTML = `<h2>Recommended plan</h2><p>${head}</p><p>${buyLine}${idleLine}</p><p>${taxLine}</p><p>${riskLine}</p>`;

  // ----- KPIs -----
  $("rKpis").innerHTML = [
    [q.dir === "need" ? lakh(total) : rs(W), q.dir === "need" ? `capital needed${EF ? ", emergency fund included" : ""}` : "a month after tax"],
    [q.dir === "need" ? (q.capital ? (q.capital >= total ? "+" + lakh(q.capital - total) : "−" + lakh(total - q.capital)) : "–") : lakh(C), q.dir === "need" ? (q.capital ? (q.capital >= total ? "more than needed" : "short of it") : "add your capital to see the gap") : `invested${EF ? `, after a ${lakh(EF)} emergency fund` : ""}`],
    [plan ? pct(plan.metrics.wytm) : "–", "yield on today's bonds"],
    [pct(r), "assumed yield after they mature"],
    [dt(liveEnd), "last of today's bonds matures"],
    [String(issuers), `issuers; the largest holds ${pct(maxIss / C, 0)} of the money`],
  ].map(([v, l]) => `<div><div class="v small num">${v}</div><div class="l">${l}</div></div>`).join("");

  // ----- chart -----
  const rows = sim.rows, Wd = 860, H = 280, L = 64, Rr = 12, T = 12, B = 30;
  const maxV = Math.max(...rows.map((x) => Math.max(x.gross, x.need + x.tax))) * 1.08 || 1;
  const bw = (Wd - L - Rr) / rows.length, X = (i) => L + i * bw, Y = (v) => H - B - v / maxV * (H - B - T);
  let svg = `<svg viewBox="0 0 ${Wd} ${H}" width="100%" style="min-width:620px" role="img" aria-label="Income by year">`;
  for (let k = 0; k <= 4; k++) { const v = maxV * k / 4; svg += `<line x1="${L}" x2="${Wd - Rr}" y1="${Y(v)}" y2="${Y(v)}" stroke="#ece9e1"/><text x="${L - 6}" y="${Y(v) + 3}" font-size="10" text-anchor="end" fill="#8a94a3">${lakh(v)}</text>`; }
  rows.forEach((x, i) => {
    let y0 = H - B; const seg = (v, c) => { const h = v / maxV * (H - B - T); svg += `<rect x="${X(i) + 1.5}" y="${y0 - h}" width="${bw - 3}" height="${h}" fill="${c}"/>`; y0 -= h; };
    seg(x.liveInt, "#14324f"); seg(x.scssInt, "#1f6f6b"); seg(x.poolInt, "#b9c6d4");
    if (i % Math.ceil(rows.length / 13) === 0) svg += `<text x="${X(i) + bw / 2}" y="${H - B + 13}" font-size="10" text-anchor="middle" fill="#8a94a3">Y${i + 1}</text>`;
  });
  svg += `<polyline fill="none" stroke="#b7791f" stroke-width="2.5" points="${rows.map((x, i) => `${X(i) + bw / 2},${Y(x.need + x.tax)}`).join(" ")}"/>`;
  $("rChart").innerHTML = svg + "</svg>";
  const yLive = rows.findIndex((x) => x.liveShare < 0.5);
  $("rChartWhy").textContent = `Dark bars are interest from the bonds you can buy today; pale bars are money assumed to be reinvested at ${pct(r)} once those bonds mature (and any money they couldn't take). `
    + (yLive >= 0 ? `By year ${yLive + 1}, less than half the money is still in today's bonds. ` : "")
    + (sim.liquidityGap > 1 ? `In the early years the income needs ${lakh(sim.liquidityGap)} more than the interest and maturities bring in, so that much should sit in short bonds or a liquid fund at the start. ` : "")
    + `Where bars rise above the line, the surplus is reinvested.`;

  // ----- alternatives table -----
  $("rAltNote").textContent = q.dir === "need" ? "capital needed for the same income" : "income from the same capital";
  $("rAlt").innerHTML = `<tr><th>Plan</th><th class=r>${q.dir === "need" ? "Capital needed" : "A month after tax"}</th><th class=r>Yield today</th><th class=r>Issuers</th><th class=r>Expected credit loss</th><th class=r>Tax, year 1</th></tr>` +
    alts.map((a, i) => {
      const p = a.res.sel.plan, sc = p ? a.res.sim.B / p.inputs.capital : 0;
      const el = p && bm ? A.portfolio(bm, bondsById(), p.holdings.map((h) => ({ ...h, amount: h.amount * sc })), q.start, recovery()).elRupees : 0;
      const diff = i === 0 ? "" : q.dir === "need" ? `<div class="src">${a.res.total >= total ? "+" : "−"}${lakh(Math.abs(a.res.total - total))}</div>` : `<div class="src">${a.res.W >= W ? "+" : "−"}${rs(Math.abs(a.res.W - W))}</div>`;
      return `<tr${i === 0 ? ' class="shown"' : ""}><td><b>${esc(a.name)}</b><div class="src">${esc(a.note)}</div></td><td class="r num">${q.dir === "need" ? lakh(a.res.total) : rs(a.res.W)}${diff}</td>
        <td class="r num">${p ? pct(p.metrics.wytm) : "–"}</td><td class="r num">${p ? new Set(p.holdings.map((h) => h.issuer)).size : 0}</td><td class="r num">${rs(el)}</td><td class="r num">${rs(a.res.sim.rows[0].tax)}</td></tr>`;
    }).join("");

  // ----- sensitivity -----
  const rs6 = [0.06, 0.07, 0.08, 0.09, 0.10];
  if (!rs6.some((x) => Math.abs(x - r) < 0.0005)) rs6.push(r); rs6.sort((a, b) => a - b);
  $("rSens").innerHTML = `<tr><th>Yield after today's bonds mature</th><th class=r>${q.dir === "need" ? "Capital needed, kept intact" : "A month, capital kept"}</th><th class=r>${q.dir === "need" ? "Capital needed, used up" : "A month, capital used up"}</th></tr>` +
    rs6.map((y) => {
      const f = (keep) => { const c = cfgOf(q, { keep }); const v = q.dir === "need" ? R.capitalNeeded(live, y, c) : R.maxIncome(C, live, y, c); return v === null ? "not possible" : q.dir === "need" ? lakh(v + EF) : rs(v); };
      return `<tr${Math.abs(y - r) < 0.0005 ? ' class="shown"' : ""}><td>${pct(y)}${Math.abs(y - r) < 0.0005 ? " (assumed)" : ""}</td><td class="r num">${f(true)}</td><td class="r num">${f(false)}</td></tr>`;
    }).join("");

  // ----- what to buy -----
  $("rBuyNote").textContent = plan ? `scaled to ${lakh(bondMoney)} of bond money; Wint's live offers on ${dt(P.toDay(readOn || P.iso(today)))}` : "";
  $("rBuy").innerHTML = plan ? `<tr><th>Bond</th><th>Rating</th><th class=r>Amount</th><th class=r>Yield</th><th>Matures</th><th>Pays</th><th></th></tr>` +
    hold.map((h) => `<tr><td><b>${esc(h.issuer)}</b><div class="src">${h.isin ? esc(h.isin) : "ISIN not matched"}</div></td><td>${chip(h.rating)}</td><td class="r num">${rs(Math.round(h.amount * scale / 1000) * 1000)}</td>
      <td class="r num">${pct(h.ytm)}</td><td>${dt(h.maturity)}</td><td>${esc(h.frequency)}</td><td>${h.url ? `<a href="${esc(h.url)}" target="_blank" rel="noopener">Open on Wint</a>` : ""}</td></tr>`).join("")
    + (scssAmt ? `<tr><td><b>Senior Citizens Savings Scheme</b><div class="src">post office or bank, 5 years</div></td><td><span class="chip r-aa">Government</span></td><td class="r num">${rs(scssAmt)}</td><td class="r num">${pct(R.SCSS.rate)}</td><td>${dt(P.addMonths(q.start, 60))}</td><td>quarterly</td><td></td></tr>` : "")
    : `<tr><td>No live bonds fit these settings.</td></tr>`;
  if (EF) $("rBuy").innerHTML += `<tr><td><b>Emergency fund</b><div class="src">${q.efMonths} months of ${rs(q.efExp ?? W)}; savings account, sweep FD or liquid fund</div></td><td></td><td class="r num">${rs(EF)}</td><td class="r num">${pct(q.cash)}</td><td>kept aside</td><td>not used for income</td><td></td></tr>`;

  // ----- tax -----
  const names = q.persons.map((p) => p.label);
  $("rTax").innerHTML = `<tr><th></th><th class=r>Plan income</th><th class=r>Tax without the plan</th><th class=r>Tax with it</th><th class=r>Added by the plan</th><th>Cheaper regime</th></tr>` +
    yr1.perPerson.map((x, i) => `<tr><td>${names[i]}<div class="src">${q.persons[i].kind === "huf" ? "no rebate" : q.persons[i].age === "below_60" ? "below 60" : q.persons[i].age === "60_to_80" ? "senior, 60 to 79" : "super senior, 80+"}</div></td><td class="r num">${rs(x.interest + x.scss)}</td><td class="r num">${rs(x.without)}</td><td class="r num">${rs(x.withPlan[x.regime])}</td><td class="r num">${rs(x.added)}</td><td>${x.regime === "new" ? "New" : "Old"}<div class="src">new ${rs(x.withPlan.new)} · old ${rs(x.withPlan.old)}</div></td></tr>`).join("");
  $("rTaxWhy").textContent = `Tax year ${P.taxYearLabel(P.taxYearOf(q.start))} rules, 4% cess included. Pension gets the standard deduction (₹75,000 new, ₹50,000 old). Seniors' ₹50,000 deduction for deposit interest applies only in the old regime and only to bank, co-operative bank and post office deposits such as SCSS, not to company bonds. The new regime has the same slabs at every age; the old regime starts tax at ₹3 lakh for 60 to 79 and ₹5 lakh for 80 and over.`;

  // ----- risks -----
  const elPct = pf && bondMoney ? pf.elRupees / bondMoney : 0;
  const allNbfc = hold.length && hold.every((h) => NBFC.has(h.issuer));
  const real = q.growth ? null : W / 1.04 ** q.years;
  const items = [
    `<b>Reinvestment.</b> Today's Wint bonds rated ${q.floor} or better run ${liveYears.toFixed(1)} years at most. The other ${Math.max(0, q.years - liveYears).toFixed(0)} years assume the money finds bonds yielding ${pct(r)}. The table above shows what lower yields would mean; checking each year and rebuilding the ladder as bonds mature is part of the plan.`,
    pf ? `<b>Credit.</b> On CRISIL's long-run default rates and a ${recovery()}% recovery, expected losses on today's bonds come to about ${rs(pf.elRupees)} (${pct(elPct, 2)}). That is an average: if the largest issuer here defaulted, up to ${lakh(maxIss * (1 - recovery() / 100))} could be lost.` : "",
    allNbfc ? `<b>One sector.</b> Every issuer in this plan is a lending company (an NBFC), so a shock to that sector would hit them together. Spreading across more issuers doesn't remove this.` : "",
    `<b>Getting the bonds, and selling them.</b> Wint's offer cards don't show how much of each bond is on sale, so a large order may not fill in one go. These bonds trade thinly; selling before maturity depends on finding a buyer, possibly at a discount.`,
    real ? `<b>Inflation.</b> A flat ${rs(W)} a month would buy what about ${rs(real)} buys today after ${q.years} years, at RBI's 4% target. The "income rising 4% a year" row shows the capital that would keep pace.` : `<b>Inflation.</b> The income rises ${(q.growth * 100).toFixed(1)}% a year; actual inflation may differ from that.`,
    `<b>Whose name.</b> ${WHO_NOTE[q.who]} The alternatives table shows the other two options. A CA should confirm the gift and ownership set-up before money moves.`,
    EF ? `<b>Emergency fund.</b> ${lakh(EF)} (${q.efMonths} months) is kept aside at about ${pct(q.cash)} and not counted as income; its interest is left in it so it keeps up with expenses.` : "",
    `<b>Tax rules.</b> Worked out on ${P.taxYearLabel(P.taxYearOf(q.start))} rules for the whole period; budgets change them. Issuers deduct 10% TDS once their interest to one person passes ₹10,000 in a year; a person with no tax due can give the issuer a no-TDS declaration (Form 15H for seniors), otherwise the excess comes back as a refund after filing.`,
    sim.liquidityGap > 1 ? `<b>Cash in the early years.</b> Using the capital up means drawing on it before today's bonds mature: about ${lakh(sim.liquidityGap)} should be kept in short bonds or a liquid fund at the start.` : "",
    `<b>How it's calculated.</b> Yearly steps from ${dt(q.start)}. Money from maturing bonds is assumed reinvested from mid-year; income is treated as arriving evenly. For month-by-month timing of the first years, use the bond ladder planner.`,
    `<b>Sources.</b> Bond yields, ratings and maturities: Wint Wealth's public pages, read ${dt(P.toDay(readOn || P.iso(today)))}. SCSS: <a href="${R.SCSS.urlRate}" target="_blank" rel="noopener">${pct(R.SCSS.rate, 1)} for ${esc(R.SCSS.period)}</a> (${esc(R.SCSS.announced)}), <a href="${R.SCSS.urlRules}" target="_blank" rel="noopener">₹30 lakh limit and 5-year term</a> (SBI). Default rates: CRISIL FY16-26 study; recovery: IIM Bangalore study for IBBI; G-sec yields: CCIL. All with dates on the Sources and method tab.`,
  ].filter(Boolean);
  $("rRisks").innerHTML = `<ul class="risklist">${items.map((x) => `<li>${x}</li>`).join("")}</ul>`;

  // ----- year by year -----
  $("rYearsTable").innerHTML = `<tr><th>Year</th><th class=r>Today's bonds</th><th class=r>SCSS</th><th class=r>Reinvested</th><th class=r>Tax</th><th class=r>Income taken</th><th class=r>Added (taken from) capital</th><th class=r>Capital at year end</th><th class=r>Still in today's bonds</th></tr>` +
    rows.map((x) => `<tr><td>${x.t + 1}<div class="src">${mon(P.addMonths(q.start, 12 * x.t))} to ${mon(P.addMonths(q.start, 12 * x.t + 11))}</div></td><td class="r num">${rs(x.liveInt)}</td><td class="r num">${rs(x.scssInt)}</td><td class="r num">${rs(x.poolInt)}</td><td class="r num">${rs(x.tax)}</td><td class="r num">${rs(x.need)}</td><td class="r num ${x.drawn < 0 ? "neg" : ""}">${rs(x.drawn)}</td><td class="r num">${rs(x.capital)}</td><td class="r num">${pct(x.liveShare, 0)}</td></tr>`).join("");
}
$("rCsv").addEventListener("click", () => {
  if (!rLast) return;
  const h = ["year", "from_todays_bonds", "scss", "reinvested", "tax", "income_taken", "added_or_drawn", "capital_end", "share_in_todays_bonds"];
  const lines = [h.join(",")].concat(rLast.sim.rows.map((x) => [x.t + 1, x.liveInt, x.scssInt, x.poolInt, x.tax, x.need, x.drawn, x.capital, x.liveShare].map((v) => (typeof v === "number" ? v.toFixed(2) : v)).join(",")));
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" })); a.download = "retirement-plan.csv"; a.click();
});

// =================== term cover ===================
const lakhOr = (x) => (x >= 1e7 ? "₹" + (x / 1e7).toFixed(2) + " crore" : x >= 1e5 ? "₹" + (x / 1e5).toFixed(1) + " lakh" : rs(x));
const termIds = ["tSupport", "tYears", "tInfl", "tRate", "tDebts", "tGoals", "tAssets", "tExisting", "tIncome", "tOwn", "tWork", "tGrow"];
termIds.forEach((id) => $(id).addEventListener("input", drawTerm));
function drawTerm() {
  const n = (id) => Number($(id).value || 0);
  const x = { support: n("tSupport"), supportYears: n("tYears"), inflation: n("tInfl") / 100, rate: n("tRate") / 100, debts: n("tDebts"), goals: n("tGoals"),
    assets: n("tAssets"), existing: n("tExisting"), income: n("tIncome"), ownShare: n("tOwn") / 100, workYears: n("tWork"), incomeGrowth: n("tGrow") / 100 };
  const t = R.termCover(x);
  $("tOut").innerHTML = `<h2>Cover suggested</h2>
    <div class="kpis" style="grid-template-columns:1fr 1fr"><div><div class="v">${lakhOr(t.needs)}</div><div class="l">needs method</div></div><div><div class="v">${x.income ? lakhOr(t.hlv) : "–"}</div><div class="l">income method${x.income ? "" : " (add your income)"}</div></div></div>
    <p class="why">Needs method: today's value of ${rs(x.support)} a year for ${x.supportYears} years, rising ${pct(x.inflation, 1)} a year and discounted at ${pct(x.rate)}, is ${lakhOr(t.support)}; plus ${rs(x.debts + x.goals)} of loans and goals, minus ${rs(x.assets)} already set aside and ${rs(x.existing)} of cover you have.</p>
    <p class="why">${x.income ? `Income method: today's value of the ${pct(1 - x.ownShare, 0)} of your income that would go to others, for ${x.workYears} years rising ${pct(x.incomeGrowth, 1)} a year, is ${lakhOr(t.hlvGross)}, less existing cover.` : "The income method needs your yearly income."} The two answer different questions: the needs method is what your dependants would lose, the income method is a ceiling on what your earnings justify. Insurers set the most they will offer from your income and age, so with a small income today the cover on offer may be lower than either figure.</p>
    <p class="hint">Discount rate default: the 10-year government bond yield from CCIL on ${dt(P.toDay(bm.gsec.as_of))}. This page uses no premium quotes; get them from insurers directly.</p>`;
}
$("tFromPlan").addEventListener("click", () => {
  if (!rLast) { $("tOut").insertAdjacentHTML("afterbegin", `<p class="err">Make a retirement plan first.</p>`); return; }
  const q = rLast.Q;
  $("tSupport").value = Math.round(rLast.W * 12); $("tYears").value = q.years; $("tInfl").value = (q.growth * 100).toFixed(1);
  $("tAssets").value = q.capital || 0; drawTerm();
});
function drawLifeNotes() {
  $("lifeNotes").innerHTML = `<h2>Life insurance, briefly</h2><div class="guide">
  <p><b>Term cover is pure protection.</b> It pays only on death, and the payout is tax-free. Plans that mix cover with saving (endowment, money-back, ULIP) cost more for the same cover; compare the return in their benefit illustration with the bond yields in this planner before buying one.</p>
  <p><b>Who needs it here.</b> Cover is for someone whose income others depend on. If the retirement money is already with your parents, your death wouldn't take it away; cover matters for whatever you still plan to add to it, and for anyone else who depends on you. Retired parents with no dependants usually need health cover more than life cover (a planning view, not a rule).</p>
  <p><b>Tax.</b> Premiums cut tax only in the old regime, within its ₹1.5 lakh limit (section 80C of the 1961 Act). For savings policies issued on or after 1 April 2023, maturity money is tax-free only while yearly premiums across them stay within ₹5 lakh (ULIPs: ₹2.5 lakh); death benefits stay exempt. Source: <a href="https://www.incometaxindia.gov.in/documents/20117/42998/Taxation-of-Life-Insurance-Policies_2026-01-06_06-26-46_8485b8_en.pdf/c07ca1c4-f304-d904-0833-ce25fe6df097" target="_blank" rel="noopener">Income Tax Department, Taxation of life insurance policies</a>.</p>
  <p><b>Emergency fund first.</b> The retirement plan keeps six months of expenses aside in a savings account, sweep FD or liquid fund before anything goes into bonds, because these bonds are hard to sell quickly. You can change the months on the Retirement income tab.</p></div>`;
}

// =================== HUF guide ===================
function drawHuf() {
  const L = (u, t) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`;
  const src = {
    surjit: L("https://bnblegal.com/landmark/surjit-lal-chhabda-v-commissioner-of-income-tax-bombay/", "Surjit Lal Chhabda v. CIT, Supreme Court, 6 Oct 1975"),
    modi: L("https://www.legalauthority.in/judgement/narendrakumar-j-modi-vs-commissioner-of-income-tax-gujarat-ii-ahmedabad-33034", "Narendrakumar J. Modi v. CIT, Supreme Court, 4 Aug 1976"),
    sujata: L("https://www.livelaw.in/women-can-be-karta-of-a-hindu-undivided-family-delhi-high-court-read-judgment", "Sujata Sharma, Delhi High Court"),
    s99: L("https://eztax.in/income-tax-act-2025/section-99", "section 99(3), Income-tax Act, 2025"),
    s92: L("https://eztax.in/income-tax-act-2025/section-92", "section 92"),
    s156: L("https://www.incometaxindia.gov.in/w/section-156-88", "section 156"),
    huftax: L("https://upstox.com/news/personal-finance/tax/huf-tax-planning-for-tax-year-2026-27-no-rebate-allowed-no-change-in-tax-regime-key-points/article-199904/", "HUF slabs for tax year 2026-27"),
  };
  const cmp = (() => {
    const I = rLast ? rLast.sim.rows[0].gross : 666000;
    const huf = R.addedTax({ kind: "huf", other: 0 }, I, 0).added, one = R.addedTax({ age: "60_to_80", pension: 0, other: 0 }, I / 2, 0).added * 2;
    return { I, huf, one };
  })();
  $("hufGuide").innerHTML = `<h2>An investment HUF with you as Karta</h2><div class="guide">
  <p>A Hindu Undivided Family is taxed as a separate person, so income it earns doesn't add to any member's own income. Whether that helps depends on three things: whether you can form one, who runs it, and where its money comes from. Statements marked <span class="interp">like this</span> are this page's reading of the law; a chartered accountant, and for the deed a lawyer, should confirm them before you act.</p>

  <h3>Your goal, and the two routes to it</h3>
  <p>You want the HUF to manage the family's investments for passive income and retirement for your immediate family. There are two ways to get an HUF that covers them, and they differ in who can be in it and who runs it.</p>
  <ul class="risklist">
    <li><b>Your father's family HUF (possible now).</b> You, your parents and any siblings are already a joint family by birth and marriage; it needs a deed, PAN and money of its own to work as a taxpayer. Your father would normally be Karta; you could act as Karta only if he and every other member agree (Supreme Court, below). <span class="interp">This is the only route that puts your parents inside the HUF.</span></li>
    <li><b>Your own HUF (after you marry).</b> You would be Karta as its head, with your wife and any children as members. <span class="interp">Your parents would not be members of it, though they could leave money to it by will.</span></li>
  </ul>

  <h3>Can you form one of your own now?</h3>
  <p>An HUF can't be set up by agreement. The Supreme Court called the joint family "a creature of law" that "cannot be created by act of parties", apart from adoption; people become members by birth, marriage or adoption (${src.surjit}). The same judgment notes that one male with female members, such as his wife, can make up a joint family.</p>
  <p class="interp">So, on this reading, you can't start an HUF of your own while you are unmarried. Your own HUF would begin when you marry (you and your wife, then any children). Until then you are a member (a coparcener) of your father's family.</p>

  <h3>Who can be Karta?</h3>
  <p>By custom the Karta is the senior-most coparcener, so while your father is alive and in the same HUF he would normally be its Karta. The Supreme Court has accepted that "a junior member of the family can, with the consent of all the other members, act as a karta" (${src.modi}). Since the 2005 amendment to the Hindu Succession Act daughters are coparceners by birth, and the Delhi High Court held that the eldest female coparcener can be Karta (${src.sujata}).</p>
  <p class="interp">For your father's HUF, you could act as Karta only if he and every other member agree. In your own HUF after marriage you would be Karta as its head.</p>

  <h3>The tax catch: where the money comes from</h3>
  <ul class="risklist">
    <li><b>Your own money.</b> If you turn your own property into HUF property, the Act treats you as having transferred it and taxes the income from it as yours (${src.s99}, which replaced section 64(2) of the 1961 Act). <span class="interp">Putting your own savings into the HUF therefore saves no tax; most commentators read a member's gift of his own money as such a conversion.</span></li>
    <li><b>Gifts from others.</b> For an HUF, a "relative" means only its own members (${src.s92}(5)(g)(ii)), so gifts from anyone else above ₹50,000 in a year are taxed as the HUF's income.</li>
    <li><b>Inheritance.</b> Money received "under a will or by way of inheritance" isn't taxed as a gift (${src.s92}(3)(c)). <span class="interp">If your parents leave the retirement money to your HUF by will, the HUF would receive it tax-free and, since it was never your own money, the clubbing rule shouldn't apply. This is the usual way an HUF gets a corpus that works for it.</span></li>
    <li><b>No rebate.</b> The ₹12 lakh rebate is for resident individuals only (${src.s156}); an HUF pays tax from ₹4 lakh in the new regime (${src.huftax}). On about ${rs(cmp.I)} of interest a year, an HUF would pay ${rs(cmp.huf)}; split between two parents with no other income, the tax is ${rs(cmp.one)}.</li>
  </ul>

  <h3>What it takes, once it fits</h3>
  <ol>
    <li>A declaration or deed naming the Karta, the members and the source of the first money, on stamp paper as Maharashtra's rules require.</li>
    <li>A PAN in the HUF's name, applied for and signed by the Karta.</li>
    <li>A bank account and a demat or broker account in the HUF's name; check whether Wint Wealth opens accounts for HUFs before planning on it.</li>
    <li>A corpus from a source that works (see above), with the paper trail kept: the will, the gift deed or the bank transfers.</li>
    <li>A tax return every year in the HUF's own name, filed by the Karta.</li>
  </ol>

  <h3>How this fits your plan</h3>
  <p class="interp">For your parents' income now, a gift to each parent is simpler and, on today's rules, pays less tax than an HUF: gifts to parents aren't taxed, the clubbing rules don't reach parents, and each parent gets the ₹12 lakh rebate. The HUF earns its place as the family's long-term investment vehicle: it is a separate taxpayer with its own slabs, it keeps the family's investments in one place under one manager.  The cleanest way to fund it is money that was never a member's own, such as an inheritance or a will in its favour. The planner's "In an HUF" comparison on the Retirement income tab shows the tax for that case.</p>

  <h3>Where a CA or lawyer should confirm</h3>
  <ul class="risklist"><li>Drafting the HUF deed and the stamp duty on it.</li><li>Whether your father would let you act as Karta of the family HUF, if you want that route before marriage.</li><li>Whether a particular gift or transfer into the HUF is caught by section 99(3).</li><li>The gift deeds to your parents and the wording of their wills.</li><li>Whether Wint Wealth, or the broker you use, accepts HUF accounts.</li></ul>
  </div>`;
}

// =================== sources ===================
function drawSources() {
  const L = (u, t) => `<a href="${u}" target="_blank" rel="noopener">${esc(t)}</a>`;
  const rows = [
    ["Bond yields, ratings, maturities", `${catalogue.length} bonds`, L("https://www.wintwealth.com/bonds/", "Wint Wealth public bond pages"), dt(P.toDay(readOn)), "Refresh all data"],
    ["Government bond curve", `10-year ${pct(A.gsecAt(bm, 10))}`, L(bm.gsec.url, "CCIL tenor-wise indicative yields"), dt(P.toDay(bm.gsec.as_of)), "Refresh all data"],
    ["SCSS rate", `${pct(R.SCSS.rate, 1)}, ${R.SCSS.period}`, L(R.SCSS.urlRate, R.SCSS.announced), dt(P.toDay(bm.scss?.checked_on || bm.gsec.as_of)), "Refresh all data (reset each quarter)"],
    ["SCSS limit and term", "₹30 lakh, 5 years", L(R.SCSS.urlRules, "SBI scheme page"), dt(P.toDay("2026-12-23")), "By hand when the rules change"],
    ["Bank FD rate", `${pct(bm.fd.rate_pct / 100)}`, L(bm.fd.url, bm.fd.label), dt(P.toDay(bm.fd.as_of)), "Refresh all data"],
    ["Equity return (history, not a forecast)", `5 years ${pct(bm.equity.cagr_5y_pct / 100)}; since 1995 ${pct(bm.equity.cagr_since_inception_pct / 100)}`, L(bm.equity.url, "NSE Nifty 50 factsheet, total return index"), dt(P.toDay(bm.equity.as_of)), "Refresh all data (monthly factsheet)"],
    ["Equity gains tax", `${bm.ltcg.rate_pct}% above ${rs(bm.ltcg.exempt)} a year; ${bm.ltcg.stcg_pct}% if held under a year`, L(bm.ltcg.url, bm.ltcg.law), dt(P.toDay(bm.tax_rules.checked_on)), "By hand after each Budget"],
    ["Bank deposit insurance", "₹5 lakh per depositor per bank", L("https://website.rbi.org.in/en/web/rbi/-/press-releases/deposit-insurance-and-credit-guarantee-corporation-dicgc-increases-the-insurance-coverage-for-depositors-in-all-insured-banks-to-%E2%82%B9-5-lakh-49330", "RBI press release on DICGC cover"), "4 Feb 2020", "When the limit changes"],
    ["Default rates by rating", "1 to 3 years", L(bm.default_rates.url, "CRISIL default study to FY2026"), "FY2026 study", "Yearly, when CRISIL publishes"],
    ["Recovery after default", `${bm.recovery.default_recovery_pct}%`, L(bm.recovery.url, "IIM Bangalore study for IBBI"), "22 May 2025", "When a newer study appears"],
    ["Inflation target", `${bm.inflation_target.pct}% (${bm.inflation_target.band})`, L(bm.inflation_target.url, `Government, ${bm.inflation_target.period}`), dt(P.toDay(bm.inflation_target.checked_on)), "When the target is reset"],
    ["Tax slabs, rebate, gifts, clubbing", `Tax year ${bm.tax_rules.year}`, L("https://www.incometaxindia.gov.in/w/section-156-88", bm.tax_rules.law), dt(P.toDay(bm.tax_rules.checked_on)), "By hand after each Budget"],
  ];
  $("sourcesPanel").innerHTML = `<h2>Sources, dates and what refreshes</h2>
    <div class="scroll"><table class="t"><tr><th>Figure</th><th>Value used</th><th>Source</th><th>Checked</th><th>Updated by</th></tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table></div>
      <h3>Family portfolio</h3>
  <p>The family plan splits the money into a safe part, sized at a set number of years of income and held in SCSS (if ticked), then Wint bonds and bank FDs in the share you set, and an equity part in a Nifty 50 index fund. Each year the safe part earns its blended yield and pays the income and its tax; equity moves by the equity return; and in a year equity rose, enough is sold to bring the safe part back to the set number of years of next year's income. Equity is not sold in a year it fell unless the safe part would run dry. Gains are taxed at 12.5% above ₹1.25 lakh per holder per year; unused basic exemption isn't set off against them, which slightly overstates the tax. The emergency fund sits outside and is never used. Capital needed is the least money that never runs dry and, if you keep the capital, ends with the starting amount. Fund costs are not deducted from the equity return.</p>
  <h3>Retirement income</h3>
  <p>The Retirement income tab works both ways: from the monthly income wanted to the capital needed, and from the capital you have to the income it can pay. It runs in yearly steps for as many years as you set. In the first years the income comes from the Wint bonds the optimiser picks today, held to maturity at the dates and coupons on Wint's pages. Those bonds mature within a few years, so money from them, and any money they couldn't take within the spread limits, is assumed to earn a reinvestment yield you can change (by default, today's yield on the plan). The sensitivity table shows the result at 6% to 10%. When picking today's bonds, the optimiser holds waiting cash at the cash rate until the last maturity, so it prefers bonds that lock in yields for longer.</p>
  <p>Tax is worked out per person each year: pension gets the standard deduction, the old regime uses the senior (60 to 79) and super senior (80 and over) exemption limits and the ₹50,000 deduction for bank and post office deposit interest (it doesn't cover company bonds), and each person gets whichever regime costs less. The tax counted is what the plan adds on top of their other income. Splitting the money between two people only works if each invests their own money; income from money one spouse gives the other is added back to the giver's income. The optional SCSS step puts up to ₹30 lakh per person aged 60 or more in the Senior Citizens Savings Scheme at 8.2% for 5 years, then treats that money like any other. Spread limits tighten as the amount grows (60% per issuer under ₹2 lakh, 40% under ₹10 lakh, 25% under ₹50 lakh, 20% above), and you can change them.</p>
`;
}

// ---------- start (after every declaration above) ----------
try {
  const [h] = await Promise.all([loadHighs({ locateFile: (f) => new URL(f, import.meta.url).href }), loadData()]);
  highs = h;
  $("rGo").disabled = false; $("rGo").textContent = "Make the plan";
} catch (e) { $("rErr").textContent = "Couldn't load: " + e.message; console.error(e); }


// =================== family portfolio ===================
function fParts(q, res, safeAmt) {
  const caps = q.scss ? q.persons.reduce((a, p) => a + (p.kind !== "huf" && p.age !== "below_60" ? R.SCSS.cap : 0), 0) : 0;
  const scss = Math.min(safeAmt, caps);
  const share = Math.min(100, Math.max(0, Number($("fBondShare").value))) / 100;
  const bonds = (safeAmt - scss) * share, fd = safeAmt - scss - bonds;
  const bondY = res.sel.live.wytm ?? res.r, fdY = Number($("fFd").value) / 100;
  return { scss, bonds, fd, bondY, fdY, y: F.blend([{ amount: scss, rate: R.SCSS.rate }, { amount: bonds, rate: bondY }, { amount: fd, rate: fdY }]) || fdY };
}
// The safe part's blend (SCSS, then bonds and FDs) depends on how big the safe part is, which depends
// on the answer; so each solve is repeated until the blend stops moving.
function fCfg(q, res, over, safeAmt) {
  const eqOn = $("fEq").checked && over.eqShare !== 0;
  const safeYears = Math.max(1, Number($("fSafeYears").value) || 5);
  const parts = fParts(q, res, safeAmt);
  return { monthly: q.monthly, years: q.years, growth: q.growth, keep: q.keep, persons: q.persons, safeYield: parts.y,
    eqReturn: Number($("fEqRet").value) / 100, safeYears, eqShare: eqOn ? null : 0, parts, ...over };
}
function fRun(q, res, over = {}) {
  const eqOn = $("fEq").checked && over.eqShare !== 0;
  const safeYears = Math.max(1, Number($("fSafeYears").value) || 5);
  const safeOf = (C, W) => (eqOn ? Math.min(C, W * 12 * safeYears) : C);
  // emergency fund: months x expenses, where expenses default to the income itself
  const efOf = (W) => q.efMonths * (q.efExp ?? W);
  let W = q.dir === "need" ? q.monthly : res.W, EF = efOf(W);
  let C = q.dir === "need" ? res.C : Math.max(0, q.capital - EF), cfg;
  for (let i = 0; i < 10; i++) {
    cfg = fCfg({ ...q, monthly: W }, res, over, safeOf(C, W));
    if (q.dir === "need") { const C2 = F.capitalNeededFamily(cfg); if (C2 === null) return null; const done = Math.abs(C2 - C) < 1; C = C2; if (done) break; }
    else { const W2 = F.maxIncomeFamily(C, cfg); EF = efOf(W2); C = Math.max(0, q.capital - EF); const done = Math.abs(W2 - W) < 0.5; W = W2; if (done) break; }
  }
  cfg = { ...cfg, monthly: W };
  return { C, W, EF, total: C + EF, cfg, safe: safeOf(C, W), sim: F.simulateFamily(C, cfg) };
}
function fSolve(q, res) {
  const base = fRun(q, res);
  const eqR = Number($("fEqRet").value) / 100;
  const cases = [
    ["This plan", `equity returns ${pct(eqR)} a year`, base],
    ["Equity returns 4 points less", `${pct(eqR - 0.04)} a year`, fRun(q, res, { eqReturn: eqR - 0.04 })],
    ["Equity falls 30% in year 1", `then ${pct(eqR)} a year (a test case, not a forecast)`, fRun(q, res, { eqReturn: [-0.30, eqR] })],
    ["Both of those", "a 30% fall, then 4 points less", fRun(q, res, { eqReturn: [-0.30, eqR - 0.04] })],
    ["No equity", "all in SCSS, FDs and bonds", fRun(q, res, { eqShare: 0 })],
  ];
  return { q, res, base, cases };
}
function fRender(f) {
  const { q, res, base, cases } = f;
  if (!base) { $("fSummary").innerHTML = `<h2>Family portfolio</h2><p>No amount of capital works with these settings.</p>`; return; }
  const lak = (x) => (x >= 1e7 ? "₹" + (x / 1e7).toFixed(2) + " crore" : x >= 1e5 ? "₹" + (x / 1e5).toFixed(1) + " lakh" : rs(x));
  const p = base.cfg.parts, safe = base.safe, eq = base.C - safe, k = 1;
  const noEq = cases[4][2];
  const raise = q.growth ? `, rising ${(q.growth * 100).toFixed(1)}% a year,` : "";
  const end = q.keep ? "with the capital still there at the end" : `using the capital up over ${q.years} years`;
  const head = q.dir === "need"
    ? `To pay <b>${rs(base.W)} a month after tax</b>${raise} for ${q.years} years, ${end}, the family portfolio needs about <b>${lak(base.total)}</b>.`
    : `<b>${lak(q.capital)}</b> can pay about <b>${rs(base.W)} a month after tax</b>${raise} for ${q.years} years, ${end}.`;
  const eqLine = eq > 1 ? `${lak(safe)} (${base.cfg.safeYears} years of income) sits in safe holdings earning about ${pct(base.cfg.safeYield)} and pays the income; ${lak(eq)} goes into a Nifty 50 index fund, sold each good year to top the safe part back up. ${q.dir === "need" ? `Without equity the same income needs ${noEq ? lak(noEq.total) : "more than any amount"}.` : `Without equity the same money pays ${noEq ? rs(noEq.W) : "less"} a month.`}` : "Everything sits in safe holdings: SCSS, bank FDs and Wint bonds.";
  const worst = cases[3][2];
  const riskLine = eq > 1 ? `Equity makes the plan cheaper only if it earns more than the safe part over time. ${worst ? (q.dir === "need" ? `In the worst case below (a 30% fall in year 1, then 4 points less every year), it would need ${lak(worst.total)}.` : `In the worst case below, the income would be ${rs(worst.W)} a month.`) : "In the worst case below, no amount of capital works."}` : "";
  $("fSummary").innerHTML = `<h2>Recommended family plan</h2><p>${head}</p><p>${eqLine}</p><p>${riskLine}</p><p class="hint">Holders: ${esc({ parents: "your parents, by gift", me: "you", huf: "an HUF" }[q.who])}. Tax is worked out per holder each year; equity gains are taxed at 12.5% above ₹1.25 lakh per holder per year.</p>`;
  const gap = q.dir === "need" && q.capital !== null ? Math.max(0, base.total - q.capital) : null;
  const rowsA = [
    ["1", "Emergency fund", base.EF, `${q.efMonths} months of expenses`, "not counted", "Savings account, sweep FD or liquid fund. Never used for the income."],
    ["2", "Term life cover", null, gap === null ? "enter the capital you have to size it" : gap > 0 ? `at least the ${lak(gap)} still to be built` : "not needed for this plan once the money is invested", "–", "Covers whoever is still adding money, if they die before it is in place. Size it fully on the Insurance tab."],
    ["3", "Health cover for your parents", null, "a family floater or individual senior plans", "–", "Not priced here; without it, one hospital stay can force an early sale of investments."],
    ["4", "SCSS", p.scss * k, q.scss ? "up to ₹30 lakh per parent aged 60+" : "off (tick it on the left)", pct(R.SCSS.rate), "Government-backed, 5 years, quarterly interest."],
    ["5", "Bank FDs", p.fd * k, `${100 - Number($("fBondShare").value)}% of the safe part after SCSS`, pct(p.fdY), "Senior citizen rate; insured by DICGC only up to ₹5 lakh per bank."],
    ["6", "Wint bonds", p.bonds * k, `${$("fBondShare").value}% of the safe part after SCSS`, pct(p.bondY), "Rated AA- or better by default; the bond detail below lists them."],
    ["7", "Nifty 50 index fund", eq, "the rest", pct(base.cfg.eqReturn), "Growth; sold in good years to refill the safe part."],
  ];
  $("fAlloc").innerHTML = `<tr><th>#</th><th>What</th><th class=r>Amount</th><th>How much</th><th class=r>Earns</th><th>Why</th></tr>` +
    rowsA.map((r) => `<tr><td>${r[0]}</td><td><b>${r[1]}</b></td><td class="r num">${r[2] === null ? "cover" : rs(r[2])}</td><td>${esc(r[3])}</td><td class="r num">${r[4]}</td><td>${esc(r[5])}</td></tr>`).join("")
    + `<tr class="total"><td></td><td>Total money</td><td class="r num">${rs(base.total)}</td><td colspan="3"></td></tr>`;
  $("fStress").innerHTML = `<tr><th>Case</th><th class=r>${q.dir === "need" ? "Capital needed" : "A month after tax"}</th><th class=r>Money at the end</th><th class=r>Lowest year-end</th></tr>` +
    cases.map(([name, note, c], i) => `<tr${i === 0 ? ' class="shown"' : ""}><td><b>${esc(name)}</b><div class="src">${esc(note)}</div></td><td class="r num">${c ? (q.dir === "need" ? lak(c.total) : rs(c.W)) : "not possible"}</td><td class="r num">${c ? lak(c.sim.final + c.EF) : "–"}</td><td class="r num">${c ? lak(Math.min(...c.sim.rows.map((x) => x.total)) + c.EF) : "–"}</td></tr>`).join("");
  $("fStressWhy").textContent = `"Capital needed" is the least money that pays the income every year without the safe part running dry${q.keep ? " and ends with the starting capital still there" : ""}. Equity is not sold in a year it falls unless the safe part would run out. The 30% fall is a test case chosen to show the risk, not a forecast. The safe part's yield (${pct(base.cfg.safeYield)}) is assumed to hold for the whole period; SCSS resets after 5 years and today's bonds mature within about 5, so check it each year.`;
  // chart
  const rows = base.sim.rows, W = 860, H = 260, L = 64, Rr = 12, T = 12, B = 28;
  const maxV = Math.max(...rows.map((x) => x.safe + x.eq), 1) * 1.08, bw = (W - L - Rr) / rows.length;
  let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="min-width:620px" role="img" aria-label="Family portfolio by year">`;
  for (let i = 0; i <= 4; i++) { const v = maxV * i / 4, y = H - B - v / maxV * (H - B - T); svg += `<line x1="${L}" x2="${W - Rr}" y1="${y}" y2="${y}" stroke="#ece9e1"/><text x="${L - 6}" y="${y + 3}" font-size="10" text-anchor="end" fill="#8a94a3">${lak(v)}</text>`; }
  rows.forEach((x, i) => {
    let y0 = H - B; const seg = (v, c) => { const h = Math.max(0, v) / maxV * (H - B - T); svg += `<rect x="${L + i * bw + 1.5}" y="${y0 - h}" width="${bw - 3}" height="${h}" fill="${c}"/>`; y0 -= h; };
    seg(x.safe, "#1f6f6b"); seg(x.eq, "#3b6ea8");
    if (i % Math.ceil(rows.length / 13) === 0) svg += `<text x="${L + i * bw + bw / 2}" y="${H - B + 13}" font-size="10" text-anchor="middle" fill="#8a94a3">Y${i + 1}</text>`;
  });
  $("fChart").innerHTML = svg + "</svg>";
}
