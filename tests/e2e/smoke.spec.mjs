// Browser smoke test: each page on the public site opens with no script errors. The family planner is a
// private app now (app.spec.mjs); the site keeps only a note where its page was.
import { test, expect } from "@playwright/test";

for (const [name, path] of [["small bond planner", "/docs/index.html"], ["old family page address, now a note", "/docs/retire.html"]]) {
  test(`${name} opens with no script errors`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("body")).toBeVisible();
    expect(errors).toEqual([]);
  });
}
