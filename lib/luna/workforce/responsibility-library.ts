import type { EmployeeKey } from "./roster";

/**
 * Responsibilities an owner can switch on for a starter employee, one card each. Every card starts off.
 * `instructions` are read only by the employee the card belongs to, and only while the owner has it on; the rest is
 * what the owner reads. Research and sources: "Responsibilities library: what owners would switch on" (Dec 27, 2026).
 */
/** When a responsibility is due: stated, never read out of its words, so it holds in any language. Again and again, from these
 * days of the period on (1 is Monday, or the first; the first one when none is named); on dates of each year (month-day); or when something
 * happens, in a few words after "when". Nobody can say beforehand when that is, so such work is never counted as missed. */
export type Due = { every: "day" | "week" | "month" | "quarter"; on?: number[] } | { dates: string[] } | { when: string };
/** What makes a responsibility measurable, the same for the library's cards and any other. */
export type Measures = {
  /** What has to be looked at before "nothing new" means anything, in everyday words. */
  reads?: string[];
  /** The figure of the business it is meant to move: counted over this many days from the day after it was done, and compared
   * with this many stretches of the same length before that. */
  result?: { metric: string; unit: string; better: "more" | "less"; days: number; before: number };
};
export type LibraryCard = {
  /** Starts with AICAFE, so the card's daily results use the same café knowledge log as AI Cafe programs. */
  id: string;
  employee: EmployeeKey;
  /** The owner-facing group, in plain words. */
  group: string;
  title: string;
  /** One line on what the card does. */
  line: string;
  /** What the owner gives. */
  gives: string;
  /** The figure the card shows. */
  shows: string;
  /** Works today, after one sign-in on the café computer, or after something from the owner. */
  start: "ready" | "sign-in" | "needs";
  /** What it waits for when `start` is not "ready". */
  needs?: string;
  /** What it does for the café. */
  outcome: "guests" | "money" | "time" | "rules";
  /** How it works, step by step, for the owner. `{name}` is the employee's current name. */
  steps: [string, string, string];
  /** It publishes posts: the owner reads where it can do that now, and what to connect for the rest. In `line`, `{places}` is where. */
  posts?: true;
  /** When it is due. */
  due: Due;
  /** How the app knows that it is done and worth doing. Without them it is done when the work shows it. */
  measures?: Measures;
  instructions: string;
};

export const outcomes: Record<LibraryCard["outcome"], string> = {
  guests: "More guests", money: "Save money", time: "Save time", rules: "Stay on the right side of the rules",
};

export const libraryCards: readonly LibraryCard[] = [
  // Alex: Google
  { id: "AICAFE:google-review-replies", employee: "growth", group: "Google", outcome: "guests", start: "sign-in", needs: "Sign in to Google once on the café computer",
    title: "Reply to Google reviews", line: "Answers every new Google review in your café's voice, after your yes.",
    gives: "A Google sign-in once, and a yes on the replies", shows: "Reviews answered, average rating, and the complaint that comes up most",
    steps: ["{name} opens your Google reviews on the café computer each day.", "{name} drafts a reply to each new one and shows them to you together.", "Replies go out only after your yes. A food safety complaint comes to you first."],
    due: { every: "day" },
    instructions: "Each day, draft a reply to every new Google review: thank them, name what they had only if the review says, no stock phrases. At 3 stars or less say sorry, say what will change only if it's true, and never argue. Send anything about illness, injury or a threat to the owner first. Post only approved replies. Tell the right colleague about a complaint seen twice in a month." },
  { id: "AICAFE:google-listing", employee: "growth", group: "Google", outcome: "guests", start: "sign-in", needs: "Sign in once on the café computer, and your real and holiday hours",
    title: "Keep your Google listing right", line: "Checks your hours, holiday hours, menu and photos on Google, Yelp, Apple Maps and Facebook.",
    gives: "A sign-in once, and your real and holiday hours", shows: "What was wrong and is now fixed, plus calls and direction requests this month",
    steps: ["Every Monday {name} compares each listing with your real hours, phone and menu.", "You see each correction before it's made.", "Two weeks before a holiday {name} asks your hours once and sets them everywhere."],
    due: { every: "week" },
    instructions: "Each Monday compare hours, phone, menu and photos on Google, Yelp, Apple Maps and Facebook with the café's saved profile, and show each correction for a yes. Two weeks before a holiday ask for the hours once, then set them everywhere. Never change the name, address or category without asking." },
  { id: "AICAFE:more-google-reviews", employee: "growth", group: "Google", outcome: "guests", start: "sign-in", needs: "Sign in to Google once on the café computer",
    title: "Get more Google reviews", line: "Makes it easy for guests to leave a review, with a card by the till and Google's own code.",
    gives: "Print the card and put it by the till", shows: "New reviews a week, before and after",
    steps: ["{name} gets your Google review link and code from your listing.", "{name} makes a small card for you to print and put by the till.", "Each Monday {name} counts new reviews and suggests a new spot if they slow down."],
    due: { every: "week" },
    instructions: "Use only Google's own review link or code. Never offer anything for a review (Google forbids it), never ask only happy guests, and never write one. Record new reviews and the rating each Monday. If the pace drops for two weeks, suggest one new spot or wording for the card." },
  // Alex: Instagram
  { id: "AICAFE:feature-of-the-week", employee: "growth", group: "Instagram", outcome: "guests", start: "sign-in", needs: "One phone photo a week",
    title: "Feature of the week", line: "One real photo of one item, posted on {places}, then a check on whether it sold more.",
    gives: "One phone photo a week, and a yes", shows: "Units sold against a normal week",
    steps: ["Each Monday {name} picks one item that sells well or could sell more.", "You send one real photo and {name} writes the post for your yes.", "A week later {name} tells you whether it sold more."],
    posts: true,
    measures: { reads: ["Units sold by item", "What is available this week", "What was posted before"], result: { metric: "Units sold of the item", unit: "units", better: "more", days: 7, before: 4 } },
    due: { every: "week" },
    instructions: "Each Monday pick one item that sells well or has room to grow and doesn't sell out early. Ask the owner for one real photo, never a made-up picture of food, and skip the week if none comes by Wednesday. Say what it is, the price and the hours. Post the same thing on Instagram and Facebook, whichever are connected, in one request after a yes. A week later compare units sold with the four weeks before, and say so if nothing changed." },
  { id: "AICAFE:swipe-through-post", employee: "growth", group: "Instagram", outcome: "guests", start: "sign-in", needs: "Four to six phone photos",
    title: "Swipe-through photo post", line: "A post of four to six real photos guests swipe through, like how a drink is made or this week's pastries.",
    gives: "Four to six phone photos, and a yes", shows: "Views against single-photo posts",
    steps: ["{name} suggests one idea a month, like how your house drink is made.", "You or a staff member take the photos on a phone.", "{name} puts them in order with short captions and posts after your yes."],
    posts: true,
    due: { every: "month" },
    instructions: "Once a month suggest one swipe-through post of four to six real photos from the café, such as how a drink is made or what came out of the oven this week. First photo says what it is; each next one adds one step or item; last one says where and when to get it. Post after a yes. After four of them, compare views with single-photo posts and say which did better." },
  { id: "AICAFE:todays-special-story", employee: "growth", group: "Instagram", outcome: "guests", start: "sign-in", needs: "Sign in to Instagram once on the café computer",
    title: "Today's special in Stories", line: "A short Instagram Story about today's special or offer, with a one-tap question for guests.",
    gives: "A yes each morning, or a standing yes for specials", shows: "Story views and question answers",
    steps: ["On days with a special, {name} makes a one-picture Story by 7 AM.", "It adds a one-tap question, like which drink to bring back.", "{name} tells you what guests answered."],
    due: { when: "there is a special or an offer the next day" },
    instructions: "On days the café has a special or offer, prepare one Instagram Story the evening before with a real photo, the item, price and hours, and one poll or question sticker. Post it at opening once the owner has said yes. Each week report views and answers, and pass any repeated request to the right colleague." },
  { id: "AICAFE:offer-post", employee: "growth", group: "Instagram", outcome: "guests", start: "needs", needs: "The offer you're fine with, added in Toast",
    title: "First-visit offer post", line: "A post that gives new guests a reason to try you, like buy one get one or a first-visit discount.",
    gives: "The offer you're fine with, added in Toast", shows: "How many used the offer, and what it cost",
    steps: ["{name} suggests one simple offer with its cost.", "Once you've added it in Toast, {name} writes the post for your yes.", "After two weeks {name} tells you how many used it and what it cost."],
    posts: true,
    due: { when: "you want an offer for new guests" },
    instructions: "Suggest one simple offer for new guests, such as buy one get one or a first-visit discount, with its cost. Once the owner has added it in Toast, post it with a real photo and clear end date after a yes. After two weeks report uses, cost and extra checks, and say keep or drop." },
  { id: "AICAFE:guest-photo-repost", employee: "growth", group: "Instagram", outcome: "guests", start: "sign-in", needs: "Sign in to Instagram once on the café computer",
    title: "Share guests' photos", line: "Finds photos guests posted of your café and shares the best ones, only with their permission.",
    gives: "A yes on each one", shows: "Photos shared, and new followers",
    steps: ["{name} looks for posts that tag or mention your café.", "{name} asks each guest for permission before sharing.", "{name} shares the best ones with credit, after your yes."],
    due: { every: "week" },
    instructions: "Each week look for Instagram posts that tag or mention the café. Draft a short message asking the guest's permission, send it only after the owner's yes, and credit them by name. Share only real, recent photos after a yes, at most two a week. Never edit a guest's photo or words." },
  { id: "AICAFE:meet-the-team", employee: "growth", group: "Instagram", outcome: "guests", start: "needs", needs: "A yes from each staff member before their photo goes up",
    title: "Meet the team", line: "A photo and a line about one staff member a month, like their favorite drink to make.",
    gives: "A yes from each person before their photo goes up", shows: "Likes and comments against other posts",
    steps: ["Once a month {name} asks one staff member if they'd like to be featured.", "If they say yes, they send one photo and their favorite drink to make.", "{name} writes the post and shares it after your yes."],
    posts: true,
    due: { every: "month" },
    instructions: "Once a month ask one staff member, through the general manager, whether they'd like to be featured. Only with their yes, post one photo and one line in their words, such as their favorite drink to make. Never share surnames, schedules or anything personal. Post after the owner's yes." },
  { id: "AICAFE:neighbor-collab", employee: "growth", group: "Instagram", outcome: "guests", start: "needs", needs: "A yes from the nearby business",
    title: "Post with a neighbor", line: "One shared Instagram post with a nearby business, so it shows to both your followers.",
    gives: "A yes on each idea, and the neighbor's yes", shows: "Reach against your usual posts",
    steps: ["{name} suggests one nearby business to pair with, like a bakery or gym.", "You send them a short note {name} drafts.", "If they agree, {name} makes one post that appears on both accounts."],
    due: { every: "quarter" },
    instructions: "Once a quarter suggest one nearby business for a shared Instagram post (a Collab post that shows on both accounts), with a short note for the owner to send. Only after both say yes, make one post with real photos from both places. Compare reach with the café's usual posts." },
  { id: "AICAFE:short-staff-videos", employee: "growth", group: "Instagram", outcome: "guests", start: "needs", needs: "One 10-second clip a week from staff",
    title: "Short staff videos", line: "Asks staff for one 10-second clip a week and posts it as filmed.",
    gives: "One clip a week, and a yes from anyone whose face shows", shows: "Reach against photo posts",
    steps: ["Each week {name} asks the person on shift for one 10-second clip.", "A pour or a tray leaving the oven is enough.", "{name} posts it as filmed with one line, after your yes."],
    due: { every: "week" },
    instructions: "Each week ask the person on shift for one 10-second clip: a pour, a tray leaving the oven, a drink being finished. Post it as filmed with a one-line caption after a yes. After 4 weeks compare reach with photo posts and stop if photos do better." },
  // Alex: Neighbors and offers
  { id: "AICAFE:neighbors-events", employee: "growth", group: "Neighbors and events", outcome: "guests", start: "ready",
    title: "Neighbors and small events", line: "Suggests one nearby partner or small event a month.",
    gives: "A yes to each idea, and space or samples", shows: "Who or what, and sales that day against a normal day",
    steps: ["Once a month {name} finds three nearby options, like a school or gym.", "{name} suggests one with its cost and a short note for you to send.", "Afterwards {name} compares that day's sales with a normal day."],
    due: { every: "month" },
    instructions: "Once a month find three real options within walking distance, such as a school, gym or shop, or one small event in a slow hour. Suggest one with its cost, who does what and a short note for the owner to send. Afterwards compare that day with the same weekday in the four weeks before." },
  { id: "AICAFE:slow-hour-offer", employee: "growth", group: "Offers and new drinks", outcome: "money", start: "ready",
    title: "Slow-hour offer", line: "Finds your quietest staffed hour, tests one offer and tells you if it paid.",
    gives: "The largest discount you're fine with; someone adds it in Toast", shows: "Extra checks, what the discount cost, and what was left",
    steps: ["{name} finds the weekday hour with the fewest checks.", "{name} suggests one simple offer for it, with its cost.", "After two weeks {name} tells you whether to keep it."],
    due: { when: "no offer is running" },
    instructions: "Find the weekday hours with the fewest checks over 8 weeks. Propose one simple offer for one of them, with its cost. Once the owner has added it in Toast, run it two weeks, then compare checks and net sales with the same hours before and with the hours beside it, in case guests only moved. Say keep or drop." },
  { id: "AICAFE:seasonal-drink", employee: "growth", group: "Offers and new drinks", outcome: "guests", start: "needs", needs: "The recipe and price",
    title: "Seasonal drink", line: "Plans one new drink a season with its cost, photo and launch date.",
    gives: "The recipe and price", shows: "Cups sold, and whether other drinks dropped",
    steps: ["Six weeks before a season {name} suggests two drinks.", "Each uses what you already buy, plus one new ingredient at most.", "After four weeks {name} reports cups sold."],
    due: { dates: ["02-06", "05-10", "08-11", "11-09"] },
    instructions: "Six weeks before a season suggest two drinks that use what the café already buys plus at most one new ingredient, each with its cost and price. Once the owner picks one and sets its price, plan the launch; after 4 weeks report cups sold and whether similar drinks fell by the same amount." },
  // Leo
  { id: "AICAFE:sales-tax-set-aside", employee: "finance", group: "Taxes", outcome: "rules", start: "ready",
    title: "Sales tax to set aside", line: "Tells you each week how much of your sales isn't yours to spend.",
    gives: "Nothing to start; your filing schedule for due dates", shows: "Set aside this week, and the total since your last return",
    steps: ["Every Monday {name} adds up last week's sales tax from Toast.", "{name} lists delivery app orders separately.", "{name} shows the total since your last return, for your accountant to check."],
    due: { every: "week" },
    instructions: "Each Monday add up the sales tax on last week's paid checks, leaving out voids and refunds. List delivery app orders apart, since the app may already send that tax. Show the total since the last return. Call it the Toast figure for the accountant to check, never the amount to file." },
  { id: "AICAFE:tax-dates", employee: "finance", group: "Taxes", outcome: "rules", start: "needs", needs: "Your state, filing schedule, payroll provider and accountant",
    title: "Tax and filing dates", line: "Keeps every tax date in one list and reminds you with the figures ready.",
    gives: "Your state, filing schedule, payroll provider and accountant", shows: "Next dates, what's ready and what's missing",
    steps: ["{name} keeps one list of your filing dates from official sites.", "{name} reminds you 30, 10 and 3 days ahead.", "{name} has the Toast figures ready. You or your accountant file."],
    due: { when: "a filing is 30, 10 or 3 days away" },
    instructions: "Keep one dated list of filings taken from the IRS and state sites, never from memory. Remind the owner 30, 10 and 3 days ahead with the figures Toast can give and what's missing. Never file, pay or decide how a rule applies." },
  { id: "AICAFE:tip-tax-credit", employee: "finance", group: "Taxes", outcome: "money", start: "ready",
    title: "Tip tax credit", line: "Estimates the federal tax credit you can claim on your staff's tips.",
    gives: "Your accountant's confirmation", shows: "Estimated credit this year",
    steps: ["{name} adds up this year's staff tips from Toast.", "{name} works out the credit the IRS allows on the tips above $5.15 an hour.", "{name} shows it as an estimate for your accountant."],
    due: { when: "you or your accountant need the estimate" },
    instructions: "Add up the year's employee tips, leaving out service charges the café sets. Take off, for each person, any tips needed to bring their pay to $5.15 an hour (the rate the credit uses), then multiply the rest by 7.65%. Show it as an estimate for the accountant, with cash tips listed as missing if Toast doesn't have them." },
  { id: "AICAFE:small-price-check", employee: "finance", group: "Prices", outcome: "money", start: "ready",
    title: "Small price check", line: "Suggests a few small price rises each quarter, never one big one.",
    gives: "The final say on every price", shows: "Extra dollars a month, and units sold after the change",
    steps: ["Each quarter {name} compares your best sellers with three nearby cafés.", "{name} suggests at most five small rises, with what each adds a month.", "Four weeks after a change {name} checks whether fewer sold."],
    due: { every: "quarter" },
    instructions: "Each quarter compare the 15 best sellers with three nearby cafés' current menus. Suggest at most five rises, each under 5%, with the extra dollars a month at last month's volume. The owner decides. Four weeks after a change, say whether units fell." },
  { id: "AICAFE:bills-ahead", employee: "finance", group: "Bills and fees", outcome: "money", start: "needs", needs: "Rent, payroll and loan amounts once, and today's balance",
    title: "Bills coming up", line: "Shows which bills are due in the next 4 weeks and which week looks tight.",
    gives: "Rent, payroll and loan amounts once, and today's balance", shows: "Bills due by week, and the tightest week",
    steps: ["Every Monday {name} lists bills due in the next 4 weeks.", "{name} compares them with the sales you usually make.", "{name} names the tightest week, so nothing surprises you."],
    due: { every: "week" },
    instructions: "Each Monday list bills due in the next 4 weeks with who, how much and when. Compare them with expected sales from the last 8 weeks and name the tightest week. Mark every guess. If a bill's bank details changed, warn the owner and change nothing." },
  { id: "AICAFE:card-fees", employee: "finance", group: "Bills and fees", outcome: "money", start: "sign-in", needs: "Sign in where your card statements are, on the café computer",
    title: "Card fees and subscriptions", line: "Finds what you really pay for card payments and tools you don't use.",
    gives: "A sign-in where the statements are", shows: "Your real card fee rate, and dollars a month you could cut",
    steps: ["Each quarter {name} divides your card fees by your card sales.", "{name} lists every repeating charge and when it was last used.", "You get what to ask each provider. Nothing is cancelled for you."],
    due: { every: "quarter" },
    instructions: "Each quarter divide total card fees by card sales for the real rate. List each repeating charge with its last use, if known. Suggest what to ask the provider. Never cancel or change a plan." },
  { id: "AICAFE:delivery-refunds", employee: "finance", group: "Delivery apps", outcome: "money", start: "sign-in", needs: "Sign in to each delivery app once on the café computer",
    title: "Delivery app refunds", line: "Finds charges for wrong or missing delivery orders and gets disputes ready in time.",
    gives: "A sign-in to each delivery app once, and a yes on each dispute", shows: "Dollars charged, disputed and won back",
    steps: ["Twice a week {name} checks each delivery app for new error charges.", "{name} compares each with the order in Toast.", "{name} prepares a dispute where the order looks right and sends it after your yes."],
    due: { every: "week", on: [1, 4] },
    instructions: "Twice a week list new error charges and compare each with the Toast order. Prepare a dispute only where the order looks right, with the reason. Submit after a yes, before the app's deadline. Tell the colleague who runs supplies about an item reported missing three times in a month." },
  { id: "AICAFE:accountant-pack", employee: "finance", group: "For your accountant", outcome: "time", start: "needs", needs: "Your accountant's email",
    title: "Month-end pack for your accountant", line: "Puts last month on one page for your accountant.",
    gives: "Your accountant's email, and a yes to send", shows: "Pack ready or sent, and open questions",
    steps: ["On the 3rd of each month {name} gathers last month's totals from Toast.", "{name} adds the bills found in your email and a short list of questions.", "It goes to your accountant only after your yes."],
    due: { every: "month", on: [3] },
    instructions: "On the 3rd, put last month's net sales, tax, tips, discounts, refunds, card and cash totals and labor on one page, with bills found by email and a short list of open questions. Send it only after a yes." },
  // Maya
  { id: "AICAFE:pastry-order", employee: "operations", group: "Pastries and ordering", outcome: "money", start: "ready",
    title: "Tomorrow's pastry order", line: "Tells you how many of each pastry to order, so you sell out late, not early.",
    gives: "When you place the order", shows: "Suggested against sold, and days that sold out early",
    steps: ["{name} looks at the same weekday over the last 4 weeks.", "A day that sold out early counts as demand, not a slow day.", "{name} suggests tomorrow's number for each pastry."],
    due: { every: "day" },
    instructions: "For each pastry use the last 4 weeks of the same weekday. If the last sale came more than 4 hours before close and the item normally sells later, count that day as sold out early, not as low demand, and leave it out of the average. Suggest the average of the other days plus 10%, at least one extra. Ask staff once whether an item ran out or was pulled." },
  { id: "AICAFE:supplies-order", employee: "operations", group: "Pastries and ordering", outcome: "time", start: "needs", needs: "A 5-minute count each week",
    title: "Weekly supplies order", line: "Prepares the milk, beans and cups order from what you sold.",
    gives: "A 5-minute count each week, and a yes on the order", shows: "The order, its cost, and anything you ran out of",
    steps: ["Before order day {name} estimates next week's use from sales.", "{name} takes off what's on the shelf from your count.", "{name} shows the order and places it only after your yes."],
    due: { when: "an order day is coming up" },
    instructions: "Before order day, estimate next week's use from the last 4 weeks of sales, take off what's on hand and round to full packs that will be used before they expire. Show the order and its cost, and place it only after a yes." },
  { id: "AICAFE:leftovers-count", employee: "operations", group: "Pastries and ordering", outcome: "money", start: "needs", needs: "One reply from the closer each night",
    title: "Leftovers at close", line: "Asks the closer what's left and puts a price on it.",
    gives: "One staff reply at close", shows: "Dollars left over, by item",
    steps: ["At closing {name} asks the person on shift one question.", "How many of each pastry and sandwich are left?", "{name} prices it and uses it in the next pastry order."],
    due: { every: "day" },
    instructions: "At closing ask the person on shift one question: how many of each pastry and sandwich are left. Price them, keep one entry a day and use it in the next pastry order. Don't ask twice in one night." },
  { id: "AICAFE:supplier-bill-check", employee: "operations", group: "Suppliers", outcome: "money", start: "sign-in", needs: "Where your supplier bills arrive, and a sign-in once on the café computer",
    title: "Supplier bill check", line: "Reads every supplier bill for price rises, wrong totals and short deliveries.",
    gives: "Where bills arrive, and a sign-in once", shows: "Dollars of price rises and mistakes caught",
    steps: ["Each week {name} collects new supplier bills.", "{name} checks each price against the last one, the math, and what arrived.", "{name} drafts a note to the supplier for you to send."],
    due: { every: "week" },
    instructions: "Each week collect new supplier bills. Check each line's price against the last one for the same item and pack, the math, and what staff say arrived. Flag a rise of 3% or more, or any rise on a top-10 item, with its cost a month. Draft the message to the supplier; the owner sends it." },
  { id: "AICAFE:better-supplier-prices", employee: "operations", group: "Suppliers", outcome: "money", start: "needs", needs: "Your current prices, and any supplier sign-ins",
    title: "Better supplier prices", line: "Compares the prices of your top items across suppliers.",
    gives: "Current prices and any supplier sign-ins", shows: "Savings a month if you switched",
    steps: ["Twice a year {name} picks the 10 items you spend most on.", "{name} compares three suppliers for the same quality and pack.", "You see the real savings. No account is opened for you."],
    due: { dates: ["01-01", "07-01"] },
    instructions: "Twice a year compare the 10 items the café spends most on across three suppliers, for the same quality, pack size, delivery fee and minimum order. Show real savings a month. Never open an account or agree to terms." },
  { id: "AICAFE:items-to-drop", employee: "operations", group: "Menu", outcome: "money", start: "ready",
    title: "Items to drop", line: "Shows what barely sells and what dropping it would free up.",
    gives: "The final say", shows: "Slowest items, with sales a month",
    steps: ["Each quarter {name} lists your slowest items.", "{name} notes whether regulars order them or they use a special ingredient.", "{name} suggests at most three to drop."],
    due: { every: "quarter" },
    instructions: "Each quarter list the slowest 10% of items by units, leaving out anything new in the last 6 weeks. For each give sales a month, whether it uses an ingredient nothing else does, and whether regulars order it. Suggest at most three to drop." },
  { id: "AICAFE:cost-per-drink", employee: "operations", group: "Menu", outcome: "money", start: "needs", needs: "Your recipes once, about 30 minutes",
    title: "Cost per drink", line: "Works out what each drink costs and which ones earn too little.",
    gives: "Your recipes once, about 30 minutes, and supplier bills", shows: "Cost and margin per drink",
    steps: ["You and {name} fill in your recipes once, by size and milk.", "{name} costs each drink from your latest bills.", "{name} lists drinks whose ingredients cost more than a third of the price."],
    due: { when: "a recipe is new or a bill changes a price" },
    instructions: "Fill in recipes with the owner once, by size and milk. Cost each drink from the latest bills. List drinks whose ingredients cost more than a third of the price, and update when a bill changes one by 5 cents or more." },
  { id: "AICAFE:equipment-care", employee: "operations", group: "Equipment and health inspection", outcome: "time", start: "needs", needs: "Your machines and their last service dates",
    title: "Equipment care", line: "Reminds staff about cleaning, filters, burrs and service visits.",
    gives: "Your machines and their last service dates", shows: "Next service, and anything overdue",
    steps: ["{name} keeps each machine's care dates from its maker's guide.", "{name} reminds the person on shift on the day.", "{name} tells you two weeks before a paid service is due."],
    due: { when: "a machine's care is due or staff report a fault" },
    instructions: "Keep each machine's service dates from its maker's guide. Remind the person on shift on the day and record who did it. Tell the owner two weeks before a paid service is due, and at once if staff report a fault." },
  { id: "AICAFE:inspection-ready", employee: "operations", group: "Equipment and health inspection", outcome: "rules", start: "needs", needs: "Ten minutes a month from staff",
    title: "Ready for the health inspector", line: "A monthly walk-round based on your last health inspection.",
    gives: "Ten minutes a month from staff", shows: "Items fixed, and items still open",
    steps: ["{name} reads your last public inspection report.", "Once a month {name} sends staff the ten checks that matter most.", "{name} tracks fixes and tells you about any food safety risk the same day."],
    due: { every: "month" },
    instructions: "Find the café's last public inspection report and the county's checklist. Once a month send staff the ten most relevant checks and track fixes. Send any food safety risk to the owner the same day. Never say the café will pass." },
  // Olivia
  { id: "AICAFE:time-card-check", employee: "staffing", group: "Time cards and pay", outcome: "money", start: "ready",
    title: "Time card check before payroll", line: "Finds missed clock-outs and open hours when nobody was clocked in.",
    gives: "Your payroll day", shows: "Time cards to fix before payroll",
    steps: ["Two days before payroll {name} reads every time card.", "{name} finds missed clock-outs, overlaps and very long shifts.", "You get one question about each. Time cards are never edited for you."],
    due: { when: "payroll is two days away" },
    instructions: "Two days before payroll read every time entry in the pay period. List missed clock-outs, overlaps, shifts over 12 hours, and any open hour with sales but nobody clocked in. Give each as a date, a time and one question. Never edit a time card or guess why." },
  { id: "AICAFE:breaks-overtime", employee: "staffing", group: "Time cards and pay", outcome: "rules", start: "ready",
    title: "Breaks and overtime check", line: "Spots missed breaks and long shifts under your state's rules.",
    gives: "Nothing, if your café's address is saved", shows: "Shifts to look at, and pay at risk",
    steps: ["{name} looks up your state's break and overtime rules on its own site.", "Each week {name} lists shifts that look short of a break or too long.", "{name} shows the extra pay that may be owed. You or payroll decide."],
    due: { every: "week" },
    instructions: "Look up the state's break and overtime rules on its own site and keep the link. Each week list shifts that look short of a break or over the daily or weekly limit, with the extra pay that may be owed. Say \"looks like\", since a break may not have been clocked. The owner or payroll decides." },
  { id: "AICAFE:minimum-wage", employee: "staffing", group: "Time cards and pay", outcome: "rules", start: "ready",
    title: "New minimum wage and posters", line: "Warns you before pay rules change.",
    gives: "Nothing, if your café's address is saved", shows: "Who is below the new rate, and by when",
    steps: ["Every November and June {name} checks state and city wage rates.", "{name} tells you, privately, who is below a new rate and from when.", "{name} lists posters to replace, with the official download page."],
    due: { dates: ["06-01", "11-01"] },
    instructions: "Check the state and city wage rates every November and June. Name anyone whose Toast wage is below the new rate and the date it starts, for the owner only. List posters that need replacing, with the official download page. Never change pay." },
  { id: "AICAFE:tip-split", employee: "staffing", group: "Time cards and pay", outcome: "rules", start: "needs", needs: "Your tip rules",
    title: "Tip split check", line: "Compares tips paid with your own tip rules.",
    gives: "Your tip rules", shows: "Tips an hour by shift, and anything that breaks your rules",
    steps: ["Each pay period {name} works out each person's tips under your rules.", "{name} compares that with what was paid.", "You see anything that doesn't match. No money is moved."],
    due: { when: "a pay period ends" },
    instructions: "Each pay period work out what each person should get under the café's written tip rules and compare it with what was paid. Flag any manager or supervisor in the pool. Show it to the owner only and never move money." },
  { id: "AICAFE:call-out-cover", employee: "staffing", group: "Schedule", outcome: "time", start: "needs", needs: "Your staff added to the app, and who can do what",
    title: "Cover when someone calls out", line: "When someone can't come in, finds who can and drafts the ask.",
    gives: "Staff added to the app, and who can do what", shows: "Shifts covered",
    steps: ["When someone calls out, {name} lists who is off and trained for it.", "{name} drafts one message to the best two, sent after your yes.", "{name} tells you as soon as someone accepts."],
    due: { when: "someone calls out" },
    instructions: "When a call-out comes in, list who is off, trained for the job and won't go into overtime. Draft one message to the best two and send it after a yes. Tell the owner as soon as someone accepts. Keep the reason for the absence private." },
  { id: "AICAFE:schedule-draft", employee: "staffing", group: "Schedule", outcome: "time", start: "needs", needs: "Everyone's availability and roles",
    title: "Next week's schedule draft", line: "Matches people to your busy hours.",
    gives: "Availability and roles, and a yes", shows: "Planned hours and cost against expected sales",
    steps: ["{name} expects next week's busy hours from the last 6 weeks.", "{name} fills the busiest hours first and respects everyone's availability.", "It stays a draft until you publish it."],
    due: { every: "week" },
    instructions: "Expect next week's sales by hour from the last 6 weeks and known events. Fill the busiest hours first, respect availability and rest rules, and show hours and cost against sales. It stays a draft until the owner publishes it." },
  { id: "AICAFE:new-hire-plan", employee: "staffing", group: "Hiring and training", outcome: "time", start: "needs", needs: "Your recipes and house rules once",
    title: "A new hire's first two weeks", line: "A day-by-day plan for a new hire, with drink cards.",
    gives: "Recipes and house rules once", shows: "Steps done, and what needs a second look",
    steps: ["{name} gives each new hire one short goal a shift for two weeks.", "Safety and the till first, then core drinks, then a rush with help.", "{name} asks the trainer one question after each shift."],
    due: { when: "someone new starts" },
    instructions: "Give each new hire one short goal a shift for two weeks: safety and till first, then core drinks, then a rush with help. Ask the person training them one yes or no question after each shift. Tell the owner what needs repeating." },
  { id: "AICAFE:hiring-help", employee: "staffing", group: "Hiring and training", outcome: "time", start: "sign-in", needs: "Pay, hours and must-haves, and a job site sign-in",
    title: "Hiring help", line: "Writes the job post, sorts replies and offers interview times.",
    gives: "Pay, hours and must-haves, and a job site sign-in", shows: "Applicants, and interviews booked",
    steps: ["{name} drafts a job post with pay, hours and must-haves.", "{name} sorts replies only by those must-haves and availability.", "You see every applicant and choose who to meet."],
    due: { when: "you want to hire" },
    instructions: "Draft a post with pay, hours and must-haves, and post it only after the owner's yes. Sort replies only by those must-haves and availability, and never by age, name, photo or anything personal. Show every applicant. The owner picks and rejects." },
  // Luna
  { id: "AICAFE:weekly-scorecard", employee: "general_manager", group: "Weekly check-in", outcome: "time", start: "needs", needs: "Three targets, once",
    title: "Weekly scorecard", line: "Five numbers and the one thing to fix next week.",
    gives: "Three targets, once", shows: "This week against your targets",
    steps: ["Every Monday {name} puts five numbers on one card.", "Sales, checks, average ticket, labor and refunds, against your targets.", "{name} ends with the one thing most worth fixing."],
    due: { every: "week" },
    instructions: "Each Monday show net sales, checks, average ticket, labor share and refunds against the owner's targets and the last 4 weeks. Use totals colleagues already saved and don't ask them to count again. End with the one thing most worth fixing." },
  { id: "AICAFE:responsibility-check-up", employee: "general_manager", group: "Weekly check-in", outcome: "time", start: "ready",
    title: "Which responsibilities are paying off", line: "Shows which responsibilities earned their place and which to switch off.",
    gives: "A yes to each change", shows: "The result of each one, and what to switch off or on",
    steps: ["Each month {name} lists every responsibility that's on, with its result.", "{name} suggests switching off any with no result in 6 weeks.", "{name} suggests at most one new one to try. Nothing changes without your yes."],
    due: { every: "month" },
    instructions: "Each month list every active responsibility with its result in dollars, hours or guests. Suggest switching off any with no result in 6 weeks, and at most one new one to try. Change nothing without a yes." },
  { id: "AICAFE:hours-worth-it", employee: "general_manager", group: "Opening hours", outcome: "money", start: "ready",
    title: "Are your hours worth it?", line: "Checks whether your first and last open hours pay for themselves.",
    gives: "The final say on hours", shows: "Sales against wages for each early and late hour",
    steps: ["Each quarter {name} compares sales in your first and last hours with the wages paid.", "{name} looks at 8 weeks, day by day.", "{name} suggests one change at most, and checks a month later."],
    due: { every: "quarter" },
    instructions: "Each quarter compare net sales in the first and last open hours with the wages paid in them, over 8 weeks and by weekday. Say what's left after wages and a rough cost of goods, marked as an estimate. Suggest one change at most, and check nearby hours a month later in case sales only moved." },
  { id: "AICAFE:holidays-events", employee: "general_manager", group: "Opening hours", outcome: "time", start: "ready",
    title: "Holidays and local events ahead", line: "Tells the team what's coming in the next 4 weeks and what to prepare.",
    gives: "Nothing", shows: "What's coming, and who is preparing what",
    steps: ["Every Monday {name} lists holidays, school breaks and nearby events.", "{name} adds what happened to sales last time, if Toast has it.", "{name} tells each colleague only what they need to prepare."],
    due: { every: "week" },
    instructions: "Each Monday list holidays, school breaks, street closures and events near the café in the next 4 weeks, from official pages. Give what happened to sales last time if Toast has it. Tell each colleague only what they need to prepare." },
  { id: "AICAFE:day-off", employee: "general_manager", group: "While you're away", outcome: "time", start: "ready",
    title: "Your day off", line: "Watches the café while you're away and only contacts you if it's urgent.",
    gives: "The dates, and what counts as urgent", shows: "What was handled and what waited",
    steps: ["You tell {name} your days off and what counts as urgent.", "{name} gathers everything into one summary for your return.", "{name} contacts you only for what you said is urgent, or for safety."],
    due: { when: "you say you're away" },
    instructions: "When the owner says they're away, with the dates, gather everything into one summary for their return. Contact them only for what they said is urgent, or for safety, a closed café or money at risk today. Anything that needs a yes waits." },
  { id: "AICAFE:paperwork-dates", employee: "general_manager", group: "Permits and paperwork", outcome: "rules", start: "needs", needs: "A photo of each document, once",
    title: "Permits, insurance and lease dates", line: "One list of everything that expires, with reminders.",
    gives: "A photo of each document, once", shows: "Next to expire, and what renewal needs",
    steps: ["You send {name} a photo of each permit, policy and lease once.", "{name} keeps each expiry date and how to renew.", "You get reminders 60, 30 and 7 days ahead. Renewing and paying stay with you."],
    due: { when: "a document expires in 60, 30 or 7 days" },
    instructions: "Keep each document's expiry date and renewal steps, taken from the document or the issuing office's site. Remind the owner 60, 30 and 7 days ahead with the form ready to look at. Never renew, sign or pay." },
];

/** The cards that belong to one starter employee, in the order the owner reads them. */
/**
 * Jobs AI Cafe already has an employee do that the Responsibilities page leaves out, with why. Display only: the employee's
 * instructions and programs stay exactly as they are. Loyalty was dropped by the owner; review replies need a reviews
 * connection, and the library's "Reply to Google reviews" does the same job on the café computer, so the owner sees it once.
 */
export const hiddenPrograms: Readonly<Record<string, string>> = {
  "AICAFE:loyalty": "dropped by the owner",
  "AICAFE:reviews": "AICAFE:google-review-replies",
};

export const cardsFor = (employee: EmployeeKey) => libraryCards.filter(card => card.employee === employee);
