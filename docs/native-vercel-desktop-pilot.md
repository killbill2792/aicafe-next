# Shared browser in employee conversations

## The café computer (Dec 20, 2026)

The owner asked for the computer agreed in PR #151: one Vercel computer per café, a real desktop the owner watches live and takes over with their own mouse and keyboard, as in Grok or ChatGPT, kept between uses and started only when a task needs it. This replaces both earlier owner views (refreshed screenshots with a text box, then a custom Chrome screencast).

### What the owner sees

- A request for help is one card, "{employee} needs your help", with Take control and Decline. There is no second Allow or Deny for the same call.
- The card shows the café computer's real desktop through [Screen Relay](https://github.com/vercel-labs/screen-relay)'s own viewer: a live video of the XFCE desktop with Google Chrome. Show computer watches without control.
- Take control gives the owner the desktop itself: mouse, keyboard, shortcuts, scrolling and paste go straight to the computer through the relay. Larger fills the window. Check the address bar before entering anything.
- Give control back to {employee} lets the employee continue from the same address with the owner's sign-in. Turn off computer stops it and keeps its sign-ins. Erase sign-ins deletes the computer, its files and its saved snapshots.

### How it is built (existing paths only)

- **One computer per café.** The existing Vercel Sandbox, now `persistent: true`, is named from the café, the owner and the site setting. Every conversation and employee of that café uses the same computer; one conversation at a time drives it, and another waits until it has been idle for five minutes. Ordinary chat, profile and knowledge reads never start it.
- **Screen Relay's desktop and viewer.** The pinned Vercel desktop image runs Screen Relay 0.2.0 (pinned in the worker's lockfile because the image ships 0.1.4, without grants) and Google Chrome. The existing worker drives that Chrome with Playwright for the employee on the same display, so the owner sees exactly what the employee did.
- **Privacy while the owner is in control.** Only the VM worker holds the relay's session token. The owner receives Screen Relay grants: watch passes while watching and, on Take control, a single-connection control pass for 15 minutes. Every watch pass is revoked before the control pass is minted, so no earlier viewer keeps watching. Grants cannot take screenshots, send input outside their connection, read the clipboard or mint grants (verified on a real VM: `/screenshot.png` with a grant returns 401). The employee's screenshots and actions are refused while the owner holds control, and captures already in progress finish before control is granted. Viewer passes and private input never enter model messages, tool results or logs.
- **Give back.** The control pass is revoked first, which closes the owner's connection. The private page is then discarded (DOM, form values, history); a fresh page opens at the same origin and path with the profile's cookies and storage, so the sign-in stays. The matching `request_desktop_handoff` receives `control_returned`.
- **Viewer in the chat.** Screen Relay's own viewer refuses to be framed, so the application serves the packaged viewer at `/api/desktop-viewer`. The only change is the socket address: the viewer connects to the café computer's relay address passed in the URL fragment (validated as a `*.vercel.run` address). The page has a strict content policy (no network except `wss://*.vercel.run`, framing only by the app, no caching, no referrer). The fragment is cleared by the viewer on load.
- **Persistence and expiry.** Stopping or the 15-minute idle timeout snapshots the computer's disk; the next start restores it with Chrome's profile, so sign-ins survive between conversations and days. Snapshots expire after 30 days unused. Erase sign-ins deletes the sandbox and its snapshots at once. Nothing runs between uses.
- **First start.** The first start on a new café installs the locked worker packages, the Screen Relay engine and Google Chrome (about 1 minute on a real VM) and keeps them on the persistent disk. Later starts take a few seconds (2.6 s to a ready worker after resume in the probe).
- **Authorization.** The existing business MCP receipt identifies the owner conversation; the application checks membership, employee authority, requester and session before every computer call. OpenAI owns the waiting `request_desktop_handoff` function, and only the matching request is answered. Scheduled runs and colleague requests cannot open the computer. In exact-origin mode (explicit `AICAFE_DESKTOP_ORIGINS`), the worker still checks every redirect and allows only the reviewed sites plus the package and Chrome download hosts the first start needs.
- **Files and code.** OpenAI's hosted file and code work (`run_hosted_task` in ordinary chats) is unchanged; the café computer is only the interactive desktop.

### Verified on a real Vercel VM (Dec 19–20, 2026)

On a disposable persistent sandbox with this code: the worker started Screen Relay and Chrome; the employee opened a test form and took screenshots; a second conversation got "busy"; the owner's watch pass streamed; Take control produced a control pass and the employee's screenshot and click were refused (423); the local viewer showed "Live · you have control" with the real desktop and typing reached the page; give-back revoked the control pass (the old pass could no longer connect) and the employee's screenshot worked again. A cookie set before stopping was still present after the snapshot (about 910 MB) was restored. Chrome runs with its sandbox on and no restore bubble. A worker restart while the desktop kept running reattached to it.

### Costs and limitations

- Storage: one snapshot of roughly 1 GB per café that has used the computer, kept up to 30 days after last use, plus sandbox time while it runs (2 vCPUs, stopped after 15 minutes idle). This is new Vercel usage the owner approved on Dec 20, 2026.
- Phone keyboards: Screen Relay's viewer has no on-screen keyboard for phones; owners on a phone can click and scroll, and a hardware or desktop keyboard types. To be checked in the production phone test.
- In a local automated test, Playwright's synthetic Shift through the viewer typed capitals as lower case; a real keyboard is to be checked in production.
- The earlier custom stream checked that owner key input belonged to the page the owner was looking at. With a real remote desktop the owner types into what the live video shows, as in any remote desktop; there is no server-side per-page check, and the owner should check the address bar before typing private details.

### Retired in this change

The custom Playwright/Chrome DevTools screencast, the Server-Sent Events `/live` stream, the `/input` endpoint and its custom input protocol, the HMAC owner tickets, screenshot polling and the screenshot-plus-text-box and Tab/Enter/Scroll fallbacks, the per-conversation nonpersistent sandbox and the serverless Chromium package. Kept: one prompt per request, plain-sentence tool results, held sends while the employee is in control and refusing stale owner leases.

## Earlier pilot history

The sections below record the earlier pilot. Where they describe a nonpersistent sandbox, a separate private browser context or screenshot-based owner control, the café computer above supersedes them.

## The only computer (Dec 19, 2026)

The owner asked for one computer that every café can use, with a live view and owner take-control. This shared browser is now that computer:

- New sessions no longer receive the provider's hosted `computer_use` tool. Ordinary environment-free chats keep the deferred `run_hosted_task` delegate, now only for code, file generation and file work in a hosted workspace without a browser. Sessions created earlier keep their saved tools until they are replaced; standing work is replaced at the next café day.
- Open-web mode: set both `AICAFE_DESKTOP_ACCOUNT` and `AICAFE_DESKTOP_ORIGINS` to `*`. Any authorized owner conversation of any café can then open any `http` or `https` address. The sandbox network policy is `allow-all`. Addresses with embedded credentials and non-web schemes are refused. The exact-origin mode below is unchanged when explicit origins are configured.
- Sends stay with the owner, enforced in the browser: while the employee is in control, every GET, HEAD and OPTIONS request reaches the site, and every other request (form submissions, posts, purchases, deletes) and every WebSocket is refused. The next employee action or screenshot reports, in one plain sentence, which site the page tried to send data to and that it was not sent. While the owner holds private control, all requests and WebSockets pass, so the owner signs in and sends what the employee prepared. Service workers are blocked so they cannot bypass this. A site that writes through a GET link is not covered, as before.
- If the browser expires during a handoff, the restart button uses the `url` the employee gave in `request_desktop_handoff`, never the `*` setting.
- Scheduled runs and colleague requests still cannot open the browser, because no owner is present to watch.

## Operator setup and acceptance

Leave disabled outside an authorized deployment. Configure the normal managed workforce, business MCP and Vercel Sandbox OIDC in that deployment. Set server-only `AICAFE_DESKTOP_ACCOUNT` to the approved business UUID and owner UUID joined by a colon, and `AICAFE_DESKTOP_ORIGINS` to comma-separated exact HTTPS origins without paths, wildcards or trailing slashes. Only approve read-only accounts and origins where navigation cannot send, publish, purchase or otherwise change data. GET and HEAD requests are allowed. WebSockets and service workers are blocked. If required, set server-only `AICAFE_DESKTOP_SIGN_IN_URLS` to exact comma-separated HTTPS login paths on those origins. Only private control permits those POST requests. Only a 303 redirect to a clean path on the same origin can follow a sign-in POST. Chromium then navigates with GET. Other redirects, external destinations, embedded credentials, query strings and fragments are refused. Sites that need other writes or login flows are unsupported. Both settings are required. Remove the grant to disable new access. End running sessions first. A waiting request can still be declined. The old pilot variables have no effect.

Run `node dev/verification/shared-browser.cjs` in a clean synthetic checkout with the owner-app PostgreSQL and pinned PGMQ prerequisites. Set `NODE_PATH` to the kit compiler’s node_modules directory and optionally set `AICAFE_CHROMIUM` to a local Chromium executable. The test sends an actual chat message and uses recorded model decisions to exercise the signed MCP route, waiting action, private control and saved screenshot.

Local evidence on Dec 18, 2026 includes the actual worker entry point with Chromium, native MCP client, Next.js, disposable PostgreSQL and desktop/mobile browser journeys with simulated OpenAI, Vercel and authentication. A dummy cookie login survived return, the locked browser refused agent clicks and screenshots, and the result image reappeared after reload.

## Review of the supplier example

- **Verified in the application fixture.** The owner request stays in the conversation. The current owner can return the matching native action. A stale lease or different owner cannot use it. After expiry the owner must explicitly start a fresh private browser for an outstanding request. There is no restored sign-in after expiry. Scheduled work retains its existing owner questions and follow-up mechanism. Direct scheduled browser access is outside the grant.
- **Verified in a private provider test.** The original offline pilot at `a0475d9` failed screenshot isolation. The replacement ran on a disposable Vercel VM with real Chromium and a synthetic supplier. A live Luna turn requested private control, resumed after a dummy login and shared the invoice screenshot with the correct reference and amount. No private test text appeared in the saved items. This test used a temporary MCP connection and synthetic identity.
- **Verified with disposable PostgreSQL.** The existing knowledge tools save a redacted source and result and recover the verified amount in a fresh employee session. The original role filters and 12,000-character budget apply. This PR adds no knowledge reads or model calls to session startup. The broader linked retrieval change belongs to draft #152. There is no automatic transcript or screenshot storage in knowledge. Model choice to save or reuse any given record remains unverified.
- **Verified with simulated effects.** The existing Send or Discard card binds the recipient list, CC, subject and body. Changed content invalidates an old approval. Concurrent approval has one simulated effect. Browser login grants no email authority. Purchase and publish flows are outside scope. Only use reviewed sites where reads are safe.
- **Verified in the application fixture.** Successful employee profile and café knowledge reads leave session and turn counts unchanged and make no sandbox request. Browser state uses the existing snapshot and item event processing. An idle view cannot start a VM. An already running VM can consume time until stopped or its 15-minute deadline.

A second provider exercise on the application code at `cdaeb4c` connected a live Luna turn to the signed Next.js MCP route through a temporary test bridge. The owner signed into the fixture app in Chromium, sent a chat message, reloaded while waiting, entered a dummy password and returned control. Two agent actions were rejected during the handoff. The same turn continued, reported the reference and amount, and shared one JPEG that decoded at 1280 pixels wide on reload. The live service reported 82,813 input and 747 output tokens for the turn. These are total usage figures for this synthetic test.

A follow-up test put 40 later turns after a manual takeover. Before the repair, reload hid the browser. After the repair, the owner recovered private control and returned it. The agent could capture a frame only after release. A separate two-origin HTTPS test saw zero off-origin requests during a direct redirect and a chain starting with the private form.

The live provider returned the pending action before its call was available in the saved items. The first combined test timed out because the test transport required the saved item. The successful test used the provider's pending action to bridge that gap. The repository fixture now models the same timing. A regression test for long histories went from 91 items read to 32. The preview used a temporary database, simulated account and session event transport, a preallocated VM with a shortened deadline, and a test site. It did not use a production account or a real supplier login.

## Practice-site verification

The public demo at [The Internet](https://the-internet.herokuapp.com/login) uses a private form POST to `/authenticate` followed by a 303 to `/secure`. For this exercise the only origin is `https://the-internet.herokuapp.com` and the only sign-in URL is `https://the-internet.herokuapp.com/authenticate`. Use its published demo account only. The site displays its sample credentials on the login page. These values cannot be used as a confidentiality test.

With [Playwright Route.fetch](https://playwright.dev/docs/api/class-route#route-fetch) at 1.65.0, `maxRedirects: 0` exposes that response for validation. Blocking all redirects prevented login. The updated worker allowed Chromium to make a GET to the authenticated page, then reloaded the same page after private handback using its session cookie. Local HTTPS tests also confirmed that a 307 could not replay the POST. Agent screenshots and clicks failed while the owner held the lease. These checks used a local worker with the remote practice account.

Production enablement, a live production owner journey and independent review remain pending. No production secrets or customer data are required for the synthetic exercises.

## Upstream evidence checked Dec 18, 2026

- [OpenAI hosted computer](https://developers.openai.com/api/docs/guides/agents-api/tools/computer-use) supplies its own secure sign-in and origin approvals, with no documented interactive owner takeover of that page. Preserve this capability. [Service-origin MCP](https://developers.openai.com/api/docs/guides/agents-api/tools/mcp) connects the additional shared browser without replacing the model, sessions, scheduling or files.
- [Vercel desktop streaming](https://vercel.com/docs/sandbox/examples/desktop-streaming) and [Screen Relay 0.2.0](https://github.com/vercel-labs/screen-relay) support collaboration. The relay's session token can take screenshots at any time, so only the VM worker holds it; owner grants cannot. Its viewer denies iframe embedding, so the application serves the packaged viewer itself. The desktop image ships without a browser; Google Chrome is installed on first start. Vercel management MCP would require team-level authorization.
- [Vercel Sandbox SDK 5.4.0](https://vercel.com/docs/sandbox/sdk/javascript) supports named sessions, network policies, per-session endpoints and [disabling automatic snapshots](https://vercel.com/docs/sandbox/concepts/persistent-sandboxes). [Playwright Core 1.65.0](https://playwright.dev/docs/api/class-browsercontext) and [Chromium 158.0.1](https://github.com/Sparticuz/chromium) supply isolated browser contexts, input and screenshots. The exclusive access check is at their shared call boundary. Assistant UI 0.15.40 supplies the existing thread and computer presentation surface.
