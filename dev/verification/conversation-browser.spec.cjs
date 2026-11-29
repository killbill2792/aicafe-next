const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdir, writeFile } = require("node:fs/promises");
const { createServer } = require("node:net");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium, devices } = require("playwright");
const { expect, test } = require("playwright/test");
const { startFixture } = require("./conversation-fixture.cjs");

const root = path.resolve(__dirname, "../..");
const output = process.env.CONVERSATION_SCREENSHOTS;
const mobile = {
  ...devices["iPhone 13"],
  viewport: { width: 390, height: 844 },
};
const openNavigation = (page) =>
  page.getByRole("button", { name: "Open workspace navigation" });
const workspaceDrawer = (page) =>
  page.getByRole("dialog", { name: "Workspace navigation" });
const messageLuna = (page) =>
  page.getByRole("textbox", { name: "Message Luna" });

async function signedIn(page, url) {
  await page.goto(url);
  await page.getByLabel("Email address").fill("owner@example.test");
  await page.getByLabel("Password").fill("fixture-only");
  await page.getByLabel("Password").press("Enter");
  await page.getByRole("heading", { name: "Saturday service plan" }).waitFor();
}

async function screenshot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  if (output)
    await page.screenshot({
      path: path.join(output, name + ".png"),
      scale: "css",
    });
  if (process.env.CONVERSATION_DESIGN_DOM) {
    const source = await page.evaluate(() => {
      const html = document.documentElement.cloneNode(true);
      html
        .querySelectorAll('script, link[rel="stylesheet"]')
        .forEach((node) => node.remove());
      const style = document.createElement("style");
      style.textContent = [...document.styleSheets]
        .flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText))
        .join("\n");
      html.querySelector("head").append(style);
      return "<!doctype html>" + html.outerHTML;
    });
    await writeFile(
      path.join(process.env.CONVERSATION_DESIGN_DOM, name + ".html"),
      source,
    );
  }
  await expect(page).toHaveScreenshot(name + ".png");
}

async function inspectLayout(page) {
  const metrics = await page.locator(".composer").evaluate((composer) => {
    const box = composer.getBoundingClientRect();
    const send = composer.querySelector("button").getBoundingClientRect();
    return {
      width: innerWidth,
      scroll: document.documentElement.scrollWidth,
      height: box.height,
      bottomGap: innerHeight - box.bottom,
      sendHeight: send.height,
      sendWidth: send.width,
    };
  });
  assert.equal(
    metrics.scroll,
    metrics.width,
    "Page should fit without horizontal scrolling",
  );
  assert.ok(
    metrics.height >= 44 && metrics.height <= 56,
    "Single-line composer should stay compact",
  );
  assert.ok(
    metrics.bottomGap >= 0 && metrics.bottomGap <= 27,
    "Composer should stay within reach",
  );
  assert.ok(
    metrics.sendHeight >= 44 && metrics.sendWidth >= 44,
    "Send should have a 44 px target",
  );
  assert.equal(
    await page
      .getByRole("table")
      .filter({
        has: page.getByRole("columnheader", { name: "Station" }),
      })
      .count(),
    1,
  );
  console.log(
    `${metrics.width}px viewport: ${metrics.height}px composer, table rendered, page width fits`,
  );
}

async function desktopJourney(page, url, fixture) {
  await signedIn(page, url);
  await inspectLayout(page);
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("link", { name: "Skip to conversation" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await page.locator("body").click({ position: { x: 1400, y: 400 } });
  await screenshot(page, "desktop-chat");
  await page.getByRole("button", { name: "Copy response" }).click();
  await page.getByRole("button", { name: "Response copied" }).waitFor();
  assert.match(
    await page.evaluate(() => navigator.clipboard.readText()),
    /Saturday service plan/,
  );

  fixture.unavailable.add("handoff");
  await page.getByRole("button", { name: "Sunday handoff" }).press("Enter");
  await page.getByText(/Unable to open this conversation/).waitFor();
  await page.getByRole("button", { name: "Try again" }).click();
  await page
    .getByText("The Sunday handoff is ready for your review.")
    .waitFor();
  await page.getByRole("button", { name: /Mina Marketing/ }).press("Enter");
  await page
    .getByText("The December campaign draft is ready to review.")
    .waitFor();
  await page
    .getByRole("button", { name: /Luna General Manager/ })
    .press("Enter");
  await page
    .getByText("The Sunday handoff is ready for your review.")
    .waitFor();
  assert.equal(new URL(page.url()).searchParams.get("conversation"), "handoff");

  const composer = messageLuna(page);
  await composer.fill("Add cold brew to the opening checklist.");
  await composer.press("Shift+Enter");
  await composer.press("End");
  await page.keyboard.insertText("One extra batch, please.");
  assert.match(await composer.inputValue(), /checklist\.\nOne extra batch/);
  assert.ok(
    (await page.locator(".composer").boundingBox()).height > 56,
    "Composer should grow for multiline input",
  );
  await composer.press("Enter");
  await page.getByRole("button", { name: "Stop receiving response" }).waitFor();
  await page.getByRole("heading", { name: "Opening prep" }).waitFor();
  assert.equal(fixture.runs.at(-1).threadId, "handoff");
  await page.getByRole("button", { name: "Add to checklist" }).click();
  await page.getByText("Cold brew added to the opening checklist.").waitFor();
  assert.equal(
    fixture.runs.at(-1).forwardedProps.a2uiAction.userAction.name,
    "add_to_checklist",
  );
  await page.reload();
  await page.getByText("Cold brew added to the opening checklist.").waitFor();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("heading", { name: "Welcome back" }).waitFor();
}

async function mobileJourney(page, url) {
  await signedIn(page, url);
  await inspectLayout(page);
  await screenshot(page, "mobile-chat");
  await openNavigation(page).press("Enter");
  const drawer = workspaceDrawer(page);
  const close = drawer.getByRole("button", { name: "Close navigation" });
  await close.waitFor();
  assert.ok(
    await close.evaluate((button) => document.activeElement === button),
    "Drawer should take focus",
  );
  await screenshot(page, "mobile-team");
  assert.ok(
    await drawer
      .getByRole("button", { name: "Sign out" })
      .evaluate((button) => {
        const label = button.lastChild;
        const range = document.createRange();
        range.selectNode(label);
        return range.getClientRects().length === 1;
      }),
    "Sign out should stay on one line",
  );
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  assert.ok(
    await openNavigation(page).evaluate(
      (button) => document.activeElement === button,
    ),
    "Focus should return to the drawer trigger",
  );

  await openNavigation(page).tap();
  await drawer.getByRole("button", { name: /Mina Marketing/ }).tap();
  await drawer.waitFor({ state: "hidden" });
  await page
    .getByText("The December campaign draft is ready to review.")
    .waitFor();
  await openNavigation(page).tap();
  await drawer.getByRole("button", { name: /Luna General Manager/ }).tap();
  await messageLuna(page).fill("Draft the opening checklist.");
  await page.getByRole("button", { name: "Send message" }).tap();
  await page.getByRole("heading", { name: "Opening prep" }).waitFor();
  await page.getByRole("button", { name: "Add to checklist" }).waitFor();
  await screenshot(page, "mobile-rich-response");
  await openNavigation(page).tap();
  await drawer.getByRole("button", { name: "Sign out" }).tap();
  await page.getByRole("heading", { name: "Welcome back" }).waitFor();
}

async function run() {
  if (output) await mkdir(output, { recursive: true });
  const fixture = await startFixture();
  const portProbe = createServer().listen(0, "127.0.0.1");
  await once(portProbe, "listening");
  const port = portProbe.address().port;
  await new Promise((resolve) => portProbe.close(resolve));
  const url = "http://127.0.0.1:" + port;
  const app = spawn(
    process.execPath,
    [
      require.resolve("next/dist/bin/next"),
      "dev",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        NEXT_TELEMETRY_DISABLED: "1",
        NEXT_PUBLIC_SUPABASE_URL: fixture.url,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture-public-key",
        CAFE_BUSINESS_ID: "fixture-cafe",
        INTELLIGENCE_ORIGIN: fixture.url,
      },
      stdio: "inherit",
    },
  );
  let browser;
  try {
    const until = Date.now() + 60_000;
    while (Date.now() < until && app.exitCode === null) {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(15_000),
      }).catch(() => null);
      if (response?.ok) break;
      await delay(250);
    }
    assert.ok(
      Date.now() < until && app.exitCode === null,
      "Next.js app failed to start",
    );
    browser = await chromium.launch({
      executablePath: process.env.CONVERSATION_CHROMIUM,
    });
    for (const [label, options, journey] of [
      [
        "desktop",
        {
          viewport: { width: 1440, height: 900 },
          permissions: ["clipboard-read", "clipboard-write"],
        },
        desktopJourney,
      ],
      ["mobile", mobile, mobileJourney],
      [
        "narrow",
        { ...mobile, viewport: { width: 320, height: 640 } },
        async (page, appUrl) => {
          await signedIn(page, appUrl);
          await inspectLayout(page);
          await openNavigation(page).tap();
          await workspaceDrawer(page)
            .getByRole("button", { name: "Close navigation" })
            .tap();
          await workspaceDrawer(page).waitFor({ state: "hidden" });
        },
      ],
    ]) {
      const page = await browser.newPage({
        ...options,
        reducedMotion: "reduce",
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await journey(page, url, fixture);
      assert.deepEqual(errors, [], "Browser exceptions");
      console.log(`${label} journey passed`);
      await page.close();
    }
  } finally {
    await browser?.close();
    if (app.exitCode === null && app.signalCode === null) {
      const exited = once(app, "exit");
      app.kill();
      await exited;
    }
    await new Promise((resolve) => fixture.server.close(resolve));
  }
}

test("owner conversations on desktop and mobile", run);
