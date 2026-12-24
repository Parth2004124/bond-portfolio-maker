import { test } from "node:test";
import assert from "node:assert/strict";
import { tax } from "../../../docs/engine/index.mjs";
import { R26 } from "../../helpers/tax.mjs";

const tds = (ageBand, payers, nil = false) => tax.tdsForYear({ taxYear: "2026-27", holder: { ageBand, canFileNilDeclaration: nil }, payers }, R26);

test("deposit TDS starts at Rs 1 lakh from one payer for a senior and Rs 50,000 for others", () => {
  assert.equal(tds("60to79", [{ kind: "deposit", interest: 100000 }]).tds, 0);
  assert.equal(tds("60to79", [{ kind: "deposit", interest: 100001 }]).tds, 10000.1);
  assert.equal(tds("below60", [{ kind: "deposit", interest: 60000 }]).tds, 6000);
  assert.equal(tds("below60", [{ kind: "deposit", interest: 50000 }]).tds, 0);
});

test("a holder who filed the nil-tax declaration is paid gross", () => {
  const r = tds("60to79", [{ kind: "bond", interest: 50000 }, { kind: "deposit", interest: 200000 }], true);
  assert.equal(r.tds, 0);
  assert.deepEqual(r.perPayer, [0, 0]);
});

test("government securities have no TDS, except the three savings bonds, which are taxed like bonds", () => {
  const r = tds("below60", [{ kind: "government", interest: 80000, security: "7.26% GS 2033" }, { kind: "government", interest: 80000 },
    { kind: "government", interest: 50000, security: "Floating Rate Savings Bonds 2020" }]);
  assert.deepEqual(r.perPayer, [0, 0, 5000]);
  assert.ok(r.uses.includes("tax.2026-27.tds.government"));
});

test("bad payers are refused", () => {
  assert.throws(() => tds("below60", [{ kind: "rent", interest: 1 }]), /Unknown payer kind/);
  assert.throws(() => tds("below60", [{ kind: "bond", interest: -1 }]), /0 or more/);
});

test("who may file the nil-tax declaration", () => {
  const can = (ageBand, estimatedTax, totalIncome, regime = "new") => tax.canFileNilDeclaration({ ageBand, estimatedTax, totalIncome, regime }, R26);
  assert.equal(can("60to79", 0, 1000000), true);
  assert.equal(can("60to79", 100, 1300000), false);
  // under 60: a rebate that makes tax nil is not enough once income passes the basic exemption
  assert.equal(can("below60", 0, 1000000), false);
  assert.equal(can("below60", 0, 400000), true);
  assert.equal(can("below60", 0, 300000, "old"), false);
});

test("advance tax: seniors without business income pay none; others pay by four dates once tax passes Rs 10,000", () => {
  const adv = (ageBand, taxAfterTds, hasBusinessIncome = false) => tax.advanceTax({ taxYear: "2026-27", ageBand, taxAfterTds, hasBusinessIncome }, R26).instalments;
  assert.deepEqual(adv("60to79", 50000), []);
  assert.equal(adv("60to79", 50000, true).length, 4);
  assert.deepEqual(adv("below60", 9999), []);
  assert.equal(adv("below60", 10000).length, 4, "Rs 10,000 or more: the old s.208 wording, read as the costlier edge");
  assert.deepEqual(adv("below60", 40000).map((i) => [i.date, Math.round(i.amount)]),
    [["2026-06-15", 6000], ["2026-09-15", 12000], ["2026-12-15", 12000], ["2027-03-15", 10000]]);
});
