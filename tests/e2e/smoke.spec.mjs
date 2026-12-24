// Browser smoke test: each page on the site opens with no script errors. The family planner's own
// reference case (Rs 50,000 a month, two parents) joins this file with the new page (plan step 9).
import { test, expect } from "@playwright/test";

for (const [name, path] of [["small bond planner", "/docs/index.html"], ["family planner (first version)", "/docs/retire.html"]]) {
  test(`${name} opens with no script errors`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("body")).toBeVisible();
    expect(errors).toEqual([]);
  });
}
