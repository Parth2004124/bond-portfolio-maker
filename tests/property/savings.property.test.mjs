import { test } from "node:test";
import assert from "node:assert/strict";
import { fc, check } from "../helpers/property.mjs";
import { fd, scss, protection } from "../../docs/engine/index.mjs";

const rate = fc.double({ min: 0.01, max: 0.12, noNaN: true });

test("an FD placed at its insured principal is never worth more than the limit while insured", () => {
  check(fc.property(rate, fc.integer({ min: 1, max: 10 }), fc.constantFrom("payout", "cumulative"), (r, years, kind) => {
    const P = fd.insuredPrincipal({ limit: 500000, rate: r, years, kind });
    const f = fd.fdFlows({ principal: P, rate: r, open: "2026-12-24", years, kind });
    const peak = kind === "cumulative" ? f[0].principal + f[0].interest : P + f[0].interest;
    assert.ok(peak <= 500000 + 1e-6);
  }));
});

test("splitting across banks keeps the total and never passes the per-bank amount", () => {
  check(fc.property(fc.integer({ min: 0, max: 500_000_000 }), fc.integer({ min: 1000, max: 500000 }), (amt, per) => {
    const s = fd.splitAcrossBanks(amt, per);
    assert.ok(Math.abs(s.reduce((a, b) => a + b, 0) - amt) < 1e-6);
    assert.ok(s.every((x) => x > 0 && x <= per + 1e-6));
  }));
});

test("SCSS interest over the term is deposit x rate x years, and the deposit comes back once", () => {
  check(fc.property(fc.integer({ min: 1, max: 30 }).map((k) => k * 100000), rate, fc.array(rate, { maxLength: 3 }), (dep, r, ext) => {
    const f = scss.scssFlows({ deposit: dep, rate: r, open: "2026-12-24", termYears: 5, blockYears: 3, extensions: ext });
    const want = dep * (r * 5 + ext.reduce((a, b) => a + b * 3, 0));
    assert.ok(Math.abs(f.reduce((a, x) => a + x.interest, 0) - want) < 1e-4);
    assert.equal(f.reduce((a, x) => a + x.principal, 0), dep);
  }));
});

test("cover rises with the years of support and falls as the discount rate rises", () => {
  check(fc.property(fc.integer({ min: 1, max: 1e7 }), fc.integer({ min: 0, max: 50 }), fc.double({ min: 0, max: 0.1, noNaN: true }), fc.double({ min: 0.01, max: 0.15, noNaN: true }), (A, n, g, d) => {
    assert.ok(protection.pvGrowing(A, n + 1, g, d) >= protection.pvGrowing(A, n, g, d) - 1e-6);
    assert.ok(protection.pvGrowing(A, n, g, d + 0.01) <= protection.pvGrowing(A, n, g, d) + 1e-6);
  }));
});
