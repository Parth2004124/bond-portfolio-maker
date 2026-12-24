// @ts-check
// Which of the day's buyable offers the plan considers. The full list can hold thousands of bonds; the
// whole-lot search is quick with a few dozen. So the pool keeps, without anyone choosing:
//   - government securities and T-bills that mature within the plan: the best yield for each kind and year
//   - corporate bonds rated by an agency the engine has a default table for, best yield first, at most two
//     per issuer, starting with `corporate` of them
// When the plan leaves money as cash because the caps on one bond or one issuer bind, the worker calls
// widen() and plans again with twice the corporate bonds, so a short list never reaches the family as "add a
// bond" (fault-finder, PR #14 review).
import { bond } from "../../docs/engine/index.mjs";

export const AGENCIES_WITH_TABLES = ["CRISIL"];
export const START = 24;

/** Yield to maturity of an offer at its price, per year; null when it can't be worked out. @param {any} o @param {string} settle */
export function yieldOf(o, settle) {
  if (typeof o.ytm === "number") return o.ytm;
  try {
    const flows = bond.cashFlows({ coupon: o.coupon ?? 0, frequency: o.frequency, maturity: o.maturity, face: 100 }, settle);
    const y = bond.yieldFromPrice(flows, settle, o.price + (o.accrued ?? 0));
    return Number.isFinite(y) ? y : null;
  } catch { return null; }
}

/**
 * @param {any[]} offers  the day's buyable offers (the app's /api/universe)
 * @param {{ settle: string, end: string, corporate?: number }} o
 */
export function pool(offers, o) {
  const n = o.corporate ?? START;
  const gov = new Map(), corp = [];
  let corporateAvailable = 0;
  for (const x of offers) {
    if (x.maturity > o.end) continue;
    const y = yieldOf(x, o.settle);
    if (y === null || y <= 0 || y > 0.2) continue;
    if (x.kind === "corporate") {
      if (!AGENCIES_WITH_TABLES.includes(x.agency)) continue;
      corporateAvailable++;
      corp.push({ x, y });
      continue;
    }
    const key = `${x.kind}-${x.kind === "tbill" ? x.maturity.slice(0, 7) : x.maturity.slice(0, 4)}`;
    const had = gov.get(key);
    if (!had || y > had.y) gov.set(key, { x, y });
  }
  corp.sort((a, b) => b.y - a.y);
  const perIssuer = new Map(), picked = [];
  for (const c of corp) {
    if (picked.length >= n) break;
    const k = c.x.issuer;
    if ((perIssuer.get(k) ?? 0) >= 2) continue;
    perIssuer.set(k, (perIssuer.get(k) ?? 0) + 1);
    picked.push(c.x);
  }
  return { offers: [...[...gov.values()].map((g) => g.x), ...picked], corporate: picked.length, corporateAvailable, issuers: perIssuer.size };
}

/** Should the plan be worked out again with more corporate bonds? @param {any} plan @param {{ corporate: number, corporateAvailable: number }} p */
export function widen(plan, p) {
  const pick = plan?.pick;
  if (!pick || p.corporate >= p.corporateAvailable) return false;
  const money = (pick.spent ?? 0) + (pick.leftover ?? 0);
  return money > 0 && pick.leftover / money > 0.02 && /limits/.test(pick.leftoverLine?.reason ?? "");
}
