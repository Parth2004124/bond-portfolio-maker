// The private family planner app (bondmaker/app.py), on the universe its feeds read on 24 Dec 2026: the
// family gives only family facts, the plan comes from that day's government securities, and every line of
// the recommendations says where it can be bought.
import { test, expect } from "@playwright/test";

const APP = "http://127.0.0.1:8766";

test("the app works out a plan from the day's data, with an Available on column, on desktop and phone", async ({ page }) => {
  test.setTimeout(420_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${APP}/`);
  await expect(page.locator(".src")).toContainText("NSDL debt list");
  await expect(page.locator("#asof")).toContainText("52 securities buyable today");
  await expect(page.locator("[data-act=plan]")).toBeDisabled();
  // made-up family facts: two parents, Parth on a salary
  await page.goto(`${APP}/#family`);
  for (const [id, v] of [["people.0.dob", "1965-04-10"], ["people.1.dob", "1968-08-02"], ["people.2.dob", "2004-01-24"], ["people.2.otherIncome.salaryOrPension", "1100000"]]) {
    await page.locator(`[id="f-${id}"]`).fill(v);
    await page.locator(`[id="f-${id}"]`).dispatchEvent("change");
  }
  await page.goto(`${APP}/#overview`);
  await page.locator("[data-act=plan]").click();
  await expect(page).toHaveURL(/#plan$/, { timeout: 400_000 });
  const rec = page.locator("section", { hasText: "Recommendations" });
  await expect(rec.locator("thead")).toContainText("Available on");
  await expect(rec).toContainText("Senior Citizens Savings Scheme");
  await expect(rec).toContainText("RBI Retail Direct");
  await expect(rec.locator("a.direct").first()).toHaveAttribute("href", /^https:\/\/www\.(indiabonds|bondsindia)\.com\//);
  await expect(page.locator(".kpi").first()).toContainText(/lakh|cr/);
  // the 30% safety margin (Parth's choice of 25 Dec 2026) is in the figure, with the exact one beside it
  await expect(page.locator(".view.on .stats").first()).toContainText("includes a 30% safety margin");
  for (const view of ["bonds", "stress", "assumptions", "report", "data"]) {
    await page.goto(`${APP}/#${view}`);
    await expect(page.locator(".view.on")).toBeVisible();
  }
  await expect(page.locator(".view.on")).toContainText("Live bond prices: Upstox");
  // on a phone the page fits the screen's width
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});
