// @ts-check
// Formatting for the family planner page: rupees with Indian digit grouping, in lakh and crore.

/** 1234567.8 -> "12,34,568" (rounded to the rupee, Indian grouping). @param {number} n */
export function inr(n) {
  if (!Number.isFinite(n)) return "-";
  const neg = n < 0, s = String(Math.round(Math.abs(n)));
  const head = s.slice(0, -3), tail = s.slice(-3);
  const grouped = head ? head.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + tail : tail;
  return (neg ? "-" : "") + grouped;
}

/** Rupees for reading: below Rs 1 lakh in full, then lakh, then crore. @param {number} n */
export function rs(n) {
  if (!Number.isFinite(n)) return "-";
  const a = Math.abs(n), sign = n < 0 ? "-" : "";
  if (a >= 1e7) return `${sign}₹${trim(a / 1e7)} crore`;
  if (a >= 1e5) return `${sign}₹${trim(a / 1e5)} lakh`;
  return `${sign}₹${inr(a)}`;
}
const trim = (/** @type {number} */ v) => v.toFixed(2).replace(/\.?0+$/, "");

/** 0.07394 -> "7.39%". @param {number} r @param {number} [dp] */
export const pct = (r, dp = 2) => (Number.isFinite(r) ? `${(r * 100).toFixed(dp).replace(/\.?0+$/, "")}%` : "-");

/** "2026-04-01" -> "1 Apr 2026". @param {string} iso */
export function day(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${"Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[m - 1]} ${y}`;
}

/** Escape text for HTML. @param {unknown} s */
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
