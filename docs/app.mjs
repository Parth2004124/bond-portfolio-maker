import loadHighs from "./highs.mjs";
import * as P from "./planner.mjs";
import * as A from "./analytics.mjs";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const rs = (x) => "₹" + Math.round(x).toLocaleString("en-IN");
const rsShort = (x) => (Math.abs(x) >= 1e7 ? "₹" + (x / 1e7).toFixed(2) + " Cr" : Math.abs(x) >= 1e5 ? "₹" + (x / 1e5).toFixed(2) + " L" : rs(x));
const pct = (x, d = 2) => (x * 100).toFixed(d) + "%";
const dt = (n) => P.fromDay(n).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const mon = (n) => P.fromDay(n).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });

const RISK = {
  safe: { floor: "AA-", text: "Only bonds rated AA- or better. Lower yields, strongest issuers." },
  balanced: { floor: "A-", text: "Bonds rated A- or better. A middle path between yield and safety." },
  yield: { floor: "BBB-", text: "Includes BBB bonds. Higher yields, and a higher chance of late or missed payments." },
  any: { floor: null, text: "Every rated bond, and unrated ones if you tick that box. The plan will chase the highest yields." },
};
function ratingClass(r) {
  const k = P.ratingRank(r);
  if (k === null) return "r-un";
  if (k <= 3) return "r-aa";
  if (k <= 6) return "r-a";
  if (k <= 9) return "r-bbb";
  return "r-low";
}
const chip = (r) => `<span class="chip ${ratingClass(r)}">${esc(P.ratingRank(r) === null ? "No rating found" : r)}</span>`;
const COLORS = { "r-aa": "#1f6f6b", "r-a": "#3b6ea8", "r-bbb": "#b7791f", "r-low": "#a5452a", "r-un": "#9aa3ae" };

// ---------- tabs ----------
document.querySelectorAll("#tabs button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("on", x === b));
  ["plan", "bonds", "market", "method"].forEach((t) => ($("tab-" + t).hidden = t !== b.dataset.tab));
}));

// ---------- inputs ----------
const today = P.toDay(new Date().toISOString().slice(0, 10));
$("start").value = P.iso(today + 1);
$("repay").value = P.iso(P.toDay(`${new Date().getUTCFullYear() + 3}-12-31`));
function sync() {
  const freq = document.querySelector("input[name=freq]:checked").value;
  $("payoutBox").hidden = freq === "none";
  $("repayBox").hidden = !$("wantRepay").checked;
  $("noRepayHint").hidden = $("wantRepay").checked || freq === "none";
  $("riskNote").textContent = RISK[document.querySelector("input[name=risk]:checked").value].text;
}
document.querySelectorAll("input[name=freq], input[name=risk], #wantRepay").forEach((e) => e.addEventListener("change", sync));
sync();
let limitsTouched = false;
["maxBond", "maxIssuer"].forEach((id) => $(id).addEventListener("input", () => { limitsTouched = true; limitHints(); }));
function limitHints() {
  const c = Number($("capital").value) || 0;
  $("maxBondHint").textContent = "= " + rs(c * Number($("maxBond").value) / 100);
  $("maxIssuerHint").textContent = "= " + rs(c * Number($("maxIssuer").value) / 100);
}
function applyDefaultLimits() {
  if (!limitsTouched) {
    const d = P.defaultLimits(Number($("capital").value) || 0);
    $("maxBond").value = Math.round(d.maxBond * 100); $("maxIssuer").value = Math.round(d.maxIssuer * 100);
  }
  limitHints();
}
$("capital").addEventListener("input", applyDefaultLimits);
applyDefaultLimits();

// ---------- data ----------
let highs, catalogue = [], readOn = "", lastMonths = [], bm = null;
let sortKey = "ytm_pct", sortDir = -1;
const recovery = () => Math.min(100, Math.max(0, Number($("recovery").value || 30)));
const bp = (x) => (x === null || x === undefined ? "–" : Math.round(x * 10000) + " bp");
async function loadCatalogue() {
  const data = await fetch("catalogue.json?t=" + Date.now(), { cache: "no-store" }).then((r) => r.json());
  catalogue = Array.isArray(data) ? data : data.bonds;
  readOn = Array.isArray(data) ? (catalogue[0]?.data_read_on || "") : data.read_on;
  const rated = catalogue.filter((r) => P.ratingRank(r.rating) !== null).length;
  $("fresh").textContent = `${catalogue.length} live Wint bonds · ${rated} rated · read ${dt(P.toDay(readOn))}`;
  drawBondTable(); drawMethod(); if (bm) drawMarket();
}
try {
  const [h, b] = await Promise.all([loadHighs({ locateFile: (f) => new URL(f, import.meta.url).href }), fetch("benchmarks.json", { cache: "no-cache" }).then((r) => r.json()), loadCatalogue()]);
  highs = h; bm = b; drawMarket();
  $("go").disabled = false; $("go").textContent = "Make my plan";
} catch (e) { $("err").textContent = "Couldn't load: " + e.message; }

// ---------- refresh ----------
$("refreshBtn").addEventListener("click", () => { $("refreshPanel").hidden = false; $("reloadMsg").textContent = ""; });
$("closeRefresh").addEventListener("click", () => { $("refreshPanel").hidden = true; });
$("reloadBtn").addEventListener("click", async () => {
  const before = readOn + "|" + catalogue.length;
  try {
    await loadCatalogue();
    $("reloadMsg").textContent = before === readOn + "|" + catalogue.length
      ? `No newer data yet (still from ${dt(P.toDay(readOn))}). The job may still be running; GitHub also takes a minute or two to publish the update.`
      : `Updated: ${catalogue.length} bonds, read ${dt(P.toDay(readOn))}. Press Make my plan to use them.`;
  } catch (e) { $("reloadMsg").textContent = "Couldn't reload: " + e.message; }
});

// ---------- plan ----------
$("go").addEventListener("click", () => {
  $("err").textContent = "";
  try {
    const freq = document.querySelector("input[name=freq]:checked").value;
    const risk = RISK[document.querySelector("input[name=risk]:checked").value];
    const payoutVal = $("payout").value.trim();
    const capital = Number($("capital").value);
    if (!(capital >= 10000)) throw new Error("Enter at least ₹10,000 to invest.");
    const bonds = catalogue.map(P.bondFromRow);
    const defaultHorizon = Math.max(...bonds.filter((b) => b.enabled).map((b) => b.maturity));
    const p = P.simpleInputs({
      capital, start: $("start").value,
      payout: freq === "none" ? null : (payoutVal === "" || Number(payoutVal) === 0 ? "max" : Number(payoutVal)),
      payoutFrequency: freq === "quarterly" ? "quarterly" : "monthly",
      repayDate: $("wantRepay").checked ? $("repay").value : null,
      regime: $("regime").value, age: $("age").value, otherIncome: Number($("other").value || 0),
      maxBond: Number($("maxBond").value) / 100, maxIssuer: Number($("maxIssuer").value) / 100,
      minPosition: $("minPos").value ? Number($("minPos").value) : null, cashRate: Number($("cashRate").value) / 100,
      minRating: risk.floor, allowUnverified: $("incUnrated").checked, defaultHorizon,
    });
    if (!risk.floor && !$("incUnrated").checked) { p.minRating = "D"; }
    $("go").disabled = true; $("go").textContent = "Working out the best mix…";
    setTimeout(() => {
      try { comparePlans(p); } catch (e) { $("err").textContent = e.message; }
      $("go").disabled = false; $("go").textContent = "Make my plan";
    }, 20);
  } catch (e) { $("err").textContent = e.message; }
});

// ---------- planner, not calculator: build alternatives, check them, explain ----------
let lastPlans = [], lastP = null;
const total = (r) => r.events.reduce((a, e) => a + e.out, 0) + r.metrics.finalCash;
const topIssuerShare = (r) => {
  const m = new Map(); r.holdings.forEach((h) => m.set(h.issuer, (m.get(h.issuer) || 0) + h.amount));
  return Math.max(0, ...m.values()) / r.inputs.capital;
};
function comparePlans(p) {
  const fresh = () => catalogue.map(P.bondFromRow);
  const plans = [];
  const a = P.buildPlan(highs, fresh(), p);
  plans.push({ key: "yours", name: "Your limits", sub: `max ${Math.round(p.maxBond * 100)}% per bond, ${Math.round(p.maxIssuer * 100)}% per issuer`, r: a });
  if (p.maxBond < 1 || p.maxIssuer < 1) {
    const pb = { ...p, maxBond: 1, maxIssuer: 1 };
    plans.push({ key: "open", name: "No spread limits", sub: "the solver may put everything in one bond", r: P.buildPlan(highs, fresh(), pb) });
  }
  const excludedIds = new Set((a.excluded || []).map(([b]) => b.id));
  const elig = fresh().filter((b) => b.enabled && !excludedIds.has(b.id));
  if (elig.length > 1) {
    const top = elig.sort((x, y) => (y.ytm ?? y.coupon) - (x.ytm ?? x.coupon))[0];
    const only = fresh(); only.forEach((b) => { if (b.id !== top.id) b.enabled = false; });
    plans.push({ key: "top", name: `All in the highest yield`, sub: `${top.issuer}, ${((top.ytm ?? top.coupon) * 100).toFixed(2)}%, matures ${dt(top.maturity)}`,
      r: P.buildPlan(highs, only, { ...p, maxBond: 1, maxIssuer: 1 }) });
  }
  plans.forEach((x) => { x.total = x.r.metrics.invested === undefined ? 0 : total(x.r); x.conc = x.r.metrics.invested ? topIssuerShare(x.r) : 0; });
  lastPlans = plans;
  lastP = p;
  render(plans[0].r);
  drawCompare(plans, 0);
}
function drawCompare(plans, shown) {
  const best = plans.reduce((b, x) => (x.total > b.total ? x : b), plans[0]);
  const mine = plans[0];
  const lvl = plans[0].r.metrics.levelCount ? "payout" : "back";
  const row = (x, i) => {
    const m = x.r.metrics, per = x.r.inputs.payoutFrequency === "quarterly" ? "quarter" : "month";
    const main = m.levelCount ? `${rs(m.levelPayment)} a ${per}` : rs(m.finalCash) + " back";
    return `<tr class="${i === shown ? "shown" : ""}"><td><b>${esc(x.name)}</b>${x === best ? ' <span class="tag">most money</span>' : ""}<div class="src">${esc(x.sub)}</div></td>
      <td class="r num">${rs(m.invested)}<div class="src">${rs(x.r.inputs.capital - m.invested)} idle at start</div></td>
      <td class="r num">${main}</td><td class="r num">${m.xirr === null ? "n/a" : pct(m.xirr)}</td><td class="r num">${rs(x.total)}</td>
      <td class="r num">${m.issuers} · ${pct(x.conc, 0)}</td>
      <td>${i === shown ? "<span class='src'>shown below</span>" : `<button class="ghost" data-i="${i}">Show this plan</button>`}</td></tr>`;
  };
  const gap = best.total - mine.total;
  const ip = mine.r.inputs, lines = [];
  if (best === mine || gap < Math.max(200, 0.002 * ip.capital)) {
    lines.push(`Your limits cost little here: no alternative gets you more than ${rs(Math.max(0, gap))} extra in total.`);
  } else {
    lines.push(`${best.name} gets you ${rs(gap)} more in total, but puts ${pct(best.conc, 0)} of your money with one issuer, so a single default would hit ${pct(best.conc, 0)} of it.`);
    lines.push(`Your limits give up that ${rs(gap)} for spread: no bond can take more than ${Math.round(ip.maxBond * 100)}% (${rs(ip.maxBond * ip.capital)}) and no issuer more than ${Math.round(ip.maxIssuer * 100)}% (${rs(ip.maxIssuer * ip.capital)}).`
      + (ip.capital < 200000 ? " The planner suggests looser limits for amounts under ₹2 lakh because a few lots fill a tight cap." : ""));
  }
  const top = plans.find((x) => x.key === "top");
  if (top && top !== best && top.r.holdings[0]) {
    const h = top.r.holdings[0], gapDays = ip.horizon - h.maturity;
    if (gapDays > 60) lines.push(`The highest yield isn't the most money: ${h.issuer} pays ${pct(h.ytm)} but matures on ${dt(h.maturity)}, so from then until ${dt(ip.horizon)} the money earns only the ${(ip.cashRate * 100).toFixed(1)}% cash rate.`);
  }
  const advice = lines.join(" ");
  $("compare").innerHTML = `<table class="t"><tr><th>Plan</th><th class=r>Invested</th><th class=r>${lvl === "payout" ? "Most payout" : "Back on date"}</th><th class=r>Return after tax</th><th class=r>Total you get</th><th class=r>Issuers · largest</th><th></th></tr>`
    + plans.map(row).join("") + `</table><p class="why" style="margin:10px 0 0">${esc(advice)}</p>`;
  $("compare").querySelectorAll("button[data-i]").forEach((b) => b.addEventListener("click", () => {
    const i = Number(b.dataset.i); render(lastPlans[i].r); drawCompare(lastPlans, i);
  }));
}

function render(r) {
  const m = r.metrics, p = r.inputs;
  if (!m || m.invested === undefined) { $("err").textContent = "No plan found: " + r.status; return; }
  $("emptyState").hidden = true; $("out").hidden = false;
  const per = p.payoutFrequency === "quarterly" ? "quarter" : "month";
  const regular = p.needs.filter((n) => n.label.endsWith("payout"));
  const ratedShare = r.holdings.filter((h) => P.ratingRank(h.rating) !== null).reduce((a, h) => a + h.amount, 0) / (m.invested || 1);
  $("kpis").innerHTML = [
    [rsShort(m.invested), `in ${m.bonds} bond${m.bonds === 1 ? "" : "s"} from ${m.issuers} issuer${m.issuers === 1 ? "" : "s"}`],
    m.levelCount ? [rs(m.levelPayment), `the most you can take each ${per}, after tax`]
      : regular.length ? [rs(regular[0].amount), `every ${per}, after tax`] : [rsShort(m.finalCash), `back on ${dt(p.horizon)}`],
    [m.xirr === null ? "n/a" : pct(m.xirr), "a year, after tax (whole plan)"],
    [pct(m.wytm), `average yield before tax · ${Math.round(ratedShare * 100)}% rated`],
  ].map(([v, l]) => `<div><div class="v num">${v}</div><div class="l">${l}</div></div>`).join("");
  const lines = [];
  if (regular.length) lines.push(`You receive <b>${rs(regular[0].amount)}</b> every ${per} after tax, ${regular.length} times, from ${dt(regular[0].when)} to ${dt(regular[regular.length - 1].when)}.`);
  if (m.levelCount) lines.push(`You can take <b>${rs(m.levelPayment)}</b> every ${per} after tax, ${m.levelCount} times, and still get your ${rs(p.capital)} back.`);
  lines.push(`On <b>${dt(p.horizon)}</b> you get back <b>${rs(m.finalCash)}</b> after tax.`);
  $("story").innerHTML = lines.map((l) => `<p>${l}</p>`).join("") + (r.explain || []).map((l) => `<p class="why">${esc(l)}</p>`).join("");
  $("notes").innerHTML = r.warnings.map((w) => `<div class="note">${esc(w)}</div>`).join("");
  $("buyNote").textContent = `prices and yields as read ${dt(P.toDay(readOn))}`;

  // holdings
  $("holdings").innerHTML = `<tr><th>Bond</th><th>Rating</th><th class=r>Amount</th><th class=r>Yield</th><th class=r>Coupon</th><th>Payouts</th><th>Matures</th><th></th></tr>` +
    r.holdings.map((h) => `<tr><td><b>${esc(h.issuer)}</b><div class="src">${h.isin ? `<a href="${esc(h.isinUrl)}" target="_blank" rel="noopener">${esc(h.isin)}</a>` : "ISIN not matched"} · ${h.source === "wint_own" ? "Bonds by Wint" : "Curated by Wint"}</div></td>
      <td>${chip(h.rating)}</td><td class="r num">${rs(h.amount)}</td><td class="r num">${pct(h.ytm)}</td><td class="r num">${h.coupon ? pct(h.coupon) : "–"}</td>
      <td>${esc(h.frequency)}</td><td class="num">${dt(h.maturity)}</td><td><a href="${esc(h.url)}" target="_blank" rel="noopener">Open on Wint</a></td></tr>`).join("") +
    `<tr class="total"><td>Total</td><td></td><td class="r num">${rs(m.invested)}</td><td class="r num">${pct(m.wytm)}</td><td colspan=4></td></tr>`;

  // months roll-up
  const months = new Map();
  r.events.forEach((e) => {
    const key = P.iso(e.date).slice(0, 7);
    const row = months.get(key) || { key, day: e.date, interest: 0, principal: 0, tax: 0, refund: 0, out: 0, short: 0, cash: 0 };
    row.interest += e.interest + e.cashInterest; row.principal += e.principal; row.tax += e.withheld; row.refund += e.refund;
    row.out += e.out; row.short += e.shortfall; row.cash = e.cash; months.set(key, row);
  });
  lastMonths = [...months.values()];
  drawLadder(r); drawFlow(lastMonths); drawCalendar(lastMonths); drawMix(r);
  $("tax").innerHTML = `<tr><th>Tax year</th><th class=r>Plan interest</th><th class=r>Rate on it</th><th class=r>Tax due</th><th class=r>TDS cut by issuers</th><th class=r>Pay (+) or refund (−) when you file</th></tr>` +
    r.taxYears.map((t) => `<tr><td>${t.taxYear}</td><td class="r num">${rs(t.bondInterest + t.cashInterest)}</td><td class="r num">${pct(t.rate, 1)}</td><td class="r num">${rs(t.taxDue)}</td><td class="r num">${rs(t.tds)}</td><td class="r num">${rs(t.settle)}</td></tr>`).join("");
  drawRisk(r); drawTaxPlanning(r);
  $("months").innerHTML = `<tr><th>Month</th><th class=r>Interest</th><th class=r>Principal</th><th class=r>Tax kept aside</th><th class=r>Refund</th><th class=r>Paid to you</th><th class=r>Cash after</th></tr>` +
    lastMonths.map((x) => `<tr><td>${x.key}</td><td class="r num">${rs(x.interest)}</td><td class="r num">${rs(x.principal)}</td><td class="r num">${rs(x.tax)}</td><td class="r num">${rs(x.refund)}</td><td class="r num">${rs(x.out)}${x.short > 1 ? ` <span style="color:var(--rust)">short ${rs(x.short)}</span>` : ""}</td><td class="r num">${rs(x.cash)}</td></tr>`).join("");
}

// ---------- charts (plain SVG) ----------
function axisYears(x0, x1, start, end, H, y) {
  let s = "";
  const y0 = new Date(P.fromDay(start)).getUTCFullYear(), y1 = new Date(P.fromDay(end)).getUTCFullYear();
  for (let yr = y0 + 1; yr <= y1; yr++) {
    const d = P.toDay(`${yr}-01-01`), x = x0 + (d - start) / (end - start) * (x1 - x0);
    s += `<line x1="${x}" x2="${x}" y1="0" y2="${H - 18}" stroke="#ece9e1"/><text x="${x + 3}" y="${y}" font-size="10" fill="#8a94a3">${yr}</text>`;
  }
  return s;
}
function drawLadder(r) {
  const hs = r.holdings, p = r.inputs;
  if (!hs.length) { $("ladderChart").innerHTML = "<p class='hint'>No bonds chosen.</p>"; return; }
  const W = 860, rowH = 34, left = 170, right = 20, H = hs.length * rowH + 30, start = p.start, end = p.horizon;
  const maxAmt = Math.max(...hs.map((h) => h.amount));
  const X = (d) => left + (d - start) / (end - start) * (W - left - right);
  let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="min-width:620px" role="img" aria-label="Ladder of bond maturities">`;
  s += axisYears(left, W - right, start, end, H, H - 4);
  hs.forEach((h, i) => {
    const y = 8 + i * rowH, bh = 8 + 18 * (h.amount / maxAmt), col = COLORS[ratingClass(h.rating)];
    s += `<text x="0" y="${y + 14}" font-size="11.5" fill="#18202b">${esc(h.issuer.length > 24 ? h.issuer.slice(0, 23) + "…" : h.issuer)}</text>`;
    s += `<text x="0" y="${y + 27}" font-size="10" fill="#8a94a3">${rsShort(h.amount)} · ${pct(h.ytm, 2)}</text>`;
    s += `<rect x="${X(start)}" y="${y + (rowH - 6 - bh) / 2}" width="${Math.max(2, X(h.maturity) - X(start))}" height="${bh}" rx="3" fill="${col}" opacity=".85"/>`;
    s += `<text x="${X(h.maturity) + 4}" y="${y + rowH / 2}" font-size="10" fill="#5d6877">${mon(h.maturity)}</text>`;
  });
  const xe = X(end);
  s += `<line x1="${xe}" x2="${xe}" y1="0" y2="${H - 18}" stroke="#14324f" stroke-dasharray="3 3"/><text x="${xe - 4}" y="${H - 22}" font-size="10" text-anchor="end" fill="#14324f">repayment ${mon(end)}</text>`;
  $("ladderChart").innerHTML = s + "</svg>";
  const used = [...new Set(hs.map((h) => ratingClass(h.rating)))];
  const names = { "r-aa": "AA band", "r-a": "A band", "r-bbb": "BBB band", "r-low": "Below BBB", "r-un": "No rating found" };
  $("ratingLegend").innerHTML = used.map((c) => `<span><i style="background:${COLORS[c]}"></i>${names[c]}</span>`).join("");
}
function drawFlow(rows) {
  const W = Math.max(860, rows.length * 12), H = 230, left = 46, bottom = 22, top = 10;
  const maxBar = Math.max(1, ...rows.map((x) => Math.max(x.interest + x.principal, x.out)));
  const maxCash = Math.max(1, ...rows.map((x) => x.cash));
  const bw = (W - left - 10) / rows.length;
  const Y = (v) => H - bottom - (v / maxBar) * (H - bottom - top);
  const Yc = (v) => H - bottom - (v / maxCash) * (H - bottom - top);
  let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="min-width:620px" role="img" aria-label="Monthly money coming back">`;
  [0, .5, 1].forEach((f) => { const v = maxBar * f; s += `<line x1="${left}" x2="${W}" y1="${Y(v)}" y2="${Y(v)}" stroke="#ece9e1"/><text x="${left - 5}" y="${Y(v) + 3}" font-size="10" text-anchor="end" fill="#8a94a3">${rsShort(v)}</text>`; });
  rows.forEach((x, i) => {
    const x0 = left + i * bw, w = Math.max(1.5, bw * .42);
    s += `<rect x="${x0}" y="${Y(x.interest)}" width="${w}" height="${H - bottom - Y(x.interest)}" fill="#14324f"><title>${x.key}: interest ${rs(x.interest)}</title></rect>`;
    if (x.principal) s += `<rect x="${x0}" y="${Y(x.interest + x.principal)}" width="${w}" height="${Y(x.interest) - Y(x.interest + x.principal)}" fill="#9fb6cf"><title>${x.key}: principal ${rs(x.principal)}</title></rect>`;
    if (x.out) s += `<rect x="${x0 + w + 1}" y="${Y(x.out)}" width="${w}" height="${H - bottom - Y(x.out)}" fill="#b7791f"><title>${x.key}: paid to you ${rs(x.out)}</title></rect>`;
    if (x.key.endsWith("-01")) s += `<text x="${x0}" y="${H - 6}" font-size="10" fill="#8a94a3">${x.key.slice(0, 4)}</text>`;
  });
  s += `<polyline fill="none" stroke="#1f6f6b" stroke-width="2" points="${rows.map((x, i) => `${left + i * bw + bw / 2},${Yc(x.cash)}`).join(" ")}"/>`;
  $("flowChart").innerHTML = s + "</svg>";
}
function drawCalendar(rows) {
  $("calendar").innerHTML = rows.slice(0, 12).map((x) => `<div><div class="m">${x.key}</div><div class="a num">${rs(x.out)}</div><div class="p">+${rsShort(x.interest + x.principal)} in</div></div>`).join("");
}
function drawMix(r) {
  const total = r.metrics.invested || 1, by = (f) => {
    const m = new Map(); r.holdings.forEach((h) => m.set(f(h), (m.get(f(h)) || 0) + h.amount)); return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const bar = (label, v, col) => `<div style="margin:6px 0"><div style="display:flex;justify-content:space-between;font-size:.82rem"><span>${esc(label)}</span><span class="num">${pct(v / total, 0)}</span></div><div style="height:7px;background:#eeece5;border-radius:4px"><div style="width:${v / total * 100}%;height:7px;border-radius:4px;background:${col}"></div></div></div>`;
  const names = { "r-aa": "AA band", "r-a": "A band", "r-bbb": "BBB band", "r-low": "Below BBB", "r-un": "No rating found" };
  $("mix").innerHTML = `<h3 style="margin-top:0">By rating</h3>` + by((h) => ratingClass(h.rating)).map(([k, v]) => bar(names[k], v, COLORS[k])).join("") +
    `<h3>By issuer</h3>` + by((h) => h.issuer).map(([k, v]) => bar(k, v, "#24527d")).join("");
}

// ---------- live bonds tab ----------
function drawBondTable() {
  const q = $("q").value.trim().toLowerCase(), fr = $("fRating").value, ff = $("fFreq").value, fs = $("fSrc").value;
  const okRating = (r) => {
    const k = P.ratingRank(r);
    if (!fr) return true; if (fr === "un") return k === null; if (k === null) return false;
    return fr === "aa" ? k <= 3 : fr === "a" ? k <= 6 : k <= 9;
  };
  const rows = catalogue.filter((b) => (!q || (b.issuer + " " + (b.isin || "")).toLowerCase().includes(q)) && okRating(b.rating)
    && (!ff || b.payout_frequency === ff) && (!fs || b.source === fs))
    .sort((a, b) => { const x = a[sortKey], y = b[sortKey]; return (x > y ? 1 : x < y ? -1 : 0) * sortDir; });
  $("bondsIntro").textContent = `${catalogue.length} bonds open for investment on Wint Wealth, read from its public bond pages on ${dt(P.toDay(readOn))}. Ratings, coupons and payout frequency come from each bond's ISIN page where a match was found.`;
  const th = (k, l, cls = "") => `<th class="sort ${cls}" data-k="${k}">${l}${sortKey === k ? (sortDir > 0 ? " ▲" : " ▼") : ""}</th>`;
  $("bondTable").innerHTML = `<tr>${th("issuer", "Issuer")}${th("rating", "Rating")}${th("ytm_pct", "Yield", "r")}${th("coupon_pct", "Coupon", "r")}${th("payout_frequency", "Payouts")}${th("maturity", "Matures")}${th("min_investment", "Minimum", "r")}<th>ISIN</th><th></th></tr>` +
    rows.map((b) => `<tr><td><b>${esc(b.issuer)}</b><div class="src">${b.source === "wint_own" ? "Bonds by Wint" : "Curated by Wint"}${b.notes ? " · " + esc(b.notes) : ""}</div></td><td>${chip(b.rating)}</td>
      <td class="r num">${Number(b.ytm_pct).toFixed(2)}%</td><td class="r num">${b.coupon_pct ? Number(b.coupon_pct).toFixed(2) + "%" : "–"}</td><td>${esc(b.payout_frequency)}</td>
      <td class="num">${dt(P.toDay(b.maturity))}</td><td class="r num">${rs(b.min_investment)}</td>
      <td>${b.isin ? `<a href="${esc(b.isin_url)}" target="_blank" rel="noopener">${esc(b.isin)}</a>` : "–"}</td><td><a href="${esc(b.listing_url)}" target="_blank" rel="noopener">Open</a></td></tr>`).join("");
  $("bondTable").querySelectorAll("th.sort").forEach((t) => t.addEventListener("click", () => {
    if (sortKey === t.dataset.k) sortDir = -sortDir; else { sortKey = t.dataset.k; sortDir = 1; }
    drawBondTable();
  }));
}
["q", "fRating", "fFreq", "fSrc"].forEach((id) => $(id).addEventListener("input", drawBondTable));

// ---------- method ----------
function drawMethod() {
  $("methodBody").innerHTML = `
  <h2>How the planner works</h2>
  <h3>The question it answers</h3>
  <p>Given your capital, a regular payout you want after tax, a date by which you want everything back, or both, which mix of Wint Wealth bonds gets you the most money while paying every payout on time?</p>
  <h3>The model</h3>
  <p>A mixed-integer programme, solved by HiGHS running in your browser. It buys whole lots of each bond on the start date, follows every coupon and redemption to the repayment date, sets aside tax as each payment arrives, and keeps cash at or above zero on every date. Within the risk level and the limits per bond and per issuer, it makes the money you get back as large as possible. If you leave the payout empty, it finds the largest level payout that still returns your full capital.</p>
  <h3>The data</h3>
  <p>Live offers (issuer, yield, maturity, minimum) come from the cards on Wint Wealth's public bond pages. Each offer is matched to its ISIN page by issuer and maturity; that page gives the coupon, payout frequency, rating and issue type. Read on ${dt(P.toDay(readOn))}. Wint offers no public data feed or account link, so the plan cannot see your holdings or place orders, and data is refreshed by re-running the fetcher.</p>
  <h3>Tax</h3>
  <p>Interest is taxed at your slab rate as income from other sources, using the 2026-27 slabs (unchanged by Budget 2026), the new-regime rebate up to ₹12 lakh, and 4% cess. Issuers deduct 10% TDS once their interest to you passes ₹10,000 in a tax year (Income-tax Act 2025, s.393); any excess is assumed to come back as a refund on 31 December after the tax year. A gain on redemption, if a bond is priced below par, is taxed at 12.5% for a listed bond held over a year, otherwise at slab rate.</p>
  <h3>Risk measures</h3>
  <p>Duration and convexity come from each bond's own cash flows, discounted at its yield as an effective annual rate. Modified duration is the approximate percentage fall in value for a one-point rise in yields; the "if yields +1%" figure reprices the bond exactly. Spread is the bond's yield minus the government bond yield for the same term, from CCIL's tenor-wise indicative yields, interpolated between CCIL's points. Expected credit loss is CRISIL's average cumulative default rate for the rating band over the bond's remaining life, times one minus the recovery rate. CRISIL's rates are applied to ratings from every agency, which is an assumption, and beyond three years the three-year rate is stretched in proportion to time. The default recovery of 30% is the average realisation of financial creditors under the IBC reported by an IIM Bangalore study for IBBI; secured debenture holders may recover more, so you can change it.</p>
  <h3>What it does not do</h3>
  <p>It assumes every issuer pays on time, which a rating only makes more or less likely. It holds each bond to maturity, does not reinvest money from bonds that mature early, and does not model surcharge. Yields are treated as effective annual rates. Where no ISIN match was found, the coupon is taken equal to the yield, payouts as monthly, and the rating as unknown; such bonds are left out unless you include unrated bonds.</p>
  <p class="hint">Sources: <a href="https://www.wintwealth.com/taxation/">Wint Wealth taxation page</a> · <a href="https://www.incometaxindia.gov.in/w/section-393-6">Income-tax Act 2025, s.393</a> · <a href="https://www.bwlegalworld.com/article/budget-2026-keeps-income-tax-slabs-unchanged-for-fy-2026-27-591689">Budget 2026 slabs</a> · <a href="https://www.business-standard.com/budget/news/budget-2026-ltcg-tax-rates-unchanged-for-fy27-fm-sitharaman-126020100424_1.html">Bond capital gains after Budget 2026</a></p>`;
}

$("csv").addEventListener("click", () => {
  const head = "month,interest,principal,tax_kept_aside,tds_refund,paid_to_you,shortfall,cash_after\n";
  const body = lastMonths.map((x) => [x.key, x.interest, x.principal, x.tax, x.refund, x.out, x.short, x.cash].map((v, i) => (i ? Math.round(v) : v)).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([head + body], { type: "text/csv" }));
  a.download = "bond_ladder_plan.csv"; a.click();
});

// ---------- risk and return of the plan ----------
function bondsById() { const m = {}; catalogue.map(P.bondFromRow).forEach((b) => (m[b.id] = b)); return m; }
function drawRisk(r) {
  if (!r.holdings.length || !bm) { $("riskKpis").innerHTML = ""; $("riskTable").innerHTML = ""; $("riskWhy").textContent = ""; return; }
  const pf = A.portfolio(bm, bondsById(), r.holdings, r.inputs.start, recovery());
  const inv = r.metrics.invested;
  $("riskKpis").innerHTML = [
    [pf.modified.toFixed(2), "modified duration (years)"],
    [pf.convexity.toFixed(2), "convexity"],
    [pct(pf.up100, 2), "bond value if yields rise 1%"],
    [bp(pf.spread), "average spread over G-sec"],
    [rs(pf.elRupees), `expected credit loss${pf.unrated ? " (rated bonds only)" : ""}`],
    [pf.effIssuers.toFixed(1), "issuers, effectively (1/HHI)"],
  ].map(([v, l]) => `<div><div class="v small num">${v}</div><div class="l">${l}</div></div>`).join("");
  $("riskTable").innerHTML = `<tr><th>Bond</th><th>Rating</th><th class=r>Yield</th><th class=r>G-sec, same term</th><th class=r>Spread</th><th class=r>Default risk to maturity</th><th class=r>Expected loss</th><th class=r>Mod. duration</th><th class=r>Convexity</th><th class=r>If yields +1%</th></tr>` +
    pf.rows.map(({ h, m }) => `<tr><td><b>${esc(h.issuer)}</b><div class="src">${rs(h.amount)} · matures ${dt(h.maturity)}</div></td><td>${chip(h.rating)}</td>
      <td class="r num">${pct(m.y)}</td><td class="r num">${pct(m.gsec)}</td><td class="r num">${bp(m.spread)}</td>
      <td class="r num">${m.pd === null ? "–" : pct(m.pd, 2)}</td><td class="r num">${m.el === null ? "–" : rs(m.el * h.amount)}</td>
      <td class="r num">${m.modified.toFixed(2)}</td><td class="r num">${m.convexity.toFixed(2)}</td><td class="r num neg">${pct(m.up100, 2)}</td></tr>`).join("");
  const lossPct = inv ? pf.elRupees / inv : 0;
  $("riskWhy").textContent = `If yields across the market rose by one percentage point tomorrow, this plan's bonds would be worth about ${pct(-pf.up100, 2)} less (${rs(-pf.up100 * inv)}) if you sold them; held to maturity, you still get the planned cash. `
    + `On CRISIL's long-run default rates and a ${recovery()}% recovery, the expected credit loss is about ${rs(pf.elRupees)} (${pct(lossPct, 2)} of what you invest) over the whole plan; an actual default would cost far more than this average, which is why the issuer limits matter. `
    + `Spread is the extra yield over a government bond of the same term (CCIL, ${dt(P.toDay(bm.gsec.as_of))}).`;
}

// ---------- tax planning ----------
function drawTaxPlanning(r) {
  if (!lastP) return;
  const fresh = () => catalogue.map(P.bondFromRow);
  const both = ["new", "old"].map((regime) => ({ regime, r: regime === r.inputs.regime ? r : P.buildPlan(highs, fresh(), { ...r.inputs, regime }) }));
  const tot = (x) => x.events.reduce((a, e) => a + e.out, 0) + x.metrics.finalCash;
  const tax = (x) => x.taxYears.reduce((a, t) => a + t.taxDue, 0);
  const per = r.inputs.payoutFrequency === "quarterly" ? "quarter" : "month";
  $("regimeTable").innerHTML = `<tr><th>Regime</th><th class=r>Tax on plan income</th><th class=r>${r.metrics.levelCount ? "Most payout" : "Back on date"}</th><th class=r>Total you get</th></tr>` +
    both.map((x) => `<tr${x.regime === r.inputs.regime ? ' class="shown"' : ""}><td>${x.regime === "new" ? "New" : "Old"}${x.regime === r.inputs.regime ? " (yours)" : ""}</td><td class="r num">${rs(tax(x.r))}</td>
      <td class="r num">${x.r.metrics.levelCount ? rs(x.r.metrics.levelPayment) + " a " + per : rs(x.r.metrics.finalCash)}</td><td class="r num">${rs(tot(x.r))}</td></tr>`).join("");
  const rate = r.taxYears.length ? r.taxYears[0].rate : 0;
  $("postTax").innerHTML = `<tr><th>Bond</th><th class=r>Yield</th><th class=r>After your tax</th><th>TDS?</th></tr>` +
    r.holdings.map((h) => {
      const tds = h.interestTotal > 10000 ? "likely" : "no";
      return `<tr><td>${esc(h.issuer)}</td><td class="r num">${pct(h.ytm)}</td><td class="r num">${pct(h.ytm * (1 - rate))}</td><td>${tds}</td></tr>`;
    }).join("");
  const other = r.inputs.otherIncome;
  const better = tot(both[0].r) >= tot(both[1].r) ? both[0] : both[1];
  $("taxWhy").textContent = `With ₹${Math.round(other).toLocaleString("en-IN")} of other taxable income, the plan's interest is taxed at about ${pct(rate, 1)} in the first tax year (4% cess included). `
    + (Math.abs(tot(both[0].r) - tot(both[1].r)) < 50 ? "Both regimes leave you about the same here. " : `The ${better.regime} regime leaves you ${rs(Math.abs(tot(both[0].r) - tot(both[1].r)))} more from this plan, before counting deductions you may claim only in the old regime. `)
    + `Interest is taxed at your slab rate every year you receive it; held to maturity there is no capital gain unless you bought below face value. An issuer cuts 10% TDS once its interest to you passes ₹10,000 in a year; whatever exceeds your real tax comes back as a refund after you file.`;
}

// ---------- yield curve and credit tab ----------
function drawMarket() {
  if (!bm || !catalogue.length) return;
  const settle = P.toDay(new Date().toISOString().slice(0, 10)) + 1;
  const rows = catalogue.map(P.bondFromRow).filter((b) => b.maturity > settle).map((b) => ({ b, m: A.bondRow(bm, b, settle, recovery()) }));
  $("curveIntro").textContent = `Each dot is a live Wint bond at its yield and years to maturity, coloured by rating band. The line is the government bond curve from CCIL on ${dt(P.toDay(bm.gsec.as_of))}; the gap between a dot and the line is that bond's credit spread.`;
  const W = 860, H = 320, L = 50, R = 20, T = 14, B = 34;
  const maxT = Math.max(5, ...rows.map((x) => x.m.years)) * 1.05;
  const ys = rows.map((x) => x.m.y * 100).concat(bm.gsec.points.filter((p) => p.years <= maxT).map((p) => p.yield));
  const lo = Math.floor(Math.min(...ys) - 0.5), hi = Math.ceil(Math.max(...ys) + 0.5);
  const X = (t) => L + t / maxT * (W - L - R), Y = (v) => H - B - (v - lo) / (hi - lo) * (H - B - T);
  let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="min-width:620px" role="img" aria-label="Yield curve">`;
  for (let v = lo; v <= hi; v++) s += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="#ece9e1"/><text x="${L - 6}" y="${Y(v) + 3}" font-size="10" text-anchor="end" fill="#8a94a3">${v}%</text>`;
  for (let t = 0; t <= maxT; t++) s += `<text x="${X(t)}" y="${H - B + 14}" font-size="10" text-anchor="middle" fill="#8a94a3">${t}y</text>`;
  s += `<text x="${(W + L) / 2}" y="${H - 4}" font-size="10" text-anchor="middle" fill="#5d6877">years to maturity</text>`;
  const curve = []; for (let t = 0.25; t <= maxT; t += 0.05) curve.push(`${X(t)},${Y(A.gsecAt(bm, t) * 100)}`);
  s += `<polyline fill="none" stroke="#14324f" stroke-width="2" points="${curve.join(" ")}"/>`;
  rows.forEach(({ b, m }) => {
    const col = COLORS[ratingClass(b.rating)];
    s += `<circle cx="${X(m.years)}" cy="${Y(m.y * 100)}" r="5.5" fill="${col}" fill-opacity=".85" stroke="#fff"><title>${esc(b.issuer)} · ${esc(b.rating)} · ${pct(m.y)} · ${m.years.toFixed(1)}y · spread ${bp(m.spread)}</title></circle>`;
  });
  $("curveChart").innerHTML = s + "</svg>";
  const names = { "r-aa": "AA band", "r-a": "A band", "r-bbb": "BBB band", "r-low": "Below BBB", "r-un": "No rating found" };
  $("curveLegend").innerHTML = `<span><i style="background:#14324f;height:3px"></i>G-sec curve (CCIL)</span>` + [...new Set(rows.map(({ b }) => ratingClass(b.rating)))].map((c) => `<span><i style="background:${COLORS[c]}"></i>${names[c]}</span>`).join("");
  $("creditIntro").innerHTML = `Default risk is CRISIL's average cumulative default rate for the rating band over the bond's remaining life (FY16-26, applied to every agency's ratings, which is an assumption). Expected loss = default risk × (1 − recovery); recovery is set at ${recovery()}% (IBC average for financial creditors; change it under Tax and more). Sources: <a href="${bm.default_rates.url}" target="_blank" rel="noopener">CRISIL default study FY26</a>, <a href="${bm.recovery.url}" target="_blank" rel="noopener">IIMB study for IBBI</a>, <a href="${bm.gsec.url}" target="_blank" rel="noopener">CCIL yields</a>.`;
  rows.sort((a, b) => (b.m.riskAdjSpread ?? -1) - (a.m.riskAdjSpread ?? -1));
  $("marketTable").innerHTML = `<tr><th>Bond</th><th>Rating</th><th class=r>Years</th><th class=r>Yield</th><th class=r>G-sec</th><th class=r>Spread</th><th class=r>Default risk</th><th class=r>Loss a year</th><th class=r>Spread after loss</th><th class=r>Mod. dur.</th><th class=r>Convexity</th></tr>` +
    rows.map(({ b, m }) => `<tr><td><b>${esc(b.issuer)}</b><div class="src">${b.isin ? esc(b.isin) : "ISIN not matched"} · ${b.freq}</div></td><td>${chip(b.rating)}</td>
      <td class="r num">${m.years.toFixed(1)}</td><td class="r num">${pct(m.y)}</td><td class="r num">${pct(m.gsec)}</td><td class="r num">${bp(m.spread)}</td>
      <td class="r num">${m.pd === null ? "–" : pct(m.pd, 2)}</td><td class="r num">${bp(m.elPerYear)}</td><td class="r num ${m.riskAdjSpread !== null && m.riskAdjSpread < 0 ? "neg" : ""}">${bp(m.riskAdjSpread)}</td>
      <td class="r num">${m.modified.toFixed(2)}</td><td class="r num">${m.convexity.toFixed(2)}</td></tr>`).join("");
}
$("recovery").addEventListener("input", () => { drawMarket(); });

