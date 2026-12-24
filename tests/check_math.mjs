// Independent checks of the small bond planner's tax maths (planner.mjs). Run: node tests/check_math.mjs
// Each expected value is worked by hand (shown in the comment) from the slab tables, not from the code.
import * as P from "../docs/planner.mjs";
let fails = 0, n = 0;
const eq = (name, got, want, tol = 1) => { n++; const ok = Math.abs(got - want) <= tol; if (!ok) { fails++; console.log(`FAIL ${name}: got ${got}, want ${want}`); } };
const T = (x, reg = "new", age = "below_60") => Math.round(P.incomeTax(x, reg, age));

// ---- new regime, individual (tax year 2026-27), cess 4% ----
eq("new 4L", T(400000), 0);
eq("new 8L (rebate)", T(800000), 0);
eq("new 12L (rebate 60k covers 60k)", T(1200000), 0);
eq("new 12.1L marginal relief: min(61.5k, 10k)*1.04", T(1210000), 10400);
eq("new 12.75L: slab 71.25k < excess 75k", T(1275000), 74100);
eq("new 16L: 20k+40k+60k", T(1600000), 124800);
eq("new 24L: 300k", T(2400000), 312000);
eq("new 50L: 300k+780k", T(5000000), 1123200);
eq("new 50.1L surcharge relief: 1,080,000+10,000", T(5010000), 1133600);
eq("new 1Cr: 2.58M*1.10", T(10000000), 2951520);
eq("new 1.005Cr relief: 2.838M+50k", T(10050000), 3003520);
eq("new 5Cr: 14.58M*1.25", T(50000000), 18954000);
eq("new 6Cr: capped 25%", T(60000000), Math.round((300000 + 0.3 * (60000000 - 2400000)) * 1.25 * 1.04));
// ---- old regime ----
eq("old <60 5L rebate", T(500000, "old"), 0);
eq("old <60 5.01L: 12.5k+200", T(501000, "old"), Math.round((12500 + 200) * 1.04));
eq("old <60 8L", T(800000, "old"), 75400);
eq("old 60-79 3L", T(300000, "old", "60_to_80"), 0);
eq("old 60-79 7L: 10k+40k", T(700000, "old", "60_to_80"), 52000);
eq("old 80+ 5L", T(500000, "old", "above_80"), 0);
eq("old 80+ 8L: 60k", T(800000, "old", "above_80"), 62400);
eq("old 6Cr: 37% tier", T(60000000, "old"), 25379250);

// The first family page's checks (retirement.mjs, family.mjs) went with that page when the rebuilt engine
// replaced it (application plan, step 10); the engine's own unit, golden and property tests cover them.

console.log(`${n - fails} of ${n} checks passed`);
process.exit(fails ? 1 : 0);
