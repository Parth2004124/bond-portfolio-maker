// Browser smoke test: each page on the site opens with no script errors. The family planner's own
// reference case (Rs 50,000 a month, two parents) joins this file with the plan screen (plan step 10).
import { test, expect } from "@playwright/test";

for (const [name, path] of [["small bond planner", "/docs/index.html"], ["old family page address, now a pointer", "/docs/retire.html"]]) {
  test(`${name} opens with no script errors`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("body")).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("the new family page: the first five steps work, keep the case in the browser, and open on a phone", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/docs/family/");
  await expect(page.getByText("Draft, not reviewed.")).toBeVisible();
  await expect(page.locator("#s-whose")).toContainText("Dates of birth first");
  // a figure the page fills in is marked as a default until the family enters its own
  const expenses = page.locator('label[for="f-protect.monthlyExpenses"]');
  await expect(expenses).toContainText("default");
  await expect(page.locator("#s-protect")).toContainText("Built from default figures");
  await page.locator('[id="f-protect.monthlyExpenses"]').fill("50000");
  await page.locator('[id="f-protect.monthlyExpenses"]').dispatchEvent("change");
  await expect(page.locator('label[for="f-protect.monthlyExpenses"]')).not.toContainText("default");
  // made-up dates of birth: two parents over 60, Parth on a salary
  for (const [id, v] of [["people.0.dob", "1958-06-10"], ["people.1.dob", "1962-02-01"], ["people.2.dob", "2004-01-01"]]) {
    await page.locator(`[id="f-${id}"]`).fill(v);
    await page.locator(`[id="f-${id}"]`).dispatchEvent("change");
  }
  await page.locator('[id="f-people.2.otherIncome.salaryOrPension"]').fill("1100000");
  await page.locator('[id="f-people.2.otherIncome.salaryOrPension"]').dispatchEvent("change");
  const whose = page.locator("#s-whose");
  await expect(whose).toContainText("Each parent, by your gift");
  await expect(whose.locator("tr", { hasText: "Each parent, by your gift" }).locator("td.r")).toHaveText("₹0");
  await expect(whose.locator("tr", { hasText: "An HUF" })).toContainText("not open yet");
  await expect(page.locator("#s-family")).toContainText("can open SCSS from the start");
  await expect(page.locator("#s-protect")).toContainText("Emergency fund: ₹3 lakh");
  // the case is kept in this browser, and comes back after a reload
  await page.reload();
  await expect(page.locator('[id="f-people.0.dob"]')).toHaveValue("1958-06-10");
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual((page.viewportSize()?.width ?? 1280) + 1);
  expect(errors).toEqual([]);
});

test("the plan and what could go wrong, from a made-up offer list", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/docs/family/");
  const set = async (/** @type {string} */ id, /** @type {string} */ v) => {
    await page.locator(`[id="f-${id}"]`).fill(v);
    await page.locator(`[id="f-${id}"]`).dispatchEvent("change");
  };
  for (const [id, v] of [["people.0.dob", "1958-06-10"], ["people.1.dob", "1962-02-01"], ["people.2.dob", "2004-01-01"], ["goal.years", "5"], ["goal.growth", "0"], ["goal.monthly", "40000"]]) await set(id, v);
  await page.locator("#offerFile").setInputFiles(new URL("./offers.json", import.meta.url).pathname);
  await expect(page.locator("#s-plan")).toContainText("8 offers from offers.json");
  await page.locator("#planGo").click();
  await expect(page.locator("#planOut")).toContainText("Capital needed:", { timeout: 200_000 });
  await expect(page.locator("#planOut")).toContainText("What to buy now");
  await expect(page.locator("#stressOut")).toContainText("The largest corporate issuer defaults");
  // the report: the headline, the next steps with the CA points marked, and a print button
  const report = page.locator("#s-report");
  await expect(report).toContainText("Capital needed:");
  await expect(report).toContainText("Give Father their share directly");
  await expect(report.locator("#printReport")).toBeVisible();
  // the worst case leads the risks, and the one-parent case is among the stress cases
  await expect(report.locator("li").first()).toContainText("Worst case, all together");
  await expect(page.locator("#stressOut")).toContainText("Father dies on");
  // a changed assumption becomes the family's own figure, and the plan says it has changed
  const rate = page.locator('[data-ov="plan.reinvest-rate"]');
  await rate.fill("6.5");
  await rate.dispatchEvent("change");
  await expect(page.locator("#s-assumptions tr", { hasText: "Rate money is reinvested" })).toContainText("your figure");
  await expect(page.locator("#planOut")).toContainText("The case has changed since this plan was worked out");
  await page.locator('[data-reset="plan.reinvest-rate"]').click();
  await expect(page.locator("#s-assumptions tr", { hasText: "Rate money is reinvested" })).not.toContainText("your figure");
  expect(errors).toEqual([]);
});
