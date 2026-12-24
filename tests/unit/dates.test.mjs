import { test } from "node:test";
import assert from "node:assert/strict";
import { dates as D } from "../../docs/engine/index.mjs";

test("ISO dates are checked and converted both ways", () => {
  assert.equal(D.fromDay(D.toDay("2026-12-24")), "2026-12-24");
  assert.throws(() => D.toDay("2026-02-30"), /not a real date/);
  assert.throws(() => D.toDay("24-12-2026"), /Not an ISO date/);
  assert.equal(D.addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(D.daysBetween("2026-12-24", "2027-12-24"), 365);
  assert.equal(D.daysBetween("2027-12-24", "2028-12-24"), 366);
  assert.equal(D.yearFraction("2026-12-24", "2027-12-24"), 1);
});

test("adding months keeps the day where it exists, else uses the month's last day", () => {
  assert.equal(D.addMonths("2027-01-31", 1), "2027-02-28");
  assert.equal(D.addMonths("2028-01-31", 1), "2028-02-29");
  assert.equal(D.addMonths("2026-12-24", -6), "2026-06-24");
  assert.equal(D.addMonths("2026-03-15", 12 * 10), "2036-03-15");
  assert.equal(D.monthEnd("2027-02-03"), "2027-02-28");
});

test("each monthly payment closes a full calendar month of the plan, with no short first payment", () => {
  assert.deepEqual(D.monthEnds("2026-12-24", 3), ["2027-01-31", "2027-02-28", "2027-03-31"]);
  assert.deepEqual(D.monthEnds("2026-12-31", 2), ["2027-01-31", "2027-02-28"]);
  assert.deepEqual(D.monthEnds("2027-01-01", 2), ["2027-01-31", "2027-02-28"]);
  assert.throws(() => D.monthEnds("2027-02-30", 1), /not a real date/);
  assert.equal(D.firstIncomeDate("2027-01-02"), "2027-02-28", "a start on the 2nd waits about two months, so the page shows this date");
});

test("a plan starting on 24 Dec 2026 splits its first year across two tax years", () => {
  assert.equal(D.taxYearOf("2027-03-31"), "2026-27");
  assert.equal(D.taxYearOf("2027-04-01"), "2027-28");
  const flows = D.monthEnds("2026-12-24", 12).map((date) => ({ date, amount: 1000 }));
  // payments on 31 Jan, 28 Feb and 31 Mar 2027 fall in 2026-27; the other nine in 2027-28
  assert.deepEqual(D.sumByTaxYear(flows), [{ taxYear: "2026-27", amount: 3000 }, { taxYear: "2027-28", amount: 9000 }]);
  assert.throws(() => D.taxYearDates("2026-2027"), /Not a tax year/);
});

test("plan years count an anniversary payment in the year it ends", () => {
  assert.equal(D.planYear("2026-12-24", "2026-12-24"), 0);
  assert.equal(D.planYear("2026-12-24", "2026-12-25"), 1);
  assert.equal(D.planYear("2026-12-24", "2027-12-24"), 1);
  assert.equal(D.planYear("2026-12-24", "2027-12-25"), 2);
});

test("long-term means held more than 12 months: a sale on day 365 is short-term, on day 366 long-term", () => {
  assert.equal(D.heldMoreThan12Months("2026-01-10", D.addDays("2026-01-10", 365)), false);
  assert.equal(D.heldMoreThan12Months("2026-01-10", D.addDays("2026-01-10", 366)), true);
  // across a leap day, 12 months is 366 days, so day 366 is the anniversary and still short-term
  assert.equal(D.heldMoreThan12Months("2027-03-01", "2028-03-01"), false);
  assert.equal(D.heldMoreThan12Months("2027-03-01", "2028-03-02"), true);
});
