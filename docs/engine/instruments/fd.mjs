// @ts-check
// Bank fixed deposits: payout and cumulative FDs at a rate compounded quarterly, and the deposit
// insurance limit per depositor per bank (principal and interest together).
import { addMonths, toDay } from "../core/dates.mjs";

/** A bank's quoted rate (compounded quarterly) as an effective annual rate. @param {number} r */
export const effective = (r) => (1 + r / 4) ** 4 - 1;

/**
 * Cash flows of one FD. "payout" pays interest every quarter and the principal at maturity; "cumulative"
 * pays everything at maturity.
 * @param {{ principal: number, rate: number, open: string, years: number, kind: "payout" | "cumulative" }} x
 */
export function fdFlows(x) {
  if (!(x.principal > 0) || !(x.rate >= 0) || !(x.years > 0) || !Number.isInteger(x.years * 4)) throw new Error("An FD needs a principal above 0, a rate of 0 or more and a term in whole quarters");
  toDay(x.open);
  const q = x.years * 4, end = addMonths(x.open, x.years * 12);
  if (x.kind === "cumulative") return [{ date: end, interest: x.principal * ((1 + x.rate / 4) ** q - 1), principal: x.principal }];
  if (x.kind !== "payout") throw new Error(`Unknown FD kind: ${x.kind}`);
  return Array.from({ length: q }, (_, i) => ({ date: addMonths(x.open, (i + 1) * 3), interest: (x.principal * x.rate) / 4, principal: i === q - 1 ? x.principal : 0 }));
}

/**
 * The most that can go into one bank so the insured amount, principal plus interest, stays within the
 * limit: for a cumulative FD the value at maturity; for a payout FD, principal plus one quarter's interest.
 * @param {{ limit: number, rate: number, years: number, kind: "payout" | "cumulative" }} x
 */
export function insuredPrincipal(x) {
  return x.kind === "cumulative" ? x.limit / (1 + x.rate / 4) ** (4 * x.years) : x.limit / (1 + x.rate / 4);
}

/**
 * Split an FD amount across banks so each stays within the insured principal.
 * @param {number} amount
 * @param {number} perBank
 */
export function splitAcrossBanks(amount, perBank) {
  if (!(amount >= 0) || !(perBank > 0)) throw new Error("amount must be 0 or more and the per-bank limit above 0");
  if (amount === 0) return [];
  const n = Math.ceil(amount / perBank - 1e-9);
  return Array.from({ length: n }, (_, i) => (i < n - 1 ? perBank : amount - perBank * (n - 1)));
}

/**
 * The warning the page shows beside any FD placed for insurance (fault-finder S5-06): the limit is per
 * depositor per bank across every deposit there, and the planner doesn't read existing holdings.
 */
export const INSURANCE_WARNING = {
  text: "Deposit insurance covers up to Rs 5 lakh for each person at each bank, across all their deposits there, savings and current accounts included, and merged banks count as one. The planner doesn't know what you already hold, so any savings or other FDs at the same bank reduce the insured room shown here.",
  uses: ["dicgc.limit"],
};
