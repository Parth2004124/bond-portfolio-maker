// Rules the tax library must keep for any income. 500 seeded random cases each; the seed prints on failure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fc, check } from "../../helpers/property.mjs";
import { tax } from "../../../docs/engine/index.mjs";
import { R26 } from "../../helpers/tax.mjs";

const amount = fc.integer({ min: 0, max: 600_000_000 });          // Rs 0 to Rs 60 crore
const near = fc.integer({ min: 0, max: 3_000_000 });
// Bias draws towards the edges where the rules change, so the zones are tested and not just the open ranges.
const edges = [400000, 500000, 1200000, 1270588, 5000000, 10000000, 20000000, 50000000];
const income = fc.oneof(amount, fc.tuple(fc.constantFrom(...edges), fc.integer({ min: -200000, max: 200000 })).map(([e, d]) => Math.max(0, e + d)));
const band = fc.constantFrom("below60", "60to79", "80plus");
const regime = fc.constantFrom("new", "old");
const T = (h, r) => tax.taxUnder(h, r, R26).tax;
const person = (ageBand, slabOther, more = {}) => ({ kind: "individual", ageBand, income: { slabOther, ...more } });

test("tax never falls as income rises, in both regimes, every age band and for an HUF", () => {
  check(fc.property(income, near, band, regime, fc.boolean(), (x, d, b, r, isHuf) => {
    const h = (v) => (isHuf ? { kind: "huf", income: { slabOther: v } } : person(b, v));
    assert.ok(T(h(x + d), r) >= T(h(x), r) - 1e-6);
  }));
});

test("take-home falls only inside a relief zone, by at most 4% of the extra income, plus the old regime's rebate cliff", () => {
  // The 4% is the cess charged on relieved tax. The old regime has no marginal relief on its Rs 5 lakh rebate, so
  // crossing Rs 5 lakh can cost the lost rebate with cess: Rs 13,000 below 60, Rs 10,400 from 60 to 79, nothing at 80+.
  const cliff = { below60: 13000, "60to79": 10400, "80plus": 0 };
  check(fc.property(income, near, band, regime, (x, d, b, r) => {
    const y = x + d;
    const net = (v) => v - T(person(b, v), r);
    const allowed = 0.04 * d + (r === "old" && x <= 500000 && y > 500000 ? cliff[b] : 0);
    assert.ok(net(y) >= net(x) - allowed - 1e-6, `take-home fell from ${net(x)} at ${x} to ${net(y)} at ${y}`);
  }));
});

test("the cheaper regime never costs more than either regime", () => {
  check(fc.property(income, income, band, (slab, deductions, b) => {
    const h = { ...person(b, slab), oldRegimeDeductions: deductions % 500000 };
    const best = tax.bestRegime(h, R26);
    assert.ok(best.chosen.tax <= best.new.tax && best.chosen.tax <= best.old.tax);
  }));
});

test("tax is never negative and never more than the income", () => {
  check(fc.property(income, fc.integer({ min: 0, max: 50_000_000 }), fc.integer({ min: 0, max: 50_000_000 }), band, regime, (s, eq, bd, b, r) => {
    const h = person(b, s, { equityLong: eq, bondLong: bd });
    const t = T(h, r);
    assert.ok(t >= 0 && t <= s + eq + bd + 1e-6);
  }));
});

test("adding a gain never lowers the tax", () => {
  check(fc.property(income, fc.integer({ min: 0, max: 30_000_000 }), fc.constantFrom("equityShort", "equityLong", "bondLong"), band, regime, (s, g, k, b, r) => {
    assert.ok(T(person(b, s, { [k]: g }), r) >= T(person(b, s), r) - 1e-6);
  }));
});

test("tax plus surcharge just above a surcharge threshold exceeds the tax at the threshold by no more than the extra income", () => {
  check(fc.property(fc.constantFrom(5000000, 10000000, 20000000, 50000000), fc.integer({ min: 1, max: 2_000_000 }), regime, (t, d, r) => {
    const before = (v) => { const x = tax.taxUnder(person("below60", v), r, R26); return x.slabTax - x.rebate + x.gainsTax + x.surcharge; };
    assert.ok(before(t + d) <= before(t) + d + 1e-6);
  }));
});

test("rounded tax is the tax on income rounded to Rs 10, itself rounded to Rs 10", () => {
  check(fc.property(income, band, regime, (x, b, r) => {
    const res = tax.taxUnder(person(b, x), r, R26);
    const onRounded = tax.taxUnder(person(b, Math.round(x / 10) * 10), r, R26).tax;
    assert.equal(res.taxRounded % 10, 0);
    assert.equal(res.taxRounded, Math.round(onRounded / 10) * 10);
  }));
});
