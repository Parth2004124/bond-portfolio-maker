import { test } from "node:test";
import assert from "node:assert/strict";
import { fc, check } from "../../helpers/property.mjs";
import { picker } from "../../../docs/engine/index.mjs";
import { highs, base, corp, holder } from "../../helpers/picker.mjs";

const offer = fc.record({
  coupon: fc.double({ min: 0.06, max: 0.14, noNaN: true }), price: fc.double({ min: 92, max: 106, noNaN: true }),
  lotFace: fc.constantFrom(10000, 25000), years: fc.integer({ min: 1, max: 6 }), issuer: fc.integer({ min: 0, max: 2 }),
  kind: fc.constantFrom("corporate", "corporate", "gsec", "sdl"),
});
const toOffer = (/** @type {any} */ o, /** @type {number} */ i) => ({
  ...corp(`O${i}`, o.kind === "corporate" ? `Issuer ${o.issuer}` : o.kind === "gsec" ? "Government of India" : `State ${o.issuer}`, o.coupon, `${2026 + o.years}-12-24`,
    { price: o.price, lotFace: o.lotFace, frequency: "semiannual" }),
  kind: o.kind, ...(o.kind === "sdl" ? { state: `State ${o.issuer}` } : {}),
});

test("the picker never breaks a limit, buys only whole lots and never spends more than it has", () => {
  check(fc.property(fc.array(offer, { minLength: 1, maxLength: 8 }), fc.integer({ min: 0, max: 8000000 }), fc.constantFrom(0, 0.156, 0.312),
    (os, money, rate) => {
      const x = base({ offers: os.map(toOffer), money, holders: [holder("a", rate)] });
      const r = picker.pickBonds(x, highs);
      assert.ok(r.spent <= money + 1e-6);
      assert.ok(r.holdings.every((h) => Number.isInteger(h.lots) && h.lots > 0));
      if (r.band) {
        const { cols } = picker.columns(x);
        const lots = cols.map((c) => r.holdings.find((h) => h.id === c.o.id)?.lots ?? 0);
        assert.equal(picker.keepsLimits(cols, lots, x, r.band), true);
      } else assert.equal(r.spent, 0);
      assert.ok(Number.isFinite(r.value) && r.value >= 0);
    }), { runs: 150 });
});

test("on small cases the picker's value is the best a brute-force search of whole lots finds", () => {
  check(fc.property(fc.array(offer, { minLength: 1, maxLength: 3 }), fc.integer({ min: 20000, max: 150000 }), fc.constantFrom(0, 0.312),
    (os, money, rate) => {
      const x = base({ offers: os.map(toOffer), money, holders: [holder("a", rate)] });
      const r = picker.pickBonds(x, highs);
      const { cols } = picker.columns(x);
      let best = 0;
      const lots = cols.map(() => 0);
      const walk = (/** @type {number} */ j) => {
        if (j === cols.length) {
          for (const band of picker.bandRuns(x.limits)) if (picker.keepsLimits(cols, lots, x, band)) best = Math.max(best, lots.reduce((a, n, k) => a + n * cols[k].value, 0));
          return;
        }
        for (let n = 0; n * cols[j].cost <= money + 1e-9; n++) { lots[j] = n; walk(j + 1); }
        lots[j] = 0;
      };
      walk(0);
      assert.ok(Math.abs(r.value - best) <= 1e-6 * Math.max(1, best) + 1e-6, `picker ${r.value} vs brute force ${best}`);
    }), { runs: 100 });
});
