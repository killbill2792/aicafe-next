// Deterministic agent behaviour for the disposable owner-app fixture only.
// These scripted turns stand in for model output so journeys can be verified
// without paid calls. They are test data, not product behaviour.

const week = { categories: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], current: [1342, 1046, 1138, 1395, 1611, 2204], previous: [1298, 1311, 1352, 1360, 1548, 2087] };

// Composed trees in Assistant UI's generative UI vocabulary, as an employee would send them to `present` and `prompt_user`.
const choice = (question, detail, options) => ({ _type: "Card", title: question, children: [
  ...(detail ? [{ _type: "Text", value: detail, color: "secondary" }] : []),
  { _type: "Row", gap: 2, children: options.map((label, index) => ({ _type: "Button", label, ...(index === 0 ? { buttonStyle: "primary" } : {}), _action: { type: "choose", choice: label } })) },
] });
const draft = ({ title, to, subject, body }) => ({ _type: "Card", title, asForm: true,
  confirm: { label: "Approve and send", _action: { type: "send" } }, cancel: { label: "Not now", _action: { type: "decline" } },
  children: [
    { _type: "Input", name: "to", label: "To", defaultValue: to },
    { _type: "Input", name: "subject", label: "Subject", defaultValue: subject },
    { _type: "Input", name: "body", label: "Message", multiline: true, defaultValue: body },
  ] });
const table = (title, columns, rows) => ({ _type: "Card", ...(title ? { title } : {}), children: [{ _type: "Table", columns: columns.map((label) => ({ label })), rows }] });

const proactive = {
  Leo: ({ text, present, prompt }) => [
    text("assistant", "Compared daily sales with the previous six weeks", "commentary"),
    text("assistant", "Broke Tuesday and Wednesday down by hour and item", "commentary"),
    text("assistant", "Tuesday and Wednesday came in at **$2,184**, which is **18% below** the same days last week. Most of the gap was between 7 and 9 AM. The rest of the week was slightly ahead."),
    present({ _type: "Card", title: "Daily sales", children: [{ _type: "Text", value: "This week vs last week", color: "secondary" }, { _type: "Chart", variant: "bar", showAxis: true, showLegend: true, series: [{ label: "Last week", data: week.categories.map((label, i) => ({ label, value: week.previous[i] })) }, { label: "This week", data: week.categories.map((label, i) => ({ label, value: week.current[i] })) }] }] }),
    text("assistant", "### What I found\n- **Cold brew sold out by 8:10 AM** on both days. Prior weeks suggest about **$310** in missed orders.\n- **Only one person opened on Tuesday.** Card orders waited 5.4 minutes on average, up from 3.1.\n- **Rain on both mornings.** That usually costs about 6% on a weekday morning, so it explains only a small part."),
    present({ _type: "Document", title: "Weekday morning review", byline: "Week of 23 November · Figures from Square", markdown: "## Summary\nTuesday and Wednesday were 18% below last week, almost entirely between 7 and 9 AM.\n\n## Drivers\n| Driver | Evidence | Impact |\n| :-- | :-- | --: |\n| Cold brew sold out | Out at 8:10 AM Tue and Wed | $310 |\n| Single opener Tue | Avg wait 5.4 min | $270 |\n| Rain | Weekday mornings −6% historically | $80 |\n\n## Recommendations\n- Second opener Tue and Wed, 6:30–9:30 AM, for four weeks.\n- Raise the weekday cold brew par from 18 L to 26 L." }),
    prompt(choice("Add a second opener on Tuesday and Wednesday, 6:30–9:30 AM?", "+$148 a week · about $420–560 a week back · starts Tue 1 Dec", ["Approve it for four weeks", "Ask Olivia for options first", "Not now"])),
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
  Luna: [{ type: "periodic", name: "Weekly owner briefing", expression: "0 8 * * 1", timezone: "America/Los_Angeles", instructions: "Brief the owner on last week and decisions ahead." }],
  Olivia: [{ type: "periodic", name: "Rota against forecast", expression: "0 10 * * 5", timezone: "America/Los_Angeles", instructions: "Check next week's rota against expected demand." }],
  Alex: [{ type: "periodic", name: "Watch for overdue regulars", expression: "0 9 * * *", timezone: "America/Los_Angeles", instructions: "Find regulars who are overdue and suggest a welcome." }],
};

const ownerConversations = [
  { employee: "Luna", title: "Ready for Saturday's rush?", input: "Luna, are we ready for Saturday's morning rush?" },
];

/** The owner's answer to a `prompt_user` call, as an employee reads its native tool result. */
function answered(output) {
  if (output?.type === "send") return `Sent. I've emailed **${output.$input?.to ?? "them"}** and I'll confirm when they reply.`;
  if (output?.type === "decline") return "Understood, I won't send it. Tell me if you'd like changes.";
  return `Thanks. I'll go ahead with **${output?.choice ?? "that"}** and update you here once it's done.`;
}

function respond({ agent, session, input, answer, text, present, generated, reasoning, task, prompt, preview, document, approve }) {
  const name = agent?.name;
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
    const {id,turn_id}=text("assistant","");
    const terminal=input==="Fixture terminal only";
    return [terminal
      ? {type:"command_execution",id,turn_id,command:"printf synthetic",cwd:"/workspace",duration_ms:10,exit_code:0,output:"synthetic",status:"completed"}
      : {type:"computer_use_call",id,turn_id,title:"Synthetic website",output:null,status:"completed"},
      text("assistant",terminal?"Terminal-only report ready.":"Browser-only task ready.")];
  }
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
    generated("render_spec",{title:"fixture_bound_result",spec:{root:"fact",elements:{fact:{type:"Fact",props:{label:"Native bound result",value:{$state:"/tools/employee_profile/0/name"}}}}}}),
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
  // Google's Gmail server drafts but never sends: an approved draft is saved to the owner's Gmail.
  if (answer?.approval && answer.tool === "create_draft") {
    return answer.approval === "approve"
      ? [{ ...generated("create_draft", { to: ["supplier@example.test"], subject: "Meeting tomorrow", body: "Hi,\n\nWe can meet at 8 pm tomorrow. I'll share the Zoom link soon.\n\nThanks", includeSignature: true },
          { content: [{ type: "text", text: "Draft created" }], structuredContent: { id: "r-fixture", threadId: "t-fixture", viewUrl: "https://mail.google.com/mail/u/0/#drafts?compose=r-fixture" } }), server_label: "google_gmail" },
        text("assistant", "Saved in your Gmail drafts.")]
      : [text("assistant", "Discarded. Nothing was saved to Gmail.")];
  }
  // The owner's answer to a native approval request, as the employee reads it.
  if (answer?.approval) {
    return [text("assistant", answer.approval === "approve"
      ? "Approved. I'll ask a colleague to review Saturday staffing."
      : "Understood, I won't assign that review.")];
  }
  if (answer?.output?.type === "reply" && answer.output.text === "We have 3 liters and need 12 liters") {
    return [text("assistant", "Reorder 9 liters of oat milk.")];
  }
  if (answer?.output?.type === "dismiss") return [text("assistant", "Understood, I'll leave that question for now.")];
  if (answer?.output?.status === "created" && answer.output.routine?.name?.startsWith("Fixture approved routine")) {
    return [text("assistant", "Your recurring routine is active.")];
  }
  if (answer?.output?.status === "declined") return [text("assistant", "No recurring routine was created.")];
  if (input.startsWith("Fixture propose recurring routine ")) {
    if (!session.tools.some(tool => tool.type === "function" && tool.name === "manage_routine") || session.tools.some(tool => tool.type === "automations"))
      throw new Error("Expected only the scoped native routine function");
    const schedule = { type: "periodic", name: "Fixture approved routine " + input.split(" ").at(-1),
      expression: "0 9 * * 1", timezone: "America/Los_Angeles", instructions: "Review delivery receipts every Monday." };
    return [text("assistant", "A weekly review could help."), document("manage_routine", { action: { operation: "create", schedule } })];
  }
  if (answer) return [text("assistant", answered(answer.output))];
  if (input === "Check whether we have enough oat milk for tomorrow") {
    return [
      text("assistant", "I need today's stock count and the target."),
      prompt({ _type: "Form", children: [
        { _type: "Input", name: "stock_liters", label: "Stock liters", inputType: "number" },
        { _type: "Input", name: "target_liters", label: "Target liters", inputType: "number" },
        { _type: "Button", buttonStyle: "primary", submit: true, text: "Submit amounts" },
      ] }),
    ];
  }
  if (input === "We have 3 liters and need 12 liters") {
    return [text("assistant", "Reorder 9 liters of oat milk.")];
  }
  if (input === "Email supplier@example.test that we can meet at 8 pm tomorrow.") {
    // HTML only, as Google's create_draft allows: the card reads it as text and runs nothing in it.
    return [approve({ server_label: "google_gmail", name: "create_draft", message: "Allow create_draft?", arguments: { to: ["supplier@example.test"], subject: "Meeting tomorrow",
      htmlBody: "<p>Hi,</p><p>We can meet at <b>8 pm tomorrow</b>. I'll share the Zoom link soon.</p><script>window.fixtureDraftRan=true</script><p>Thanks</p>", includeSignature: true } })];
  }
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
  if (/saturday/i.test(input)) {
    return [
      text("assistant", "Checked Saturday's rota against the last four Saturdays", "commentary"),
      text("assistant", "Mostly. The **9–11 AM rush is covered** with two on bar and a floater. We sold out of cold brew at 10:40 last Saturday, so Maya is starting an extra batch tonight."),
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
