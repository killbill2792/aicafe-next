import { createHash } from "node:crypto";
import { describe,expect,it } from "vitest";
import type { CafeKnowledge, KnowledgeEvidence } from "../business/workforce-store";
import { reviewWindows,project,projectedValue,projectionSources,selectObservations,ObservedResults,observationSets,type SignedPage } from "./observed-results";
import { briefObservations,reviewFinding,repeatedReviews } from "./decision-review";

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
  it("learns only from independent periods of the same accepted action and keeps contrary outcomes",()=>{
    function sample(period:string,result:"met"|"missed",restaurantId="shop"){
      const decision={id:"trial-"+period,revision:2};
      const trial={...plan,...decision,author:"owner" as const,evidence:{...plan.evidence!,choice:{
        proposal:{id:decision.id,revision:1},response:"yes",accepted:true,receipt:period}}};
      const raw=observation(false,result==="met"?4:6).evidence!;
      const measurement={...raw.measurement!,period};
      const actual=record("value-"+period,{...raw,measurement,projection:{dimensions:[]},
        windows:[{...raw.windows![0],restaurantId,query:{businessDate:period}}]});
      const outcome=record("review-"+period,{basis:[decision,{id:actual.id,revision:1}],invocation:period,
        measurement,outcome:{decision,adoption:"observed",result,comparison:result}});
      return [trial,actual,outcome];
    }
    const first=sample("20260109","met"),second=sample("20260116","missed");
    const learn=(rows:CafeKnowledge[])=>repeatedReviews(rows,"employee","owner");
    expect(learn([...first,...first])).toEqual([]);
    expect(learn([...first,...sample("20260116","met","other")])).toEqual([]);
    expect(learn([...first,...second])).toMatchObject([{lesson:expect.stringContaining("1 of 2"),
      basis:[{id:"review-20260109",revision:1},{id:"review-20260116",revision:1}]}]);
    expect(learn([...first,...second,{...second[1],revision:2}])).toEqual([]);
    const [root]=first;
    const repeated=structuredClone(second);
    const scope="cafe";
    repeated[0].lesson="Put the spare shelf back by the till";
    repeated[0].evidence!.review!.employeeId="peer";
    repeated[2].author_id="peer";
    repeated[0].evidence!.basis.push({id:root.id,revision:root.revision});
    repeated[0].links=[{from:{system:"cafe-knowledge",scope,kind:"decision",id:repeated[0].id},
      relation:"repeats",to:{system:"cafe-knowledge",scope,kind:"decision",id:root.id}}];
    expect(learn([...first,...repeated])).toEqual([]);
    expect(repeatedReviews([...first,...repeated],"employee","owner",scope)).toMatchObject([{
      family:{id:root.id,revision:root.revision},lesson:expect.stringContaining("1 of 2"),
    }]);
    expect(repeatedReviews([...first,...repeated],"peer","owner","another café")).toEqual([]);
    const [conflictingPlan,conflictingActual,conflict]=structuredClone(repeated);
    const conflictPlanRef={id:"separate-approved-repeat",revision:2};
    Object.assign(conflictingPlan,conflictPlanRef);
    conflictingPlan.links[0].from.id=conflictPlanRef.id;
    conflictingActual.id="conflicting-actual";
    conflict.id="conflicting-outcome";
    conflict.evidence!.basis=[conflictPlanRef,{id:conflictingActual.id,revision:conflictingActual.revision}];
    conflict.evidence!.outcome={...conflict.evidence!.outcome!,decision:conflictPlanRef,result:"met"};
    expect(repeatedReviews([...first,...repeated,conflictingPlan,conflictingActual,conflict],"peer","owner",scope))
      .toMatchObject([{lesson:expect.stringContaining("1 of 2 measured periods. Latest result disputed"),basis:expect.arrayContaining([
        {id:repeated[2].id,revision:1},{id:conflict.id,revision:1},
      ])}]);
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
  it("measures the approved seven-day samosa trial against an independent fourteen-day baseline",()=>{
    const period={from:"2026-12-18",through:"2026-12-24"};
    const due=Date.parse("2026-12-25T09:00:00-08:00")/1000;
    const trial={...plan,evidence:{...plan.evidence!,review:{...review,metric:"Paired units",
      unit:"units",target:94,direction:"at_least" as const,period,due}}};
    const adoption={...applied,recorded_at:"2026-12-25T17:00:00Z",evidence:{...applied.evidence!,
      implementation:{decision,adoption:"observed" as const,day:"2026-12-18"}}};
    const observation=(base:boolean,amount:number)=>{
      const from=base?3:18, through=base?16:24;
      const row=record(base?initial.id:"paired-trial",{basis:base?[]:[decision],
        projection:{field:"quantity",dimensions:["samosa"],eligible:["beverage"]},
        eligibleChecks:base?2342:1180,lineSales:{amount:base?900:502.08,currency:"USD"},
        measurement:{amount,metric:"Paired units",unit:"units",period:`${from}–${through}`,
          grain:"day",method:"Matched line quantities",coverage:"complete",timezone:"America/Los_Angeles",closeoutHour:4},
        windows:Array.from({length:through-from+1},(_,i)=>({...e.windows![0],observedAt:"2026-12-25T17:00:00Z",
          query:{businessDate:String(20261200+from+i)}}))});
      return row;
    };
    const before=observation(true,178), after=observation(false,96);
    const at=(hour:string)=>reviewWindows(before.evidence!,adoption.recorded_at,Date.parse(`2026-12-25T${hour}:00-08:00`)/1000,
      period,adoption.evidence.implementation.day);
    expect(at("03:59")).toBeUndefined();
    expect(at("04:00")?.map(w=>w.query.businessDate)).toEqual(after.evidence!.windows!.map(w=>w.query.businessDate));
    expect(at("09:00")).toEqual(at("04:00"));
    expect(reviewFinding(trial,[adoption,before,after]).evidence?.outcome)
      .toMatchObject({result:"met",comparison:expect.stringContaining("89 units per 7 days")});
    expect(reviewFinding(trial,[adoption,after]).evidence?.outcome)
      .toMatchObject({result:"met",comparison:expect.stringContaining("Historical comparison unavailable")});
    const report=record("owner-observation",{basis:[decision],report:{kind:"measurement",date:"2026-12-25",source:"Till export",values:{}},
      measurement:{...after.evidence!.measurement!,period:"2026-12-18 through 2026-12-24",
        coverage:"partial",limitations:"Owner reported. Source coverage unverified."}});
    report.author="owner";report.author_id="owner";
    expect(reviewFinding(trial,[adoption,report],"scheduled",true).evidence)
      .toMatchObject({measurement:{coverage:"partial"},outcome:{result:"met",comparison:expect.stringContaining("Owner reported 96")}});
    expect(reviewFinding(trial,[adoption,report,before,observation(false,93)]).evidence?.outcome?.result).toBe("missed");
    report.evidence!.measurement!.period="2026-12-17 through 2026-12-24";
    expect(reviewFinding(trial,[adoption,report]).evidence?.outcome?.result).toBe("inconclusive");
    expect(reviewFinding(trial,[adoption,before,observation(false,93)]).evidence?.outcome?.result).toBe("missed");
    expect(reviewFinding(trial,[before,after]).evidence?.outcome?.result).toBe("unknown");
    const late={...adoption,evidence:{...adoption.evidence,implementation:{...adoption.evidence.implementation,day:"2026-12-19"}}};
    expect(reviewFinding(trial,[late,before,after]).evidence?.outcome?.result).toBe("inconclusive");
    after.evidence!.windows!.pop();
    expect(reviewFinding(trial,[adoption,before,after]).evidence?.outcome?.result).toBe("inconclusive");
  });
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
  it("checks the measured fields independently of page layout and unrelated changes",()=>{
    const key=(name:string)=>JSON.stringify({item:{name},modifiers:[]});
    const tea=key("Tea"), cake=key("Cake"), snack=key("Toast");
    const window=e.windows![0];
    const first={id:"first",fields:{amount:10},selections:[
      {dimension:tea,quantity:1,price:5},{dimension:cake,quantity:1,price:3},{dimension:snack,quantity:1,price:2},
    ]};
    const second={id:"second",fields:{amount:2},selections:[{dimension:cake,quantity:1,price:2}]};
    const spec={field:"quantity",dimensions:[cake],eligible:[tea]};
    const sources=(checks:typeof first[], pages=1)=>projectionSources({
      checks,windowChecks:[checks],content:"transport",receipts:[],orders:checks.length,selectionGroups:[],
      windows:[{...window,pages,fingerprint:"raw page "+pages}],
    },spec);
    const before=sources([first,second]);
    const changedOther={...first,fields:{amount:12},selections:[
      ...first.selections.slice(0,2),{dimension:snack,quantity:2,price:4},
    ]};
    const repaginated=sources([second,changedOther],2);
    expect(repaginated.contentDigest).toBe(before.contentDigest);
    expect(repaginated.windows[0].fingerprint).not.toBe(before.windows[0].fingerprint);
    const repriced={...first,selections:first.selections.map(line=>line.dimension===cake?{...line,price:4}:line)};
    expect(sources([repriced,second]).contentDigest).not.toBe(before.contentDigest);
    const unpaired={...first,selections:first.selections.filter(line=>line.dimension!==tea)};
    expect(sources([unpaired,second]).contentDigest).not.toBe(before.contentDigest);
  });
});

it("retains a named subgroup alongside a reported overall total without an inference call",()=>{
  const selectionGroups=["Blue","Splash Blue","Other"].map((name,id)=>({
    id,labels:["Fizzy",name],item:{name:"Fizzy"},modifiers:[{name}],dimension:name,quantity:[18,4,42][id],
  }));
  const set={content:"digest",selectionGroups,checks:[],orders:64,windows:[],receipts:[]};
  const result=selectObservations([set],["64 Fizzy drinks, including 22 Blue selections"]);
  expect(result.observedCalculations.map(c=>c.reportedComponents.reduce((n,g)=>n+g.reportedQuantity,0))).toEqual([64,22]);
  expect(selectObservations([set],["Unavailable."]).observedCalculations).toEqual([]);
  expect(selectObservations([set],["Blue consumption is provisional"]).sourceGroups).toEqual([{windowSet:0,dimensions:["Blue","Splash Blue"]}]);
});

it("follows the signed pagination continuation when the provider adds its page size",()=>{
  const usingSize={businessDate:"20261201",page:"2",pageSize:"100"};
  const next=createHash("sha256").update(JSON.stringify(usingSize)).digest("hex");
  const first:SignedPage={operation:"orders/v2/ordersBulk",account:"fixture-provider",restaurantId:"fixture-shop",
    query:{businessDate:"20261201",page:"1"},observedAt:"2026-12-02T04:00:00.000Z",hash:"first",next,terminal:false};
  const second:SignedPage={...first,query:usingSize,hash:"second",next:null,terminal:true};
  const recorded=new ObservedResults(()=>undefined);

  recorded.capture("turn","page one",first,[]);
  recorded.capture("turn","different-size page",{...second,query:{...usingSize,pageSize:"50"}},[]);
  expect(observationSets(recorded.turns.get("turn")!)).toEqual([]);
  recorded.capture("turn","different-account page",{...second,account:"another-provider"},[]);
  expect(observationSets(recorded.turns.get("turn")!)).toEqual([]);
  recorded.capture("turn","verified page two",second,[]);
  expect(observationSets(recorded.turns.get("turn")!)).toMatchObject([{receipts:["page one","verified page two"]}]);
});

it("keeps an explicitly reported zero from an empty closed source window",()=>{
  const window={...observation(true,0).evidence!.windows![0],operation:"orders/v2/ordersBulk"};
  const set={content:"empty",selectionGroups:[],checks:[],orders:0,windows:[window],receipts:[]};
  const clock={zone:"UTC",hour:3};

  expect(selectObservations([set],["No totals reported."],"USD").reportedAggregates).toEqual([]);
  expect(selectObservations([set],["0 checks and 0 USD net sales."],"USD").reportedAggregates).toEqual(expect.arrayContaining([
    expect.objectContaining({field:"checks",reportedAmount:0}),
    expect.objectContaining({field:"netSales",reportedAmount:0}),
  ]));
  expect(projectedValue(set,{field:"checks",dimensions:[]},clock)?.evidence?.measurement)
    .toMatchObject({amount:0,unit:"checks",coverage:"complete"});
});

it("pins the delivery observation and keeps implementation independent of the receipt",()=>{
  const report={...record("delivery",{basis:[{id:"order",revision:1},decision],report:{kind:"invoice",source:"Ledger",date:"2026-01-08",values:{delivered:3}}}),
    author:"owner" as const,author_id:plan.author_id,lesson:"One pack short"};
  const result=reviewFinding(plan,[report]);
  expect(result.evidence?.basis).toContainEqual({id:report.id,revision:1});
  expect(result.evidence?.outcome).toMatchObject({result:"unknown",comparison:expect.stringContaining(report.lesson)});
  expect(reviewFinding(plan,[{...report,basis_changed:true}]).lesson).not.toContain(report.lesson);
});
