import {describe,expect,it,vi} from "vitest";
import {ComposioInstagram,instagramReads,instagramTools} from "./composio-instagram";
const user="aicafe:owner",callback="https://cafe.test/api/workspace/instagram/callback";
const account={id:"ca_test",user_id:user,status:"ACTIVE",toolkit:{slug:"instagram"},auth_config:{is_composio_managed:true},experimental:{account_type:"PRIVATE"}};
const endpoint="https://app.composio.dev/tool_router/v3/trs_runtime/mcp";
const native={session_id:"trs_runtime",mcp:{type:"http",url:endpoint},config:{
  user_id:user,toolkits:{enabled:["instagram"]},connected_accounts:{instagram:["ca_test"]},instant:false,
  manage_connections:{enabled:false},tools:{instagram:{enabled:[...instagramTools]}},workbench:{enable:false},
  proxy_execute:{enable:false},search:{enable:false},execute:{enable_multi_execute:false},preload:{tools:[...instagramTools]},
}};
describe("Composio managed Instagram",()=>{
  it("blocks new links until the exact project verifier is configured, without disabling revocation",async()=>{
    const f=vi.fn<typeof fetch>().mockResolvedValue(Response.json({...account,status:"REVOKED"}));
    const unconfigured=new ComposioInstagram("fixture-key",f);
    expect(unconfigured.authorizationReady).toBe(false);
    await expect(unconfigured.start(user,callback)).rejects.toThrow("could not be confirmed");
    expect(f).not.toHaveBeenCalled();
    await unconfigured.revoke(user,"ca_test");
    expect(f).toHaveBeenCalledTimes(1);
    f.mockClear();
    const configured=new ComposioInstagram("fixture-key",f,callback);
    expect(configured.authorizationReady).toBe(true);
    await expect(configured.start(user,"https://other.test/api/workspace/instagram/callback")).rejects.toThrow("could not be confirmed");
    expect(f).not.toHaveBeenCalled();
  });
  it("verifies managed private consent and exact callback account",async()=>{
    const fetchFn=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({session_id:"trs_link"}))
      .mockResolvedValueOnce(Response.json({connected_account_id:"ca_test",redirect_url:"https://connect.composio.dev/link/lt_test"}))
      .mockResolvedValueOnce(Response.json({...account,status:"INITIATED"}))
      .mockResolvedValueOnce(Response.json({connected_account_id:"ca_test",toolkit_slug:"instagram"}))
      .mockResolvedValueOnce(Response.json({...account,state:{val:{access_token:"never-return-this"}}}));
    const provider=new ComposioInstagram("fixture-key",fetchFn,callback);
    expect(await provider.start(user,callback)).toEqual({id:"ca_test",url:"https://connect.composio.dev/link/lt_test"});
    expect(JSON.parse(String(fetchFn.mock.calls[0][1]?.body))).toMatchObject({user_id:user,toolkits:{enable:["instagram"]},instant:false,proxy_execute:{enable:false}});
    expect(JSON.parse(String(fetchFn.mock.calls[1][1]?.body))).toEqual({toolkit:"instagram",callback_url:callback});
    await provider.complete(user,"opaque-verifier","ca_test");
    expect(JSON.parse(String(fetchFn.mock.calls[3][1]?.body))).toEqual({user_id:user,session_uri:"opaque-verifier"});
    expect(fetchFn.mock.calls.every(([,init])=>new Headers(init?.headers).get("x-api-key")==="fixture-key")).toBe(true);
  });
  it.each([{user_id:"another-owner"},{toolkit:{slug:"facebook"}},{auth_config:{is_composio_managed:false}},{experimental:{account_type:"SHARED"}}])("rejects unapproved account identity or auth",async change=>{
    const provider=new ComposioInstagram("fixture-key",vi.fn<typeof fetch>().mockResolvedValue(Response.json({...account,...change})));
    await expect(provider.confirm(user,"ca_test")).rejects.toThrow("could not be confirmed");
  });
  it("rejects foreign link and runtime endpoints",async()=>{
    const link=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({session_id:"trs_link"}))
      .mockResolvedValueOnce(Response.json({connected_account_id:"ca_test",redirect_url:"https://not-composio.example/link/lt_test"}));
    await expect(new ComposioInstagram("fixture-key",link,callback).start(user,callback)).rejects.toThrow("could not be confirmed");
    expect(link).toHaveBeenCalledTimes(2);
    const f=vi.fn<typeof fetch>().mockResolvedValue(Response.json({...native,mcp:{type:"http",url:"https://wrong.example/trs_runtime/mcp"}}));
    await expect(new ComposioInstagram("fixture-key",f).runtime(user,"ca_test","trs_runtime")).rejects.toThrow("could not be confirmed");
  });
  it("pins a native hosted session to the exact private account and direct tools",async()=>{
    const f=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(account)).mockResolvedValueOnce(Response.json(native))
      .mockResolvedValueOnce(Response.json(native));
    const provider=new ComposioInstagram("fixture-key",f);
    const runtime=await provider.createRuntime(user,"ca_test");
    expect(runtime.id).toBe("trs_runtime");
    expect(instagramReads).not.toContain("INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH");
    expect(instagramReads).not.toContain("INSTAGRAM_POST_IG_COMMENT_REPLIES");
    expect(runtime.tool).toMatchObject({server_label:"composio_instagram",transport:{server_url:endpoint,headers:{"x-api-key":"fixture-key"}},allowed_tools:instagramReads});
    expect(JSON.parse(String(f.mock.calls[1][1]?.body))).toMatchObject({connected_accounts:{instagram:["ca_test"]},instant:false,
      manage_connections:{enable:false},proxy_execute:{enable:false},execute:{enable_multi_execute:false}});
    expect(await provider.runtime(user,"ca_test",runtime.id)).toEqual(runtime);
  });
  it.each([{connected_accounts:{instagram:["another-account"]}},{user_id:"another-owner"},{proxy_execute:{enable:true}},
    {toolkits:{enabled:["instagram","facebook"]}},{tools:{instagram:{enabled:["INSTAGRAM_DELETE_COMMENT"]}}}])("rejects broadened runtime scope",async change=>{
    const f=vi.fn<typeof fetch>().mockResolvedValue(Response.json({...native,config:{...native.config,...change}}));
    await expect(new ComposioInstagram("fixture-key",f).runtime(user,"ca_test","trs_runtime")).rejects.toThrow("could not be confirmed");
  });
  it("retries an already-revoked native account without repeating an effect",async()=>{
    const f=vi.fn<typeof fetch>().mockResolvedValue(Response.json({...account,status:"REVOKED"}));
    await new ComposioInstagram("fixture-key",f).revoke(user,"ca_test");
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("revokes and verifies the exact account, or deletes when unsupported",async()=>{
    const f=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(account)).mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({...account,status:"REVOKED"}));
    await new ComposioInstagram("fixture-key",f).revoke(user,"ca_test");
    expect(f.mock.calls[1][0]).toBe("https://backend.composio.dev/api/v3.1/connected_accounts/ca_test/revoke");
    const unsupported=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(account)).mockResolvedValueOnce(new Response(null,{status:400}))
      .mockResolvedValueOnce(Response.json(account)).mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(new Response(null,{status:404}));
    await new ComposioInstagram("fixture-key",unsupported).revoke(user,"ca_test");
    expect(unsupported.mock.calls[3][1]?.method).toBe("DELETE");
  });
});
