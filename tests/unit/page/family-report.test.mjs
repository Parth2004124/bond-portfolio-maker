// The family page's assumptions table and report (plan step 10, second part). Made-up figures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shownValue, editable, withOverrides, assumptionRows } from "../../../docs/family/assumptions.mjs";
import { nextSteps, mainRisks, staleFigures } from "../../../docs/family/report.mjs";
import { defaultCase, parseCase, caseText } from "../../../docs/family/case.mjs";
import { createRegistry, tax } from "../../../docs/engine/index.mjs";
import { R26 } from "../../helpers/tax.mjs";

const REG = createRegistry([...JSON.parse(readFileSync(new URL("../../../docs/data/assumptions.json", import.meta.url), "utf8")).entries, ...tax.rulesToEntries(R26)]);

test("values read as the family would read them", () => {
  assert.equal(shownValue(0.07394, "a year, effective"), "7.394%");
  assert.equal(shownValue(3000000, "rupees"), "30,00,000");
  assert.equal(shownValue(7, "years"), "7");
  assert.equal(shownValue(true, "yes or no"), "yes");
  assert.equal(shownValue("proportional", "method"), "proportional");
  assert.equal(shownValue({ a: 1 }, "x"), '{"a":1}');
});

test("a changed figure becomes the family's own, keeps what it replaced, and can go back to the default", () => {
  assert.equal(editable(REG.get("plan.reinvest-rate")), true);
  assert.equal(editable(REG.get("credit.crisil-fy2026")), false);
  assert.equal(editable(REG.get("tax.house-property-deduction")), false, "a Reading is for the CA, not the page");
  const r = withOverrides(REG, { "plan.reinvest-rate": 0.065, "credit.crisil-fy2026": 1, "no.such": 2, "equity.return": NaN });
  assert.equal(r.get("plan.reinvest-rate").value, 0.065);
  assert.equal(r.get("plan.reinvest-rate").kind, "input");
  assert.equal(r.get("credit.crisil-fy2026").kind, "source");
  assert.equal(r.get("equity.return").value, 0.101);
  const rows = assumptionRows(r, ["plan.reinvest-rate", "scss.rate", "plan.reinvest-rate", "no.such"], "2027-01-05");
  assert.deepEqual(rows.map((x) => x.id), ["plan.reinvest-rate", "scss.rate"]);
  assert.equal(rows[0].replaces, "7.394%");
  assert.equal(rows[0].kind, "input");
  // the SCSS rate is good to 31 Dec 2026, so on 5 Jan 2027 it shows as out of date
  assert.equal(rows[1].stale, true);
  assert.equal(assumptionRows(REG, ["scss.rate"], "2026-12-24")[0].stale, false);
  // a saved case keeps the family's figures; anything that isn't a number is dropped
  const c = { ...defaultCase("2026-12-24"), overrides: { "plan.reinvest-rate": 0.065, bad: "x" } };
  const back = parseCase(caseText(/** @type {any} */ (c)));
  assert.ok(back.ok && back.case.overrides["plan.reinvest-rate"] === 0.065 && !("bad" in back.case.overrides));
  assert.deepEqual(defaultCase("2026-12-24").overrides, {});
});

test("next steps follow the plan: gifts, SCSS, purchases, the broker check, the nil-tax declaration, cover", () => {
  const c = defaultCase("2026-12-24");
  const r = { buy: [{ holder: "father", kind: "scss", amount: 1500000 }, { holder: "mother", kind: "corporate", amount: 300000 }],
    taxByHolder: [{ holder: "father", taxYear: "2026-27", nil: true, first: true }, { holder: "mother", taxYear: "2026-27", nil: false, first: true }, { holder: "father", taxYear: "2027-28", nil: true, first: false }] };
  const s = nextSteps(c, r);
  assert.deepEqual(s.map((x) => x.ca), [true, true, false, false, true, false, false]);
  assert.match(s[0].text, /Give Father their share directly/);
  assert.match(s[2].text, /Father: open an SCSS account for 15,00,000 rupees/);
  assert.match(s[3].text, /Buy the 1 lines/);
  assert.match(s[4].text, /Father: give each bank and payer the nil-tax declaration \(Form 121, formerly 15G or 15H\) for 2026-27/);
  assert.match(s.at(-1)?.text ?? "", /Get health cover for the parents/);
  // the HUF: where its money must come from, and the broker check for its government paper
  const h = { ...c, plan: { route: /** @type {const} */ ("huf"), useEquity: true }, protect: { ...c.protect, healthPremium: 30000 } };
  const hs = nextSteps(h, { buy: [{ holder: "huf", kind: "tbill", amount: 100000, note: "check with your broker" }], taxByHolder: [] });
  assert.ok(hs[0].ca && /outside its members/.test(hs[0].text));
  assert.ok(hs.some((x) => /broker/.test(x.text)) && !hs.some((x) => /nominee/.test(x.text)));
  assert.match(hs.at(-1)?.text ?? "", /Renew the parents' health cover by 2027-01-01/);
});

test("the main risks are the stress cases the plan doesn't survive, worst first", () => {
  const rows = [
    { id: "equity-fall", label: "Fall", applies: true, ok: false, margin: -500000 },
    { id: "reinvest-lower", label: "Lower", applies: true, ok: false, margin: -900000, firstShortfall: "2030-03-31" },
    { id: "inflation-high", label: "Inflation", applies: false, ok: null },
    { id: "largest-default", label: "Default", applies: true, ok: true, margin: 1000 },
    { id: "worst", label: "Worst", applies: true, ok: false, margin: -2000000 },
    { id: "reinvest-5", label: "At 5%", applies: true, ok: false, margin: -3000000 },
  ];
  // the worst case leads, whether or not the plan survives it (P13-01); the reinvestment table stays out
  assert.deepEqual(mainRisks({ rows }).map((x) => x.label), ["Worst", "Lower", "Fall"]);
  const survives = rows.map((x) => (x.id === "worst" ? { ...x, ok: true, margin: 5000 } : x));
  assert.deepEqual(mainRisks({ rows: survives })[0], { id: "worst", label: "Worst", ok: true, margin: 5000, firstShortfall: undefined });
  assert.deepEqual(mainRisks({ rows: rows.filter((x) => x.id !== "worst") }).map((x) => x.label), ["Lower", "Fall"]);
});

test("a report printed after a figure's date names it as out of date (P13-02)", () => {
  const rows = assumptionRows(REG, ["scss.rate", "plan.reinvest-rate"], "2027-01-05");
  assert.deepEqual(staleFigures(rows), [{ label: REG.get("scss.rate").label, validTo: "2026-12-31" }]);
  assert.deepEqual(staleFigures(assumptionRows(REG, ["scss.rate"], "2026-12-24")), []);
});
