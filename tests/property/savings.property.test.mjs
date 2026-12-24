import { test } from "node:test";
import assert from "node:assert/strict";
import { fc, check } from "../helpers/property.mjs";
import { fd, scss, protection } from "../../docs/engine/index.mjs";
import { addDays } from "../../docs/engine/core/dates.mjs";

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

const openDate = fc.integer({ min: 0, max: 3650 }).map((d) => addDays("2026-12-24", d));

test("SCSS interest over the term is within a few days' interest of deposit x rate x years, and the deposit comes back once", () => {
  check(fc.property(fc.integer({ min: 1, max: 30 }).map((k) => k * 100000), rate, fc.array(rate, { maxLength: 3 }), openDate, (dep, r, ext, open) => {
    const f = scss.scssFlows({ deposit: dep, rate: r, open, termYears: 5, blockYears: 3, extensions: ext });
    const want = dep * (r * 5 + ext.reduce((a, b) => a + b * 3, 0));
    const top = Math.max(r, ...ext);
    // only the part quarters differ from rate / 4: at most two per rate change, each off by under 2 days
    assert.ok(Math.abs(f.reduce((a, x) => a + x.interest, 0) - want) <= (dep * top * 2 * (ext.length + 1)) / 365 + 1e-6);
    assert.equal(f.reduce((a, x) => a + x.principal, 0), dep);
    // every payment but the last is on a weekday early in January, April, July or October
    for (const x of f.slice(0, -1)) {
      const d = new Date(x.date + "T00:00:00Z");
      assert.ok([0, 3, 6, 9].includes(d.getUTCMonth()) && d.getUTCDate() <= 3 && d.getUTCDay() % 6 !== 0, x.date);
    }
    for (let k = 1; k < f.length; k++) assert.ok(f[k].date > f[k - 1].date);
  }));
});

test("after a death, a longer claim period never lowers the total and the deposit comes back once, later", () => {
  check(fc.property(rate, openDate, fc.integer({ min: 1, max: 1800 }), fc.integer({ min: 0, max: 365 }), (r, open, at, days) => {
    const closeOn = addDays(open, at);
    const base = { deposit: 1000000, rate: r, open, termYears: 5, blockYears: 3, closeOn };
    const a = scss.scssFlows({ ...base, afterDeath: { savingsRate: 0.04, claimDays: days } });
    const b = scss.scssFlows({ ...base, afterDeath: { savingsRate: 0.04, claimDays: days + 30 } });
    const sum = (/** @type {any[]} */ f) => f.reduce((s, x) => s + x.interest, 0);
    assert.ok(sum(b) >= sum(a) - 1e-6);
    assert.equal(a.filter((x) => x.principal > 0).length, 1);
    assert.equal(a.at(-1).date, addDays(closeOn, days));
    assert.ok(a.slice(0, -1).every((x) => x.date <= closeOn));
  }));
});

test("cover rises with the years of support and falls as the discount rate rises", () => {
  check(fc.property(fc.integer({ min: 1, max: 1e7 }), fc.integer({ min: 0, max: 50 }), fc.double({ min: 0, max: 0.1, noNaN: true }), fc.double({ min: 0.01, max: 0.15, noNaN: true }), (A, n, g, d) => {
    assert.ok(protection.pvGrowing(A, n + 1, g, d) >= protection.pvGrowing(A, n, g, d) - 1e-6);
    assert.ok(protection.pvGrowing(A, n, g, d + 0.01) <= protection.pvGrowing(A, n, g, d) + 1e-6);
  }));
});
