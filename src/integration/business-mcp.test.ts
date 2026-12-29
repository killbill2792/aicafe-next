import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopFailure, desktopHandoffTool } from "./vercel-desktop";
import { businessMcpAppCatalog, connectLiveToast, reconcileLiveToast, serveBusinessMcp, discoverMcpApps, nativeMcpAppResponse, ToolFailure, type EmployeeTools, type ToastLiveInput } from "./business-mcp";
import { encryptToken } from "./pos/security/tokenCrypto";
import { TOAST_LIVE_READ_OPERATIONS, toastReadToolName } from "./pos/toast/readOperations";
import { createPresentationTools, ownerPresentationObjective, promptUserTool } from "../application/generative-ui";
import type { AgentSessionItem, ManagedAgents } from "../ai/managed-agents";
import { requiredActions, Workforce } from "../application/workforce";
import type { WorkforceStore } from "../business/workforce-store";
import { createHmac } from "node:crypto";
import { routineFunctions } from "../application/routines";
import { actionFunctions } from "../application/owner-actions";
import { interrupts } from "../application/mcp-calls";
import { ownTools } from "../application/conversation-contract";

vi.mock("server-only", () => ({}));

describe("business MCP over the official HTTP transport", () => {
  it("serves allowed tools and denies arbitrary SQL to employees", async () => {
    let profileFailure: string | undefined;
    let revokeAfterProfile = false;
    let revoked = false;
    const query = vi.fn(async () => ({ rows: [["restricted-replica-sentinel"]] }));
    const profile = async () => {
      if (profileFailure === "capacity") throw Object.assign(new Error("too many connections for role secret-role"), { code: "53300" });
      if (profileFailure === "timeout") throw Object.assign(new Error("connection timed out at private-host"), { code: "ETIMEDOUT" });
      if (profileFailure === "canceled") throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
      if (profileFailure === "unavailable") throw new ToolFailure("The employee profile is unavailable.");
      if (revokeAfterProfile) revoked = true;
      return { name: "Luna" };
    };
    const tools = {
      releaseResponse: async (response) => {
        if (revoked) throw new ToolFailure("Grant revoked.");
        return response;
      },
      toast: {
        locations: async () => ({ locations: [{ restaurant_guid: "00000000-0000-4000-8000-000000000001" }] }),
        read: async (operation, input) => ({ source: "Live Toast API", operation, restaurantId: input.restaurantId,
          retrievedAt: "2026-12-12T00:00:00.000Z", status: 200, nextPageToken: null, nextPageQuery: null, hasMore: false,
          paginationMode: null, payload: [{ guid: "fixture-order" }] }),
      },
      query, profile,
      coworkers: async () => [], messageCoworker: async () => ({ status: "delivered" }),
      createImage: vi.fn(async () => ({ imageId: "00000000-0000-4000-8000-0000000000aa", shownToOwner: true })),
    } satisfies EmployeeTools & { query: typeof query };
    const client = new Client({ name: "workforce-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL("https://fixture.test/mcp"), {
      fetch: async (url, options) => {
        const request = new Request(url, options);
        return request.method === "POST" ? serveBusinessMcp(request, tools) : new Response(null, { status: 405 });
      },
    });
    try {
      await client.connect(transport);
      expect(client.getInstructions()).toBe(ownerPresentationObjective);
      const { tools: listed } = await client.listTools();
      expect(listed.map(({ name }) => name)).toEqual(expect.arrayContaining([
        "employee_profile", "message_coworker", "render_spec",
      ]));
      expect(listed.map(({ name }) => name)).not.toContain("query_business");
      // A reply returns to the sender on its own; the sender is told so and schedules no check for it.
      expect(listed.find(({ name }) => name === "message_coworker")!.description).toContain("needs no scheduled check");
      // A staff member gets a short text about what is needed, never the team's internal work.
      expect(listed.find(({ name }) => name === "message_coworker")!.description).toContain("without naming colleagues");
      // Pictures go through one tool that builds on the owner's photos or an earlier image.
      const pictured = await client.callTool({ name: "create_image", arguments: { description: "Adeni tea on the shared table", usePhotos: true } });
      expect(JSON.stringify(pictured.content)).toContain("00000000-0000-4000-8000-0000000000aa");
      expect(tools.createImage).toHaveBeenCalledWith({ description: "Adeni tea on the shared table", size: "1024x1024", usePhotos: true });
      // The partial-read notice lives in large results themselves, not in tool descriptions.
      expect(listed.find(({ name }) => name === "toast_orders_v2_ordersbulk")!.description!).not.toContain("read the pages from a program");
      await expect(client.callTool({
        name: "query_business", arguments: { sql: "select * from restricted_replica_fixture" },
      })).rejects.toThrow(/Tool query_business not found/);
      expect(query).not.toHaveBeenCalled();
      const names = listed.map(({name}) => name);
      const orderTool = toastReadToolName("orders/v2/ordersBulk");
      expect(names).toEqual(expect.arrayContaining(["toast_locations",orderTool]));
      expect(names).not.toContain("toast_operations");
      expect(names).not.toContain("toast_read");
      const bulkDefinition = listed.find(({name}) => name === orderTool)!;
      const menuDefinition = listed.find(({name}) => name === toastReadToolName("config/v2/menuItems"))!;
      expect(bulkDefinition.inputSchema).not.toHaveProperty("properties.operation");
      expect(bulkDefinition.inputSchema.required).toContain("Toast-Restaurant-External-ID");
      expect(bulkDefinition.inputSchema.properties).toHaveProperty("businessDate");
      expect(menuDefinition.description).toContain("Toast-Next-Page-Token");
      // The result reaches the model once, as text: no declared structured copy alongside it.
      expect(bulkDefinition.outputSchema).toBeUndefined();
      const toastTools = names.filter(name => name.startsWith("toast_"));
      expect(toastTools).toHaveLength(TOAST_LIVE_READ_OPERATIONS.length + 1);
      expect(new Set(toastTools).size).toBe(toastTools.length);
      const locationResult = await client.callTool({name:"toast_locations"});
      expect(locationResult).toMatchObject({content:[{type:"text",text:expect.stringContaining("restaurant_guid")} ]});
      const locationText = (locationResult.content as Array<{ type: string; text: string }>)[0].text;
      expect(JSON.parse(locationText)).not.toHaveProperty("operations");
      expect(await client.callTool({name:orderTool,arguments:{"Toast-Restaurant-External-ID":"00000000-0000-4000-8000-000000000001"}}))
        .toEqual({content:[{type:"text",text:expect.stringContaining("fixture-order")}]});
      expect(query).not.toHaveBeenCalled();
      for (const name of ["employee_lessons", "remember_lesson", "revise_lesson"]) {
        expect(listed.map(tool => tool.name)).not.toContain(name);
        await expect(client.callTool({ name, arguments: {} })).rejects.toThrow(/not found/);
      }
      expect(await client.callTool({ name: "employee_profile" })).toMatchObject({
        content: [{ type: "text", text: expect.stringContaining("Luna") }],
      });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      profileFailure = "unavailable";
      expect(await client.callTool({ name: "employee_profile" })).toMatchObject({ isError: true });
      // Expected refusals are kept too, under the tool's own name, with the text the model was given.
      expect(warn).toHaveBeenCalledWith("Employee MCP tool failed",
        expect.objectContaining({ tool: "employee_profile", ms: expect.any(Number), detail: "The employee profile is unavailable." }));
      for (const [kind, expected, code] of [["capacity", "capacity is temporarily exhausted", "53300"], ["timeout", "service timed out", "ETIMEDOUT"], ["canceled", "statement was canceled", "57014"]]) {
        profileFailure = kind;
        const failure = await client.callTool({ name: "employee_profile" });
        expect(failure).toMatchObject({ isError: true, content: [{ type: "text", text: expect.stringContaining(expected) }] });
        expect(JSON.stringify(failure)).toContain(code);
        expect(JSON.stringify(failure)).toContain("Retryability:");
        expect(JSON.stringify(failure)).not.toMatch(/secret-role|private-host|continue independent work|Do not repeat|before retrying/i);
      }
      // Every failure category is recorded, and the log carries no credentials, role or host detail.
      expect(warn.mock.calls.filter(([message]) => message === "Employee MCP tool failed")).toHaveLength(4);
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret-role|private-host/);
      warn.mockRestore();
      // One card path: Generative Frame spec mode over the same vocabulary. The duplicate `present` tool is retired.
      expect(listed.map(({ name }) => name)).not.toContain("present");
      // Exercise the real MCP transport, not a scripted browser-only widget event.
      // The model sees upstream tool descriptions and the exact native executor output.
      const native = createPresentationTools();
      for (const tool of [native.read_me, native.show_widget, native.render_spec, native.render_chart]) {
        expect(listed.find(entry => entry.name === tool.name)?.description).toBe(tool.description);
      }
      const read = { modules: ["spec"] };
      expect(await client.callTool({ name: "read_me", arguments: read })).toMatchObject({
        content: [{ type: "text", text: await native.read_me.execute(read) }],
      });
      const spec = { title: "fixture_native_transport", spec: { root: "fact", elements: { fact: { type: "Fact", props: { label: "Stock", value: "9 L" } } } } };
      const result = await native.render_spec.execute(spec);
      expect(result.ok).toBe(true);
      expect(await client.callTool({ name: "render_spec", arguments: spec })).toMatchObject({
        content: [{ type: "text", text: JSON.stringify(result) }],
      });
      const widget = { title: "fixture_native_widget", widget_code: "<p>Native widget</p>" };
      expect(await client.callTool({ name: "show_widget", arguments: widget })).toMatchObject({
        content: [{ type: "text", text: JSON.stringify(await native.show_widget.execute(widget)) }],
      });
      const chart = { spec: { type: "column", title: "Stock", items: [{ label: "Oat milk", value: 9 }] } };
      expect(await client.callTool({ name: "render_chart", arguments: chart })).toMatchObject({
        content: [{ type: "text", text: JSON.stringify(await native.render_chart.execute(chart)) }],
      });
      // The unbound legacy request must not advertise editing. A verified scope
      // replays its own provider items through the same official MCP transport.
      expect(listed.map(tool => tool.name)).not.toEqual(expect.arrayContaining(["edit_widget"]));
      expect(listed.map(tool => tool.name)).not.toEqual(expect.arrayContaining(["preview_widget"]));
      const saved: AgentSessionItem[] = [];
      let historyReads=0, toColleague=false;
      const scoped = new Client({name:"scoped-native-presentation",version:"1.0.0"});
      await scoped.connect(new StreamableHTTPClientTransport(new URL("https://fixture.test/mcp"), {fetch: async (url, options)=>{
        const request=new Request(url,options);
        return request.method==="POST"?serveBusinessMcp(request,{...tools,answersColleague:async()=>toColleague,presentationHistory:async()=> {historyReads++; return (async function*(){yield* saved;})();}}):new Response(null,{status:405});
      }}));
      try {
        expect((await scoped.listTools()).tools.map(t=>t.name)).toContain("edit_widget");
        // Discovery and the native read-only guidance/chart tools must not
        // load the provider transcript. Only stateful native executors need it.
        expect(historyReads).toBe(0);
        expect(await scoped.callTool({name:"read_me",arguments:{modules:["spec"]}})).toMatchObject({content:[{type:"text",text:await native.read_me.execute({modules:["spec"]})}]});
        expect(await scoped.callTool({name:"render_chart",arguments:chart})).toMatchObject({content:[{type:"text",text:JSON.stringify(await native.render_chart.execute(chart))}]});
        expect(historyReads).toBe(0);
        // While a colleague waits for the employee's words, nothing is drawn: the owner is not in that exchange.
        toColleague=true;
        for (const [name,args] of [["render_spec",spec],["render_chart",chart],["show_widget",widget]] as const)
          expect(await scoped.callTool({name,arguments:args})).toMatchObject({content:[{type:"text",text:expect.stringContaining("Reply with message_coworker")}]});
        expect(await scoped.callTool({name:"read_me",arguments:{modules:["spec"]}})).not.toMatchObject({content:[{text:expect.stringContaining("message_coworker")}]});
        toColleague=false; historyReads=0;
        const call=async(name:string,args:Record<string,unknown>)=>{
          const output=await scoped.callTool({name,arguments:args});
          saved.push({type:"mcp_call",server_label:"aicafe",name,status:"completed",arguments:JSON.stringify(args),output:JSON.stringify(output),error:null} as AgentSessionItem);
          return output;
        };
        expect(await call("show_widget",widget)).toMatchObject({content:[{type:"text",text:expect.stringContaining('"version":1')}]});
        expect(await call("edit_widget",{title:widget.title,edits:[{old_string:"Native widget",new_string:"Updated widget"}]})).toMatchObject({content:[{type:"text",text:expect.stringContaining('"version":2')}]});
        expect(await call("render_spec",spec)).toMatchObject({content:[{type:"text",text:expect.stringContaining('"version":1')}]});
        expect(await call("render_spec",{title:spec.title,patches:JSON.stringify({op:"replace",path:"/elements/fact/props/value",value:"12 L"})})).toMatchObject({content:[{type:"text",text:expect.stringContaining('"version":2')}]});
        expect(historyReads).toBe(4);
      } finally {await scoped.close();}
      profileFailure = undefined;
      revokeAfterProfile = true;
      const blocked = await serveBusinessMcp(new Request("https://fixture.test/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 42, method: "tools/call", params: { name: "employee_profile", arguments: {} } }),
      }), tools);
      expect(blocked.status).toBe(401);
      expect(await blocked.text()).toBe("");
    } finally {
      await client.close();
    }
  });
});

afterEach(()=>{
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("discovers and reads a café's live Toast resources through grant, token recovery, rotation and disconnect",async()=>{
  const restaurantId="00000000-0000-4000-8000-000000000001";
  const entityId="00000000-0000-4000-8000-000000000002";
  const alder="00000000-0000-4000-8000-000000000003";
  const birch="00000000-0000-4000-8000-000000000004";
  const birchLocation="00000000-0000-4000-8000-000000000005";
  const toast="https://ws-sandbox-api.toasttab.com";
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL","https://supabase.fixture.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE","fixture-service-role");
  vi.stubEnv("TOKEN_ENCRYPTION_KEY",Buffer.alloc(32,11).toString("base64"));
  vi.stubEnv("TOAST_ALLOWED_API_HOSTS",new URL(toast).hostname);
  const credentials={
    api_origin:toast,client_id:"alder-client",client_secret_enc:encryptToken("alder-secret"),
    bearer_token_enc:encryptToken("expired-at-provider"),bearer_expires_at:new Date(Date.now()+3600_000).toISOString(),
    state:"connected",configuration_version:1,scopes_available:{orders:true,availability:false,ordering:false},
  };
  const locations=[
    {business_id:alder,restaurant_guid:restaurantId,toast_time_zone:"America/Los_Angeles",closeout_hour:4,verified_at:"2026-12-01T00:00:00Z"},
    {business_id:birch,restaurant_guid:birchLocation,verified_at:"2026-12-01T00:00:00Z"},
  ];
  const providerRequests:string[]=[];
  const providerRequestUrls:string[]=[];
  const bulkProviderPages=new Map<string,unknown[]>();
  let activeBearer="refreshed-bearer";
  let rotateOnRead=false;
  let disconnectOnRead=false;
  vi.stubGlobal("fetch",vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
    const request=new Request(input,init);
    const url=new URL(request.url);
    if(url.origin===toast){
      providerRequests.push(url.pathname);
      providerRequestUrls.push(url.pathname+url.search);
      if(url.pathname==="/authentication/v1/authentication/login"){
        expect(await request.json()).toEqual({
          clientId:"alder-client",clientSecret:"alder-secret",userAccessType:"TOAST_MACHINE_CLIENT",
        });
        return Response.json({token:{accessToken:activeBearer,expiresIn:3600}});
      }
      expect(request.headers.get("toast-restaurant-external-id")).toBe(restaurantId);
      expect(request.method).toBe("GET");
      if(request.headers.get("authorization")!=="Bearer "+activeBearer)return Response.json({}, {status:401});
      if(url.pathname==="/orders/v2/ordersBulk"){
        const page=url.searchParams.get("page")??"1";
        const orders=Array.from({length:100},(_,index)=>({
          guid:"bulk-"+page+"-"+index,entityType:"Order",businessDate:20261201,
          checks:[{
            guid:"check-"+page+"-"+index,
            selections:[{guid:"selection-"+page+"-"+index,quantity:index===99?3:1,amount:12.5}],
            payments:[{guid:"payment-"+page+"-"+index,amount:12.5,clientSecret:"must-not-leave-connector"}],
          }],
          note:"x".repeat(1050),clientSecret:"must-not-leave-connector",
        }));
        bulkProviderPages.set(page,orders);
        // Match Toast's published multiple Link fields (first/self/prev/next).
        // The final full page still has first/self/prev, but no next or last.
        const headers=new Headers();
        const link=(relation:string,query:URLSearchParams)=>{
          headers.append("Link","<"+toast+"/orders/v2/ordersBulk?"+query.toString()+">; rel=\""+relation+"\"");
        };
        const first=new URLSearchParams(url.searchParams);
        first.delete("page");
        link("first",first);
        link("self",url.searchParams);
        if(Number(page)>1){
          const previous=new URLSearchParams(url.searchParams);
          previous.set("page",String(Number(page)-1));
          link("prev",previous);
        }
        if(page==="1"){
          const next=new URLSearchParams(url.searchParams);
          next.set("page","2");
          link("next",next);
        }
        return Response.json(orders,{headers});
      }
      if(url.pathname==="/config/v2/menuItems"){
        const pageToken=url.searchParams.get("pageToken");
        return Response.json([{
          guid:pageToken?"menu-page-2":"menu-page-1",entityType:"MenuItem",
          name:pageToken?"Menu page two":"Menu page one",
        }],{headers:pageToken?{}:{"Toast-Next-Page-Token":"synthetic+/menu-page-2=="}});
      }
      if(rotateOnRead){
        rotateOnRead=false;
        activeBearer="replacement-fixture-bearer";
        credentials.configuration_version++;
        credentials.bearer_token_enc=encryptToken(activeBearer);
        return Response.json({}, {status:401});
      }
      if(disconnectOnRead){
        // The owner disconnects while this read is with Toast; the lifecycle check runs before it returns.
        credentials.state="disconnected";
        disconnectOnRead=false;
        expect(await reconcileLiveToast()).toEqual([alder]);
      }
      return Response.json({
        guid:entityId,entityType:"Order",businessDate:20261201,checks:[{paymentStatus:"OPEN"}],
        clientSecret:"must-not-leave-connector",
      });
    }
    expect(url.origin).toBe("https://supabase.fixture.test");
    const business=url.searchParams.get("business_id");
    const restaurant=url.searchParams.get("restaurant_guid");
    if(url.pathname.endsWith("/toast_location_mappings")){
      // Without a business filter: the lifecycle check reads every café's rows.
      const rows=locations.filter(row=>(!business||business==="eq."+row.business_id)&&(!restaurant||restaurant==="eq."+row.restaurant_guid));
      return Response.json(rows);
    }
    if(url.pathname.endsWith("/toast_api_credentials"))
      return Response.json(!business?[{...credentials,business_id:alder}]
        :business==="eq."+alder&&url.searchParams.get("state")==="neq.disconnected"&&credentials.state!=="disconnected"?[credentials]:[]);
    const rpc=url.pathname.split("/").at(-1);
    if(rpc==="toast_invalidate_token_if_match"){
      expect((await request.json()).p_expected_ciphertext).toBe(credentials.bearer_token_enc);
      credentials.bearer_token_enc="";
      return Response.json(true);
    }
    if(rpc==="toast_claim_auth_lease")return Response.json("synthetic-lease");
    if(rpc==="toast_commit_auth_token"){
      const args=await request.json();
      credentials.bearer_token_enc=args.p_ciphertext;
      credentials.bearer_expires_at=args.p_expires_at;
      return Response.json(true);
    }
    if(rpc==="toast_release_auth_lease"||rpc==="toast_claim_client_budget")return Response.json(null);
    throw new Error("Unexpected fixture request "+url.pathname);
  }));

  const alderTools=await connectLiveToast(alder);
  const birchTools=await connectLiveToast(birch);
  // The every-minute lifecycle check has already looked once.
  await reconcileLiveToast();
  const archiveQuery=vi.fn(async()=>({}));
  const empty=async()=>({});
  const employee={
    releaseResponse:async(response:Response)=>response,
    query:archiveQuery,profile:empty,
    coworkers:empty,messageCoworker:empty,
  } satisfies EmployeeTools & { query: typeof archiveQuery };
  async function callToastWire(toast:EmployeeTools["toast"],operation:string,args?:ToastLiveInput){
    const name=operation==="locations"?"toast_locations":toastReadToolName(operation);
    const wireArgs=args?{"Toast-Restaurant-External-ID":args.restaurantId,...(args.entityId?{guid:args.entityId}:{}),...args.query}:{};
    const request=new Request("https://fixture.test/mcp",{
      method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:wireArgs}}),
    });
    const response=await serveBusinessMcp(request,{...employee,toast});
    expect(response.status).toBe(200);
    const {result}=await response.json();
    return result;
  }
  async function callToast(toast:EmployeeTools["toast"],operation:string,args?:ToastLiveInput){
    const result=await callToastWire(toast,operation,args);
    return result.isError?{error:result.content[0].text}:JSON.parse(result.content[0].text);
  }
  const orderOperation="orders/v2/orders/{guid}";
  const order={restaurantId,entityId};
  const path="/orders/v2/orders/"+entityId;
  vi.useFakeTimers({toFake:["Date"]});
  try {
    vi.setSystemTime(new Date("2026-12-02T11:59:59Z"));
    expect(await callToast(alderTools,"locations")).toMatchObject({locations:[{businessDate:"20261201"}]});
    vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
    expect(await callToast(alderTools,"locations")).toMatchObject({locations:[{businessDate:"20261202"}]});
  } finally { vi.useRealTimers(); }
  const discovery=await callToast(alderTools,"locations");
  expect(discovery).toMatchObject({locations:[{restaurant_guid:restaurantId}],source:"Live Toast API"});
  expect(await callToast(birchTools,"locations")).toMatchObject({locations:[],source:"Live Toast API"});
  expect(await callToast(alderTools,orderOperation,{...order,restaurantId:birchLocation}))
    .toEqual({error:expect.stringContaining("unauthorized_location")});
  expect(await callToast(alderTools,"ordermgmt-config/v1/published/orderingSchedule",{restaurantId}))
    .toEqual({error:expect.stringContaining("missing_permissions")});
  expect(providerRequests).toEqual([]);
  const live=await callToast(alderTools,orderOperation,order);
  expect(live.source).toBe("Live Toast API");
  expect(live.payload).toEqual({guid:entityId,entityType:"Order",businessDate:20261201,checks:[{paymentStatus:"OPEN"}]});
  expect(providerRequests).toEqual([path,"/authentication/v1/authentication/login",path]);
  rotateOnRead=true;
  expect(await callToast(alderTools,orderOperation,order)).toEqual({error:expect.stringContaining("authorization_changed")});
  expect(providerRequests.slice(3)).toEqual([path]);
  const orderDetail=await callToast(alderTools,orderOperation,order);
  expect(orderDetail).toMatchObject({source:"Live Toast API"});
  expect(orderDetail).not.toHaveProperty("directRead");

  const bulkInput:ToastLiveInput={
    restaurantId,query:{businessDate:"20261201",page:1,pageSize:100},
  };
  const bulkFirstWire=await callToastWire(alderTools,"orders/v2/ordersBulk",bulkInput);
  expect(bulkFirstWire).not.toHaveProperty("structuredContent");
  const bulkFirst=JSON.parse(bulkFirstWire.content[0].text) as {
    nextPageQuery:Record<string,string|number>|null;nextPageToken:string|null;hasMore:boolean;payload:unknown[];
  };
  // A page larger than a direct call shows says so first, where a direct read still sees it.
  expect(Object.keys(bulkFirst)[0]).toBe("directRead");
  expect((bulkFirst as unknown as {directRead:string}).directRead).toMatch(/^This result is \d+ characters\..*reading the pages from a program\.$/);
  expect(bulkFirst).toMatchObject({
    nextPageQuery:{businessDate:"20261201",page:2,pageSize:100},
    nextPageToken:null,hasMore:true,
  });
  expect(bulkFirst.payload).toHaveLength(100);
  expect(bulkFirst.payload[0]).not.toHaveProperty("clientSecret");
  const rawFirstPage=bulkProviderPages.get("1") as Array<Record<string,unknown>>;
  const expectedRetainedFirstPage=rawFirstPage.map(order=>{
    const safeOrder={...order};
    delete safeOrder.clientSecret;
    const checks=order.checks as Array<Record<string,unknown>>;
    return {...safeOrder,checks:checks.map(check=>{
      const safeCheck={...check};
      const payments=check.payments as Array<Record<string,unknown>>;
      return {...safeCheck,payments:payments.map(payment=>{
        const safePayment={...payment};
        delete safePayment.clientSecret;
        return safePayment;
      })};
    })};
  });
  expect(bulkFirst.payload).toEqual(expectedRetainedFirstPage);
  const bulkFirstText=bulkFirstWire.content[0].text;
  expect(Buffer.byteLength(bulkFirstText)).toBeGreaterThan(116_000);
  expect(bulkFirstText).toBe(JSON.stringify(bulkFirst));
  expect(JSON.parse(bulkFirstText)).toEqual(bulkFirst);

  const bulkSecondWire=await callToastWire(alderTools,"orders/v2/ordersBulk",{
    ...bulkInput,query:bulkFirst.nextPageQuery!,
  });
  expect(bulkSecondWire).not.toHaveProperty("structuredContent");
  const bulkSecond=JSON.parse(bulkSecondWire.content[0].text) as {
    nextPageQuery:Record<string,string|number>|null;nextPageToken:string|null;hasMore:boolean;payload:unknown[];
  };
  expect(bulkSecond.payload).toHaveLength(100);
  expect(bulkSecond).toMatchObject({nextPageQuery:null,nextPageToken:null,hasMore:false});
  // Independent consumer of both complete MCP payloads, including the high
  // quantity on the final row. Distinct orders and units must not coincide.
  const orders=[...bulkFirst.payload,...bulkSecond.payload] as Array<{
    guid:string; checks:Array<{selections:Array<{quantity:number}>}>;
  }>;
  expect(new Set(orders.map(o=>o.guid)).size).toBe(200);
  expect(orders.flatMap(o=>o.checks).flatMap(c=>c.selections).reduce((sum,s)=>sum+s.quantity,0)).toBe(204);
  expect(providerRequestUrls.filter(url=>url.startsWith("/orders/v2/ordersBulk?"))).toHaveLength(2);
  const bulkSecondText=bulkSecondWire.content[0].text;
  expect(Buffer.byteLength(bulkSecondText)).toBeGreaterThan(116_000);
  expect(bulkSecondText).toBe(JSON.stringify(bulkSecond));
  expect(JSON.parse(bulkSecondText)).toEqual(bulkSecond);
  expect(providerRequestUrls).toContain("/orders/v2/ordersBulk?businessDate=20261201&pageSize=100&page=1");
  expect(providerRequestUrls).toContain("/orders/v2/ordersBulk?businessDate=20261201&pageSize=100&page=2");

  const menuFirst=await callToast(alderTools,"config/v2/menuItems",{restaurantId});
  expect(menuFirst).toMatchObject({nextPageToken:"synthetic+/menu-page-2==",nextPageQuery:null,hasMore:true});
  const menuSecond=await callToast(alderTools,"config/v2/menuItems",{
    restaurantId,query:{pageToken:menuFirst.nextPageToken},
  });
  expect(menuSecond).toMatchObject({
    nextPageToken:null,nextPageQuery:null,hasMore:false,payload:[{guid:"menu-page-2"}],
  });
  expect(providerRequestUrls).toContain("/config/v2/menuItems?pageToken=synthetic%2B%2Fmenu-page-2%3D%3D");

  disconnectOnRead=true;
  expect(await callToast(alderTools,orderOperation,order)).toEqual({error:expect.stringContaining("not_configured")});
  expect(await callToast(alderTools,"locations")).toMatchObject({locations:[],source:"Live Toast API"});
  expect(await callToast(alderTools,orderOperation,order)).toEqual({error:expect.stringContaining("not_configured")});
  expect(providerRequests).toHaveLength(10);
  expect(archiveQuery).not.toHaveBeenCalled();
}, 20_000); // Two native bulk page requests each observe Toast's five-second throttle.

it("gives the café's own records in café time, and leaves what Toast sent as it is", async () => {
  // 7:36 PM on December 27 in California.
  const at = "2026-12-28T03:36:12.123Z", day = "2026-12-27T00:00:00.000Z", restaurantId = "00000000-0000-4000-8000-000000000001";
  const entry = { id: "e", recorded_at: new Date(at), effective_from: new Date(day), lesson: "Opened at " + at };
  const timeZone = vi.fn(async () => "America/Los_Angeles");
  const tools = { timeZone, releaseResponse: async (r: unknown) => r, profile: async () => ({ name: "Maya", asOf: at }), coworkers: async () => [], messageCoworker: async () => ({}),
    toast: { locations: async () => ({ locations: [], asOf: at }), read: async (operation: string, input: { restaurantId: string }) => ({ source: "Live Toast API", operation, restaurantId: input.restaurantId, retrievedAt: at,
      status: 200, nextPageToken: null, nextPageQuery: null, hasMore: false, paginationMode: null, payload: [{ openedDate: at }] }) },
    knowledge: { discover: async () => [entry], remember: vi.fn(), revise: vi.fn() } } as unknown as EmployeeTools;
  const client = new Client({ name: "time-test", version: "1.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("https://fixture.test/mcp"), { fetch: async (url, init) => serveBusinessMcp(new Request(url, init), tools) }));
  try {
    const read = async (name: string, args = {}) => JSON.parse((await client.callTool({ name, arguments: args }) as { content: { text: string }[] }).content[0].text);
    const local = "2026-12-27T19:36:12.123-08:00";
    expect(await read("cafe_knowledge")).toEqual([{ ...entry, recorded_at: local, effective_from: day }]);
    expect(await read("employee_profile")).toMatchObject({ asOf: local });
    expect(await read("toast_locations")).toMatchObject({ asOf: local });
    expect(await read(toastReadToolName("orders/v2/ordersBulk"), { "Toast-Restaurant-External-ID": restaurantId })).toMatchObject({ retrievedAt: local, payload: [{ openedDate: at }] });
  } finally { await client.close(); }
});

it("binds presentation replay to the existing authenticated employee and exact native receipt",async()=>{
  const employeeId="11111111-1111-4111-8111-111111111111";
  const businessId="22222222-2222-4222-8222-222222222222";
  const requesterId="33333333-3333-4333-8333-333333333333";
  const id="44444444-4444-4444-8444-444444444444";
  const employee={id:employeeId,business_id:businessId,agent_id:"agent-1",state:"active",authorization_version:"1"};
  const request={kind:"conversation",requesterId,id};
  const metadata={business_id:businessId,employee_id:employeeId,kind:request.kind,requester:requesterId,request:id};
  let current:typeof employee|undefined=employee;
  let receipt={dispatched:true,recipient_id:employeeId,native_id:"session-1" as string|null};
  let providerSession={id:"session-1",agent:{id:"agent-1"},metadata};
  const items=vi.fn(async function*(){});
  const sessions=vi.fn(async function*(){yield providerSession;});
  const store={grant:async()=>current,withGrant:async(_id:unknown,_digest:unknown,run:(e:typeof employee|undefined,c:unknown)=>unknown)=>run(current,{}),workRequest:vi.fn(async()=>receipt)};
  const agents={session:vi.fn(async()=>providerSession),sessions,items};
  const secret="fixture-presentation-grant";
  const workforce=new Workforce(agents as unknown as ManagedAgents,store as unknown as WorkforceStore,secret);
  const payload=Buffer.from(JSON.stringify(request)).toString("base64url");
  const signature=createHmac("sha256",secret).update(JSON.stringify(["presentation",businessId,employeeId,payload])).digest("base64url");
  const binding=payload+"."+signature;
  const bearer=employeeId+".fixture";
  const scoped=await workforce.tools(bearer,binding);
  expect(scoped?.presentationHistory).toBeDefined();
  await scoped!.presentationHistory!();
  expect(items).toHaveBeenCalledWith("session-1");
  expect((await workforce.tools(bearer))?.presentationHistory).toBeUndefined();
  expect(await workforce.tools(bearer,binding+"invalid")).toBeNull();
  // Receipt recipient, native session metadata and live grant are independent fences.
  receipt={...receipt,recipient_id:requesterId};
  await expect(scoped!.presentationHistory!()).rejects.toThrow("unavailable");
  receipt={...receipt,recipient_id:employeeId};
  providerSession={...providerSession,metadata:{...metadata,request:"wrong"}};
  await expect(scoped!.presentationHistory!()).rejects.toThrow("confirmed");
  providerSession={...providerSession,metadata};
  receipt={...receipt,native_id:null};
  await scoped!.presentationHistory!();
  expect(sessions).toHaveBeenCalledWith("agent-1",metadata);
  current={...employee,authorization_version:"2"};
  await expect(scoped!.presentationHistory!()).rejects.toThrow("revoked");
});

// Disposable native MCP Apps resource control. Production MCP remains
// restricted to its configured business tools; this adds no public route.
import { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { z } from "zod";
it("discovers MCP App metadata and reads its matching UI resource through the official MCP client",async()=>{
 const server=new McpServer({name:"native-ui-control",version:"1.0.0"});
 const uri="ui://fixture/stock";
 server.registerResource("fixture-stock",uri,{mimeType:"text/html;profile=mcp-app"},async()=>({contents:[{uri,mimeType:"text/html;profile=mcp-app",text:"<p>Fixture stock</p>"}]}));
 server.registerTool("fixture_stock",{description:"Read the fixture stock",inputSchema:z.object({}),_meta:{ui:{resourceUri:uri}}},async()=>({content:[{type:"text",text:"Fixture stock"}]}));
 const [clientTransport,serverTransport]=InMemoryTransport.createLinkedPair();
 const client=new Client({name:"native-ui-control-client",version:"1.0.0"});
 try{
   await server.connect(serverTransport);await client.connect(clientTransport);
   const tools=await client.listTools();
   expect(tools.tools.find(tool=>tool.name==="fixture_stock")?._meta).toMatchObject({ui:{resourceUri:uri}});
   expect((await client.listResources()).resources).toContainEqual(expect.objectContaining({uri,mimeType:"text/html;profile=mcp-app"}));
   expect(await client.readResource({uri})).toMatchObject({contents:[{uri,mimeType:"text/html;profile=mcp-app",text:"<p>Fixture stock</p>"}]});
   await expect(client.readResource({uri:"ui://foreign/stock"})).rejects.toThrow();
 }finally{await client.close();await server.close();}
});

it("native MCP app host discovers and reads the registered resource, with explicit read-only app tool scope",async()=>{
 const uri="ui://fixture/stock";
 const factory=()=>{
   const server=new McpServer({name:"native-app-host-fixture",version:"1.0.0"});
   registerAppResource(server,"stock",uri,{},async()=>({contents:[{uri,mimeType:RESOURCE_MIME_TYPE,text:"<p>Stock</p>"}]}));
   registerAppTool(server,"stock",{_meta:{ui:{resourceUri:uri}}},async()=>({content:[{type:"text",text:"Stock"}]}));
   server.registerTool("legacy",{_meta:{"ui/resourceUri":uri}},async()=>({content:[]}));
   server.registerTool("invalid",{_meta:{ui:{resourceUri:"https://example.invalid/not-an-app"}}},async()=>({content:[]}));
   server.registerTool("invalid_visibility",{annotations:{readOnlyHint:true},_meta:{ui:{visibility:["app","unknown"]}}},async()=>{throw Error("Must not run")});
   server.registerTool("refresh",{annotations:{readOnlyHint:true},_meta:{ui:{visibility:["app"]}}},async()=>({content:[{type:"text",text:"Updated stock"}]}));
   server.registerTool("mutate",{_meta:{ui:{visibility:["app"]}}},async()=>{throw Error("Must not run")});
   return server;
 };
 expect(await discoverMcpApps(factory())).toEqual({stock:uri,legacy:uri});
 const read=await nativeMcpAppResponse(factory(),"stock","mcp-apps/read-resource",{uri});
 expect(await read.json()).toEqual({uri,mimeType:"text/html;profile=mcp-app",html:"<p>Stock</p>"});
 expect((await nativeMcpAppResponse(factory(),"stock","mcp-apps/read-resource",{uri:"ui://other/private"})).status).toBe(403);
 expect((await nativeMcpAppResponse(factory(),"foreign","mcp-apps/read-resource",{uri})).status).toBe(404);
 expect((await nativeMcpAppResponse(factory(),"stock","tools/call",{name:"mutate"})).status).toBe(403);
 expect((await nativeMcpAppResponse(factory(),"stock","tools/call",{name:"invalid_visibility"})).status).toBe(403);
 expect(await (await nativeMcpAppResponse(factory(),"stock","tools/call",{name:"refresh"})).json()).toMatchObject({content:[{type:"text",text:"Updated stock"}]});
});

it("passes an employee's other names for a thing into café and universal search, and returns related matches marked as such", async () => {
  const discover = vi.fn(async (_query: object) => [{ id: "00000000-0000-4000-8000-0000000000b1", match: "related" }]);
  const reference = vi.fn(async (_query: object) => [{ source: "programs.tsv", record: "Waste", match: "related" }]);
  const unused = async () => { throw new Error("not used"); };
  const tools = { releaseResponse: async (response: Response) => response, coworkers: async () => [], messageCoworker: unused,
    profile: async () => ({}), knowledge: { discover, remember: unused, revise: unused }, reference } as unknown as EmployeeTools;
  const client = new Client({ name: "search-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("https://fixture.test/mcp"), {
    fetch: async (url, options) => {
      const request = new Request(url, options);
      return request.method === "POST" ? serveBusinessMcp(request, tools) : new Response(null, { status: 405 });
    } }));
  try {
    for (const [name, backend] of [["cafe_knowledge", discover], ["universal_reference", reference]] as const) {
      const listed = (await client.listTools()).tools.find(tool => tool.name === name);
      expect(listed?.inputSchema.properties).toHaveProperty("otherNames");
      const query = { search: "shift swap", otherNames: ["cover", "can't come in"] };
      const found = await client.callTool({ name, arguments: query });
      expect(backend).toHaveBeenLastCalledWith(query);
      expect(JSON.stringify(found.content)).toContain("related");
    }
    const many = Array.from({ length: 40 }, (_, i) => "name " + i);
    expect((await client.callTool({ name: "cafe_knowledge", arguments: { search: "shift swap", otherNames: many } })).isError).toBeFalsy();
    expect(discover).toHaveBeenLastCalledWith({ search: "shift swap", otherNames: many });
    // Other names widen a search; alone they would silently list everything.
    expect((await client.callTool({ name: "cafe_knowledge", arguments: { otherNames: ["cover"] } })).isError).toBe(true);
    expect(discover).toHaveBeenCalledTimes(2);
  } finally { await client.close(); }
});

it("discovers MCP apps on chat open without compiling unused Toast validators", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const releaseResponse = vi.fn(async (response: Response) => response);
  try {
    await businessMcpAppCatalog({ toast: {}, releaseResponse } as unknown as EmployeeTools);
    expect(releaseResponse).toHaveBeenCalledOnce();
    expect(warn.mock.calls.filter(([message]) => String(message).includes("unknown format"))).toHaveLength(0);
  } finally { warn.mockRestore(); }
});

it("publishes one computer tool with plain-sentence results and no owner controls over MCP", async () => {
  const agent = vi.fn(async (action: { type: string }): Promise<Record<string, unknown>> => action.type === "screenshot"
    ? { image: "YWJj", width: 1280, height: 800, url: "https://fixture.test/" } : { done: true, url: "https://fixture.test/menu" });
  const owner = vi.fn();
  const tools: EmployeeTools = { desktop: { agent, owner }, releaseResponse: async r => r, profile: async () => ({}),
    coworkers: async () => [], messageCoworker: async () => ({}) };
  const client = new Client({ name: "desktop-test", version: "1.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("https://fixture.test/mcp"), {
    fetch: async (url, init) => serveBusinessMcp(new Request(url, init), tools),
  }));
  try {
    const listed = (await client.listTools()).tools.map(t => t.name);
    // One computer tool, as in the industry's computer-use tools; the owner's controls never reach the model.
    expect(listed.filter(name => /desktop|computer|browser/.test(name))).toEqual(["computer"]);
    // Commands and files run on the same café computer: one shell tool beside it, no OpenAI hosted task.
    expect(listed).toContain("shell");
    expect(listed).not.toContain("run_hosted_task");
    expect(await businessMcpAppCatalog(tools)).not.toHaveProperty("computer");
    const described = (await client.listTools()).tools.find(t => t.name === "computer")!;
    // Facts, not instructions to the model.
    expect(described.description).not.toMatch(/\b(must|should|always|never|ask the owner|only when)\b/i);
    // The owner's help is a request_desktop_handoff card, in conversations and Ongoing work alike.
    expect(described.description).toContain("request_desktop_handoff");
    const clicked = await client.callTool({ name: "computer", arguments: { action: "click", x: 300, y: 400 } });
    expect(agent).toHaveBeenCalledWith({ type: "click", x: 300, y: 400 });
    // Employees repeat what tools say, so results are plain sentences rather than raw fields.
    expect(clicked.content).toEqual([{ type: "text", text: "Done. Chrome shows fixture.test/menu." }]);
    const result = await client.callTool({ name: "computer", arguments: { action: "screenshot", share: true } });
    expect(result.content).toEqual([{ type: "text", text: "Screen 1280×800 pixels. Chrome shows fixture.test." },
      { type: "image", data: "YWJj", mimeType: "image/png" }]);
    agent.mockResolvedValueOnce({ done: true, held: ["POST https://shop.example", "POST https://shop.example"] });
    const held = await client.callTool({ name: "computer", arguments: { action: "key", keys: ["Enter"] } });
    expect(agent).toHaveBeenLastCalledWith({ type: "key", keys: ["Enter"] });
    expect(held.content).toEqual([{ type: "text", text: "Done. The page tried to send data to shop.example. It was not sent." }]);
    expect(JSON.stringify(held.content)).not.toMatch(/applied|done|POST|https:/);
    // A shared screenshot is named first, where the stored result keeps it, and downloads are told as sentences.
    agent.mockResolvedValueOnce({ image: "YWJj", width: 1280, height: 800, imageId: "0b8f5a52-7a43-4c38-9f0a-2f3a8a0f1c11" });
    expect((await client.callTool({ name: "computer", arguments: { action: "screenshot", share: true } })).content)
      .toEqual([{ type: "text", text: "Shown to the owner as image 0b8f5a52-7a43-4c38-9f0a-2f3a8a0f1c11. Screen 1280×800 pixels." }, { type: "image", data: "YWJj", mimeType: "image/png" }]);
    expect(described.description).toContain("/home/tools/workspace/Downloads");
    agent.mockResolvedValueOnce({ done: true, downloads: [{ path: "/home/tools/workspace/Downloads/invoice.pdf" }, { failed: "menu.zip" }], downloading: 1 });
    expect((await client.callTool({ name: "computer", arguments: { action: "click", x: 1, y: 1 } })).content)
      .toEqual([{ type: "text", text: "Done. Downloaded to /home/tools/workspace/Downloads/invoice.pdf. The download of menu.zip failed. A download is still under way." }]);
    agent.mockResolvedValueOnce({ stopped: true });
    expect((await client.callTool({ name: "computer", arguments: { action: "close" } })).content)
      .toEqual([{ type: "text", text: "The computer is off." }]);
    expect(agent).toHaveBeenLastCalledWith({ type: "stop" });
    // Positions are whole pixels; anything else is refused before the computer is touched.
    agent.mockClear();
    expect((await client.callTool({ name: "computer", arguments: { action: "click", x: 0.5, y: 0.5 } })).isError).toBe(true);
    expect(agent).not.toHaveBeenCalled();
    expect(owner).not.toHaveBeenCalled();
  } finally { await client.close(); }
});

it("returns only the matching native handoff result and rejects other owners", async () => {
  const workforce = Object.create(Workforce.prototype) as Workforce;
  const employee = { id: "employee", authorized_by: "one" };
  const session = { id: "session", metadata: { kind: "conversation", requester: "one" },
    required_actions: [{ type: "function_call", name: "request_desktop_handoff", turn_id: "turn", call_id: "call" }] };
  const submitToolResult = vi.fn();
  const control = vi.fn(async () => ({ released: true }));
  let access = "open";
  const asked = new Date("2026-12-28T03:00:00Z"), now = "Sunday, Dec 27, 2026, 7:00 PM (Pacific Time)";
  Object.assign(workforce, {
    store: { cafeAccess: async () => ({ state: access }), admitInput: async () => asked }, cafeZone: async () => "America/Los_Angeles",
    readConversation: async (_owner: unknown, _id: string, fn: Function) => fn(session, employee),
    nativeAppTools: async () => ({ desktop: { owner: control } }),
    submitOwnerInput: async (_owner: unknown, _employee: string, _id: string, fn: Function) => fn(employee, vi.fn()),
    verifyNativeSession: vi.fn(), agents: { session: async () => session, submitToolResult },
  });
  const owner = { businessId: "cafe", userId: "one" };
  const input = { callId: "call", action: { type: "release", lease: crypto.randomUUID(), text: "private" } };
  await expect(workforce.desktopRequest({ ...owner, userId: "two" }, "session", input)).rejects.toThrow();
  await expect(workforce.desktopRequest(owner, "session", { ...input, callId: "old" })).rejects.toThrow();
  await expect(workforce.desktopRequest(owner, "session", { action: input.action })).rejects.toThrow();
  expect(control).not.toHaveBeenCalled();
  // Given back without a word that it is done, the request still waits for the owner. So does one whose computer was turned off or erased.
  await workforce.desktopRequest(owner, "session", input);
  control.mockResolvedValueOnce({ stopped: true } as never).mockResolvedValueOnce({ forgotten: true } as never);
  await workforce.desktopRequest(owner, "session", { callId: "call", action: { type: "stop", lease: input.action.lease } });
  await workforce.desktopRequest(owner, "session", { callId: "call", action: { type: "forget" } });
  expect(submitToolResult).not.toHaveBeenCalled();
  control.mockClear();
  expect(await workforce.desktopRequest(owner, "session", { ...input, action: { ...input.action, done: true } })).toEqual({ released: true, done: true });
  expect(submitToolResult).toHaveBeenCalledWith("session", { turnId: "turn", callId: "call",
    output: JSON.stringify({ status: "control_returned" }) }, expect.any(String), expect.any(Function), now);
  expect(JSON.stringify(submitToolResult.mock.calls)).not.toContain("private");
  const start={action:{type:"start",url:"https://fixture.test",text:"private"}};
  await expect(workforce.desktopRequest(owner,"session",start)).rejects.toThrow();
  Object.assign(session,{required_actions:[],status:"idle"});
  await expect(workforce.desktopRequest({...owner,userId:"two"},"session",start)).rejects.toThrow();
  // A café whose access ended does not start its computer.
  access="ended";
  await expect(workforce.desktopRequest(owner,"session",start)).rejects.toMatchObject({status:403});
  access="open";
  expect(control).toHaveBeenCalledTimes(1);
  await workforce.desktopRequest(owner,"session",start);
  expect(control).toHaveBeenLastCalledWith({type:"reopen",url:"https://fixture.test"},"session");
  expect(submitToolResult).toHaveBeenCalledTimes(1);
  control.mockClear();
  // The employee's Ongoing work uses the same computer and handover (PR 163, F4).
  session.metadata.kind = "work";
  await workforce.desktopRequest(owner, "session", { action: { type: "view" } });
  expect(control).toHaveBeenLastCalledWith({ type: "view" }, "session");
  control.mockClear();
  Object.assign(session.metadata, { aicafe_archived: "true" });
  await expect(workforce.desktopRequest(owner, "session", { action: { type: "view" } })).rejects.toThrow();
  Object.assign(session.metadata, { aicafe_archived: undefined, kind: "peer" });
  await expect(workforce.desktopRequest(owner, "session", { action: { type: "view" } })).rejects.toThrow();
  expect(control).not.toHaveBeenCalled();
});

it("runs a command on the café computer and reports exit code, duration and output; a non-zero exit is a result", async () => {
  const agent = vi.fn(async (): Promise<Record<string, unknown>> => ({ exitCode: 0, durationMs: 12, cwd: "/home/tools/workspace", output: "1588225\n" }));
  const tools: EmployeeTools = { desktop: { agent, owner: vi.fn() }, releaseResponse: async r => r, profile: async () => ({}),
    coworkers: async () => [], messageCoworker: async () => ({}) };
  const client = new Client({ name: "shell-test", version: "1.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("https://fixture.test/mcp"), {
    fetch: async (url, init) => serveBusinessMcp(new Request(url, init), tools),
  }));
  try {
    const described = (await client.listTools()).tools.find(t => t.name === "shell")!;
    expect(described.description).not.toMatch(/\b(must|should|always|never|ask the owner|only when)\b/i);
    expect(described.description).toContain("/home/tools/workspace/uploads");
    const ran = await client.callTool({ name: "shell", arguments: { command: "python3 -c 'print(42925*37)'", timeout_seconds: 30 } });
    expect(agent).toHaveBeenCalledWith({ type: "shell", command: "python3 -c 'print(42925*37)'", timeout_seconds: 30 });
    expect(ran.isError).toBeFalsy();
    expect(ran.content).toEqual([{ type: "text", text: "Exit code 0.\n1588225\n" }]);
    expect(ran.structuredContent).toEqual({ exitCode: 0, durationMs: 12, cwd: "/home/tools/workspace" });
    agent.mockResolvedValueOnce({ exitCode: 2, durationMs: 3, cwd: "/home/tools/workspace", output: "x".repeat(10) + "\n…\n",
      outputBytes: 50_000, savedOutput: "/home/tools/workspace/.shell/a.log" });
    const long = await client.callTool({ name: "shell", arguments: { command: "make" } });
    expect(long.isError).toBeFalsy();
    expect((long.content as { text: string }[])[0].text).toContain("Exit code 2.\nOutput shortened; the whole output (50000 bytes) is in /home/tools/workspace/.shell/a.log.");
    agent.mockRejectedValueOnce(new Error("private detail"));
    const failed = await client.callTool({ name: "shell", arguments: { command: "ls" } });
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed.content)).not.toContain("private detail");
    // Whether a failed command may have run is said with it.
    expect(failed.structuredContent).toEqual({ begun: true });
    agent.mockRejectedValueOnce(new DesktopFailure("The café computer is still starting."));
    expect(await client.callTool({ name: "shell", arguments: { command: "ls" } })).toMatchObject({ isError: true, structuredContent: { begun: false } });
    agent.mockClear();
    expect((await client.callTool({ name: "shell", arguments: { command: "ls", timeout_seconds: 9999 } })).isError).toBe(true);
    expect(agent).not.toHaveBeenCalled();
  } finally { await client.close(); }
});

it("answers the waiting request with the owner's Allow, so the employee repeats the held send", async () => {
  const workforce = Object.create(Workforce.prototype) as Workforce;
  const employee = { id: "employee", authorized_by: "one" };
  const session = { id: "session", metadata: { kind: "conversation", requester: "one" },
    required_actions: [{ type: "function_call", name: "request_desktop_handoff", turn_id: "turn", call_id: "call" }] };
  const submitToolResult = vi.fn();
  const control = vi.fn(async () => ({ allowed: true }));
  const now = "Monday, Dec 28, 2026, 6:00 AM (Arabian Standard Time)";
  Object.assign(workforce, {
    store: { admitInput: async () => new Date("2026-12-28T03:00:00Z") }, cafeZone: async () => "Asia/Aden",
    readConversation: async (_owner: unknown, _id: string, fn: Function) => fn(session, employee),
    nativeAppTools: async () => ({ desktop: { owner: control } }),
    submitOwnerInput: async (_owner: unknown, _employee: string, _id: string, fn: Function) => fn(employee, vi.fn()),
    verifyNativeSession: vi.fn(), agents: { session: async () => session, submitToolResult },
  });
  const owner = { businessId: "cafe", userId: "one" };
  // Allow answers only the request it was shown on.
  await expect(workforce.desktopRequest(owner, "session", { action: { type: "allow" } })).rejects.toThrow();
  await expect(workforce.desktopRequest(owner, "session", { callId: "old", action: { type: "allow" } })).rejects.toThrow();
  expect(control).not.toHaveBeenCalled();
  expect(await workforce.desktopRequest(owner, "session", { callId: "call", action: { type: "allow" } })).toEqual({ allowed: true });
  expect(control).toHaveBeenCalledWith({ type: "allow" }, "session");
  expect(submitToolResult).toHaveBeenCalledWith("session", { turnId: "turn", callId: "call",
    output: JSON.stringify({ status: "allowed" }) }, expect.any(String), expect.any(Function), now);
  // Saying it is done answers the request without giving any page permission to send.
  control.mockClear();
  await expect(workforce.desktopRequest(owner, "session", { callId: "old", action: { type: "done" } })).rejects.toThrow();
  expect(await workforce.desktopRequest(owner, "session", { callId: "call", action: { type: "done" } })).toEqual({ done: true });
  expect(control).not.toHaveBeenCalled();
  expect(submitToolResult).toHaveBeenLastCalledWith("session", { turnId: "turn", callId: "call",
    output: JSON.stringify({ status: "done" }) }, expect.any(String), expect.any(Function), now);
});

it("answers everyone who waits for the same website with one sign-in, and nobody else", async () => {
  const workforce = Object.create(Workforce.prototype) as Workforce;
  const owner = { businessId: "cafe", userId: "one" }, shop = "https://shop.example/login";
  const request = (call_id: string, args: object) => ({ type: "function_call", name: "request_desktop_handoff", turn_id: "turn-" + call_id, call_id, arguments: JSON.stringify(args) });
  const session = (id: string, metadata: object, ...required_actions: object[]) => ({ id, metadata: { kind: "conversation", requester: "one", ...metadata }, required_actions });
  const waiting = () => [session("luna", {}, request("asked", { signIn: shop }), request("twice", { signIn: shop }), request("next", { signIn: "https://other.example" })),
    session("leo", { kind: "work" }, request("also", { signIn: "https://shop.example/account" })),
    session("maya", {}, request("elsewhere", { signIn: "https://pay.shop.example/login" })), session("alex", {}, request("before", { url: shop })),
    session("private", { requester: "two" }, request("theirs", { signIn: shop })), session("old", { aicafe_archived: "true" }, request("archived", { signIn: shop })),
    session("gone", {}, request("unreachable", { signIn: shop }))];
  let sessions = waiting();
  const submitToolResult = vi.fn(async (id: string, { callId }: { callId: string; output: string }) => {
    const answered = sessions.find(one => one.id === id)!;
    answered.required_actions = answered.required_actions.filter(action => (action as { call_id: string }).call_id !== callId);
  });
  const control = vi.fn(async (): Promise<object> => ({ signIn: "signed_in" }));
  const employee = { id: "employee", authorized_by: "one" };
  Object.assign(workforce, {
    store: { admitInput: async () => new Date("2026-12-28T03:00:00Z") }, cafeZone: async () => "America/Los_Angeles",
    readConversation: async (_owner: unknown, id: string, fn: Function) => { if (id === "gone") throw new Error("left the team"); return fn(sessions.find(one => one.id === id), employee); },
    nativeAppTools: async () => ({ desktop: { owner: control } }), signIn: control,
    submitOwnerInput: async (_owner: unknown, _employee: string, _id: string, fn: Function) => fn(employee, vi.fn()),
    verifyNativeSession: vi.fn(), agents: { session: async (id: string) => sessions.find(one => one.id === id), submitToolResult,
      sessionPage: async function* () { yield* [...sessions]; } },
  });
  const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
  const press = async (action: object) => {
    sessions = waiting(); submitToolResult.mockClear();
    const result = await workforce.desktopRequest(owner, "luna", { callId: "asked", action });
    return { result, answered: submitToolResult.mock.calls.map(([id, { callId, output }]) => [id, callId, JSON.parse(output)]) };
  };
  const also = [{ session: "luna", turnId: "turn-twice", callId: "twice" }, { session: "leo", turnId: "turn-also", callId: "also" }];
  const all = (output: object) => [["luna", "asked", output], ["luna", "twice", output], ["leo", "also", output]];
  try {
    // A conversation shows one request for the computer at a time.
    expect(requiredActions(waiting()[0] as never).approvals.map(approval => approval.id)).toEqual(["desktop:asked"]);
    expect(await press({ type: "signin", save: false, username: "orders@harborquay.test", password: "made-up" }))
      .toEqual({ result: { signIn: "signed_in", also }, answered: all({ status: "signed_in", site: "shop.example" }) });
    // So does every other answer to it: said to be done on the screen, or declined with a word.
    expect(await press({ type: "done" })).toEqual({ result: { done: true, also }, answered: all({ status: "done" }) });
    expect(await press({ type: "decline", note: "Use the other supplier" })).toEqual({ result: { declined: true, also }, answered: all({ status: "cancelled", ownerNote: "Use the other supplier" }) });
    // Letting a page send something is about that page. Nothing is answered while the website says no.
    control.mockResolvedValueOnce({ allowed: true });
    expect((await press({ type: "allow" })).answered).toEqual([["luna", "asked", { status: "allowed" }]]);
    control.mockResolvedValueOnce({ signIn: "refused" });
    expect(await press({ type: "signin", saved: true })).toEqual({ result: { signIn: "refused" }, answered: [] });
    // The owner has the screen open on another device: the card goes there, and the request waits.
    control.mockRejectedValueOnce(new DesktopFailure("The owner has private control of the computer."));
    expect(await press({ type: "signin", saved: true })).toEqual({ result: { locked: true }, answered: [] });
  } finally { quiet.mockRestore(); }
});

// OpenAI gives the model a tool's input form without any of its fields' descriptions once the form, in the keywords it
// keeps, is larger than about 5,000 bytes. Measured on real sessions; nothing in the listing or the call says so.
const kept = new Set(["type", "description", "enum", "items", "properties", "required", "additionalProperties", "anyOf", "minimum", "maximum"]);
function formBytes(schema: unknown) {
  const keep = (value: unknown): unknown => Array.isArray(value) ? value.map(keep) : !value || typeof value !== "object" ? value
    : Object.fromEntries(Object.entries(value).filter(([key]) => kept.has(key)).map(([key, child]) => [key, key === "properties"
      ? Object.fromEntries(Object.entries(child as object).map(([name, field]) => [name, keep(field)])) : keep(child)]));
  return Buffer.byteLength(JSON.stringify(keep(schema)));
}

it("keeps each of the app's own forms small enough that the model still reads what its fields mean", async () => {
  const unused = async () => ({});
  const tools: EmployeeTools = { releaseResponse: async (response: Response) => response, coworkers: async () => [], messageCoworker: unused, profile: unused,
    createImage: unused, reference: unused, presentationHistory: async () => [], knowledge: { discover: unused, remember: unused, revise: unused },
    desktop: { agent: unused, owner: unused } } as unknown as EmployeeTools;
  const client = new Client({ name: "form-size-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("https://fixture.test/mcp"), {
    fetch: async (url, options) => {
      const request = new Request(url, options);
      return request.method === "POST" ? serveBusinessMcp(request, tools) : new Response(null, { status: 405 });
    } }));
  try {
    const forms = [...(await client.listTools()).tools.map(tool => [tool.name, tool.inputSchema] as const),
      ...[promptUserTool, ...routineFunctions({ kind: "conversation" }), ...routineFunctions({ kind: "work" }), desktopHandoffTool, ...actionFunctions({ kind: "conversation" }, ["gmail", "instagram", "facebook", "aicafe"])].map(tool => [tool.name, tool.parameters] as const)];
    expect(forms.map(([name]) => name)).toEqual(expect.arrayContaining(["propose_plan", "remember_cafe_knowledge", "revise_cafe_knowledge", "render_spec", "prompt_user"]));
    expect(forms.filter(([, form]) => formBytes(form) > 4_900).map(([name, form]) => name + " " + formBytes(form))).toEqual([]);
  } finally { await client.close(); }
});

it("calls work interrupted only for a tool that does not say it only reads", async () => {
  const unused = async () => ({});
  const tools: EmployeeTools = { releaseResponse: async (response: Response) => response, coworkers: async () => [], messageCoworker: unused, profile: unused,
    createImage: unused, ownerPhotos: unused, reference: unused, presentationHistory: async () => [], knowledge: { discover: unused, remember: unused, revise: unused },
    toast: { locations: unused, read: unused }, desktop: { agent: unused, owner: unused } } as unknown as EmployeeTools;
  const client = new Client({ name: "interrupts-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("https://fixture.test/mcp"), {
    fetch: async (url, options) => {
      const request = new Request(url, options);
      return request.method === "POST" ? serveBusinessMcp(request, tools) : new Response(null, { status: 405 });
    } }));
  try {
    const listed = (await client.listTools()).tools;
    expect(listed.length).toBeGreaterThan(TOAST_LIVE_READ_OPERATIONS.length);
    expect(listed.filter(tool => interrupts(tool.name) !== (!tool.annotations?.readOnlyHint && !ownTools.has(tool.name))).map(tool => tool.name)).toEqual([]);
    expect(listed.filter(tool => interrupts(tool.name)).map(tool => tool.name).sort()).toEqual(["computer", "create_image", "shell"]);
  } finally { await client.close(); }
});

it("refuses a field a form does not have and names it, instead of saving the rest", async () => {
  const saved: unknown[] = [], save = async (...input: unknown[]) => { saved.push(input); return {}; };
  const tools: EmployeeTools = { releaseResponse: async (response: Response) => response, coworkers: async () => [], messageCoworker: save, profile: save,
    createImage: save, reference: save, knowledge: { discover: save, remember: save, revise: save } } as unknown as EmployeeTools;
  const client = new Client({ name: "form-field-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("https://fixture.test/mcp"), {
    fetch: async (url, options) => {
      const request = new Request(url, options);
      return request.method === "POST" ? serveBusinessMcp(request, tools) : new Response(null, { status: 405 });
    } }));
  const id = "00000000-0000-4000-8000-000000000001";
  const note = { subject: "Counter sign", topic: "Sales", lesson: "Sam puts up the sign", source: "Owner", effectiveFrom: "2026-12-24", kind: "decision" };
  const plan = { id, subject: "Counter sign", topic: "Sales", source: "Owner", problem: "No samosas were sold", aim: "Sell",
    doing: "Put up the sign", unit: "samosas", target: 1, due: 1_800_000_000, method: "Read the sales", who: "Sam", ownWork: false };
  try {
    // An employee who fills in a plan's goal on the form for notes hears that it is not there, so the goal is never lost unsaid.
    for (const [name, input, field] of [
      ["remember_cafe_knowledge", { id, ...note, review: { goal: "Sell at least 1 samosa" } }, "review"],
      ["revise_cafe_knowledge", { id, revision: 1, replacement: { ...note, review: {} } }, "review"],
      // What stands behind an entry is recorded by the app, never written by the employee.
      ["remember_cafe_knowledge", { id, ...note, evidence: { basis: [], proof: {} } }, "evidence"],
      ["propose_plan", { ...plan, direction: "at_least", budget: 5 }, "budget"],
      ["propose_plan", plan, "direction"],
      // A plan has one place for its days: with a second, a plan about tomorrow could not be decided today.
      ["propose_plan", { ...plan, direction: "at_least", effectiveFrom: "2026-12-24" }, "effectiveFrom"],
      // Somebody is always named, or said to be from outside, so an approved plan never tells nobody.
      ["propose_plan", { ...plan, direction: "at_least", who: undefined }, "who"],
      // It is always said whether this is only the employees' own work, which the owner is not asked about.
      ["propose_plan", { ...plan, direction: "at_least", ownWork: undefined }, "ownWork"],
      // The app writes the goal from its pieces: a whole sentence has no field that takes it.
      ["propose_plan", { ...plan, direction: "at_least", goal: "Sell at least 1 samosa on POS business date 20261224" }, "goal"],
      ["cafe_knowledge", { search: "sign", kind: "playbook" }, "kind"],
      ["universal_reference", { search: "samosa", country: "US" }, "country"],
      ["message_coworker", { employeeId: id, requestId: id, message: "Hello", image: id }, "image"],
      ["create_image", { description: "A counter sign", size: "A4" }, "size"],
      ["employee_profile", { refresh: true }, "refresh"],
    ] as const) {
      const refused = await client.callTool({ name, arguments: input });
      expect([name, refused.isError, JSON.stringify(refused.content).includes(field)]).toEqual([name, true, true]);
    }
    expect(saved).toEqual([]);
    expect((await client.callTool({ name: "remember_cafe_knowledge", arguments: { id, ...note } })).isError).toBeFalsy();
    expect((await client.callTool({ name: "propose_plan", arguments: { ...plan, direction: "at_least", unit: "cups of decaffeinated coffee sold before 11 AM" } })).isError).toBeFalsy();
    expect(saved).toHaveLength(2);
    expect(saved[1]).toMatchObject([id, { kind: "decision", ownWork: false, review: { aim: "Sell", unit: "cups of decaffeinated coffee sold before 11 AM", target: 1 } }]);
  } finally { await client.close(); }
});
