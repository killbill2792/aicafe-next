// Official Playwright configuration for the owner application journeys.
// Run: node dev/verification/kit.cjs playwright test --config dev/verification/owner-app.config.cjs
const path = require("node:path");
const { defineConfig, devices } = require("playwright/test");

const executablePath = process.env.AICAFE_CHROMIUM || undefined;
module.exports = defineConfig({
  testDir: __dirname,
  testMatch: "owner-app.spec.cjs",
  globalSetup: require.resolve("./owner-app.setup.cjs"),
  outputDir: process.env.OWNER_APP_OUTPUT || path.resolve(__dirname, "../../.next/owner-app-results"),
  timeout: 90_000,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // Preserve native failure details even if a long failing journey is cancelled.
  reporter: [["list", { printFailuresInline: true }]],
  use: { trace: "retain-on-failure", screenshot: "only-on-failure", launchOptions: executablePath ? { executablePath } : {} },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
    { name: "mobile", use: { ...devices["iPhone 13"], browserName: "chromium", defaultBrowserType: "chromium" } },
    ...(process.env.OWNER_APP_WEBKIT === "1" ? [{ name: "mobile-webkit", use: { ...devices["iPhone 13"], browserName: "webkit", defaultBrowserType: "webkit" } }] : []),
  ],
});
