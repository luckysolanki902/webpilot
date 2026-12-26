import { test, expect } from "webpilot-cli/test";
test("agent actions and native assertions share the runner page", async ({
  pilot,
  page,
}) => {
  await page.setContent(
    "<h1>Cart</h1><button onclick=\"this.textContent='Added'\">Add</button>",
  );
  expect((await pilot.snapshot()).text).toContain("Cart");
  await pilot.click("Add", { expect: "Added" });
  await expect(page.getByRole("button")).toHaveText("Added");
});
test("visual baseline", async ({ page }) => {
  await page.setContent(
    "<style>body{background:" +
      (process.env.WP_TEST_CHANGE ? "#dd4411" : "#102045") +
      "}</style>",
  );
  await expect(page).toHaveScreenshot("panel.png", {
    maxDiffPixels: 0,
    timeout: 1500,
  });
});
