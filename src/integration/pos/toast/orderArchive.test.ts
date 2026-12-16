import {describe,expect,it,vi} from "vitest";
import type {SupabaseClient} from "@supabase/supabase-js";
import {synchronizeSource} from "../externalData/archive.server";
import {observeToastOrders} from "./orderArchive.server";
import type {createToastClient,ToastResponseMetadata} from "./client";
vi.mock("server-only",()=>({}));
vi.mock("../externalData/archive.server",()=>({synchronizeSource:vi.fn()}));
const businessId="11111111-1111-4111-8111-111111111111";
const account="22222222-2222-4222-8222-222222222222";
const guid="33333333-3333-4333-8333-333333333333";
const raw={guid,businessDate:20261201,modifiedDate:"2026-12-01T12:00:00Z",
  newProviderField:{"unrecognized key":[null,42]},checks:[{futureAmount:7}]};
function fixture(prior:unknown[]=[],body:unknown[]=[raw]){
  const table={select:vi.fn(),eq:vi.fn(),is:vi.fn(),in:vi.fn().mockResolvedValue({data:prior,error:null})};
  table.select.mockReturnValue(table);table.eq.mockReturnValue(table);table.is.mockReturnValue(table);
  const from=vi.fn(()=>table);
  const db={from} as unknown as SupabaseClient;
  const request=vi.fn((_path:string,_account:string,_schema:unknown,options:{onResponse?:(meta:ToastResponseMetadata)=>void})=>{
    options.onResponse?.({status:200,nextPageToken:null,nextPageQuery:null});
    return Promise.resolve(body);
  });
  const client={request,assertSourceAccess:vi.fn().mockResolvedValue("grant")} as unknown as ReturnType<typeof createToastClient>;
  const observe=vi.mocked(synchronizeSource).mockImplementation(async (_db,_source,plan)=>{
    const page=await plan.observe(null,plan.scope);
    return page.records;
  });
  return {db,client,from,request,observe};
}
describe("Toast original orders use the universal source path",()=>{
  it("continues a short order page and stops on a full terminal page in the saved scope",async()=>{
    const {db,client,request,observe}=fixture();
    const second=Array.from({length:100},(_,i)=>({...raw,guid:guid.slice(0,-3)+String(i).padStart(3,"0")}));
    request.mockImplementationOnce(async (_path,_account,_schema,options)=>{
      options.onResponse?.({status:200,nextPageToken:null,nextPageQuery:{page:"2",pageSize:"100",businessDate:"20261201"}});
      return [raw];
    }).mockImplementationOnce(async (_path,_account,_schema,options)=>{
      options.onResponse?.({status:200,nextPageToken:null,nextPageQuery:null});
      return second;
    });
    observe.mockImplementation(async (_db,_source,plan)=>{
      const saved={businessDate:"2026-12-01"};
      const first=await plan.observe(null,saved);
      expect(first.next).toBe("2");
      const last=await plan.observe(first.next,saved);
      expect(last.next).toBeNull();
      return first.records.concat(last.records);
    });
    const rows=await observeToastOrders(db,{businessId,account},{businessDate:"2026-12-01"},Date.now()+60000,client);
    expect(rows).toHaveLength(101);
    expect(new Set(rows.map(row=>(row as {key:string}).key)).size).toBe(101);
    expect(request.mock.calls.map(([path])=>new URL(path,"https://fixture.test").searchParams.get("page"))).toEqual(["1","2"]);
  });
  it("keeps an observation incomplete if the transport supplies no metadata",async()=>{
    const {db,client,request}=fixture();
    request.mockResolvedValueOnce([raw]);
    await expect(observeToastOrders(db,{businessId,account},{businessDate:"2026-12-01"},Date.now()+60000,client))
      .rejects.toMatchObject({category:"invalid_response"});
  });
  it("retains unknown original fields and reuses historical identity",async()=>{
    const {db,client,from,request,observe}=fixture([{source_key:guid,capture_key:"existing-archive-key",
      source_updated_at:null,source_context:{historical:true},payload:{modifiedDate:"2026-12-01T11:00:00Z"}}]);
    const rows=await observeToastOrders(db,{businessId,account},{businessDate:"2026-12-01"},Date.now()+60000,client);
    expect(rows).toEqual([{key:guid,payload:raw,updatedAt:"2026-12-01T12:00:00.000Z",
      archiveIdentity:{archive_key:"existing-archive-key",restaurant_guid:account,entity_guid:guid,
        business_date:"2026-12-01",context:{historical:true}}}]);
    expect(observe).toHaveBeenCalledWith(db,{businessId,account,provider:"toast"},
      expect.objectContaining({capability:{resource:"order",permission:"orders"},mode:"window"}));
    expect(request.mock.calls[0][0]).toContain("businessDate=20261201");
    expect(from.mock.calls).toEqual([["external_records"]]);
  });
  it("encodes modification-window timestamps exactly once",async()=>{
    const {db,client,request}=fixture();
    await observeToastOrders(db,{businessId,account},
      {modifiedFrom:"2026-12-01T11:00:00Z",modifiedThrough:"2026-12-01T13:00:00Z"},Date.now()+60000,client);
    const query=new URL(request.mock.calls[0][0],"https://fixture.test").searchParams;
    expect(query.get("startDate")).toBe("2026-12-01T11:00:00.000+0000");
    expect(query.get("endDate")).toBe("2026-12-01T13:00:00.000+0000");
  });
  it("preserves the legacy local closeout fallback for an order without businessDate",async()=>{
    const {db,client}=fixture([],[{...raw,businessDate:null,openedDate:"2026-12-01T10:30:00Z"}]);
    const rows=await observeToastOrders(db,{businessId,account,timezone:"America/Los_Angeles",closeoutHour:4},
      {businessDate:"2026-11-30"},Date.now()+60000,client);
    expect(rows).toEqual([expect.objectContaining({archiveIdentity:expect.objectContaining({business_date:"2026-11-30"})})]);
  });
  it("never certifies a foreign location or wrong business date",async()=>{
    const {db,client}=fixture([],[{...raw,businessDate:20261130}]);
    await expect(observeToastOrders(db,{businessId,account},{businessDate:"2026-12-01"},Date.now()+60000,client)).rejects.toThrow();
  });
  it("does not overwrite a newer historical original whose indexed timestamp is absent",async()=>{
    const {db,client}=fixture([{source_key:guid,capture_key:"existing",source_updated_at:null,
      source_context:null,payload:{modifiedDate:"2026-12-01T13:00:00Z"}}]);
    await expect(observeToastOrders(db,{businessId,account},{businessDate:"2026-12-01"},Date.now()+60000,client)).rejects.toThrow();
  });
});
