// Owner journeys against the real application, PostgreSQL and the Agents API emulator.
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
async function noHorizontalScroll(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
}
async function capture(page, name, testInfo) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots, `${testInfo.project.name}-${name}.png`) });
}
const desktop = (testInfo) => testInfo.project.name === "desktop";

test("rejects a wrong password, then opens the workspace from real data", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await page.goto(url() + "/");
  await page.fill("#email", ownerEmail);
  await page.fill("#password", "wrong");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator(".form-error")).toContainText("didn't match");
  await page.fill("#password", ownerPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator(".rail .biz b")).toHaveText("Seiyun Cafe");
  await expect(page.locator(".rail .emp-item")).toHaveCount(5);
  await expect(page.locator(".lede")).toContainText("3 decisions need you");
  await expect(page.locator(".deck .choice-who")).toContainText("1 of 3");
  await expect(page.locator(".strip .mark")).toHaveCount(5);
  await noHorizontalScroll(page);
  await capture(page, "home-light", testInfo);
  await page.emulateMedia({ colorScheme: "dark" });
  // Still one card in dark mode: the theme's panel fill must not come back inside the deck.
  await expect(page.locator('.deck [data-aui="card"]').first()).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await capture(page, "home-dark", testInfo);
});

test("answers a decision from home and sees it in the conversation", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  const deck = page.locator(".deck");
  // The deck is already the card, so Assistant UI's Card is plain inside it (no second panel).
  const deckCard = deck.locator('[data-aui="card"]').first();
  await expect(deckCard).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(deckCard).toHaveCSS("padding-left", "0px");
  await expect(deck.locator('[data-aui="button"]').first()).toHaveCSS("background-color", /rgb\(11, 11, 10\)|rgb\(244, 244, 242\)/);
  const question = await deck.locator('[data-aui="card-title"]').first().textContent();
  await deck.locator('[data-aui="button"]').first().click();
  await expect(page.locator(".toast")).toContainText("is on it");
  await expect(page.locator(".deck .choice-who")).toContainText("1 of 2");
  await expect(page.locator(".lede")).toContainText("2 decisions need you");
  await page.goto(url() + "/#work");
  await expect(page.locator("section[aria-label='Needs you'] .lrow")).toHaveCount(2);
  await page.goto(url() + "/");
  await page.locator(".conv-item", { hasText: "Tuesday and Wednesday came in" }).click();
  await expect(page.locator(".title-pill")).toContainText("Leo");
  // The answer is the prompt's native tool result: the conversation shows it answered and locked.
  // In a conversation the same Card is the panel.
  await expect(page.locator('[data-aui="root"] [data-aui="card"]').first()).not.toHaveCSS("padding-left", "0px");
  const answered = page.locator('fieldset[data-aui="answered"]', { hasText: question });
  await expect(answered).toBeVisible({ timeout: 15_000 });
  await expect(answered.locator('[data-aui="button"]').first()).toBeDisabled();
  await expect(page.locator(".bubble").last()).toContainText("I'll go ahead with", { timeout: 15_000 });
});

test("a chat reply leaves a decision open; only the owner's answer on it settles it", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  const waiting = async () => Number((await page.locator(".lede b").textContent()).match(/\d+|One/)?.[0].replace("One", "1") ?? 0);
  const before = await waiting();
  await page.locator(".conv-item", { hasText: "Daniel can't make" }).click();
  await expect(page.locator(".title-pill")).toContainText("Olivia");
  const composer = page.getByRole("textbox", { name: /Message Olivia/ });
  const yes = page.getByRole("button", { name: "Yes, bring Priya in" });
  await composer.fill("How much would Priya cost for the shift?");
  await page.getByRole("button", { name: "Send direction" }).click();
  await expect(page.locator(".bubble").last()).toContainText("still yours", { timeout: 15_000 });
  await expect(yes).toBeEnabled();
  await page.goto(url() + "/");
  await expect.poll(waiting).toBe(before);
  await page.locator(".conv-item", { hasText: "Daniel can't make" }).click();
  await composer.fill("Yes, bring her in.");
  await page.getByRole("button", { name: "Send direction" }).click();
  await expect(page.locator(".bubble").last()).toContainText("Choose", { timeout: 15_000 });
  await expect(yes).toBeEnabled();
  await yes.click();
  await expect(page.locator(".bubble").last()).toContainText("Yes, bring Priya in", { timeout: 15_000 });
  await expect(page.locator('fieldset[data-aui="answered"]', { hasText: "Bring Priya in" }).getByRole("button", { name: "Yes, bring Priya in" })).toBeDisabled();
  await page.goto(url() + "/");
  await expect.poll(waiting).toBe(before - 1);
});

test("streams a reply, shows working state, and keeps history after reload", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await expect(page.locator('[data-aui="root"] table')).toContainText("Espresso bar");
  // Saved working steps sit in the native chain-of-thought trace, collapsed once the turn is done.
  const trace = page.locator(".trace").first();
  await expect(trace.getByRole("button")).toContainText("1 step");
  await trace.getByRole("button").click();
  await expect(trace.locator("li")).toContainText("Checked Saturday's rota");
  const input = page.getByRole("textbox", { name: /Message Luna/ });
  await input.fill("Can you check pastry waste for the last two weeks?");
  await input.press("Enter");
  await expect(page.locator(".msg-user").last()).toContainText("pastry waste");
  await expect(page.locator(".working-pill")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop" }).first()).toBeVisible();
  await expect(page.locator(".bubble").last()).toContainText("I'll post what I find here", { timeout: 20_000 });
  await expect(page.locator(".working-pill")).toHaveCount(0, { timeout: 20_000 });
  await capture(page, "thread-light", testInfo);
  await page.reload();
  await expect(page.locator(".msg-user", { hasText: "pastry waste" })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".bubble", { hasText: "I'll post what I find here" })).toBeVisible();
});

test("starts a new conversation from home with a chosen employee", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.locator(".composer .chip-btn").click();
  await page.getByRole("option", { name: /Maya/ }).click();
  await page.getByRole("textbox", { name: /Message Maya/ }).fill("Which supplier deliveries are due this week?");
  await page.keyboard.press("Enter");
  await expect(page.locator(".title-pill")).toContainText("Maya", { timeout: 20_000 });
  await expect(page.locator(".msg-user").first()).toContainText("supplier deliveries");
  await expect(page.locator(".bubble").last()).toContainText("I've started on this", { timeout: 20_000 });
  await expect(page.locator(".conv-item", { hasText: "Which supplier deliveries" })).toBeVisible();
});

test("approves an edited draft and opens a document beside the conversation", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.goto(url() + "/#work");
  const needs = page.locator("section[aria-label='Needs you'] .lrow");
  await expect(needs.first()).toBeVisible();
  const before = await needs.count();
  await page.locator(".lrow", { hasText: "Email to Coastline Dairy" }).click();
  // Maya's draft is a prompt_user form: the owner edits it and approves, and the edited values are the answer.
  const draft = page.locator('form[data-aui="card"]', { hasText: "Email to Coastline Dairy" });
  await expect(draft.locator('textarea[name="body"]')).toHaveValue(/Hi Jess/);
  // The message field shows five full lines of text, measured inside its padding.
  const lines = await draft.locator('textarea[name="body"]').evaluate((field) => {
    const style = getComputedStyle(field);
    return (field.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight);
  });
  expect(lines).toBeGreaterThanOrEqual(4.95);
  expect(lines).toBeLessThanOrEqual(5.05);
  await draft.locator('textarea[name="body"]').fill("Hi Jess,\n\nPlease confirm the $46.80 credit in writing.\n\nThanks,\nMaya");
  await draft.getByRole("button", { name: "Approve and send" }).click();
  await expect(page.locator(".bubble").last()).toContainText("Coastline Dairy · accounts", { timeout: 15_000 });
  await expect(page.locator('fieldset[data-aui="answered"]', { hasText: "Email to Coastline Dairy" }).getByRole("button", { name: "Approve and send" })).toBeDisabled();
  await page.goto(url() + "/#work");
  await expect(needs).toHaveCount(before - 1);
  await page.locator(".rail .emp-item", { hasText: "Leo" }).click();
  await page.getByRole("button", { name: /Files/ }).click();
  await page.getByRole("button", { name: /Weekday morning review/ }).click();
  const panel = page.locator("aside.panel");
  await expect(panel.locator(".doc h1")).toHaveText("Weekday morning review");
  await expect(panel.locator("table")).toContainText("Cold brew sold out");
  await capture(page, "document-panel", testInfo);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});

test("pauses and resumes a native routine from Work", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.locator(".nav-item", { hasText: "Work" }).click();
  await page.locator(".lrow", { hasText: "Morning trading check" }).click();
  const panel = page.locator("aside.panel");
  await expect(panel).toContainText("Every day at 6:40 AM");
  await expect(panel).toContainText("Leo, within their authority");
  await panel.getByRole("button", { name: "Pause" }).click();
  await expect(page.locator(".toast")).toContainText("Paused");
  await expect(page.locator("section[aria-label='Paused routines']")).toContainText("Morning trading check");
  await capture(page, "work-routine", testInfo);
  await panel.getByRole("button", { name: "Resume" }).click();
  await expect(page.locator("section[aria-label='Routines']")).toContainText("Morning trading check");
});

test("adds an employee, changes their look and forgets a lesson", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.locator(".nav-item", { hasText: "Work" }).click();
  await page.getByRole("button", { name: "Manage team" }).click();
  await page.getByRole("button", { name: "Add employee" }).click();
  await page.fill("#new-name", "Noor");
  await page.fill("#new-role", "Inventory and waste");
  await page.fill("#new-obj", "Cut pastry waste by a third without running out before 2 PM.");
  await page.getByRole("button", { name: "Add employee" }).last().click();
  await expect(page.locator(".profile-hero h1")).toHaveText("Noor", { timeout: 20_000 });
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("button", { name: "Ceramics" }).click();
  await page.getByRole("button", { name: /Storage jar/ }).click();
  await expect(page.locator(".look-prev b")).toHaveText("Storage jar");
  await page.getByRole("button", { name: /Colour #12A5C9/i }).click();
  await expect(page.locator(".look-prev small")).toContainText("Custom colour");
  await capture(page, "look-editor", testInfo);
  await page.reload();
  await page.getByRole("button", { name: "Edit" }).click();
  await expect(page.locator(".look-prev b")).toHaveText("Storage jar");
  await page.locator(".rail .emp-item", { hasText: "Leo" }).click();
  await page.getByRole("button", { name: /Learned from you/ }).click();
  await expect(page.locator(".g-row.static")).toHaveCount(2);
  await page.getByRole("button", { name: "Forget" }).first().click();
  await expect(page.locator(".g-row.static")).toHaveCount(1);
});

test("changes appearance, avatar family and signs out from Settings", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.getByRole("button", { name: /Settings and account/ }).click();
  await page.getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("group", { name: "Employee avatars" }).getByRole("button", { name: "Ceramics" }).click();
  await expect(page.getByRole("group", { name: "Employee avatars" }).getByRole("button", { name: "Ceramics" })).toHaveAttribute("aria-pressed", "true");
  await capture(page, "settings-dark", testInfo);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.fill("#palette-q", "Saturday");
  await page.keyboard.press("Enter");
  await expect(page.locator(".title-pill")).toContainText("Luna");
  await page.getByRole("button", { name: /Settings and account/ }).click();
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("mobile: navigates with the drawer and reads a conversation without sideways scrolling", async ({ page }, testInfo) => {
  test.skip(desktop(testInfo));
  await signIn(page).catch(async () => {
    await page.getByRole("button", { name: /Open menu/ }).click();
    await expect(page.locator(".rail .emp-item").first()).toBeVisible();
  });
  await noHorizontalScroll(page);
  await capture(page, "home-light", testInfo);
  await page.getByRole("button", { name: /Open menu/ }).click();
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await expect(page.locator(".title-pill")).toContainText("Luna");
  await expect(page.locator('[data-aui="root"] table')).toBeVisible();
  await noHorizontalScroll(page);
  await capture(page, "thread-light", testInfo);
  await page.emulateMedia({ colorScheme: "dark" });
  await capture(page, "thread-dark", testInfo);
  await page.getByRole("button", { name: /Open menu/ }).click();
  await page.locator(".rail .emp-item", { hasText: "Maya" }).click();
  await expect(page.locator(".profile-hero h1")).toHaveText("Maya");
  await noHorizontalScroll(page);
  await capture(page, "profile-dark", testInfo);
});

test("closes a native owner question when the turn is cancelled", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.getByRole("textbox", { name: /Message Luna/ }).fill("Ask which day I want deliveries checked");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const answer = page.getByRole("button", { name: "Tuesday", exact: true });
  await expect(answer).toBeEnabled();
  await page.locator(".composer").getByRole("button", { name: "Stop", exact: true }).click();
  await expect(answer).toBeDisabled();
  await expect(page.getByText("This question has closed.")).toBeVisible();
  await page.reload();
  await expect(answer).toBeDisabled();
  await page.goto(url() + "/#work");
  await expect(page.locator("section[aria-label='Needs you'] .lrow", { hasText: "Which day should I verify deliveries?" })).toHaveCount(0);
});
