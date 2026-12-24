// @ts-check
// Step 9, the report: a summary for the family, printed from the browser (print to PDF): the headline, the
// allocation, the main risks and the next steps, each step that depends on a CA point marked as such.

/** @typedef {import("./case.mjs").Case} Case */

/**
 * The next steps after a plan, in order. Each says who does it; `ca` marks a step that rests on a Reading.
 * @param {Case} c @param {any} r  the plan as summarise gives it
 */
export function nextSteps(c, r) {
  /** @type {Array<{ text: string, ca: boolean }>} */
  const out = [];
  const name = (/** @type {string} */ id) => c.people.find((p) => p.id === id)?.label ?? (id === "huf" ? "The HUF" : id);
  const holders = [...new Set(r.buy.map((/** @type {any} */ b) => b.holder))];
  if (c.plan.route === "parents") {
    for (const p of c.people.filter((q) => q.role !== "self")) {
      out.push({ text: `Give ${p.label} their share directly from Parth's account, by bank transfer with a gift deed, so its income is ${p.label}'s`, ca: true });
    }
  }
  if (c.plan.route === "huf") out.push({ text: "Put money into the HUF only from outside its members, such as a will in its favour; money Parth puts in is taxed as his (s.99(3))", ca: true });
  for (const b of r.buy.filter((/** @type {any} */ x) => x.kind === "scss")) out.push({ text: `${name(b.holder)}: open an SCSS account for ${Math.round(b.amount).toLocaleString("en-IN")} rupees at a post office or bank`, ca: false });
  const bought = r.buy.filter((/** @type {any} */ x) => x.kind !== "scss");
  if (bought.length) out.push({ text: `Buy the ${bought.length} lines in "What to buy now", each in its holder's own name and account`, ca: false });
  if (r.buy.some((/** @type {any} */ b) => b.note)) out.push({ text: "Before the HUF's T-bills and G-secs, check with the broker that it takes an exchange bid for an HUF, and what it charges", ca: false });
  for (const t of r.taxByHolder ?? []) {
    if (t.first && t.nil) out.push({ text: `${name(t.holder)}: give each bank and payer the nil-tax declaration (Form 121, formerly 15G or 15H) for ${t.taxYear}, so interest is paid without TDS`, ca: true });
  }
  if (holders.length && c.plan.route !== "huf") out.push({ text: "Name a nominee on every account and holding", ca: false });
  if (c.protect.healthPremium > 0) out.push({ text: `Renew the parents' health cover by ${c.protect.healthRenewal}`, ca: false });
  else out.push({ text: "Get health cover for the parents; the plan can then pay its premium each year", ca: false });
  return out;
}

/**
 * The main risks: the worst case first, whether or not the plan survives it (the blueprint's explanation
 * leads with the worst stress result, fault-finder P13-01), then the other cases the plan doesn't survive,
 * worst first.
 * @param {{ rows: any[] }} stress
 */
export function mainRisks(stress) {
  const pick = (/** @type {any} */ x) => ({ id: x.id, label: x.label, ok: x.ok, margin: x.margin, firstShortfall: x.firstShortfall });
  const worst = stress.rows.find((x) => x.id === "worst" && x.applies);
  const rest = stress.rows.filter((x) => x.applies && !x.ok && x.id !== "worst" && !/^reinvest-\d/.test(x.id))
    .sort((a, b) => (a.margin ?? 0) - (b.margin ?? 0)).map(pick);
  return [...(worst ? [pick(worst)] : []), ...rest];
}

/**
 * The figures a report rests on that are past their validTo on the day it is printed (fault-finder P13-02).
 * @param {Array<{ label: string, stale: boolean, validTo: string | null }>} rows  from assumptionRows
 */
export const staleFigures = (rows) => rows.filter((r) => r.stale).map((r) => ({ label: r.label, validTo: /** @type {string} */ (r.validTo) }));
