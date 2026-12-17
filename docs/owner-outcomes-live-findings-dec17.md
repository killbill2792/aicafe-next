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
| Customer outreach | Who, why, offer | Not possible: orders carry no customer profiles |
| Daily owner brief | One note each morning | Missing: no routine produces it |
| Outcome tracking | Did the recommended action change sales or cost | Missing |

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

**Customers (Alex).** 0 of 100 sampled Toast checks carried a customer profile, so no individual could be named. Draft offers were written for three segments.

**Routines.** Work shows 7 routines: "Learning review" daily at 2:30 AM and "Standing responsibilities" daily at 9:00 AM for Leo, Alex and Olivia only. Maya and Luna have none. Recent standing runs mostly report "no material change". Nothing produces an owner brief or records an outcome.

**Open owner questions block the biggest outcome.** Leo has waited days for where the December payroll register and operating costs live; without them profit stays unknowable. Maya, Alex and the cash variance each also wait on the owner.

**Tool failures seen in logs:** Toast menus 403 `missing_scope_or_location`, Toast shifts 400, and one Toast orders 429 rate limit during a heavy 14-day search.

## Gaps, in the order they hold back the goal

1. **Daily owner brief.** One routine per day, all employees, produces yesterday's numbers versus the prior matching period, what changed and why, decisions waiting, and what the team did. Delivered as an in-app notification.
2. **Proactive derivation.** When the owner has no metric, produce a provisional estimate with stated assumptions and a range (typical portion, observed sales, orders found), mark it as provisional, and ask the owner only for the one input that most narrows the range. Pull every available day of POS data, not only days already saved. Save portions once as `cafe_knowledge` facts.
3. **Cost records.** Connect payroll and expense sources, or settle the pending question, so profit and prime cost can be computed.
4. **Draft and Send for everything.** A card with the exact review reply, post or outreach text and a Send or Post button, as email has. Today review replies, Instagram posts and outreach come back as text.
5. **Use the desktop by default.** Employees should reach for the hosted desktop when a connector is missing instead of reporting "unavailable". It currently runs only when the employee is told to use `run_hosted_task`.
6. **Desktop sign-in that lasts.** The hosted browser is reused within a session. Whether a Google or Instagram sign-in survives between daily runs, and whether a routine can raise the Allow and sign-in cards when nobody is present, is unknown and must be tested before a daily social or review routine is promised.
7. **Café mailbox.** Connect the mailbox that receives supplier and customer mail.
8. **Customer data source.** A loyalty or order-history source with contact consent. Toast checks carry no customer profile.
9. **Outcome tracking.** Record each recommended action with a baseline, and compare after the period. This is the "what we saved you" number.
10. **Routines for Maya and Luna** and the missing Toast scope for menus.

## Not verified

- The secure website sign-in card, Google Business Profile access, and whether a sign-in persists.
- The email Send button and any Instagram publishing.
- Accuracy of the figures against raw Toast data. Only the Dec 15 check count (114) agreed across two employees.
- Whether routines can use the desktop.

## Side effects of the live check

About a dozen new chats and a dozen paid runs on the owner's account, two hosted desktop sessions (google.com and business.google.com approved), a saved Instagram draft with one generated image, and one new open owner question from Maya about oat milk records. The verification login was supplied through the environment and written to no file.
