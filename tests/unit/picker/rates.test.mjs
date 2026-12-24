import { test } from "node:test";
import assert from "node:assert/strict";
import { pickerTax } from "../../../docs/engine/index.mjs";
import { R26 } from "../../helpers/tax.mjs";
import { highs, base, corp } from "../../helpers/picker.mjs";

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
const ind = (/** @type {any} */ more) => ({ id: "p", kind: /** @type {const} */ ("individual"), ageBand: /** @type {const} */ ("below60"), ...more });

test("marginal rates come from the tax engine, on top of other income and the plan's own interest", () => {
  near(pickerTax.marginalRates(ind({ otherIncome: { slabOther: 1100000 } }), "2026-27", 0, [R26]).slab, 0);             // under the rebate
  // 2 lakh of plan interest on 11 lakh: tax at 13 lakh is (60,000 + 15,000) x 1.04, all of it added by the plan
  near(pickerTax.marginalRates(ind({ otherIncome: { slabOther: 1100000 } }), "2026-27", 200000, [R26]).slab, (75000 * 1.04) / 200000);
  near(pickerTax.marginalRates(ind({ otherIncome: { slabOther: 3000000 } }), "2026-27", 0, [R26]).bondGain, 0.125 * 1.04);
  near(pickerTax.marginalRates(ind({}), "2026-27", 0, [R26]).bondGain, 0);                                                 // unused basic exemption
  near(pickerTax.marginalRates({ ...ind({ otherIncome: { salaryOrPension: 675000 } }), dob: "1960-01-01" }, "2026-27", 0, [R26]).slab, 0);
});

test("required behaviour 2: the pick is repeated until each holder's rates settle, and two holders are valued apart", () => {
  const offers = ["Ka", "Lu", "Mo"].map((n, i) => corp(n, `${n} Finance`, 0.1 + 0.005 * i, "2029-12-24"));
  const x = base({ offers, money: 180000, horizon: "2030-12-31", files: [R26],
    holders: [{ tax: ind({ id: "rich", otherIncome: { slabOther: 3000000 } }), money: 90000 }, { tax: ind({ id: "none" }), money: 90000 }] });
  const r = pickerTax.pickWithTax(x, highs);
  assert.equal(r.settled, true);
  assert.ok(r.rounds >= 1 && r.rounds <= 20);
  near(r.rates.rich.slab["2027-28"], 0.3 * 1.04);
  near(r.rates.none.slab["2027-28"], 0);
  assert.ok(Object.keys(r.rates.rich.slab).includes("2029-30"));          // every tax year to the last maturity
  assert.ok(r.holdings.length > 0);
});

test("a holder pushed just over the rebate line by the plan's own interest: valued at the tax the plan adds, and it settles", () => {
  const offers = ["Na", "Ob", "Pe"].map((n, i) => corp(n, `${n} Finance`, 0.11 + 0.002 * i, "2029-12-24"));
  const x = base({ offers, money: 190000, horizon: "2030-12-31", files: [R26], holders: [{ tax: ind({ otherIncome: { slabOther: 1190000 } }) }] });
  const r = pickerTax.pickWithTax(x, highs);
  assert.equal(r.settled, true);
  assert.ok(r.rounds >= 2);
  assert.ok(r.spent > 0);
  // the rate on the next rupee would be 104% here; the plan's interest as a whole is taxed at about half of it
  const y = r.rates.p.slab["2027-28"];
  assert.ok(y > 0.2 && y < 1, String(y));
});
