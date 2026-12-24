// @ts-check
// Protection before investment: the emergency fund, term cover on the earner's life, and the yearly
// health premium the income must pay. No premiums are quoted; the user enters them.
import { addMonths } from "./core/dates.mjs";

/**
 * The emergency fund: months x monthly household expenses. It is set aside before anything is invested,
 * and its interest is not counted. Refuses when it would take all of the capital.
 * @param {{ months: number, monthlyExpenses: number, capital?: number }} x
 */
export function emergencyFund(x) {
  if (!(x.months >= 0) || !(x.monthlyExpenses >= 0)) throw new Error("months and expenses must be 0 or more");
  const amount = x.months * x.monthlyExpenses;
  if (x.capital !== undefined && amount >= x.capital) return { amount, ok: false, reason: "The emergency fund takes all of the capital, so nothing is left to invest" };
  return { amount, ok: true, left: x.capital === undefined ? undefined : x.capital - amount };
}

/**
 * Today's value of a yearly amount A paid at each year end for n years, rising at g, discounted at d.
 * When g = d it is A x n / (1 + d).
 * @param {number} A @param {number} n @param {number} g @param {number} d
 */
export function pvGrowing(A, n, g, d) {
  if (!(n >= 0) || !(d > -1)) throw new Error("years must be 0 or more and the discount rate above -100%");
  if (Math.abs(g - d) < 1e-12) return (A * n) / (1 + d);
  return (A / (d - g)) * (1 - ((1 + g) / (1 + d)) ** n);
}

/**
 * Term cover on the earner's life by the needs method: today's value of the dependants' support, plus
 * loans and goals, less money already set aside and cover already held. Never below 0.
 * @param {{ yearlySupport: number, years: number, growth: number, discount: number, loans?: number, goals?: number, setAside?: number, existingCover?: number }} x
 */
export function coverByNeeds(x) {
  const pv = pvGrowing(x.yearlySupport, x.years, x.growth, x.discount);
  const need = pv + (x.loans ?? 0) + (x.goals ?? 0) - (x.setAside ?? 0) - (x.existingCover ?? 0);
  return { presentValue: pv, cover: Math.max(0, need) };
}

/**
 * Term cover by the income method (human life value): today's value of the share of income that goes to
 * others, from now to retirement.
 * @param {{ income: number, shareToOthers: number, yearsToRetirement: number, growth: number, discount: number }} x
 */
export function coverByIncome(x) {
  if (!(x.shareToOthers >= 0 && x.shareToOthers <= 1)) throw new Error("shareToOthers must be between 0 and 1");
  return { cover: pvGrowing(x.income * x.shareToOthers, x.yearsToRetirement, x.growth, x.discount) };
}

/**
 * Health premiums as dated yearly costs, rising at a stated rate, each with its renewal reminder date.
 * @param {{ premium: number, renewal: string, years: number, rise: number }} x
 */
export function healthPremiums(x) {
  if (!(x.premium >= 0) || !(x.years >= 0)) throw new Error("premium and years must be 0 or more");
  return Array.from({ length: x.years }, (_, t) => ({ date: addMonths(x.renewal, 12 * t), amount: x.premium * (1 + x.rise) ** t }));
}
