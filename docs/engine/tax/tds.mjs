// @ts-check
// Tax deducted at source on interest, who may be paid without it, and advance tax dates. The amounts
// become dated cash flows in the projection: TDS when each payer pays, advance tax by its due dates,
// and a refund of excess TDS in the following tax year.
import { taxYearDates } from "../core/dates.mjs";
import { basicExemption } from "./slabs.mjs";

/**
 * May this holder file the nil-tax declaration (Form 121, formerly 15G or 15H) and be paid gross?
 * A senior may when the year's tax is nil; a holder under 60 only when the tax is nil and total income is
 * within the basic exemption, so a rebate that makes tax nil is not enough.
 * @param {{ ageBand: "below60" | "60to79" | "80plus", estimatedTax: number, totalIncome: number, regime: "new" | "old" }} h
 * @param {{ taxYear: string, rules: Record<string, any> }} rulesFile
 */
export function canFileNilDeclaration(h, rulesFile) {
  const R = rulesFile.rules;
  if (h.estimatedTax > 0) return false;
  if (h.ageBand !== "below60") return true;
  return h.totalIncome <= basicExemption(h.regime, "below60", R);
}

/**
 * TDS each payer cuts in a tax year. Tax is cut on the whole amount once one payer's interest to one
 * holder passes its threshold. Central and state government securities have none, except the savings
 * bonds the rules name, which are treated like bond interest.
 * @param {{ taxYear: string, holder: { ageBand: "below60" | "60to79" | "80plus", canFileNilDeclaration: boolean },
 *           payers: Array<{ kind: "bond" | "deposit" | "government", interest: number, security?: string }> }} x
 * @param {{ taxYear: string, rules: Record<string, any> }} rulesFile
 */
export function tdsForYear(x, rulesFile) {
  const R = rulesFile.rules, uses = new Set([`tax.${rulesFile.taxYear}.tds.nil-declaration`]);
  const perPayer = x.payers.map((p) => {
    if (!Number.isFinite(p.interest) || p.interest < 0) throw new Error("interest must be 0 or more");
    if (x.holder.canFileNilDeclaration) return 0;
    let kind = p.kind;
    if (kind === "government") {
      uses.add(`tax.${rulesFile.taxYear}.tds.government`);
      const g = R["tds.government"].value;
      if (!g.taxedAsBonds.includes(p.security ?? "")) return 0;
      kind = "bond";
    }
    if (kind === "bond") {
      uses.add(`tax.${rulesFile.taxYear}.tds.bond`);
      const r = R["tds.bond"].value;
      return p.interest > r.threshold ? p.interest * r.rate : 0;
    }
    if (kind === "deposit") {
      uses.add(`tax.${rulesFile.taxYear}.tds.deposit`);
      const r = R["tds.deposit"].value;
      const t = x.holder.ageBand === "below60" ? r.thresholdOther : r.thresholdSenior;
      return p.interest > t ? p.interest * r.rate : 0;
    }
    throw new Error(`Unknown payer kind: ${p.kind}`);
  });
  return { tds: perPayer.reduce((a, b) => a + b, 0), perPayer, uses: [...uses].sort() };
}

/**
 * Advance tax due dates and amounts for one holder and tax year. Seniors with no business income pay
 * none; others pay once their tax after TDS reaches the threshold (Rs 10,000 or more; a reading of the
 * old s.208 wording, the 2025 Act's text not yet read).
 * @param {{ taxYear: string, ageBand: "below60" | "60to79" | "80plus", hasBusinessIncome?: boolean, taxAfterTds: number }} x
 * @param {{ taxYear: string, rules: Record<string, any> }} rulesFile
 * @returns {{ instalments: Array<{ date: string, amount: number }>, uses: string[] }}
 */
export function advanceTax(x, rulesFile) {
  const a = rulesFile.rules["advance-tax"].value, uses = [`tax.${rulesFile.taxYear}.advance-tax`];
  if (x.ageBand !== "below60" && !x.hasBusinessIncome && a.seniorsWithoutBusinessExempt) return { instalments: [], uses };
  if (!(a.atOrAbove ? x.taxAfterTds >= a.threshold : x.taxAfterTds > a.threshold)) return { instalments: [], uses };
  const { startYear } = taxYearDates(x.taxYear);
  let paid = 0;
  const instalments = a.instalments.map((/** @type {[string, number]} */ [md, share]) => {
    const year = Number(md.slice(0, 2)) >= 4 ? startYear : startYear + 1;
    const amount = x.taxAfterTds * share - paid;
    paid += amount;
    return { date: `${year}-${md}`, amount };
  });
  return { instalments, uses };
}
