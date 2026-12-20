import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import type { AgentToolParam } from "openai/resources/beta/agents";

const origin = "https://backend.composio.dev";
const api = origin + "/api/v3.1";
const toolkit = "instagram";
const nativeId = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
export const instagramLabel = "composio_instagram";
/** The documented provider endpoint is deterministic for a verified session ID. */
export function instagramRuntimeEndpoint(id:string) {
  return "https://app.composio.dev/tool_router/v3/"+nativeId.parse(id)+"/mcp";
}
export const instagramTools = [
  "INSTAGRAM_GET_USER_INFO", "INSTAGRAM_GET_USER_INSIGHTS", "INSTAGRAM_GET_IG_MEDIA_INSIGHTS",
  "INSTAGRAM_GET_IG_USER_MEDIA", "INSTAGRAM_GET_IG_MEDIA", "INSTAGRAM_GET_IG_MEDIA_CHILDREN",
  "INSTAGRAM_GET_IG_USER_STORIES", "INSTAGRAM_GET_IG_USER_TAGS", "INSTAGRAM_GET_IG_USER_CONTENT_PUBLISHING_LIMIT",
  "INSTAGRAM_POST_IG_USER_MEDIA", "INSTAGRAM_CREATE_CAROUSEL_CONTAINER", "INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH",
  "INSTAGRAM_LIST_ALL_CONVERSATIONS", "INSTAGRAM_LIST_ALL_MESSAGES", "INSTAGRAM_GET_CONVERSATION",
  "INSTAGRAM_SEND_TEXT_MESSAGE", "INSTAGRAM_SEND_IMAGE", "INSTAGRAM_GET_IG_MEDIA_COMMENTS",
  "INSTAGRAM_GET_IG_COMMENT_REPLIES", "INSTAGRAM_POST_IG_COMMENT_REPLIES", "INSTAGRAM_POST_IG_USER_MENTIONS",
] as const;
// The hosted session keeps its provider-verified toolkit. Only reads are
// exposed to employees. Writes run through the current owner's approval.
export const instagramReads=instagramTools.filter(name=>name.startsWith("INSTAGRAM_GET_") || name.startsWith("INSTAGRAM_LIST_"));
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

export class InstagramProviderError extends Error {
  constructor(readonly stage: string, readonly status?: number) {
    super("Instagram connection could not be confirmed. Try again.");
  }
}

/** Composio owns OAuth, tokens, tool schemas and execution. Project credentials
 * never enter the browser, agent instructions, a reusable agent, or the DB. */
export class ComposioInstagram {
  constructor(private readonly key: string, private readonly fetchFn: typeof fetch = fetch,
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
    }).catch(()=>{throw new InstagramProviderError("network");});
  }
  private async request<T>(path:string,method:string,schema:z.ZodType<T>,body?:object):Promise<T> {
    const response=await this.send(path,method,body);
    if(!response.ok)throw new InstagramProviderError("provider",response.status);
    const parsed=schema.safeParse(await response.json().catch(()=>null));
    if(!parsed.success)throw new InstagramProviderError("response");
    return parsed.data;
  }
  async start(userId:string,callbackUrl:string) {
    if(!this.authorizationReady||callbackUrl!==this.verifiedCallbackUrl)throw new InstagramProviderError("callback-verifier");
    const created=await this.request("/tool_router/session","POST",session,{
      user_id:userId,toolkits:{enable:[toolkit]},instant:false,
      manage_connections:{enable:true,enable_connection_removal:false},
      workbench:{enable:false},proxy_execute:{enable:false},search:{enable:false},
    });
    const result=await this.request("/tool_router/session/"+created.session_id+"/link","POST",link,{toolkit,callback_url:callbackUrl});
    const url=new URL(result.redirect_url);
    if(url.protocol!=="https:"||!["app.composio.dev","connect.composio.dev"].includes(url.hostname)||
       url.username||url.password||url.port||!url.pathname.startsWith("/link/"))throw new InstagramProviderError("link");
    // Verify the provider selected managed OAuth and the exact private account
    // BEFORE letting the owner visit consent; no custom-auth fallback.
    const status=await this.accountStatus(userId,result.connected_account_id);
    if(!status||status==="ACTIVE"||status==="REVOKED")throw new InstagramProviderError("pending-account");
    return {id:result.connected_account_id,url:url.toString()};
  }
  async complete(userId:string,sessionUri:string,expectedId:string) {
    const result=await this.request("/connected_accounts/complete_auth","POST",completion,{user_id:userId,session_uri:sessionUri});
    if(result.toolkit_slug.toLowerCase()!==toolkit||result.connected_account_id!==expectedId)throw new InstagramProviderError("identity");
    if(!await this.confirm(userId,expectedId))throw new InstagramProviderError("inactive");
  }
  async accountStatus(userId:string,id:string) {
    const safe=nativeId.parse(id);
    const response=await this.send("/connected_accounts/"+safe,"GET");
    if(response.status===404)return undefined;
    if(!response.ok)throw new InstagramProviderError("provider",response.status);
    const result=account.safeParse(await response.json().catch(()=>null));
    if(!result.success||result.data.id!==safe||result.data.user_id!==userId||
       result.data.toolkit.slug.toLowerCase()!==toolkit)throw new InstagramProviderError("identity");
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
      if(!result.ok&&![400,409].includes(result.status))throw new InstagramProviderError("revoke",result.status);
      const after=await this.accountStatus(userId,id);
      if(!after||after==="REVOKED")return;
      if(result.ok)throw new InstagramProviderError("revoke-confirmation");
    }
    const removed=await this.send("/connected_accounts/"+nativeId.parse(id)+"?revoke_on_delete=true","DELETE");
    if(!removed.ok&&removed.status!==404)throw new InstagramProviderError("delete",removed.status);
    if(await this.accountStatus(userId,id)!==undefined)throw new InstagramProviderError("revoke-confirmation");
  }

  private verifiedSession(result:z.infer<typeof runtimeSession>,userId:string,accountId:string,expectedId?:string) {
    const c=result.config,u=new URL(result.mcp.url);
    // Only the provider's documented hosted session URL, with exact session
    // identity, may receive its project key. Never forward to a redirect or
    // an arbitrary host returned by a model/browser.
    if(u.toString()!==instagramRuntimeEndpoint(result.session_id)||expectedId&&expectedId!==result.session_id||
       c.user_id!==userId||!equal(c.toolkits.enabled,[toolkit])||
       Object.keys(c.connected_accounts).length!==1||!equal(c.connected_accounts[toolkit]??[],[accountId])||
       Object.keys(c.tools).length!==1||!equal(c.tools[toolkit]?.enabled??[],instagramTools)||
       !equal(c.preload.tools,instagramTools))throw new InstagramProviderError("session-scope");
    const tool:Extract<AgentToolParam,{type:"mcp"}>={
      type:"mcp",server_label:instagramLabel,connection_origin:"service",required:false,
      transport:{type:"http",server_url:u.toString(),headers:{"x-api-key":this.key}},
      allowed_tools:[...instagramReads],
      request_metadata:{aicafe_external_ref:result.session_id},
    };
    return {id:result.session_id,endpoint:u.toString(),tool};
  }
  async createRuntime(userId:string,accountId:string) {
    if(!await this.confirm(userId,accountId))throw new InstagramProviderError("inactive");
    const result=await this.request("/tool_router/session","POST",runtimeSession,{
      user_id:userId,toolkits:{enable:[toolkit]},connected_accounts:{[toolkit]:[accountId]},instant:false,
      tools:{[toolkit]:{enable:[...instagramTools]}},preload:{tools:[...instagramTools]},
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
  async execute(sessionId:string,name:typeof instagramTools[number],args:Record<string,unknown>) {
    const endpoint=instagramRuntimeEndpoint(sessionId);
    const transport=new StreamableHTTPClientTransport(new URL(endpoint),{
      requestInit:{headers:{"x-api-key":this.key},redirect:"error"},
      fetch:async(url,init)=>{
        if(String(url)!==endpoint)throw new InstagramProviderError("session-scope");
        return this.fetchFn(url,{...init,redirect:"error",cache:"no-store"});
      },
    });
    const client=new Client({name:"aicafe-owner",version:"1.0.0"});
    try {
      await client.connect(transport);
      const result=await client.callTool({name,arguments:args});
      if(result.isError)throw new InstagramProviderError("operation");
      const parsed=z.object({structuredContent:z.unknown().optional(),content:z.array(z.unknown())}).parse(result);
      const first=z.object({type:z.literal("text"),text:z.string()}).safeParse(parsed.content[0]);
      const payload=parsed.structuredContent??(first.success?JSON.parse(first.data.text):undefined);
      const envelope=z.object({successful:z.literal(true),data:z.unknown()}).parse(payload);
      return z.record(z.string(),z.unknown()).parse(typeof envelope.data==="string"?JSON.parse(envelope.data):envelope.data);
    } finally { await client.close().catch(()=>{}); }
  }

  async media(session:string,accountId:string,id:string) {
    const response=await this.execute(session,"INSTAGRAM_GET_IG_MEDIA",{ig_media_id:id,fields:"id,owner,like_count"});
    const media=z.object({id:z.literal(id),owner:z.object({id:z.literal(accountId)}),like_count:z.int().nonnegative().optional()}).safeParse(response);
    if(!media.success)throw new InstagramProviderError("media-owner");
    return media.data;
  }

  async engagement(session:string,account:{id:string;username:string},id:string) {
    const media=await this.media(session,account.id,id);
    const comments=await this.comments(session,id);
    const durations:number[]=[];
    let answered=0;
    let unverifiedAnswers=0;
    for(const comment of comments) {
      const replies=await this.comments(session,comment.id,true);
      const responses=replies.filter(r=>r.username===account.username);
      const unknownAuthor=replies.some(r=>!r.username?.trim());
      if(!responses.length) {
        if(unknownAuthor)unverifiedAnswers++;
        continue;
      }
      answered++;
      // An unattributed reply could have been the account's first response.
      if(unknownAuthor)continue;
      const start=Date.parse(comment.timestamp??"");
      const first=Math.min(...responses.map(r=>Date.parse(r.timestamp??"")));
      if(Number.isFinite(first) && first>=start)durations.push(first-start);
    }
    return {likes:media.like_count,comments:comments.length,answered,
      ...(unverifiedAnswers?{unverifiedAnswers}:{}),
      averageMinutes:!unverifiedAnswers && answered && durations.length===answered?Math.round(durations.reduce((a,b)=>a+b,0)/answered/60000):undefined};
  }

  async comments(sessionId:string,mediaId:string,replies=false) {
    const row=z.object({id:z.string(),text:z.string(),username:z.string().optional(),timestamp:z.string().optional()});
    const comments=new Map<string,z.infer<typeof row>>();
    const seen=new Set<string>();
    let after:string|undefined;
    do {
      const page=await this.execute(sessionId,replies?"INSTAGRAM_GET_IG_COMMENT_REPLIES":"INSTAGRAM_GET_IG_MEDIA_COMMENTS",
        {...(replies?{ig_comment_id:mediaId}:{ig_media_id:mediaId}),fields:replies?"id,text,username,timestamp":"id,text,timestamp",...(after?{after}:{})});
      for(const item of row.array().parse(page.data))comments.set(item.id,item);
      const paging=z.object({next:z.string().optional(),cursors:z.object({after:z.string().optional()}).optional()}).optional().parse(page.paging);
      after=paging?.next?paging.cursors?.after:undefined;
      if(paging?.next && (!after || seen.has(after)))throw new InstagramProviderError("pagination");
      if(after)seen.add(after);
    } while(after);
    return [...comments.values()];
  }

  async deleteRuntime(userId:string,accountId:string,id:string) {
    const existing=await this.runtime(userId,accountId,id).catch(e=>{
      if(e instanceof InstagramProviderError&&e.status===404)return undefined;
      throw e;
    });
    if(!existing)return;
    const result=await this.send("/tool_router/session/"+nativeId.parse(id),"DELETE");
    if(!result.ok&&result.status!==404)throw new InstagramProviderError("delete-session",result.status);
    const verify=await this.send("/tool_router/session/"+nativeId.parse(id),"GET");
    if(verify.status!==404)throw new InstagramProviderError("delete-session-confirmation",verify.status);
  }
}
