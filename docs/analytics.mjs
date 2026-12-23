// Bond analytics: duration, convexity, rate sensitivity, G-sec spread, expected credit loss, tax.
// All maths is on each bond's own cash flows from planner.mjs; market inputs come from benchmarks.json.
import * as P from "./planner.mjs";

const yrs = (d, from) => (d - from) / 365;

// ---------- G-sec curve ----------
export function gsecAt(bm, t) {
  const pts = bm.gsec.points;
  if (t <= pts[0].years) return pts[0].yield / 100;
  for (let i = 1; i < pts.length; i++) {
    if (t <= pts[i].years) {
      const a = pts[i - 1], b = pts[i];
      return (a.yield + (b.yield - a.yield) * (t - a.years) / (b.years - a.years)) / 100;
    }
  }
  return pts[pts.length - 1].yield / 100;
}

// ---------- price, duration, convexity (effective annual yield, ACT/365) ----------
function priceAt(s, settle, y) {
  return s.dates.reduce((a, d, k) => a + (s.interest[k] + s.principal[k]) * s.dirty / (1 + y) ** yrs(d, settle), 0);
}
export function riskMeasures(b, settle) {
  const s = P.schedule(b, settle);
  const y = b.ytm ?? b.coupon;
  let pv = 0, tw = 0, cx = 0;
  s.dates.forEach((d, k) => {
    const t = yrs(d, settle), cf = (s.interest[k] + s.principal[k]) * s.dirty;   // per 100 face
    const v = cf / (1 + y) ** t;
    pv += v; tw += t * v; cx += t * (t + 1) * cf / (1 + y) ** (t + 2);
  });
  const mac = tw / pv, mod = mac / (1 + y), conv = cx / pv;
  const p0 = priceAt(s, settle, y);
  const up = priceAt(s, settle, y + 0.01) / p0 - 1, down = priceAt(s, settle, y - 0.01) / p0 - 1;
  return { price: pv, macaulay: mac, modified: mod, convexity: conv, up100: up, down100: down, years: yrs(b.maturity, settle), y };
}

// ---------- credit ----------
export function ratingBand(r) {
  const k = P.ratingRank(r);
  if (k === null) return null;
  return k === 0 ? "AAA" : k <= 3 ? "AA" : k <= 6 ? "A" : k <= 9 ? "BBB" : k <= 12 ? "BB" : k <= 15 ? "B" : "C";
}
export function cumDefault(bm, band, t) {
  const c = bm.default_rates.cdr_pct[band];
  if (!c) return null;
  const pts = [[0, 0], [1, c[0]], [2, c[1]], [3, c[2]]];
  if (t >= 3) return Math.min(100, c[2] * t / 3) / 100;
  for (let i = 1; i < pts.length; i++) if (t <= pts[i][0]) {
    const [t0, v0] = pts[i - 1], [t1, v1] = pts[i];
    return (v0 + (v1 - v0) * (t - t0) / (t1 - t0)) / 100;
  }
  return c[2] / 100;
}
export function creditView(bm, b, settle, recoveryPct) {
  const band = ratingBand(b.rating), t = Math.max(1 / 365, yrs(b.maturity, settle));
  const pd = band ? cumDefault(bm, band, t) : null;
  const lgd = 1 - recoveryPct / 100;
  const el = pd === null ? null : pd * lgd;
  return { band, pd, el, elPerYear: el === null ? null : el / t };
}

// ---------- everything for one bond ----------
export function bondRow(bm, b, settle, recoveryPct) {
  const r = riskMeasures(b, settle);
  const g = gsecAt(bm, r.years);
  const c = creditView(bm, b, settle, recoveryPct);
  return { ...r, gsec: g, spread: r.y - g, ...c, riskAdjSpread: c.elPerYear === null ? null : r.y - g - c.elPerYear };
}

// ---------- portfolio ----------
export function portfolio(bm, bondsById, holdings, settle, recoveryPct) {
  const tot = holdings.reduce((a, h) => a + h.amount, 0) || 1;
  const w = (f) => holdings.reduce((a, h) => a + h.amount * f(h), 0) / tot;
  const rows = holdings.map((h) => ({ h, m: bondRow(bm, bondsById[h.id], settle, recoveryPct) }));
  const get = (k) => w((h) => rows.find((x) => x.h === h).m[k] ?? 0);
  const issuer = new Map(); holdings.forEach((h) => issuer.set(h.issuer, (issuer.get(h.issuer) || 0) + h.amount / tot));
  const hhi = [...issuer.values()].reduce((a, s) => a + s * s, 0);
  const elRupees = rows.reduce((a, x) => a + (x.m.el ?? 0) * x.h.amount, 0);
  const unrated = rows.filter((x) => x.m.el === null).reduce((a, x) => a + x.h.amount, 0);
  return {
    rows, modified: get("modified"), macaulay: get("macaulay"), convexity: get("convexity"),
    up100: get("up100"), down100: get("down100"), ytm: get("y"), spread: get("spread"),
    hhi, effIssuers: hhi ? 1 / hhi : 0, elRupees, unrated,
  };
}

// ---------- tax: what each regime leaves you ----------
export function taxCompare(planFn, p) {
  return ["new", "old"].map((regime) => ({ regime, r: planFn({ ...p, regime }) }));
}
