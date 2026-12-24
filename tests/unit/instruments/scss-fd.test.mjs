import { test } from "node:test";
import assert from "node:assert/strict";
import { scss, fd, bond } from "../../../docs/engine/index.mjs";
import { sumByTaxYear } from "../../../docs/engine/core/dates.mjs";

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

test("SCSS pays on calendar quarters: a part first quarter, whole quarters, then the last part with the deposit", () => {
  const f = scss.scssFlows({ deposit: 3000000, rate: 0.082, open: "2026-12-24", termYears: 5, blockYears: 3 });
  assert.equal(f.length, 21);
  assert.equal(f[0].date, "2027-01-01");
  near(f[0].interest, (3000000 * 0.082 * 8) / 365);           // 24 to 31 Dec: 8 days
  assert.deepEqual(f.slice(1, 5).map((x) => x.date), ["2027-04-01", "2027-07-01", "2027-10-01", "2028-01-03"]);  // 1 Jan 2028 is a Saturday
  assert.ok(f.slice(1, 20).every((x) => x.interest === 61500 && x.principal === 0));
  assert.equal(f.at(-1).date, "2031-12-24");
  near(f.at(-1).interest, (3000000 * 0.082 * 84) / 365);      // 1 Oct to 24 Dec 2031
  assert.equal(f.at(-1).principal, 3000000);
  assert.throws(() => scss.scssFlows({ deposit: 0, rate: 0.08, open: "2026-12-24", termYears: 5, blockYears: 3 }), /deposit above 0/);
});

test("a deposit on a quarter's first day has no part first quarter", () => {
  const f = scss.scssFlows({ deposit: 1000000, rate: 0.08, open: "2027-04-01", termYears: 5, blockYears: 3 });
  assert.equal(f.length, 20);
  assert.ok(f.every((x) => x.interest === 20000));
  assert.equal(f.at(-1).date, "2032-04-01");
  assert.equal(f.at(-1).principal, 1000000);
  // maturity on a Saturday quarter start: the last quarter comes with the deposit, not two days later
  const g = scss.scssFlows({ deposit: 1000000, rate: 0.08, open: "2039-10-01", termYears: 5, blockYears: 3 });
  assert.deepEqual(g.at(-1), { date: "2044-10-01", interest: 20000, principal: 1000000 });
  assert.ok(g.every((x) => x.date <= "2044-10-01"));
});

test("the April payment for January to March falls in the next tax year", () => {
  const f = scss.scssFlows({ deposit: 3000000, rate: 0.082, open: "2026-12-24", termYears: 5, blockYears: 3 });
  const ty = sumByTaxYear(f.map((x) => ({ date: x.date, amount: x.interest })));
  assert.equal(ty[0].taxYear, "2026-27");
  near(ty[0].amount, (3000000 * 0.082 * 8) / 365);   // only the 1 Jan 2027 part payment
  assert.equal(ty[1].taxYear, "2027-28");
  near(ty[1].amount, 4 * 61500);                      // April 2027 to January 2028
});

test("each extension adds 3 years at its own rate, splitting the quarter its maturity falls in", () => {
  const f = scss.scssFlows({ deposit: 1000000, rate: 0.082, open: "2026-12-24", termYears: 5, blockYears: 3, extensions: [0.075, 0.07] });
  const jan2032 = f.find((x) => x.date === "2032-01-01");
  near(/** @type {any} */ (jan2032).interest, (1000000 * 0.082 * 84) / 365 + (1000000 * 0.075 * 8) / 365);
  assert.equal(/** @type {any} */ (f.find((x) => x.date === "2032-04-01")).interest, 18750);   // 10 lakh x 7.5% / 4
  assert.equal(/** @type {any} */ (f.find((x) => x.date === "2035-04-02")).interest, 17500);   // 1 Apr 2035 is a Sunday
  assert.equal(f.at(-1).date, "2037-12-24");
  assert.equal(f.at(-1).principal, 1000000);
  assert.equal(f.filter((x) => x.principal > 0).length, 1);
});

test("on death: scheme rate to the date of death, savings rate to repayment, repaid after the claim period", () => {
  const afterDeath = { savingsRate: 0.04, claimDays: 180 };
  const f = scss.scssFlows({ deposit: 3000000, rate: 0.082, open: "2026-12-24", termYears: 5, blockYears: 3, closeOn: "2028-02-08", afterDeath });
  assert.equal(f.at(-2).date, "2028-01-03");
  assert.equal(f.at(-1).date, "2028-08-06");
  near(f.at(-1).interest, (3000000 * 0.082 * 38) / 365 + (3000000 * 0.04 * 180) / 365);
  assert.equal(f.at(-1).principal, 3000000);
  // a death between a quarter's end and its payday: that quarter's interest waits for the repayment
  const g = scss.scssFlows({ deposit: 3000000, rate: 0.082, open: "2026-12-24", termYears: 5, blockYears: 3, closeOn: "2028-01-02", afterDeath });
  assert.ok(!g.some((x) => x.date === "2028-01-03"));
  near(g.at(-1).interest, 61500 + (3000000 * 0.082 * 1) / 365 + (3000000 * 0.04 * 180) / 365);
  assert.throws(() => scss.scssFlows({ deposit: 3000000, rate: 0.082, open: "2026-12-24", termYears: 5, blockYears: 3, closeOn: "2028-02-08" }), /afterDeath/);
  // a closing date at or after maturity changes nothing
  assert.deepEqual(scss.scssFlows({ deposit: 3000000, rate: 0.082, open: "2026-12-24", termYears: 5, blockYears: 3, closeOn: "2032-01-01" }),
    scss.scssFlows({ deposit: 3000000, rate: 0.082, open: "2026-12-24", termYears: 5, blockYears: 3 }));
});

test("quarter starts and working days", () => {
  assert.equal(scss.nextQuarterStart("2026-12-24"), "2027-01-01");
  assert.equal(scss.nextQuarterStart("2027-01-01"), "2027-04-01");
  assert.equal(scss.nextQuarterStart("2027-09-30"), "2027-10-01");
  assert.equal(scss.firstWorkingDay("2028-01-01"), "2028-01-03");
  assert.equal(scss.firstWorkingDay("2034-01-01"), "2034-01-02");
  assert.equal(scss.firstWorkingDay("2027-04-01"), "2027-04-01");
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

test("the deposit insurance warning names the shared limit and the reading it rests on", () => {
  assert.match(fd.INSURANCE_WARNING.text, /savings and current accounts included/);
  assert.match(fd.INSURANCE_WARNING.text, /same bank reduce/);
  assert.deepEqual(fd.INSURANCE_WARNING.uses, ["dicgc.limit"]);
});
