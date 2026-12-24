import { test } from "node:test";
import assert from "node:assert/strict";
import { scss, fd, bond } from "../../../docs/engine/index.mjs";

const near = (got, want, tol = 1e-6) => assert.ok(Math.abs(got - want) <= tol, `got ${got}, want ${want}`);

test("who may open SCSS: individuals from their 60th birthday, never an HUF or a non-resident", () => {
  assert.deepEqual(scss.canOpen({ kind: "individual", dob: "1967-02-15" }, "2027-02-15"), { ok: true, from: "2027-02-15" });
  assert.equal(scss.canOpen({ kind: "individual", dob: "1967-02-15" }, "2027-02-14").ok, false);
  assert.match(scss.canOpen({ kind: "huf" }, "2027-01-01").reason, /HUF/);
  assert.match(scss.canOpen({ kind: "individual", dob: "1950-01-01", resident: false }, "2027-01-01").reason, /Non-residents/);
  assert.match(scss.canOpen({ kind: "individual" }, "2027-01-01").reason, /Date of birth/);
  assert.equal(scss.room(3000000, 1200000), 1800000);
  assert.equal(scss.room(3000000, 3500000), 0);
});

test("SCSS pays a quarter's interest every 3 months for 5 years, then the deposit", () => {
  const f = scss.scssFlows({ deposit: 3000000, rate: 0.082, open: "2026-12-24", termYears: 5, blockYears: 3 });
  assert.equal(f.length, 20);
  assert.ok(f.every((x) => x.interest === 61500));
  assert.equal(f.at(-1).date, "2031-12-24");
  assert.equal(f.at(-1).principal, 3000000);
  assert.throws(() => scss.scssFlows({ deposit: 0, rate: 0.08, open: "2026-12-24", termYears: 5, blockYears: 3 }), /deposit above 0/);
});

test("each extension adds 3 years at its own rate", () => {
  const f = scss.scssFlows({ deposit: 1000000, rate: 0.082, open: "2026-12-24", termYears: 5, blockYears: 3, extensions: [0.075, 0.07] });
  assert.equal(f.length, 44);
  assert.equal(f[20].interest, 18750);   // 10 lakh x 7.5% / 4
  assert.equal(f[32].interest, 17500);   // 10 lakh x 7% / 4
  assert.equal(f.at(-1).date, "2037-12-24");
});

test("closing early pays interest to the closing date with the deposit", () => {
  const f = scss.scssFlows({ deposit: 3000000, rate: 0.082, open: "2026-12-24", termYears: 5, blockYears: 3, closeOn: "2027-03-24" });
  // closing on a quarter date: that quarter's interest and the deposit arrive together
  assert.deepEqual(f, [{ date: "2027-03-24", interest: 61500, principal: 3000000 }]);
  const g = scss.scssFlows({ deposit: 3000000, rate: 0.082, open: "2026-12-24", termYears: 5, blockYears: 3, closeOn: "2027-02-08" });
  near(g[0].interest, (3000000 * 0.082 * 46) / 365);
  assert.equal(g[0].principal, 3000000);
});

test("on the holder's death the spouse continues the account only when the scheme allows it", () => {
  const base = { joint: false, spouseSoleNominee: true, spouseEligible: true, spouseHasOwnAccount: false };
  assert.equal(scss.onDeath(base).outcome, "continued");
  assert.equal(scss.onDeath({ ...base, spouseHasOwnAccount: true }).outcome, "closed");
  assert.equal(scss.onDeath({ ...base, spouseEligible: false }).outcome, "closed");
  assert.equal(scss.onDeath({ ...base, spouseSoleNominee: false }).outcome, "closed");
  assert.equal(scss.onDeath({ ...base, spouseSoleNominee: false, joint: true }).outcome, "continued");
});

test("FDs: payout pays each quarter, cumulative pays at maturity, both compounded quarterly", () => {
  const p = fd.fdFlows({ principal: 100000, rate: 0.0705, open: "2026-12-24", years: 1, kind: "payout" });
  assert.equal(p.length, 4);
  near(p[0].interest, 1762.5);
  assert.equal(p.at(-1).principal, 100000);
  const c = fd.fdFlows({ principal: 100000, rate: 0.0705, open: "2026-12-24", years: 5, kind: "cumulative" });
  near(c[0].interest, 100000 * (1.017625 ** 20 - 1));
  assert.equal(c[0].date, "2031-12-24");
  near(fd.effective(0.0705), 1.017625 ** 4 - 1);
  assert.throws(() => fd.fdFlows({ principal: 1, rate: 0.07, open: "2026-12-24", years: 1.1, kind: "payout" }), /whole quarters/);
  assert.throws(() => fd.fdFlows({ principal: 1, rate: 0.07, open: "2026-12-24", years: 1, kind: "sweep" }), /Unknown FD kind/);
});

test("deposits above the insured amount are split across banks", () => {
  assert.deepEqual(fd.splitAcrossBanks(1200000, 491340), [491340, 491340, 217320]);
  assert.deepEqual(fd.splitAcrossBanks(491340, 491340), [491340]);
  assert.deepEqual(fd.splitAcrossBanks(0, 491340), []);
  assert.throws(() => fd.splitAcrossBanks(1, 0), /per-bank limit/);
  // the cumulative FD at its insured principal is worth exactly the limit at maturity
  const P = fd.insuredPrincipal({ limit: 500000, rate: 0.0705, years: 5, kind: "cumulative" });
  const f = fd.fdFlows({ principal: P, rate: 0.0705, open: "2026-12-24", years: 5, kind: "cumulative" });
  near(f[0].interest + f[0].principal, 500000, 1e-6);
  assert.deepEqual(bond.byPlanYear(f, "2026-12-24", 5).principal.slice(5), [P]);
});
