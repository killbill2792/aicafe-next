// The Apps journey against the real application, PostgreSQL and the Agents API emulator. It never contacts a
// provider: the connect request is answered by the test, so no registration is created anywhere.
const path = require("node:path");
const fs = require("node:fs");
const { test, expect } = require("playwright/test");
const { ownerEmail, ownerPassword } = require("./app-fixture.cjs");

const shots = process.env.OWNER_APP_SCREENSHOTS || path.resolve(__dirname, "../../.next/owner-app-screenshots");
fs.mkdirSync(shots, { recursive: true });
const url = () => process.env.OWNER_APP_URL;

async function signIn(page) {
  await page.goto(url() + "/");
  await page.fill("#email", ownerEmail);
  await page.fill("#password", ownerPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator(".rail .emp-item").first()).toBeVisible({ timeout: 30_000 });
}
async function openApps(page, testInfo) {
  // The phone layout keeps navigation in a drawer.
  if (testInfo.project.name === "mobile") await page.getByRole("button", { name: /Open menu/ }).click();
  await page.locator(".nav-item", { hasText: "Apps" }).first().click();
  await expect(page.getByRole("heading", { name: "Apps" })).toBeVisible();
}
async function noHorizontalScroll(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
}
async function capture(page, name, testInfo) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots, `${testInfo.project.name}-${name}.png`), fullPage: true });
}

test("lists the official apps, with Toast connected and Google waiting for setup", async ({ page }, testInfo) => {
  await signIn(page);
  await openApps(page, testInfo);
  for (const group of ["Point of sale", "Marketing", "Email and files"]) await expect(page.getByRole("region", { name: group })).toBeVisible();
  const toast = page.locator(".lrow", { hasText: "Toast" });
  await expect(toast.locator(".tag.ok")).toHaveText("Connected");
  for (const name of ["Square", "Instagram", "Meta Ads", "Notion"]) {
    await expect(page.getByRole("button", { name: `Connect ${name}` })).toBeEnabled();
  }
  // Google offers no automatic registration, and this deployment has not been given a client.
  for (const name of ["Gmail", "Google Drive"]) {
    await expect(page.locator(".lrow", { hasText: name }).locator(".tag.mute")).toHaveText("Needs setup");
    // No button the owner could press to no effect.
    await expect(page.getByRole("button", { name: `Connect ${name}` })).toHaveCount(0);
  }
  await noHorizontalScroll(page);
  await capture(page, "apps-light", testInfo);
  await page.emulateMedia({ colorScheme: "dark" });
  await capture(page, "apps-dark", testInfo);
});

test("sends the owner to the provider's sign-in when they press Connect", async ({ page }, testInfo) => {
  await signIn(page);
  await openApps(page, testInfo);
  await page.route("**/api/apps/square/connect", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ authorizationUrl: "https://signin.example.test/authorize?state=x" }) }));
  await page.route("https://signin.example.test/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>Provider sign-in</title>" }));
  await page.getByRole("button", { name: "Connect Square" }).click();
  await page.waitForURL("https://signin.example.test/**");
});

test("says so plainly when an app cannot be reached", async ({ page }, testInfo) => {
  await signIn(page);
  await openApps(page, testInfo);
  await page.route("**/api/apps/notion/connect", (route) => route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "Notion could not be reached to start the sign-in. Try again." }) }));
  await page.getByRole("button", { name: "Connect Notion" }).click();
  await expect(page.getByRole("status")).toContainText("Notion could not be reached");
  await expect(page.getByRole("button", { name: "Connect Notion" })).toBeEnabled();
  await capture(page, "apps-error", testInfo);
});

test("shows the outcome the provider's callback leaves, once", async ({ page }, testInfo) => {
  await signIn(page);
  await page.goto(url() + "/?apps=connected#connections");
  await expect(page.getByRole("status")).toContainText("Connected. Your team can use it in new conversations.");
  expect(new URL(page.url()).searchParams.has("apps")).toBe(false);
  await page.goto(url() + "/?apps=failed#connections");
  await expect(page.getByRole("status")).toContainText("That app was not connected");
});

test("refuses an unknown app and an unsigned request at the API", async ({ page, request }) => {
  const list = await request.get(url() + "/api/apps");
  expect(list.status()).toBe(401);
  const callback = await request.get(url() + "/api/apps/callback?state=nope&code=nope", { maxRedirects: 0 });
  expect(callback.status()).toBe(303);
  expect(callback.headers().location).toContain("apps=failed");
});
