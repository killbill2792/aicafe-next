import { describe,expect,it } from "vitest";
import type { CafeKnowledge, KnowledgeEvidence } from "../business/workforce-store";
import { reviewWindows,project,projectedValue } from "./observed-results";
import { briefObservations,reviewFinding } from "./decision-review";

const decision = {id:"plan",revision:2};
const initial = {id:"before",revision:1};
const review = {metric:"Wait",unit:"minutes",method:"Compare service times",employeeId:"employee",
  target:5,due:Date.parse("2026-01-11")/1000,direction:"at_most" as const};
function record(id:string,evidence:KnowledgeEvidence):CafeKnowledge {
  return {id,revision:1,author:"employee",author_id:"employee",contributor_id:"employee",contributor_kind:"employee",
    lesson:"Second pickup counter",source:"Service times",subject:"Pickup",topic:"Results",
    role:null,kind:"fact",effective_from:"2026-01-01",recorded_at:"2026-01-04",effective_until:null,links:[],
    status:"proposed",concept_ids:[],retired:false,evidence};
}
const plan = {...record("plan",{basis:[initial],review}),...decision,author_id:"owner"};
const applied = {...record("report",{basis:[decision],implementation:{decision,adoption:"observed"}}),
  author:"owner" as const,author_id:"owner"};
function observation(before:boolean,amount:number) {
  const date = before ? "20260102" : "20260109";
  return record(before ? initial.id : "after",{basis:before ? [] : [decision],measurement:{
    amount,metric:"Wait",unit:"minutes",method:"Median",period:date,grain:"day",coverage:"complete",
    timezone:"UTC",closeoutHour:3,
  },windows:[{restaurantId:"shop",account:"account",operation:"times",query:{businessDate:date},pages:1,
    observedAt:before ? "2026-01-03T04:00:00Z" : "2026-01-10T04:00:00Z",complete:true,fingerprint:date}]});
}

describe("decision review",()=>{
  it.each([[4,"met"],[5,"met"],[6,"missed"]] as const)("compares a lower target to %d",(amount,result)=>{
    const value = reviewFinding(plan,[applied,observation(true,7),observation(false,amount)],"event");
    expect(value).toMatchObject({status:"proposed",evidence:{invocation:"event",measurement:{amount},
      basis:[decision,{id:"report",revision:1},{id:"after",revision:1}],outcome:{decision,result,adoption:"observed"}}});
    expect(value.lesson).toContain("Cause unverified");
  });
  it("does not treat delivery or approval as implementation",()=>{
    const receipt = record("email",{basis:[decision],delivery:{decision,state:"sent",request:"request"}});
    expect(reviewFinding(plan,[receipt,observation(true,7),observation(false,4)]).evidence?.outcome)
      .toMatchObject({result:"unknown",adoption:"unknown"});
  });
  it("rejects unmatched, stale and ambiguous measures",()=>{
    const after = observation(false,4);
    const evidence = after.evidence!, window = evidence.windows![0], measure = evidence.measurement!;
    const cases = [
      [], [after,observation(false,6)], [{...after,basis_changed:true}],
      ...[{account:"other"},{restaurantId:"other"},{complete:false},{query:{businessDate:"20260108"}},
        {observedAt:"2026-01-10T01:59:00Z"}].map(change=>[record("after",{...evidence,windows:[{...window,...change}]})]),
      ...[{method:"Mean"},{variant:"other"},{assumptions:"Assumed"},{period:"20260102"},{unit:"seconds"}]
        .map(change=>[record("after",{...evidence,measurement:{...measure,...change}})]),
    ];
    for (const candidates of cases) {
      const result = reviewFinding(plan,[applied,observation(true,7),...candidates]);
      expect(result.evidence?.outcome?.result).toBe("inconclusive");
      expect(result.evidence?.measurement).toBeUndefined();
    }
  });
});

describe("scheduled evidence collection",()=>{
  const first=observation(true,7);
  const e=first.evidence!;
  const projection={dimensions:[],field:"checks"};
  it("chooses the last fully closed matching weekdays at the due time",()=>{
    const baseline={...e,projection,measurement:{...e.measurement!,timezone:"America/Los_Angeles",closeoutHour:4},
      windows:[{...e.windows![0],observedAt:"2026-01-03T12:00:00Z"}]};
    const check=(at:string,start="2026-01-04T13:00:00Z")=>reviewWindows(baseline,start,Date.parse(at)/1000);
    expect(check("2026-01-10T11:59:00Z")).toBeUndefined();
    expect(check("2026-01-10T12:00:00Z")?.[0].query.businessDate).toBe("20260109");
    expect(check("2026-01-10T17:00:00Z")?.[0].query.businessDate).toBe("20260109");
    expect(check("2026-01-10T17:00:00Z","2026-01-09T12:00:00Z")).toBeUndefined();
    expect(check("2026-01-17T17:00:00Z")?.[0].query.businessDate).toBe("20260116");
  });
  it("keeps the same labels with different identifiers and changed sources out of a comparison",()=>{
    const before={...first,evidence:{...e,projection}};
    const after=observation(false,4);
    after.evidence!.projection={...projection,eligible:["different"]};
    expect(reviewFinding(plan,[applied,before,after]).evidence?.outcome?.result).toBe("inconclusive");
    after.evidence!.projection=projection;
    expect(reviewFinding(plan,[applied,before,after],"event",true).evidence?.outcome?.result).toBe("inconclusive");
  });
  it("combines repeated observations only for the same scope and comparable dates",()=>{
    const make=(before:boolean,restaurantId:string)=>{
      const row=observation(before,before?7:4);
      const data=row.evidence!;
      data.projection=projection;
      data.windows![0].restaurantId=restaurantId;
      data.measurement!.period=[data.measurement!.period,data.measurement!.period].join(" through ");
      return row;
    };
    const earlier=make(true,"a"),later=make(false,"a"),other=make(false,"b");
    const fmt=new Intl.DateTimeFormat("sv-SE",{timeZone:"UTC"});
    const entries=briefObservations([earlier,later,later,other],fmt);
    expect(entries).toHaveLength(3);
    expect(entries.filter(r=>r.previous)).toMatchObject([{amount:4,previous:initial,comparison:expect.stringContaining("-3 minutes")}]);
    expect(briefObservations([{...earlier,basis_changed:true},later],fmt).some(r=>r.previous)).toBe(false);
  });
  it("checks the denominator, missing prices, currency rounding and matched units",()=>{
    const set={content:"digest",checks:[
      {fields:{amount:0.1},selections:[{dimension:"a",quantity:2,price:0.1},{dimension:"b",quantity:4,price:1}]},
      {fields:{amount:0.2},selections:[{dimension:"a",quantity:1,price:0.2},{dimension:"b",quantity:1}]},
      {fields:{amount:0.7},selections:[{dimension:"b",quantity:5}]},
    ],selectionGroups:[],receipts:[],orders:3,windows:e.windows!};
    const paired={field:"quantity",dimensions:["b"],eligible:["a"]};
    expect(project(set,paired)).toMatchObject({total:5,unit:"units",denominator:2});
    expect(project(set,{...paired,field:"price"},"USD")).toBeUndefined();
    const key=(name:string)=>JSON.stringify({item:{name},modifiers:[]});
    for(const check of set.checks)for(const selection of check.selections)selection.dimension=key(selection.dimension);
    const spec={...paired,dimensions:[key("b")],eligible:[key("a")]};
    const read=()=>projectedValue(set,spec,undefined,"USD")?.evidence;
    expect(read()?.lineSales).toBeUndefined();
    set.checks[1].selections[1].price=2;
    expect(read()).toMatchObject({lineSales:{amount:3,currency:"USD"},eligibleChecks:2,measurement:{amount:5}});
    const amount={field:"amount",dimensions:[],eligible:[key("a")]};
    expect(project(set,amount)).toBeUndefined();
    expect(project(set,amount,"USD")).toMatchObject({total:0.3,unit:"USD",denominator:2,inputs:[{quantity:0.1},{quantity:0.2}]});
  });
});
