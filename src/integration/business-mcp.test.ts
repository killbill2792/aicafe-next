import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectLiveToast, serveBusinessMcp, ToolFailure, type EmployeeTools, type ToastLiveInput } from "./business-mcp";
import { encryptToken } from "./pos/security/tokenCrypto";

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
        operations: async () => ({ locations: ["fixture"], operations: ["orders/v2/ordersBulk"] }),
        read: async (input) => ({ source: "Live Toast API", input, payload: [{ guid: "fixture-order" }] }),
      },
      query, profile, lessons: async (search?: string) => search ? [{ topic: search }] : [],
      learn: async (_id, lesson) => lesson, revise: async (_id, revision) => ({ revision }),
      coworkers: async () => [], askCoworker: async () => ({ status: "idle" }),
      coworkerResult: async () => ({ status: "completed" }),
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
      const { tools: listed } = await client.listTools();
      expect(listed.map(({ name }) => name)).toEqual(expect.arrayContaining([
        "employee_profile", "employee_lessons", "ask_coworker", "present",
      ]));
      expect(listed.map(({ name }) => name)).not.toContain("query_business");
      const direct = await client.callTool({
        name: "query_business", arguments: { sql: "select * from restricted_replica_fixture" },
      });
      expect(direct).toMatchObject({ isError: true });
      expect(JSON.stringify(direct)).not.toContain("restricted-replica-sentinel");
      expect(listed.map(({name}) => name)).toEqual(expect.arrayContaining(["toast_operations","toast_read"]));
      expect(await client.callTool({name:"toast_read",arguments:{restaurantId:"00000000-0000-4000-8000-000000000001",operation:"orders/v2/ordersBulk"}}))
        .toMatchObject({content:[{type:"text",text:expect.stringContaining("fixture-order")}]});
      expect(query).not.toHaveBeenCalled();
      expect(await client.callTool({ name: "employee_lessons", arguments: { search: 'oat "milk recipe"' } })).toMatchObject({
        content: [{ type: "text", text: JSON.stringify([{ topic: 'oat "milk recipe"' }]) }],
      });
      expect(await client.callTool({ name: "employee_lessons", arguments: {} })).toMatchObject({
        content: [{ type: "text", text: "[]" }],
      });
      expect(await client.callTool({ name: "employee_profile" })).toMatchObject({
        content: [{ type: "text", text: expect.stringContaining("Luna") }],
      });
      profileFailure = "unavailable";
      expect(await client.callTool({ name: "employee_profile" })).toMatchObject({ isError: true });
      for (const [kind, expected, code] of [["capacity", "capacity is temporarily exhausted", "53300"], ["timeout", "service timed out", "ETIMEDOUT"], ["canceled", "statement was canceled", "57014"]]) {
        profileFailure = kind;
        const failure = await client.callTool({ name: "employee_profile" });
        expect(failure).toMatchObject({ isError: true, content: [{ type: "text", text: expect.stringContaining(expected) }] });
        expect(JSON.stringify(failure)).toContain(code);
        expect(JSON.stringify(failure)).toContain("Retryability:");
        expect(JSON.stringify(failure)).not.toMatch(/secret-role|private-host|continue independent work|Do not repeat|before retrying/i);
      }
      // `present` publishes Assistant UI's generative UI vocabulary, with its recursive children intact.
      const present = listed.find(({ name }) => name === "present")!;
      const schema = JSON.stringify(present.inputSchema);
      for (const component of ["Card", "Chart", "Table", "Form", "Button", "Document"]) expect(schema).toContain(`"${component}"`);
      expect(schema).toContain("$ref");
      const tree = { _type: "Card", title: "This week", children: [
        { _type: "Fact", label: "Net sales", value: "$2,370" },
        { _type: "Chart", variant: "bar", data: [{ label: "Mon", value: 4 }, { label: "Tue", value: 6 }] },
      ] };
      expect(await client.callTool({ name: "present", arguments: tree })).toMatchObject({ content: [{ type: "text", text: "Shown to the owner." }] });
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
    {business_id:alder,restaurant_guid:restaurantId,verified_at:"2026-12-01T00:00:00Z"},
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
            selections:[{guid:"selection-"+page+"-"+index,quantity:1,amount:12.5}],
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
      if(disconnectOnRead)credentials.state="disconnected";
      return Response.json({
        guid:entityId,entityType:"Order",businessDate:20261201,checks:[{paymentStatus:"OPEN"}],
        clientSecret:"must-not-leave-connector",
      });
    }
    expect(url.origin).toBe("https://supabase.fixture.test");
    const business=url.searchParams.get("business_id");
    const restaurant=url.searchParams.get("restaurant_guid");
    if(url.pathname.endsWith("/toast_location_mappings")){
      const rows=locations.filter(row=>business==="eq."+row.business_id&&(!restaurant||restaurant==="eq."+row.restaurant_guid));
      return Response.json(rows);
    }
    if(url.pathname.endsWith("/toast_api_credentials"))
      return Response.json(business==="eq."+alder&&credentials.state!=="disconnected"?[credentials]:[]);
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
  const archiveQuery=vi.fn(async()=>({}));
  const empty=async()=>({});
  const employee={
    releaseResponse:async(response:Response)=>response,
    query:archiveQuery,profile:empty,lessons:empty,learn:empty,revise:empty,
    coworkers:empty,askCoworker:empty,coworkerResult:empty,
  } satisfies EmployeeTools & { query: typeof archiveQuery };
  async function callToastWire(toast:EmployeeTools["toast"],name:"toast_operations"|"toast_read",args?:ToastLiveInput){
    const request=new Request("https://fixture.test/mcp",{
      method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args??{}}}),
    });
    const response=await serveBusinessMcp(request,{...employee,toast});
    expect(response.status).toBe(200);
    const {result}=await response.json();
    return result;
  }
  async function callToast(toast:EmployeeTools["toast"],name:"toast_operations"|"toast_read",args?:ToastLiveInput){
    const result=await callToastWire(toast,name,args);
    return result.isError?{error:result.content[0].text}:JSON.parse(result.content[0].text);
  }
  const order={restaurantId,operation:"orders/v2/orders/{guid}",entityId};
  const path="/orders/v2/orders/"+entityId;
  const discovery=await callToast(alderTools,"toast_operations");
  expect(discovery).toMatchObject({
    locations:[{restaurant_guid:restaurantId}],
    operations:expect.arrayContaining([expect.objectContaining({operation:order.operation})]),
  });
  expect(discovery).not.toMatchObject({operations:expect.arrayContaining([
    expect.objectContaining({operation:"restaurant-availability/v1/availability"}),
  ])});
  expect(await callToast(birchTools,"toast_operations")).toMatchObject({locations:[],operations:[]});
  expect(await callToast(alderTools,"toast_read",{...order,restaurantId:birchLocation}))
    .toEqual({error:expect.stringContaining("unauthorized_location")});
  expect(await callToast(alderTools,"toast_read",{restaurantId,operation:"ordermgmt-config/v1/published/orderingSchedule"}))
    .toEqual({error:expect.stringContaining("missing_permissions")});
  expect(providerRequests).toEqual([]);
  const live=await callToast(alderTools,"toast_read",order);
  expect(live.source).toBe("Live Toast API");
  expect(live.payload).toEqual({guid:entityId,entityType:"Order",businessDate:20261201,checks:[{paymentStatus:"OPEN"}]});
  expect(providerRequests).toEqual([path,"/authentication/v1/authentication/login",path]);
  rotateOnRead=true;
  expect(await callToast(alderTools,"toast_read",order)).toEqual({error:expect.stringContaining("authorization_changed")});
  expect(providerRequests.slice(3)).toEqual([path]);
  expect(await callToast(alderTools,"toast_read",order)).toMatchObject({source:"Live Toast API"});

  const bulkInput:ToastLiveInput={
    restaurantId,operation:"orders/v2/ordersBulk",
    query:{businessDate:"20261201",page:"1",pageSize:"100"},
  };
  const bulkFirstWire=await callToastWire(alderTools,"toast_read",bulkInput);
  const bulkFirst=bulkFirstWire.structuredContent as {
    nextPageQuery:Record<string,string>|null;nextPageToken:string|null;hasMore:boolean;payload:unknown[];
  };
  expect(bulkFirst).toMatchObject({
    nextPageQuery:{businessDate:"20261201",page:"2",pageSize:"100"},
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

  const bulkSecondWire=await callToastWire(alderTools,"toast_read",{
    ...bulkInput,query:bulkFirst.nextPageQuery!,
  });
  const bulkSecond=bulkSecondWire.structuredContent as {
    nextPageQuery:Record<string,string>|null;nextPageToken:string|null;hasMore:boolean;payload:unknown[];
  };
  expect(bulkSecond.payload).toHaveLength(100);
  expect(bulkSecond).toMatchObject({nextPageQuery:null,nextPageToken:null,hasMore:false});
  const bulkSecondText=bulkSecondWire.content[0].text;
  expect(Buffer.byteLength(bulkSecondText)).toBeGreaterThan(116_000);
  expect(bulkSecondText).toBe(JSON.stringify(bulkSecond));
  expect(JSON.parse(bulkSecondText)).toEqual(bulkSecond);
  expect(providerRequestUrls).toContain("/orders/v2/ordersBulk?businessDate=20261201&page=1&pageSize=100");
  expect(providerRequestUrls).toContain("/orders/v2/ordersBulk?businessDate=20261201&page=2&pageSize=100");

  const menuFirst=await callToast(alderTools,"toast_read",{restaurantId,operation:"config/v2/menuItems"});
  expect(menuFirst).toMatchObject({nextPageToken:"synthetic+/menu-page-2==",nextPageQuery:null,hasMore:true});
  const menuSecond=await callToast(alderTools,"toast_read",{
    restaurantId,operation:"config/v2/menuItems",query:{pageToken:menuFirst.nextPageToken},
  });
  expect(menuSecond).toMatchObject({
    nextPageToken:null,nextPageQuery:null,hasMore:false,payload:[{guid:"menu-page-2"}],
  });
  expect(providerRequestUrls).toContain("/config/v2/menuItems?pageToken=synthetic%2B%2Fmenu-page-2%3D%3D");

  disconnectOnRead=true;
  expect(await callToast(alderTools,"toast_read",order)).toEqual({error:expect.stringContaining("not_configured")});
  expect(await callToast(alderTools,"toast_operations")).toMatchObject({locations:[],operations:[]});
  expect(await callToast(alderTools,"toast_read",order)).toEqual({error:expect.stringContaining("not_configured")});
  expect(providerRequests).toHaveLength(10);
  expect(archiveQuery).not.toHaveBeenCalled();
}, 30_000);
