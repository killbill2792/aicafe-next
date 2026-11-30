// Deterministic agent behaviour for the disposable owner-app fixture only.
// These scripted turns stand in for model output so journeys can be verified
// without paid calls. They are test data, not product behaviour.

const week = { categories: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], current: [1342, 1046, 1138, 1395, 1611, 2204], previous: [1298, 1311, 1352, 1360, 1548, 2087] };

const proactive = {
  Leo: ({ text, present }) => [
    text("assistant", "Compared daily sales with the previous six weeks", "commentary"),
    text("assistant", "Broke Tuesday and Wednesday down by hour and item", "commentary"),
    text("assistant", "Tuesday and Wednesday came in at **$2,184**, which is **18% below** the same days last week. Most of the gap was between 7 and 9 AM. The rest of the week was slightly ahead."),
    present("chart", { title: "Daily sales", subtitle: "This week vs last week", kind: "bar", unit: "$", categories: week.categories, series: [{ name: "Last week", values: week.previous }, { name: "This week", values: week.current }] }, "Daily sales this week vs last week: Tue $1,046 vs $1,311, Wed $1,138 vs $1,352."),
    text("assistant", "### What I found\n- **Cold brew sold out by 8:10 AM** on both days. Prior weeks suggest about **$310** in missed orders.\n- **Only one person opened on Tuesday.** Card orders waited 5.4 minutes on average, up from 3.1.\n- **Rain on both mornings.** That usually costs about 6% on a weekday morning, so it explains only a small part."),
    present("document", { title: "Weekday morning review", byline: "Week of 23 November · Figures from Square", markdown: "## Summary\nTuesday and Wednesday were 18% below last week, almost entirely between 7 and 9 AM.\n\n## Drivers\n| Driver | Evidence | Impact |\n| :-- | :-- | --: |\n| Cold brew sold out | Out at 8:10 AM Tue and Wed | $310 |\n| Single opener Tue | Avg wait 5.4 min | $270 |\n| Rain | Weekday mornings −6% historically | $80 |\n\n## Recommendations\n- Second opener Tue and Wed, 6:30–9:30 AM, for four weeks.\n- Raise the weekday cold brew par from 18 L to 26 L." }, "Weekday morning review: Tue–Wed 18% below last week; cold brew stock and opening cover are fixable."),
    present("choice", { question: "Add a second opener on Tuesday and Wednesday, 6:30–9:30 AM?", detail: "+$148 a week · about $420–560 a week back · starts Tue 1 Dec", options: [{ label: "Approve it for four weeks" }, { label: "Ask Olivia for options first" }, { label: "Not now" }] }, "Decision needed: add a second opener on Tuesday and Wednesday? Options: approve for four weeks, ask Olivia for options, or not now."),
  ],
  Maya: ({ text, present }) => [
    text("assistant", "Coastline Dairy's delivery was **short by 12 cartons of oat milk**. Sara counted the walk-in and Coastline topped it up at 9:31 AM. They've promised a **$46.80 credit** on the next invoice."),
    text("assistant", "I'd like the credit in writing before Thursday. Here's what I'll send:"),
    present("draft", { channel: "Email", to: "Coastline Dairy · accounts", subject: "Credit for the short oat milk delivery on 28 November", body: "Hi Jess,\n\nThanks for the quick top-up this morning. Could you confirm in writing that the $46.80 credit for the 12 cartons will appear on Thursday's invoice?\n\nThanks,\nMaya\nSeiyun Cafe" }, "Draft email to Coastline Dairy asking them to confirm the $46.80 credit in writing."),
  ],
  Olivia: ({ text, present }) => [
    text("assistant", "Daniel can't make today's 11 AM–5 PM shift. Today usually runs **$1,900–2,100** with a lunch peak at 12:30, so we need a second person on bar. **Priya** is available and under her weekly hours."),
    present("choice", { question: "Bring Priya in for 11 AM–5 PM today?", detail: "$138 for 6 hours · Priya stays under her weekly hours", options: [{ label: "Yes, bring Priya in" }, { label: "Ask Tom instead" }, { label: "Run with one on bar" }] }, "Decision needed: bring Priya in for 11 AM–5 PM today?"),
  ],
  Luna: ({ text, present }) => [
    text("assistant", "Good morning. Last week took **$9,846**, up 3% on the week before. Margin held at **64%** after the milk price increase."),
    present("table", { title: "This week's priorities", columns: ["Owner", "Item", "Due"], rows: [["Alex", "Winter latte price proposal", "Wed"], ["Olivia", "December rota for approval", "Thu"], ["Maya", "Confirm Coastline credit", "Thu"]] }, "Priorities: winter latte price (Alex, Wed), December rota (Olivia, Thu), Coastline credit (Maya, Thu)."),
  ],
  Alex: ({ text }) => [
    text("assistant", "Hannah, a regular for two years, came in for the first time in five weeks. Priya welcomed her back by name. I'm now watching for regulars who are more than three weeks overdue."),
  ],
};

const schedules = {
  Leo: [{ type: "periodic", name: "Morning trading check", expression: "40 6 * * *", timezone: "America/Los_Angeles", instructions: "Compare yesterday with recent weeks and flag material changes." }],
  Maya: [{ type: "periodic", name: "Stock count review", expression: "0 15 * * 1,4", timezone: "America/Los_Angeles", instructions: "Review counts against par levels and open orders." }],
  Luna: [{ type: "periodic", name: "Weekly owner briefing", expression: "0 8 * * 1", timezone: "America/Los_Angeles", instructions: "Brief the owner on last week and decisions ahead." }],
  Olivia: [{ type: "periodic", name: "Rota against forecast", expression: "0 10 * * 5", timezone: "America/Los_Angeles", instructions: "Check next week's rota against expected demand." }],
  Alex: [{ type: "periodic", name: "Watch for overdue regulars", expression: "0 9 * * *", timezone: "America/Los_Angeles", instructions: "Find regulars who are overdue and suggest a welcome." }],
};

const ownerConversations = [
  { employee: "Luna", title: "Ready for Saturday's rush?", input: "Luna, are we ready for Saturday's morning rush?" },
];

function respond({ agent, session, input, text, present, referenceOf }) {
  const name = agent?.name;
  if (session.metadata.kind === "work" && input.startsWith("Start your standing work")) return (proactive[name] ?? (() => [text("assistant", "I've started on my standing work and will share findings here.")]))({ text, present });
  if (input.startsWith("Owner interaction: ")) {
    let label = "that";
    try { label = JSON.parse(input.slice(19)).label ?? label; } catch { /* keep default */ }
    return [text("assistant", `Thanks. I'll go ahead with **${label}** and update you here once it's done.`)];
  }
  // Olivia reads chat replies to her open shift decision herself: a question leaves it open, a clear yes settles it.
  if (name === "Olivia" && session.metadata.kind === "work") {
    if (/\?\s*$/.test(input)) return [text("assistant", "Priya's rate is **$23 an hour**, so six hours is **$138**. The shift decision is still yours whenever you're ready.")];
    if (/\b(yes|go ahead|bring her)\b/i.test(input)) {
      return [
        text("assistant", "Done. I've messaged Priya and added her to today's rota, 11 AM–5 PM."),
        present("resolved", { reference: referenceOf("choice"), outcome: "Priya is in for 11 AM–5 PM" }, "The shift decision is settled: Priya is in for 11 AM–5 PM."),
      ];
    }
  }
  if (/saturday/i.test(input)) {
    return [
      text("assistant", "Checked Saturday's rota against the last four Saturdays", "commentary"),
      text("assistant", "Mostly. The **9–11 AM rush is covered** with two on bar and a floater. We sold out of cold brew at 10:40 last Saturday, so Maya is starting an extra batch tonight."),
      present("table", { columns: ["Station", "Cover", "Change"], rows: [["Espresso bar", "Priya, Tom", "Keep both until 11 AM"], ["Counter", "Sara + floater", "Floater moves up at 9 AM"], ["Kitchen", "Ana", "Pastries in 30 min earlier"]] }, "Espresso bar: Priya and Tom. Counter: Sara and a floater. Kitchen: Ana."),
    ];
  }
  return [
    text("assistant", "Checking the business records", "commentary"),
    text("assistant", `I've started on this. I'll look at the records first and pull in the right colleague if it touches stock, staff or spending.\n\nI'll post what I find here, even if you close the app.`),
  ];
}

function routines({ agent, session }) {
  return session.metadata.kind === "work" ? schedules[agent?.name] : undefined;
}

module.exports = { respond, routines, ownerConversations };
