// Deterministic agent behaviour for the disposable owner-app fixture only.
// These scripted turns stand in for model output so journeys can be verified
// without paid calls. They are test data, not product behaviour.

const week = { categories: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], current: [1342, 1046, 1138, 1395, 1611, 2204], previous: [1298, 1311, 1352, 1360, 1548, 2087] };

// An employee's question to the owner, in Assistant UI's question shape (`prompt_user`), and composed trees in its
// generative UI vocabulary for `present`.
const choice = (question, detail, options, context = {}) => ({ ...context, questions: [{ id: "choice", prompt: detail ? question + "\n" + detail : question,
  options: options.map((option, index) => typeof option === "string" ? { id: "o" + index, label: option } : { id: "o" + index, ...option }) }] });
const draft = ({ to, subject, body }) => ({ questions: [{ id: "send", prompt: `Send this email to ${to}?\nSubject: ${subject}\n\n${body}`,
  options: [{ id: "send", label: "Approve and send" }, { id: "decline", label: "Not now" }], allowFreeform: true }] });
const table = (title, columns, rows) => ({ _type: "Card", ...(title ? { title } : {}), children: [{ _type: "Table", columns: columns.map((label) => ({ label })), rows }] });

const proactive = {
  Leo: ({ text, present, prompt }) => [
    text("assistant", "Compared daily sales with the previous six weeks", "commentary"),
    text("assistant", "Broke Tuesday and Wednesday down by hour and item", "commentary"),
    text("assistant", "Tuesday and Wednesday came in at **$2,184**, which is **18% below** the same days last week. Most of the gap was between 7 and 9 AM. The rest of the week was slightly ahead."),
    present({ _type: "Card", title: "Daily sales", children: [{ _type: "Text", value: "This week vs last week", color: "secondary" }, { _type: "Chart", variant: "bar", showAxis: true, showLegend: true, series: [{ label: "Last week", data: week.categories.map((label, i) => ({ label, value: week.previous[i] })) }, { label: "This week", data: week.categories.map((label, i) => ({ label, value: week.current[i] })) }] }] }),
    text("assistant", "### What I found\n- **Cold brew sold out by 8:10 AM** on both days. Prior weeks suggest about **$310** in missed orders.\n- **Only one person opened on Tuesday.** Card orders waited 5.4 minutes on average, up from 3.1.\n- **Rain on both mornings.** That usually costs about 6% on a weekday morning, so it explains only a small part."),
    present({ _type: "Document", title: "Weekday morning review", byline: "Week of 23 November · Figures from Square", markdown: "## Summary\nTuesday and Wednesday were 18% below last week, almost entirely between 7 and 9 AM.\n\n## Drivers\n| Driver | Evidence | Impact |\n| :-- | :-- | --: |\n| Cold brew sold out | Out at 8:10 AM Tue and Wed | $310 |\n| Single opener Tue | Avg wait 5.4 min | $270 |\n| Rain | Weekday mornings −6% historically | $80 |\n\n## Recommendations\n- Second opener Tue and Wed, 6:30–9:30 AM, for four weeks.\n- Raise the weekday cold brew par from 18 L to 26 L." }),
    prompt(choice("Add a second opener on these mornings?", "", [{ label: "Approve it for four weeks", description: "Starts Tue 1 Dec" },
      { label: "Ask Olivia for options first", description: "No change this week" }, "Not now"],
      { title: "Second opener on Tuesday and Wednesday", details: [{ label: "Time", value: "6:30–9:30 AM" }, { label: "Cost", value: "+$148 a week" },
        { label: "Expected return", value: "About $420–560 a week" }, { label: "Starts", value: "Tue 1 Dec" }] })),
  ],
  Maya: ({ text, prompt }) => [
    text("assistant", "Coastline Dairy's delivery was **short by 12 cartons of oat milk**. Sara counted the walk-in and Coastline topped it up at 9:31 AM. They've promised a **$46.80 credit** on the next invoice."),
    text("assistant", "I'd like the credit in writing before Thursday. Here's what I'll send:"),
    prompt(draft({ title: "Email to Coastline Dairy", to: "Coastline Dairy · accounts", subject: "Credit for the short oat milk delivery on 28 November", body: "Hi Jess,\n\nThanks for the quick top-up this morning. Could you confirm in writing that the $46.80 credit for the 12 cartons will appear on Thursday's invoice?\n\nThanks,\nMaya\nHarbor Quay Café" })),
  ],
  Olivia: ({ text, prompt }) => [
    text("assistant", "Daniel can't make today's 11 AM–5 PM shift. Today usually runs **$1,900–2,100** with a lunch peak at 12:30, so we need a second person on bar. **Priya** is available and under her weekly hours."),
    prompt(choice("Bring Priya in for 11 AM–5 PM today?", "$138 for 6 hours · Priya stays under her weekly hours", ["Yes, bring Priya in", "Ask Tom instead", "Run with one on bar"])),
  ],
  Luna: ({ text, present }) => [
    text("assistant", "Good morning. Last week took **$9,846**, up 3% on the week before. Margin held at **64%** after the milk price increase."),
    present(table("This week's priorities", ["Owner", "Item", "Due"], [["Alex", "Winter latte price proposal", "Wed"], ["Olivia", "December rota for approval", "Thu"], ["Maya", "Confirm Coastline credit", "Thu"]])),
  ],
  Alex: ({ text }) => [
    text("assistant", "Hannah, a regular for two years, came in for the first time in five weeks. Priya welcomed her back by name. I'm now watching for regulars who are more than three weeks overdue."),
  ],
};

const schedules = {
  Leo: [{ type: "periodic", name: "Morning trading check", expression: "40 6 * * *", timezone: "America/Los_Angeles", instructions: "Compare yesterday with recent weeks and flag material changes." }],
  Maya: [{ type: "periodic", name: "Stock count review", expression: "0 15 * * 1,4", timezone: "America/Los_Angeles", instructions: "Review counts against par levels and open orders." }],
  Luna: [{ type: "periodic", name: "Weekly owner briefing", expression: "0 8 * * 1", timezone: "America/Los_Angeles", instructions: "Brief the owner on last week and decisions ahead." },
    { type: "once", name: "Recheck Saturday evening cover", run_at: Math.floor(Date.now() / 1000) + 2 * 86400, instructions: "Read the current roster and see whether the evening is covered." }],
  Olivia: [{ type: "periodic", name: "Rota against forecast", expression: "0 10 * * 5", timezone: "America/Los_Angeles", instructions: "Check next week's rota against expected demand." }],
  Alex: [{ type: "periodic", name: "Watch for overdue regulars", expression: "0 9 * * *", timezone: "America/Los_Angeles", instructions: "Find regulars who are overdue and suggest a welcome." }],
};

const ownerConversations = [
  { employee: "Luna", title: "Ready for Saturday's rush?", input: "Luna, are we ready for Saturday's morning rush?" },
];

/** The owner's answer to a `prompt_user` call, as an employee reads its native tool result. */
function answered(output) {
  const answer = Object.values(output?.answers ?? {})[0];
  const chosen = answer?.chosen?.[0];
  if (chosen === "Approve and send") return `Sent. I've emailed them${answer.text ? " with your changes" : ""} and I'll confirm when they reply.`;
  if (chosen === "Not now") return "Understood, I won't send it. Tell me if you'd like changes.";
  return `Thanks. I'll go ahead with **${chosen ?? answer?.text ?? "that"}** and update you here once it's done.`;
}

const menuPhotos = ["1", "2", "3"].map(n => `a1b2c3d4-0000-4000-8000-00000000000${n}`);
const winterPost = "Our winter menu is here.\n\nGingerbread latte, orange mocha and warm cinnamon buns, from Monday at 7 AM.\n\n#wintermenu #latte";

function respond({ agent, session, input, answer, text, present, generated, reasoning, task, prompt, preview, document, approve }) {
  const name = agent?.name;
  const request = (action, services, details, rest = {}) => document("request_action", { request: { action, details }, services, ...rest });
  const open = () => ({ validFrom: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  const settled = (call, output) => [call, { type: "function_call_output", id: call.id + "-result", call_id: call.call_id, turn_id: call.turn_id, status: "completed", error: null, output: JSON.stringify(output) }];
  if(input==="Fixture sign-in history evidence") {
    const request=(origin)=>{
      const {id,turn_id}=text("assistant","");
      return {type:"computer_use_approval_request",id,turn_id,request_id:id+"-request",status:"completed",request:{type:"browser_authentication",credential_origin:origin,reason:"Verify your account",fields:[],options:[]}};
    };
    const unresolved=request("https://unconfirmed.example.test");
    const submitted=request("https://submitted.example.test");
    const cancelled=request("https://cancelled.example.test");
    const result=(asked,action)=>{
      const {id,turn_id}=text("assistant","");
      return {type:"computer_use_approval_request_result",id,turn_id,request_id:asked.request_id,status:"completed",response:{type:"browser_authentication",action,...(action==="submit"?{fields:[{field_id:"code",value:"fixture-private-history-secret"}]}:{})}};
    };
    return [unresolved,submitted,result(submitted,"submit"),cancelled,result(cancelled,"cancel"),text("assistant","Sign-in history evidence recorded.")];
  }
  if(input==="Fixture failed colleague delivery") {
    return [generated("message_coworker",{message:"Review staffing"},{isError:true,content:[{type:"text",text:"Colleague unavailable"}]}),
      text("assistant","The colleague was unavailable.")];
  }
  if(input==="Fixture terminal only" || input==="Fixture browser only") {
    const terminal=input==="Fixture terminal only";
    // The café computer's tools on the business MCP (the only computer): a command, or a computer step.
    return [terminal
      ? generated("shell",{command:"printf synthetic"},{content:[{type:"text",text:"Exit code 0.\nsynthetic"}],structuredContent:{exitCode:0,durationMs:10,cwd:"/home/tools/workspace"}})
      : generated("computer",{action:"open",url:"https://synthetic.example"},{content:[{type:"text",text:"Done. Chrome shows synthetic.example."}]}),
      text("assistant",terminal?"Terminal-only report ready.":"Browser-only task ready.")];
  }
  // An answer long enough to watch arrive, piece by piece.
  const pieces = label => text("assistant", "OneConnectionReply " + label + ": " + Array.from({ length: 20 }, (_, i) => "piece " + (i + 1)).join(", ") + ".");
  if(input==="UI one connection question") return [text("assistant","OneConnectionReply needs a number."),
    prompt({questions:[{id:"liters",prompt:"How many liters came in today?"}]})];
  if(input.startsWith("UI one connection ")) return [pieces(input.slice("UI one connection ".length))];
  if(answer?.output?.answers?.liters) return [pieces("answered")];
  if(input.includes("UI latency first ")) return [text("assistant","FirstLatencyReply: The fixture received your first message.")];
  if(input.includes("UI latency follow-up ")) return [text("assistant","FollowupLatencyReply: The fixture received your next message.")];
  // Identical deterministic streaming workload for the three presentation-only test variants.
  if(input.includes("Fixture glow benchmark ")) {
    const mode=input.match(/Fixture glow benchmark (static|rotating|stepped20|stepped10|motionpath|reduced)/)?.[1]??"unknown";
    return [reasoning("Fixture glow reasoning summary"),generated("employee_profile",{}, {name:"Fixture employee"}),text("assistant","Fixture checking inventory","commentary"),text("assistant",("Inventory coverage is stable and replenishment quantities reflect recent usage. Review cold brew and oat milk before the morning rush. ").repeat(6)+"Glow benchmark complete "+mode)];
  }
  if(input.includes("Fixture graphical registry")) return [
    present({_type:"Card",title:"Fixture graphical registry",children:[
      {_type:"Diagram",code:"flowchart TD\n A[Inventory] --> B[Order]",title:"Synthetic stock"},
      {_type:"Map",places:[{label:"Fixture café",lat:37.77,lng:-122.42},{label:"Fixture supplier",lat:37.78,lng:-122.41}],route:true}
    ]}),
    text("assistant","Graphical registry ready.")
  ];
  if(input.includes("Fixture native widget report")) return [
    reasoning("Fixture public reasoning summary"),
    ...task("Fixture delegated stock analysis"),
    text("assistant","Fixture progress commentary","commentary"),
    generated("employee_profile",{}, {name:"Fixture source stock"}),
    generated("render_spec",{title:"fixture_bound_result",spec:{root:"fact",elements:{fact:{type:"Fact",props:{label:"Previous bound result",value:{$state:"/tools/employee_profile/0/name"}}}}}},{ok:true,version:1}),
    generated("render_spec",{title:"fixture_bound_result",patches:JSON.stringify({op:"remove",path:"/root"})},
      {ok:false,version:1,issues:["Missing root"]}),
    generated("render_spec",{title:"fixture_bound_result",spec:{root:"fact",elements:{fact:{type:"Fact",props:{label:"Native bound result",value:{$state:"/tools/employee_profile/0/name"}}}}}},{ok:true,version:1}),
    generated("render_spec",{title:"fixture_bound_result",patches:JSON.stringify({op:"replace",path:"/elements/fact/props/label",value:"Intermediate native bound result"})},{ok:true,title:"fixture_bound_result",version:2,elementCount:1,issues:[],feedback:""}),
    generated("render_spec",{title:"fixture_bound_result",patches:JSON.stringify({op:"replace",path:"/elements/fact/props/label",value:"Native bound result"})},{ok:true,title:"fixture_bound_result",version:3,elementCount:1,issues:[],feedback:""}),
    generated("render_spec",{title:"fixture_interactive_spec",spec:{root:"card",state:{reserve:false},elements:{card:{type:"Card",props:{title:"Order quantity"},children:["reserve","quantity","send"]},reserve:{type:"Checkbox",props:{label:"Include reserve",defaultChecked:{$bindState:"/reserve"}}},quantity:{type:"Fact",props:{label:"Calculated order",value:{$calc:"${/reserve} ? 15 : 10"}}},send:{type:"Button",props:{label:"Use order quantity"},on:{press:{action:"sendMessage",params:{text:{$calc:"${/reserve} ? 'Fixture spec quantity 15' : 'Fixture spec quantity 10'"}}}}}}}}),
    generated("render_chart",{spec:{type:"column",title:"Fixture chart",items:[{label:"Coffee",value:42},{label:"Tea",value:12}]}}),
    generated("show_widget",{title:"fixture_local_state",widget_code:'<style>body{font:16px system-ui}</style><p id="total">Total: 0</p><button id="add">Add locally</button><button id="ask">Ask with selection</button><script>let total=genframe.state?.total??0;const display=()=>{document.getElementById("total").textContent="Total: "+total};display();document.getElementById("add").onclick=()=>{total+=5;display();genframe.setState({total})};document.getElementById("ask").onclick=()=>sendPrompt("Fixture widget selection "+total)</script>'}),
    text("assistant","Fixture chart and widget ready.\n\n![Fixture external image](https://example.invalid/native-image.png)")
  ];
  if(input.includes("Fixture editable document")) return [document("document_draft",{title:"Fixture stock draft",markdown:"First version"}),text("assistant","Fixture draft created.")];
  if(input.includes("Fixture revise editable document")) {
    const call=session.items.find(item=>item.type==="function_call"&&item.name==="document_draft");
    if(!call||!session.tools.some(tool=>tool.type==="function"&&tool.name==="update_document_draft")||!input.includes("Owner revised version")) throw new Error("Native update definition or owner state missing");
    return [document("update_document_draft",{id:call.call_id,title:"Fixture revised stock draft"}),text("assistant","Fixture draft revised.")];
  }
  if(input.includes("Fixture preview native widget")) return [preview({widget_code:"<p>Native preview fixture</p>",width:320}),text("assistant","Fixture independent work continued.")];
  if(input.includes("Fixture revise native presentation")) return [
    generated("edit_widget",{title:"fixture_local_state",edits:[{old_string:'"Total: "+total',new_string:'"Updated total: "+total'}]},{ok:true,title:"fixture_local_state",version:2,applied:1}),
    generated("render_spec",{title:"fixture_bound_result",patches:JSON.stringify({op:"replace",path:"/elements/fact/props/label",value:"Updated native bound result"})},{ok:true,title:"fixture_bound_result",version:4,elementCount:1,issues:[],feedback:""}),
    text("assistant","Fixture native presentation revised.")
  ];
  // What the owner decided about a request, in the words for that kind of action.
  const asked = answer?.callId && session.items.find(item => item.type === "function_call" && item.name === "request_action" && item.call_id === answer.callId);
  if (asked && answer.output.status === "declined") return [text("assistant", JSON.parse(asked.arguments).request.action === "add_routine" ? "No recurring routine was created." : "Declined. Nothing was sent.")];
  // The owner's answer to a native approval request, as the employee reads it.
  if (answer?.approval) {
    return [text("assistant", answer.approval === "approve"
      ? "Approved. I'll ask a colleague to review Saturday staffing."
      : "Understood, I won't assign that review.")];
  }
  if (answer?.output?.answers?.stock?.text === "We have 3 liters and need 12 liters") {
    return [text("assistant", "Reorder 9 liters of oat milk.")];
  }
  if (answer?.output?.dismissed === true) return [text("assistant", "Understood, I'll leave that question for now.")];
  if (answer?.output?.status === "done" && answer.output.routine?.name?.startsWith("Fixture approved routine")) {
    return [text("assistant", "Your recurring routine is active.")];
  }
  if (input.startsWith("Fixture propose recurring routine ")) {
    if (!session.tools.some(tool => tool.type === "function" && tool.name === "request_action" && tool.async) || session.tools.some(tool => tool.type === "automations"))
      throw new Error("Expected the async owner request");
    const details = { name: "Fixture approved routine " + input.split(" ").at(-1),
      expression: "0 9 * * 1", timezone: "America/Los_Angeles", instructions: "Review delivery receipts every Monday." };
    return [text("assistant", "A weekly review could help."), request("add_routine", ["aicafe"], details)];
  }
  if (answer?.output?.status === "signed_in") return [text("assistant", "I'm signed in at " + answer.output.site + ". I'll order the milk now.")];
  if (answer?.output?.status === "cancelled") return [text("assistant", "Understood, I won't sign in.")];
  if (answer) return [text("assistant", answered(answer.output))];
  // A website that needs the owner's login: the turn waits on the café computer's own card.
  if (input.startsWith("Order the milk for ")) return [
    text("assistant", "The supplier's website asks us to sign in.", "commentary"),
    document("request_desktop_handoff", { reason: "Can you sign in, so I can order the milk for " + input.slice("Order the milk for ".length) + "?", signIn: "https://shop.example/account/login" }),
  ];
  if (input === "Check whether we have enough oat milk for tomorrow") {
    return [
      text("assistant", "I need today's stock count and the target."),
      prompt({ questions: [{ id: "stock", prompt: "How many liters of oat milk do we have, and how many do we need for tomorrow?" }] }),
    ];
  }
  if (input === "We have 3 liters and need 12 liters") {
    return [text("assistant", "Reorder 9 liters of oat milk.")];
  }
  if(input==="Draft an Instagram reply about hours."){
    return [text("assistant","Here’s a draft."),request("reply",["instagram"],{postId:"391",commentId:"392",text:"We are open today."},open())];
  }
  if (input === "Email supplier@example.test that we can meet at 8 pm tomorrow.") {
    if (!session.tools.some(tool => tool.type === "function" && tool.name === "request_action" && tool.async)) throw new Error("Expected the async owner request");
    return [text("assistant", "Here's the email for you to send."), request("send_email", ["gmail"], { to: ["supplier@example.test"], subject: "Meeting tomorrow",
      body: "Hi,\n\nWe can meet at 8 pm tomorrow. I'll share the Zoom link soon.\n\nThanks" })];
  }
  // One of every kind of request: they all wait on the same card, in the chat, on Home and in Work.
  if (input === "Prepare everything for the winter menu.") return [
    text("assistant", "The winter menu is ready to go out. Here is each piece for your yes."),
    request("post", ["instagram", "facebook"], { photos: menuPhotos, text: winterPost }, open()),
    request("send_email", ["gmail"], { to: ["orders@dairy.example.test"], cc: ["kitchen@example.test"], subject: "More oat milk for the winter menu",
      body: "Hi,\n\nOur winter menu starts on Monday, so we expect to need more oat milk. Could you add two more cases to our Monday delivery?\n\nPlease tell us if the price changes.\n\nThank you" }),
    request("reply", ["facebook"], { postId: "391", commentId: "392", text: "Yes! The gingerbread latte is lovely with oat milk. See you soon." }, open()),
    request("add_routine", ["aicafe"], { name: "Winter menu check", expression: "0 8 * * 1", timezone: "America/Los_Angeles",
      instructions: "Every Monday, compare what each winter drink sold with the week before, and tell me which one to feature next." }),
  ];
  if (input === "Set our winter opening hours.") return [
    text("assistant", "I'm ready to change the hours on the booking site.", "commentary"),
    approve({ name: "set_opening_hours", message: "Change the café's opening hours.", arguments: { location: "Harbor Street", hours: { weekdays: "7:00 AM to 4:00 PM", weekends: "8:00 AM to 5:00 PM" },
      closed: ["December 25", "January 1"], notify_guests: false, message: "We open an hour later on weekends this winter.\nSee you soon!" } }),
  ];
  // How each looks once it is answered: done, done in one place only, and not done.
  if (input === "Show me what you decided about the winter menu.") return [
    ...settled(request("post", ["instagram", "facebook"], { photos: menuPhotos, text: winterPost }, open()), { status: "done", places: { instagram: { status: "done" }, facebook: { status: "done" } } }),
    ...settled(request("send_email", ["gmail"], { to: ["orders@dairy.example.test"], subject: "More oat milk for the winter menu", body: "Could you add two more cases?" }), { status: "done" }),
    ...settled(request("post", ["instagram", "facebook"], { photos: menuPhotos.slice(0, 2), text: "Gingerbread week starts today." }, open()), { status: "partly", places: { instagram: { status: "done" }, facebook: { status: "not done" } } }),
    ...settled(request("reply", ["facebook"], { postId: "391", commentId: "392", text: "We close at 5 PM." }, open()), { status: "declined" }),
    text("assistant", "That is everything you decided."),
  ];
  // Recorded native approval for an authorized business handoff, not memory.
  if (input === "Ask a colleague to review Saturday staffing.") {
    return [
      text("assistant", "Preparing the staffing review handoff.", "commentary"),
      approve({ name: "message_coworker", message: "Assign a Saturday staffing review.", arguments: { employeeId: "11111111-1111-4111-8111-111111111112", requestId: "11111111-1111-4111-8111-111111111113", message: "Review Saturday staffing", delivery: "now" } }),
    ];
  }
  if (input.includes("Ask which day I want deliveries checked") || input === "Make sure our next oat milk delivery is covered") {
    return [prompt(choice("Which day should I verify deliveries?", "I can check the supplier records on either day.", ["Tuesday", "Wednesday"]))];
  }
  if (session.metadata.kind === "work" && (input.startsWith("Start your standing work") || input.startsWith("Start your assigned standing work"))) return (proactive[name] ?? (() => [text("assistant", "I've started on my standing work and will share findings here.")]))({ text, present, prompt });
  // A chat reply doesn't answer Olivia's open shift question: only the owner's answer on it does.
  if (name === "Olivia" && session.metadata.kind === "work") {
    if (/\?\s*$/.test(input)) return [text("assistant", "Priya's rate is **$23 an hour**, so six hours is **$138**. The shift decision is still yours whenever you're ready.")];
    if (/\b(yes|go ahead|bring her)\b/i.test(input)) return [text("assistant", "Great. Choose **Yes, bring Priya in** on the shift question and I'll book her straight away.")];
  }
  if (input === "Anything else for today?") return [text("assistant", "I have nothing else to add today.")];
  if (/saturday/i.test(input.split("\n\n").at(-1))) {
    return [
      text("assistant", "Checked Saturday's rota against the last four Saturdays", "commentary"),
      text("assistant", "Mostly. The **9–11 AM rush is covered** with two on bar and a floater. We sold out of cold brew at 10:40 last Saturday, so Maya is starting an extra batch tonight.", "final_answer"),
      present(table(undefined, ["Station", "Cover", "Change"], [["Espresso bar", "Priya, Tom", "Keep both until 11 AM"], ["Counter", "Sara + floater", "Floater moves up at 9 AM"], ["Kitchen", "Ana", "Pastries in 30 min earlier"]])),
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
