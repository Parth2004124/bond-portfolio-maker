// Family portfolio: a safe bucket (SCSS, bank FDs, Wint bonds) that pays the income, and an
// equity bucket (a Nifty 50 index fund) that grows and refills it. Yearly steps. Plans only.
//
// Each year, in order:
//   1. the safe bucket earns its blended yield (interest, taxed at each holder's slab);
//      the equity bucket grows (or falls) by the equity return for that year;
//   2. the income and its tax are paid from the safe bucket;
//   3. if equity rose that year, equity is sold to top the safe bucket back up to `safeYears`
//      of next year's income; gains are taxed as long-term (12.5% above Rs 1.25 lakh per holder
//      per year). In a year equity fell, nothing is sold, unless the safe bucket would run dry.
// The emergency fund sits outside both buckets and is never drawn.
import * as R from "./retirement.mjs";

export const LTCG = { rate: 0.125, exempt: 125000 };

function ltcgTax(gain, persons) {
  // The Rs 1.25 lakh exemption is per holder per year; an HUF gets it too. Unused basic exemption is not set off (conservative).
  return persons.reduce((a, p) => a + Math.max(0, gain * p.share - LTCG.exempt) * LTCG.rate * 1.04, 0);
}

// cfg: { monthly, years, growth, keep, persons, safeYield, eqReturn (number or array by year),
//        safeYears, eqShare (share of investable money in equity at the start, or null = whatever
//        is left after safeYears of income) }
export function simulateFamily(C, cfg) {
  const N = cfg.years, persons = cfg.persons;
  const need0 = cfg.monthly * 12;
  const eqR = (t) => (Array.isArray(cfg.eqReturn) ? cfg.eqReturn[t] ?? cfg.eqReturn[cfg.eqReturn.length - 1] : cfg.eqReturn);
  let safe, eq;
  if (cfg.eqShare !== null && cfg.eqShare !== undefined) { eq = C * cfg.eqShare; safe = C - eq; }
  else { safe = Math.min(C, need0 * cfg.safeYears); eq = C - safe; }
  let cost = eq, minTotal = Infinity, ranDry = false;
  const rows = [];
  for (let t = 0; t < N; t++) {
    const need = need0 * (1 + cfg.growth) ** t;
    const interest = safe * cfg.safeYield;
    const r = eqR(t);
    const eqBefore = eq; eq = eq * (1 + r);
    let tax = 0;
    persons.forEach((p) => (tax += R.addedTax(p, interest * p.share, 0).added));
    safe += interest - tax - need;
    // refill
    const target = need * (1 + cfg.growth) * cfg.safeYears;
    let sold = 0, cgt = 0;
    const short = Math.max(0, target - safe);
    const mustSell = safe < 0;                       // safe bucket ran dry: sell whatever the year
    if (eq > 0 && short > 0 && (r >= 0 || mustSell)) {
      const want = mustSell && r < 0 ? -safe : short;
      // sell enough that, after tax on the gain, `want` reaches the safe bucket
      const gainShare = eq > 0 ? Math.max(0, 1 - cost / eq) : 0;
      let gross = Math.min(eq, want);
      for (let i = 0; i < 30; i++) { cgt = ltcgTax(gross * gainShare, persons); const g2 = Math.min(eq, want + cgt); if (Math.abs(g2 - gross) < 0.5) break; gross = g2; }
      cgt = ltcgTax(gross * gainShare, persons);
      cost -= cost * (gross / eq); eq -= gross; sold = gross; safe += gross - cgt;
    }
    if (safe < -1) ranDry = true;
    const total = safe + eq;
    minTotal = Math.min(minTotal, total);
    rows.push({ t, need, interest, tax, cgt, eqReturn: r, eqGain: eq + sold - eqBefore, sold, safe, eq, total });
  }
  const final = rows.length ? rows[rows.length - 1].total : C;
  const target = cfg.keep ? C : 0;
  return { rows, final, ok: !ranDry && minTotal >= -1 && final >= target - 1 };
}

const bisect = (ok, lo, hi, it = 60) => { for (let i = 0; i < it; i++) { const m = (lo + hi) / 2; if (ok(m)) hi = m; else lo = m; } return hi; };
export function capitalNeededFamily(cfg) {
  const hi = cfg.monthly * 12 * 300 + 1;
  if (!simulateFamily(hi, cfg).ok) return null;
  return bisect((C) => simulateFamily(C, cfg).ok, 0, hi);
}
export function maxIncomeFamily(C, cfg) {
  let lo = 0, hi = Math.max(1, C);
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (simulateFamily(C, { ...cfg, monthly: m }).ok) lo = m; else hi = m; }
  return lo;
}

// Blended yield of the safe bucket from its parts: [{ amount, rate }]
export function blend(parts) {
  const tot = parts.reduce((a, p) => a + p.amount, 0);
  return tot ? parts.reduce((a, p) => a + p.amount * p.rate, 0) / tot : 0;
}
