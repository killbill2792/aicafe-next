# Owner outcomes: the goal, and what production delivers today (Dec 17, 2026)

Status: goals and findings only. No code, configuration, store or dependency changes. Each follow-up below needs its own PR, native-capability evidence and architecture decision. This document does not replace [product-outcomes-strategy.md](product-outcomes-strategy.md); it restates the owner's goal as acceptance outcomes and records a live check of production against them.

## The goal

An independent café owner hands the café over. At the end of the day the system runs by itself and the owner sees results, not activity:

- **Sales and profit:** sales went up, costs came down, and the owner can see by how much and why.
- **Social media:** a handover where the team produces photos, captions and a posting plan, keeps it going regularly, and learns from what performed.
- **Google reviews:** new reviews are read, summarised and answered.
- **Email:** supplier and customer email is read, and replies are drafted and sent once the owner approves.
- **Waste and inventory:** understood even when the owner keeps no waste records.
- **Events, catering, suppliers:** the team finds nearby events and catering or wholesale leads, and reaches out to them and to suppliers.
- **Customers:** the team identifies customers worth reaching and reaches out.
- **Regular insight:** a once-a-day run produces a short owner brief: what changed, why, what needs a decision, what the team did.

The result is judged by outcomes the owner can read in dollars and hours, not by how many chats or tool calls happened.

## Principles stated by the owner (Dec 17)

1. **Draft, then Send.** The employee prepares the exact text and the owner presses Send. Email already works like this: only the owner's press sends. The same pattern is wanted for review replies, Instagram posts, supplier and event outreach.
2. **Use the live desktop before asking for a connector.** Employees have a hosted desktop browser. Any website the owner can use can be read or written there, so a missing connector is not a reason to say "unavailable". The owner approves each website and types sign-ins into the secure card.
3. **Be proactive when the owner has no metric.** A café that keeps no waste log cannot give waste numbers. The employee derives them: units bought or ordered, minus what sales should have used (drinks sold × yield per drink), is the estimated waste. The same applies to inventory. Missing inputs are asked for after a derivation has been tried, not instead of it.
4. **Not every owner opens the app daily.** Results must reach the owner without opening a chat. Reminders and notices are in-app notifications only, not phone or email alerts.
5. **Nothing goes outside without the owner's press.**

## Acceptance outcomes

Each outcome needs a number, a baseline, a source and an owning employee, as in the strategy document. Status is from the live check below.

| Outcome | Owner sees | Today |
|---|---|---|
| Sales insight | Net sales, checks, average ticket, vs the prior period, with the reason | Works for matched windows with saved daily facts; no profit |
| Profit | Margin change after payroll and costs | Not possible: no payroll register or cost records connected |
| Social handover | Weekly plan, generated photo, caption, posted and measured | Draft only; Instagram not connected; no daily routine |
| Reviews | New reviews, reply drafts, reply rate | Not done without the desktop; desktop blocked at Google sign-in |
| Email | Needs-reply list, drafts, owner Send | Reading works; connected mailbox holds no café mail |
| Waste and inventory | Estimated waste $ per week with stated assumptions | Method understood; estimate withheld ("not calculable") |
| Events and catering | Real leads with draft outreach | Works as drafts |
| Supplier orders | Quantity from sales, ready-to-send draft | Draft with a placeholder supplier address |
| Customer outreach | Who, why, offer | Unverified: 0 of 100 sampled checks carried a customer profile; the connector may retain provider-permitted customer identity, so availability beyond the sample is not established |
| Daily owner brief | One note each morning | Missing: no routine produces it |
| Outcome tracking | Did the recommended action change sales or cost | Recommendations are recorded as `decision` entries in shared café knowledge with an expected result and check date, and are revised on re-check. No owner-facing rollup, and no accepted sales action has yet been measured |

## Live findings (production `131a46c`, #149, Dec 17 19:20 to 21:10 UTC)

Method: real employee chats on the owner's account through a browser. Every request said not to send, post or sign in. Nothing was sent, posted or published. Employees were also sent no credentials.

**Social (Alex).** One latte image, a caption and a 7-day plan (3 feed posts, 4 stories) in 89 seconds, as a downloadable draft, stating that nothing was posted and that timing was not optimised from Instagram Insights. Instagram is "Available", not connected. The code carries tools to publish, reply to comments and send messages (`composio-instagram.ts`), so connecting it is the missing step. No routine runs this weekly.

**Reviews (Alex).** Without mention of the desktop: "Google reviews aren't available in the connected tools". With "use your desktop browser (run_hosted_task)": an Allow website access card for google.com appeared, was approved, Alex found the listing (260 5th St, 4.8 stars) and Google Maps hid the individual reviews behind a Google sign-in. He stopped and asked for the text. A second run for business.google.com was approved but showed only an opening line and no result about five minutes later. No runtime error was logged, so whether it stalled or ended without reporting is unconfirmed. The secure sign-in card was never shown, so it was not tested.

**Email (Luna).** Gmail read worked (12 threads in 7 days, 7 tool calls, 42 seconds) and found nothing from suppliers or customers. The connected account is a personal address, not the café mailbox. Sending is owner-press only by design (`google-workspace.ts`); the Send button was not pressed.

**Waste (Maya), two attempts.**
- Asked for voids, refunds, comps and discounts: 77 tool calls (2 failed), about six minutes. Discounts $222.60 and voided menu value $74.82 over 14 days, refund lookups empty, with the caveat that these are POS values, not food cost.
- Asked for oat milk waste "the smart way, bought versus sold": 32 tool calls in 92 seconds. She chose the right method (expected use = sold × portion; actual depletion = opening stock + received − closing stock) but concluded "Not calculable yet". She had verified POS oat counts for only 3 of the 14 days even though Toast order data was reachable for all of them. She asked the owner four questions (stock, receipts, portions, transfers) in one card and offered no provisional range from a typical portion. This is the behaviour the owner does not want: Olivia's supplier draft in a separate run did assume a 5 fl oz portion and said so, so stated assumptions are already used elsewhere.

**Sales insight (Leo, Luna).** Leo: 54 tool calls, 128 seconds. Sales Dec 12 to 16 were $7,617 against $12,315 for Dec 7 to 11 (down 38%); included checks 640 against 1,086 (down 41%); sales per check up 5%. He could not give the 14-day comparison because only Dec 7 to 16 daily facts were saved, nor profit. Luna's owner report repeated the finding and listed what waits on the owner. Both said plainly that no profit change is verified.

**Events and catering (Alex).** Web search found real leads, led by Downtown First Thursdays (Jan 7, food-vendor applications), with a draft outreach for each of three. Nothing was sent.

**Supplier order (Olivia).** An oat milk order draft for 2 cases, sized from recent sales and an Oct 30 costing sheet, supplier address a placeholder. Unsent.

**Customers (Alex).** 0 of 100 sampled Toast checks carried a customer profile, so no individual could be named from that sample. This does not establish that Toast or the connector never carries customer or loyalty identity: `src/integration/pos/toast/redact.ts` retains provider-permitted customer and contact fields in operational payloads. Whether more complete data exists is unverified. Draft offers were written for three segments.

**Routines.** Work shows 7 routines: "Learning review" daily at 2:30 AM and "Standing responsibilities" daily at 9:00 AM for Leo, Alex and Olivia only. Maya and Luna have none. Recent standing runs mostly report "no material change". Nothing produces an owner brief or shows the owner a rollup of outcomes.

**Open owner questions block the biggest outcome.** Leo has waited days for where the December payroll register and operating costs live; without them profit stays unknowable. Maya, Alex and the cash variance each also wait on the owner.

**Tool failures seen in logs:** Toast menus 403 `missing_scope_or_location`, Toast shifts 400, and one Toast orders 429 rate limit during a heavy 14-day search.

## Full end-to-end run (Dec 18, 00:10 to 00:40 UTC)

The first pass stopped at the first idle moment and never answered an employee's question, approved a card or pressed Send. A second pass drove each scenario to a real end state.

- **Owner answers the employee.** Maya's four-part question was answered with a labelled test answer (no invented stock). She resumed, pulled all 14 Toast days (892 oat drinks, about 4,450 fl oz theoretical use, 41 tool calls, 2 failed, 243 s) and concluded waste is not calculable without receipts and counts. She asked for one physical count and offered no ongoing plan, such as a weekly count so waste is measured from now on. The answer was not saved as a fact.
- **Draft, then Send works for email.** Luna produced an approval card ("wants to send an email", Discard / Send). Pressing Send, to the café's own login address only, changed the card to "Email sent", and Luna found the message in Gmail Sent at 00:18 UTC.
- **The send card is inconsistent.** Olivia's supplier order (25 x 1 L from 134 oat drinks, 150 mL, 20% buffer, assumptions stated) is labelled "ready-to-send, UNSENT" but has no Send button.
- **A routine runs by itself.** Alex created a one-time routine for 4:35 PM Pacific without an approval card. It started on its own at 00:36 UTC ("Started on their own"), made 11 tool calls and left a draft: one generated photo, a caption, 8:30 a.m. PT and a saved file, not published. It appears only in Work, with no pushed notice. A recurring daily routine was deliberately not created on the live account.
- **One-off owner brief.** Luna: Dec 16 vs Dec 9, $1,616.05 vs $2,765.79 (-41.6%), checks 136 vs 235, what waits on the owner and what the team did. The headline says "year over year" but means week over week.
- **Pulling all the data changes the answer.** Told to use every day, Leo reported the last 14 days up 52.8% ($26,836 vs $17,562; the prior period includes Thanksgiving) while Dec 12 to 16 fell 38% against Dec 7 to 11. His earlier answer used only saved days.
- **Reviews through the desktop reach the secure sign-in card.** After the Allow cards, Alex was sent to `accounts.google.com` ("Email or phone", Submit securely / Cancel). Reviews need the owner's Google login, which was not entered. The card was cancelled; Alex retried once and a second pending card cleared on its own.
- **Why runs do not finish.** They wait for the owner (stock counts, payroll records, weekend coverage, the Google sign-in); connections are missing; the Toast API returned `rate_limited` (429) twice, `invalid_response` twice (5.8 s and 10.8 s), shifts 400 and earlier menus 403; defaults use saved facts unless told to pull more; and five simultaneous starts gave one database connection timeout earlier.

## Gaps, in the order they hold back the goal

1. **Daily owner brief.** One routine per day, all employees, produces yesterday's numbers versus the prior matching period, what changed and why, decisions waiting, and what the team did. Delivered as an in-app notification.
2. **Proactive derivation.** When the owner has no metric, produce a provisional estimate with stated assumptions and a range (typical portion, observed sales, orders found), mark it as provisional, and ask the owner only for the one input that most narrows the range. Pull every available day of POS data, not only days already saved. Save portions once as `cafe_knowledge` facts.
3. **Cost records.** Connect payroll and expense sources, or settle the pending question, so profit and prime cost can be computed.
4. **Draft and Send for everything.** A card with the exact review reply, post or outreach text and a Send or Post button, as email has. Today review replies, Instagram posts and outreach come back as text.
5. **Prefer the desktop when a connector is missing.** In the observed review chats Alex reported "unavailable" until the request named `run_hosted_task`. That shows the choice was not made on that attempt. It is not an implementation gate: `run_hosted_task` is a discoverable tool and hosted sessions receive native `computer_use`. The follow-up is guidance and verification, not a new invocation path.
6. **Desktop sign-in that lasts.** The hosted browser is reused within a session. Whether a Google or Instagram sign-in survives between daily runs, and whether a routine can raise the Allow and sign-in cards when nobody is present, is unknown and must be tested before a daily social or review routine is promised.
7. **Café mailbox.** Connect the mailbox that receives supplier and customer mail.
8. **Customer data.** Check whether the existing Toast connector already preserves customer or loyalty identity beyond the 100-check sample before asking for a new source, and confirm contact consent.
9. **Close the loop for the owner.** The shared knowledge layer already stores each recommendation as a `decision` with its expected result and check date (146 in the first week: 51 confirmed, 95 proposed, with repeated revisions on re-check, for example the weekend coverage decision revised four times and the cash reconciliation six). What is not shown is a baseline and measured result for an accepted action, and an owner-facing rollup (the "what we saved you" number in the strategy document). No sales action has been accepted yet, so closing the loop is untested.
10. **Routines for Maya and Luna** and the missing Toast scope for menus.

## Not verified

- Google Business Profile access itself, and whether a Google sign-in persists between runs (the card was reached but nothing was entered).
- Instagram publishing, a real supplier send, customer outreach, and reading the café's own mailbox.
- Accuracy of the figures against raw Toast data. Only the Dec 15 check count (114) agreed across two employees.
- Whether a routine can use the desktop and raise the Allow and sign-in cards when nobody is present. The one-time routine tested did not use it.

## Side effects of the live check

About a dozen new chats and a dozen paid runs on the owner's account, two hosted desktop sessions (google.com and business.google.com approved), a saved Instagram draft with one generated image, and one new open owner question from Maya about oat milk records. The verification login was supplied through the environment and written to no file.
