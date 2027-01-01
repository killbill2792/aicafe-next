import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import type { AgentToolParam } from "openai/resources/beta/agents";

const origin = "https://backend.composio.dev";
const api = origin + "/api/v3.1";
const nativeId = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
/** The documented provider endpoint is deterministic for a verified session ID. */
export function composioRuntimeEndpoint(id:string) {
  return "https://app.composio.dev/tool_router/v3/"+nativeId.parse(id)+"/mcp";
}
/** Runs one tool of a verified session. */
export type Run = (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
/** Whose account it is, as its owner knows it. */
export type SocialAccount = { id: string; label: string; username?: string };
export type SocialPost = { photos: string[]; text: string };
/** What one service adds to the connection they share: its tools, and how it names an account, posts and answers a comment.
 * Each write returns the ID the service gave it. */
export type Toolkit = {
  slug: string; name: string;
  /** Every tool the hosted session keeps. Employees get only the `reads`; writes run on the owner's yes. */
  tools: readonly string[]; reads: readonly string[];
  account(run: Run): Promise<SocialAccount>;
  /** The customer's words, when the comment is on this account's own post. */
  comment(run: Run, account: SocialAccount, postId: string, commentId: string): Promise<string | undefined>;
  reply(run: Run, account: SocialAccount, commentId: string, text: string): Promise<string>;
  /** Hands over the photos where that is a step of its own. Nobody sees anything yet. */
  prepare?(run: Run, account: SocialAccount, post: SocialPost): Promise<string>;
  publish(run: Run, account: SocialAccount, post: SocialPost, prepared?: string): Promise<string>;
  /** What came back on one of the account's posts, where the app can read that. */
  engagement?(run: Run, account: SocialAccount, postId: string): Promise<{ likes: number | undefined; comments: number; answered: number; unverifiedAnswers?: number; averageMinutes: number | undefined }>;
};
export const toolkitLabel = (toolkit: Pick<Toolkit, "slug">) => "composio_" + toolkit.slug;
const account = z.object({
  id: nativeId, user_id: z.string(), status: z.string(),
  toolkit: z.object({ slug: z.string() }),
  auth_config: z.object({ is_composio_managed: z.literal(true), is_disabled: z.boolean().optional() }),
  is_disabled: z.boolean().optional(),
  experimental: z.object({ account_type: z.literal("PRIVATE") }).optional(),
});
const session = z.object({ session_id: nativeId });
const runtimeSession = session.extend({
  mcp:z.object({type:z.literal("http"),url:z.url()}),
  config:z.object({
    user_id:z.string(), toolkits:z.object({enabled:z.array(z.string())}),
    connected_accounts:z.record(z.string(),z.array(z.string())),
    instant:z.literal(false),
    manage_connections:z.object({enabled:z.literal(false)}),
    tools:z.record(z.string(),z.object({enabled:z.array(z.string())})),
    workbench:z.object({enable:z.literal(false)}),
    proxy_execute:z.object({enable:z.literal(false)}),
    search:z.object({enable:z.literal(false)}),
    execute:z.object({enable_multi_execute:z.literal(false)}),
    preload:z.object({tools:z.array(z.string())}),
  }),
});
const link = z.object({ connected_account_id: nativeId, redirect_url: z.url() });
const completion = z.object({ connected_account_id: nativeId, toolkit_slug: z.string() });
const equal = (a:readonly string[],b:readonly string[]) => a.length===b.length && [...a].sort().every((v,i)=>v===[...b].sort()[i]);

export class ComposioError extends Error {
  constructor(readonly stage: string, readonly status?: number) {
    super("The connection could not be confirmed. Try again.");
  }
}

/** Composio owns OAuth, tokens, tool schemas and execution. Project credentials
 * never enter the browser, agent instructions, a reusable agent, or the DB. */
export class Composio {
  constructor(readonly toolkit: Toolkit, private readonly key: string, private readonly fetchFn: typeof fetch = fetch,
    private readonly verifiedCallbackUrl?: string) {}

  /** Deployment attestation: enable new consent only after the operator has
   * configured Composio's project-wide OAuth callback verifier at this URL.
   * Existing account readback/revocation must not depend on this setting. */
  get authorizationReady() {
    if(!this.verifiedCallbackUrl)return false;
    try {
      const url=new URL(this.verifiedCallbackUrl);
      return url.protocol==="https:"&&!url.username&&!url.password&&!url.search&&!url.hash&&
        url.pathname==="/api/workspace/instagram/callback"&&url.toString()===this.verifiedCallbackUrl;
    } catch {return false;}
  }
  private async send(path:string,method:string,body?:object) {
    return this.fetchFn(api+path,{
      method,headers:{"x-api-key":this.key,...(body?{"Content-Type":"application/json"}:{})},
      ...(body?{body:JSON.stringify(body)}:{}),cache:"no-store",redirect:"error",
    }).catch(()=>{throw new ComposioError("network");});
  }
  private async request<T>(path:string,method:string,schema:z.ZodType<T>,body?:object):Promise<T> {
    const response=await this.send(path,method,body);
    if(!response.ok)throw new ComposioError("provider",response.status);
    const parsed=schema.safeParse(await response.json().catch(()=>null));
    if(!parsed.success)throw new ComposioError("response");
    return parsed.data;
  }
  async start(userId:string,callbackUrl:string) {
    if(!this.authorizationReady||callbackUrl!==this.verifiedCallbackUrl)throw new ComposioError("callback-verifier");
    const created=await this.request("/tool_router/session","POST",session,{
      user_id:userId,toolkits:{enable:[this.toolkit.slug]},instant:false,
      manage_connections:{enable:true,enable_connection_removal:false},
      workbench:{enable:false},proxy_execute:{enable:false},search:{enable:false},
    });
    const result=await this.request("/tool_router/session/"+created.session_id+"/link","POST",link,{toolkit:this.toolkit.slug,callback_url:callbackUrl});
    const url=new URL(result.redirect_url);
    if(url.protocol!=="https:"||!["app.composio.dev","connect.composio.dev"].includes(url.hostname)||
       url.username||url.password||url.port||!url.pathname.startsWith("/link/"))throw new ComposioError("link");
    // Verify the provider selected managed OAuth and the exact private account
    // BEFORE letting the owner visit consent; no custom-auth fallback.
    const status=await this.accountStatus(userId,result.connected_account_id);
    if(!status||status==="ACTIVE"||status==="REVOKED")throw new ComposioError("pending-account");
    return {id:result.connected_account_id,url:url.toString()};
  }
  async complete(userId:string,sessionUri:string,expectedId:string) {
    const result=await this.request("/connected_accounts/complete_auth","POST",completion,{user_id:userId,session_uri:sessionUri});
    if(result.toolkit_slug.toLowerCase()!==this.toolkit.slug||result.connected_account_id!==expectedId)throw new ComposioError("identity");
    if(!await this.confirm(userId,expectedId))throw new ComposioError("inactive");
  }
  async accountStatus(userId:string,id:string) {
    const safe=nativeId.parse(id);
    const response=await this.send("/connected_accounts/"+safe,"GET");
    if(response.status===404)return undefined;
    if(!response.ok)throw new ComposioError("provider",response.status);
    const result=account.safeParse(await response.json().catch(()=>null));
    if(!result.success||result.data.id!==safe||result.data.user_id!==userId||
       result.data.toolkit.slug.toLowerCase()!==this.toolkit.slug)throw new ComposioError("identity");
    const a=result.data;
    return a.is_disabled||a.auth_config.is_disabled ? "DISABLED" : a.status;
  }
  async confirm(userId:string,id:string) {return await this.accountStatus(userId,id)==="ACTIVE";}

  async revoke(userId:string,id:string) {
    const status=await this.accountStatus(userId,id);
    if(!status||status==="REVOKED")return;
    // A provider-native pending/expired connection is removed, not reauthorized.
    // For active grants first try the provider revocation; where unsupported,
    // use the native delete that invalidates all Composio access to the account.
    if(status==="ACTIVE") {
      const result=await this.send("/connected_accounts/"+nativeId.parse(id)+"/revoke","POST");
      if(!result.ok&&![400,409].includes(result.status))throw new ComposioError("revoke",result.status);
      const after=await this.accountStatus(userId,id);
      if(!after||after==="REVOKED")return;
      if(result.ok)throw new ComposioError("revoke-confirmation");
    }
    const removed=await this.send("/connected_accounts/"+nativeId.parse(id)+"?revoke_on_delete=true","DELETE");
    if(!removed.ok&&removed.status!==404)throw new ComposioError("delete",removed.status);
    if(await this.accountStatus(userId,id)!==undefined)throw new ComposioError("revoke-confirmation");
  }

  private verifiedSession(result:z.infer<typeof runtimeSession>,userId:string,accountId:string,expectedId?:string) {
    const c=result.config,u=new URL(result.mcp.url),{slug,tools,reads}=this.toolkit;
    // Only the provider's documented hosted session URL, with exact session
    // identity, may receive its project key. Never forward to a redirect or
    // an arbitrary host returned by a model/browser.
    if(u.toString()!==composioRuntimeEndpoint(result.session_id)||expectedId&&expectedId!==result.session_id||
       c.user_id!==userId||!equal(c.toolkits.enabled,[slug])||
       Object.keys(c.connected_accounts).length!==1||!equal(c.connected_accounts[slug]??[],[accountId])||
       Object.keys(c.tools).length!==1||!equal(c.tools[slug]?.enabled??[],tools)||
       !equal(c.preload.tools,tools))throw new ComposioError("session-scope");
    const tool:Extract<AgentToolParam,{type:"mcp"}>={
      type:"mcp",server_label:toolkitLabel(this.toolkit),connection_origin:"service",required:false,
      transport:{type:"http",server_url:u.toString(),headers:{"x-api-key":this.key}},
      allowed_tools:[...reads],
      request_metadata:{aicafe_external_ref:result.session_id},
    };
    return {id:result.session_id,endpoint:u.toString(),tool};
  }
  async createRuntime(userId:string,accountId:string) {
    if(!await this.confirm(userId,accountId))throw new ComposioError("inactive");
    const {slug,tools}=this.toolkit;
    const result=await this.request("/tool_router/session","POST",runtimeSession,{
      user_id:userId,toolkits:{enable:[slug]},connected_accounts:{[slug]:[accountId]},instant:false,
      tools:{[slug]:{enable:[...tools]}},preload:{tools:[...tools]},
      manage_connections:{enable:false},workbench:{enable:false},proxy_execute:{enable:false},
      search:{enable:false},execute:{enable_multi_execute:false},
    });
    return this.verifiedSession(result,userId,accountId);
  }
  async runtime(userId:string,accountId:string,id:string) {
    const result=await this.request("/tool_router/session/"+nativeId.parse(id),"GET",runtimeSession);
    return this.verifiedSession(result,userId,accountId,id);
  }
  get deliveryOrigin() {
    return this.authorizationReady ? new URL(this.verifiedCallbackUrl!).origin : undefined;
  }

  // Connect only to the verified provider session. Never trust a returned
  // redirect with the project key or retry a potentially accepted write.
  async execute(sessionId:string,name:string,args:Record<string,unknown>) {
    const endpoint=composioRuntimeEndpoint(sessionId);
    const transport=new StreamableHTTPClientTransport(new URL(endpoint),{
      requestInit:{headers:{"x-api-key":this.key},redirect:"error"},
      fetch:async(url,init)=>{
        if(String(url)!==endpoint)throw new ComposioError("session-scope");
        return this.fetchFn(url,{...init,redirect:"error",cache:"no-store"});
      },
    });
    const client=new Client({name:"aicafe-owner",version:"1.0.0"});
    try {
      await client.connect(transport);
      const result=await client.callTool({name,arguments:args});
      if(result.isError)throw new ComposioError("operation");
      const parsed=z.object({structuredContent:z.unknown().optional(),content:z.array(z.unknown())}).parse(result);
      const first=z.object({type:z.literal("text"),text:z.string()}).safeParse(parsed.content[0]);
      const payload=parsed.structuredContent??(first.success?JSON.parse(first.data.text):undefined);
      const envelope=z.object({successful:z.literal(true),data:z.unknown()}).parse(payload);
      return z.record(z.string(),z.unknown()).parse(typeof envelope.data==="string"?JSON.parse(envelope.data):envelope.data);
    } finally { await client.close().catch(()=>{}); }
  }

  /** The tools of one verified session, for what its toolkit does with them. */
  run(sessionId:string):Run {return (name,args)=>this.execute(sessionId,name,args);}

  async deleteRuntime(userId:string,accountId:string,id:string) {
    const existing=await this.runtime(userId,accountId,id).catch(e=>{
      if(e instanceof ComposioError&&e.status===404)return undefined;
      throw e;
    });
    if(!existing)return;
    const result=await this.send("/tool_router/session/"+nativeId.parse(id),"DELETE");
    if(!result.ok&&result.status!==404)throw new ComposioError("delete-session",result.status);
    const verify=await this.send("/tool_router/session/"+nativeId.parse(id),"GET");
    if(verify.status!==404)throw new ComposioError("delete-session-confirmation",verify.status);
  }
}
