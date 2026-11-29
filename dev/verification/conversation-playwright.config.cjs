const path = require("node:path");
const { defineConfig } = require("playwright/test");

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: "conversation-browser.spec.cjs",
  snapshotPathTemplate: "{testDir}/conversation-screenshots/{arg}{ext}",
  outputDir:
    process.env.CONVERSATION_TEST_OUTPUT ||
    path.resolve(__dirname, "../../.next/conversation-test-results"),
  timeout: 120_000,
  expect: {
    toHaveScreenshot: {
      animations: "disabled",
      scale: "css",
      maxDiffPixelRatio: 0.015,
    },
  },
});
