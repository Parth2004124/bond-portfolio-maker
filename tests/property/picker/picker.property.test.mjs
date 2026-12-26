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
      // the whole-lot search stops within Rs 100 of value of the best (registry picker.mip-gap), so the picker
      // may sit up to that far below the brute force, never above it (seed 667170281 found Rs 57 below)
      assert.ok(r.value <= best + 1e-6 * Math.max(1, best) + 1e-6 && r.value >= best - 100 - 1e-6, `picker ${r.value} vs brute force ${best}`);
    }), { runs: 100 });
});

// The split search is a local search, so it is held to within Rs 2,000 or 0.5% of the best 5%-step split;
// the fault it guards against (all the money on one holder) costs lakhs a year.
test("the family split is within Rs 2,000 or 0.5% of the best split in 5% steps, scored by the tax engine", async () => {
  const { pickerFamily, pickerTax } = await import("../../../docs/engine/index.mjs");
  const { R26 } = await import("../../helpers/tax.mjs");
  const g = (/** @type {string} */ id, /** @type {number} */ c, /** @type {string} */ m) => ({ id, issuer: "Government of India", kind: "gsec", lotFace: 10000, price: 100, coupon: c, frequency: "semiannual", maturity: m });
  check(fc.property(fc.integer({ min: 0, max: 2500000 }), fc.integer({ min: 0, max: 2500000 }), fc.integer({ min: 10, max: 400 }).map((k) => k * 100000),
    (o1, o2, money) => {
      const ind = (/** @type {string} */ id, /** @type {number} */ o, /** @type {number | undefined} */ m) => ({ tax: { id, kind: "individual", ageBand: "below60", otherIncome: { slabOther: o } }, ...(m !== undefined ? { money: m } : {}) });
      const x = base({ offers: [g("G1", 0.074, "2034-12-24"), g("G2", 0.0755, "2036-12-24")], money, files: [R26], holders: [ind("a", o1), ind("b", o2)] });
      const r = pickerFamily.pickForFamily(x, highs);
      assert.equal(r.usable, true);
      for (let k = 0; k <= 20; k++) {
        const p = pickerTax.pickWithTax({ ...x, holders: [ind("a", o1, (money * k) / 20), ind("b", o2, (money * (20 - k)) / 20)] }, highs);
        if (!p.usable) continue;
        const v = pickerFamily.familyValue(x, /** @type {any} */ (p.holdings));
        assert.ok(/** @type {any} */ (r).familyValue >= v - Math.max(2000, 0.005 * Math.abs(v)), `split ${k}/20 gives ${v}, the search ${/** @type {any} */ (r).familyValue}`);
      }
    }), { runs: 12 });
});
