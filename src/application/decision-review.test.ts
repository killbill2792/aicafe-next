import { describe,expect,it } from "vitest";
import type { CafeKnowledge, KnowledgeEvidence } from "../business/workforce-store";
import { dailySummary,employeeMeasured,planAdoption,resultsNote,reviewDayCount,reviewFinding as finding,withResults,reviewAt, trialDays,whoActs,namedPerson} from "./decision-review";

const reviewFinding=(row:CafeKnowledge,related:CafeKnowledge[],receipt:Parameters<typeof finding>[2]={},context:Partial<Parameters<typeof finding>[3]>={})=>
  finding(row,related,receipt,{zone:"UTC",...context});
const decision = {id:"plan",revision:2};
const initial = {id:"before",revision:1};
const period = {from:"2026-01-02",through:"2026-01-08"};
const review = {metric:"Wait",unit:"minutes",method:"Compare service times",employeeId:"employee",
  target:5,due:Date.parse("2026-01-11")/1000,direction:"at_most" as const,period};
function record(id:string,evidence:KnowledgeEvidence):CafeKnowledge {
  return {id,revision:1,author:"employee",author_id:"employee",contributor_id:"employee",contributor_kind:"employee",
    lesson:"Second pickup counter",source:"Service times",subject:"Pickup",topic:"Results",
    role:null,kind:"fact",effective_from:"2026-01-01",recorded_at:"2026-01-04",effective_until:null,links:[],
    status:"proposed",concept_ids:[],retired:false,evidence};
}
const plan = {...record("plan",{basis:[initial],review}),...decision,author_id:"owner"};
const applied = {...record("report",{basis:[decision],implementation:{decision,adoption:"observed"}}),
  lesson:"Done",
  author:"owner" as const,author_id:"owner"};
// The owner reports the measured period; the review compares only what the owner reported.
function ownerMeasure(amount:number,over:Partial<NonNullable<KnowledgeEvidence["measurement"]>>={}) {
  return {...record("measure",{basis:[decision],report:{kind:"measurement",source:"Ledger",date:"2026-01-09",values:{}},
    measurement:{amount,metric:"Wait",unit:"minutes",method:"Reported",period:period.from+" through "+period.through,
      grain:"Owner observation",coverage:"partial",...over}}),author:"owner" as const,author_id:"owner"};
}

describe("decision review",()=>{
  it.each([[4,"met"],[5,"met"],[6,"missed"]] as const)("compares a lower target to the owner's reported %d",(amount,result)=>{
    const value = reviewFinding(plan,[applied,ownerMeasure(amount)],{invocation:"event"});
    expect(value).toMatchObject({status:"proposed",evidence:{invocation:"event",measurement:{amount},
      basis:[decision,{id:"report",revision:1},{id:"measure",revision:1}],outcome:{decision,result,adoption:"observed"}}});
    expect(value.lesson).toBe("Second pickup counter. "+(result==="met"?"Goal reached":"Goal not reached")+". Wait: "+amount+" minutes. The goal was at most 5 minutes.");
  });
  it("does not treat delivery or approval as implementation",()=>{
    const receipt = record("email",{basis:[decision],delivery:{decision,state:"sent",request:"request"}});
    expect(reviewFinding(plan,[receipt,ownerMeasure(4)]).evidence?.outcome)
      .toMatchObject({result:"unknown",adoption:"unknown"});
  });
  it("stays inconclusive without one matching owner report",()=>{
    const cases = [
      [], [ownerMeasure(4),{...ownerMeasure(6),id:"second"}], [{...ownerMeasure(4),basis_changed:true}],
      ...[{unit:"seconds"},{metric:"Other"},{period:"2026-01-02 through 2026-01-07"}].map(change=>[ownerMeasure(4,change)]),
    ];
    for (const candidates of cases) {
      const result = reviewFinding(plan,[applied,...candidates]);
      expect(result.evidence?.outcome?.result).toBe("inconclusive");
      expect(result.evidence?.measurement).toBeUndefined();
    }
  });
  it("records an unimplemented plan, and explains a missing figure by a changed basis",()=>{
    const skipped = {...applied,evidence:{...applied.evidence!,implementation:{decision,adoption:"unimplemented" as const}}};
    expect(reviewFinding(plan,[skipped]).evidence?.outcome).toMatchObject({result:"unimplemented",adoption:"unimplemented"});
    expect(reviewFinding({...plan,basis_changed:true},[applied],{invocation:"event"}).evidence?.outcome)
      .toMatchObject({result:"inconclusive",comparison:"The information this plan was based on has changed."});
  });
  it("counts the days of a trial period and rejects invalid or reversed dates",()=>{
    expect(reviewDayCount(period)).toBe(7);
    expect(reviewDayCount({from:"2026-01-08",through:"2026-01-02"})).toBe(0);
    expect(reviewDayCount({from:"soon",through:"2026-01-02"})).toBe(0);
  });
});

it("pins the delivery observation and keeps implementation independent of the receipt",()=>{
  const report={...record("delivery",{basis:[{id:"order",revision:1},decision],report:{kind:"invoice",source:"Ledger",date:"2026-01-08",values:{delivered:3}}}),
    author:"owner" as const,author_id:plan.author_id,lesson:"One pack short"};
  const result=reviewFinding(plan,[report]);
  expect(result.evidence?.basis).toContainEqual({id:report.id,revision:1});
  expect(result.evidence?.outcome).toMatchObject({result:"unknown",comparison:expect.stringContaining(report.lesson)});
  expect(reviewFinding(plan,[{...report,basis_changed:true}]).lesson).not.toContain(report.lesson);
});

describe("a figure the employee measured itself",()=>{
  const check={amount:4,coverage:"complete" as const,how:"Average of 7 days",session:"work",reads:[{call:"mcp-1",tool:"service_times"}]};
  const find=(over:Partial<typeof check>|{amount:null}={},related=[applied],row=plan)=>
    reviewFinding(row,related,{invocation:"event",check:{...check,...over}});
  it.each([[4,"met"],[6,"missed"]] as const)("settles the target with %d",(amount,result)=>{
    const value=find({amount});
    expect(value.evidence).toMatchObject({check:{amount,reads:check.reads},outcome:{result,adoption:"observed"},
      measurement:{amount,metric:"Wait",unit:"minutes",period:period.from+" through "+period.through,limitations:employeeMeasured}});
    // How it was read is kept with the record, never said to the owner.
    expect(value.lesson).toBe("Second pickup counter. "+(result==="met"?"Goal reached":"Goal not reached")+". Wait: "+amount+" minutes. The goal was at most 5 minutes.");
  });
  it("lets the owner's own figure decide",()=>{
    expect(find({amount:6},[applied,ownerMeasure(4)]).evidence).toMatchObject({measurement:{amount:4,method:"Reported"},outcome:{result:"met"}});
  });
  it("shows the figure but claims nothing until someone says the plan was put in place",()=>{
    expect(find({},[])).toMatchObject({evidence:{measurement:{amount:4},outcome:{result:"unknown",adoption:"unknown",
      comparison:"Wait: 4 minutes. The goal was at most 5 minutes."}}});
    expect(reviewFinding(plan,[applied],{check:{...check,coverage:"partial"}})).toMatchObject({evidence:{measurement:{amount:4},outcome:{result:"inconclusive"}}});
  });
  it("takes the word of the staff member who was asked, and the owner's word over theirs",()=>{
    const said=(words?:string,related:CafeKnowledge[]=[])=>reviewFinding(plan,related,{invocation:"event",check},{staff:{name:"Sam",...(words ? {words} : {})}}).evidence?.outcome;
    expect(said("Done")).toMatchObject({result:"met",adoption:"observed"});
    expect(said("Couldn't do it")).toMatchObject({result:"unimplemented",adoption:"unimplemented"});
    for(const words of [undefined,"Done, but only for an hour","Will do it later"])expect(said(words)).toMatchObject({result:"unknown",adoption:"unknown"});
    const no={...applied,lesson:"Not done",evidence:{...applied.evidence!,implementation:{decision,adoption:"unimplemented" as const}}};
    expect(said("Done",[no])).toMatchObject({result:"unimplemented"});
    expect(planAdoption(plan,[],{name:"Sam",words:"Done\nIt is on the counter"}).happened).toBe("Sam replied: Done. It is on the counter");
    expect(planAdoption(plan,[],{name:"Sam"}).happened).toBe("Sam was asked and hasn't replied yet");
    expect(planAdoption(plan,[no],{name:"Sam",words:"Done"}).happened).toBe("You said this wasn't done");
    expect(planAdoption(plan,[{...applied,lesson:"Only at lunch"}]).happened).toBe("You said this was done: Only at lunch");
  });
  it("settles a plan whose figure counts until a chosen time",()=>{
    const {period:_dates,...untilThen}=review;
    expect(find({},[applied],{...plan,evidence:{...plan.evidence!,review:untilThen}} as typeof plan)).toMatchObject({evidence:{measurement:{amount:4},outcome:{result:"met"}}});
  });
  it("keeps the result of a plan whose own work changed what it rested on",()=>{
    expect(find({},[applied],{...plan,basis_changed:true} as typeof plan)).toMatchObject({evidence:{measurement:{amount:4},outcome:{result:"met"}}});
  });
  it("claims no result without a figure or a read",()=>{
    for(const value of [find({amount:null}),find({reads:[]})]){
      expect(value.evidence?.outcome?.result).toBe("inconclusive");
    }
    for(const value of [find({amount:null}),find({reads:[]})])expect(value.evidence?.measurement).toBeUndefined();
    expect(find({amount:null}).lesson).toBe("Second pickup counter. No clear result. The figure couldn't be read.");
  });
});

describe("what came of earlier decisions",()=>{
  const accepted=(id:string,revision=2)=>({...record(id,{basis:[{id:"how",revision:1}],review,choice:{proposal:{id,revision:1},response:"Yes",accepted:true,receipt:"r"}}),
    revision,kind:"decision" as const,author:"owner" as const,author_id:"owner"});
  const ended=(id:string,result:"met"|"missed"|"unknown")=>record("finding-"+id,{basis:[],outcome:{decision:{id,revision:2},adoption:"observed",result,comparison:"4 minutes."}});
  const playbook={...record("how",{basis:[]}),kind:"playbook" as const};
  const records=[playbook,accepted("a"),accepted("b"),accepted("c"),accepted("d"),ended("a","met"),ended("b","missed"),ended("c","unknown")];
  it("is shown on the decision, and counted on the playbook it followed",()=>{
    const shown=new Map(withResults(records,records).map(r=>[r.id,r]));
    expect(shown.get("a")?.result).toBe("met: 4 minutes.");
    expect(shown.get("d")).not.toHaveProperty("result");
    expect(shown.get("how")?.record).toEqual({met:1,missed:1});
    // The proposal as it was before the owner accepted it, or a decision changed since, has no result of its own.
    for(const other of [accepted("a",1),accepted("a",3)]){
      expect(withResults([other],records)).toEqual([other]);
      expect(withResults([playbook],[playbook,other,ended("a","met")])).toEqual([playbook]);
    }
    expect(withResults([playbook],[playbook])).toEqual([playbook]);
    // New wording has no results of its own yet.
    expect(withResults([{...playbook,revision:2}],records)[0]).not.toHaveProperty("record");
    expect(withResults([playbook],[playbook,accepted("a"),{...ended("a","met"),basis_changed:true}])[0]).not.toHaveProperty("record");
  });
  it("fills one note with the employee's own suggestions and the owner's ratings, newest first",()=>{
    const declined={...accepted("e"),recorded_at:"2026-01-09",lesson:"Longer hours",
      evidence:{basis:[],choice:{proposal:{id:"e",revision:1},response:"Declined",accepted:false,receipt:"r"}}};
    const rating={rating:"negative" as const,comment:"Too long",at:new Date("2026-01-10")};
    const note=resultsNote("employee",[...records,declined,{...accepted("f"),contributor_id:"other"},ended("f","met")],[rating],1500)!;
    expect(note.split("\n").slice(2)).toEqual(["- 2026-01-10 · The owner rated a reply bad: Too long","- 2026-01-09 · Longer hours · declined by the owner",
      ...["met","missed","unknown"].map(result=>"- 2026-01-04 · Second pickup counter · "+result+": 4 minutes.")]);
    expect(resultsNote("employee",[playbook,accepted("d")],[],1500)).toBeUndefined();
    expect(resultsNote("employee",Array(50).fill(declined),[rating],300)!.length).toBeLessThanOrEqual(300);
    // One long suggestion with a long result is shortened and leaves room for the rest.
    const long=[{...accepted("g"),recorded_at:"2026-01-11",lesson:"Longer. ".repeat(400)},{...ended("g","met"),evidence:{basis:[],
      outcome:{decision:{id:"g",revision:2},adoption:"observed" as const,result:"met" as const,comparison:"Counted. ".repeat(400)}}}];
    const shortened=resultsNote("employee",[...long,declined],[{...rating,comment:"Too long. ".repeat(400)}],1500)!;
    expect(shortened).toContain(" · met: Counted.");
    expect(shortened).toContain("rated a reply bad: Too long.");
    expect(shortened).toContain("Longer hours · declined by the owner");
  });
});

describe("a plan",()=>{
  it("is checked the morning after its last day on the café's clock, across a clock change",()=>{
    const at=(through:string,zone:string)=>new Date(reviewAt({from:through,through},zone)*1000).toISOString();
    expect(at("2026-01-06","America/Los_Angeles")).toBe("2026-01-07T18:00:00.000Z");
    // The clock moves forward on the night of March 7 and back on October 31.
    expect(at("2026-03-07","America/Los_Angeles")).toBe("2026-03-08T17:00:00.000Z");
    expect(at("2026-10-31","America/Los_Angeles")).toBe("2026-11-01T18:00:00.000Z");
    expect(at("2026-12-31","Pacific/Auckland")).toBe("2026-12-31T21:00:00.000Z");
  });
  it("starts after the owner's yes: a first day that has gone moves, the length stays, and a trial that is over needs new dates",()=>{
    const week={from:"2026-12-23",through:"2026-12-29"};
    expect(trialDays(week,"2026-12-20")).toBe(week);
    expect(trialDays(week,"2026-12-23")).toBe(week);
    expect(trialDays(week,"2026-12-28")).toEqual({from:"2026-12-29",through:"2027-01-04"});
    expect(trialDays(week,"2026-12-30")).toBeUndefined();
    expect(trialDays({from:"2026-12-24",through:"2026-12-24"},"2026-12-24")).toEqual({from:"2026-12-24",through:"2026-12-24"});
    expect(trialDays({from:"2026-12-24",through:"2026-12-24"},"2026-12-25")).toBeUndefined();
    expect(trialDays({from:"2026-12-29",through:"2026-12-24"},"2026-12-20")).toBeUndefined();
  });
  it("names one person the app knows, or nobody",()=>{
    const people=[{id:"o",name:"The owner",role:"Owner",kind:"owner" as const},{id:"m",name:"Maya",role:"Operations",kind:"employee" as const},
      {id:"1",name:"Pat",role:"Staff member",kind:"staff" as const},{id:"2",name:"Pat",role:"Staff member",kind:"staff" as const}];
    expect(whoActs({name:" maya "},people)?.id).toBe("m");
    expect(whoActs({name:"owner"},people)?.kind).toBe("owner");
    expect(whoActs({name:"Pat"},people)).toBeUndefined();
    expect(whoActs({name:"sam"},[...people,{id:"3",name:"Sam Reyes",role:"Staff member",kind:"staff"}])?.id).toBe("3");
    expect(whoActs({name:"Pat",id:"2"},people)?.id).toBe("2");
    // Someone who left is nobody, even when another person has the same name.
    expect(whoActs({name:"Maya",id:"gone"},people)).toBeUndefined();
    expect(whoActs(undefined,people)).toBeUndefined();
    // What an employee writes as the person. Only an exact name is told; two in one plan are asked about, not dropped.
    const all=[...people,{id:"3",name:"Sam Reyes",role:"Staff member",kind:"staff" as const}], ids=(who:string)=>{ const {person,unclear}=namedPerson(who,all); return person?.id ?? unclear?.map(one=>one.id); };
    expect([ids("Sam (barista)"),ids("the owner"),ids("Sam and Maya"),ids("Sam & Priya"),ids("Pat")]).toEqual(["3","o",["3","m"],["3"],["1","2"]]);
    // Someone else who has the same first name, and a company, are nobody the app can tell.
    expect(["Sam Patel","Samantha","Sam's Bakery","Bay Dairy","Smith and Sons"].map(ids)).toEqual([undefined,undefined,undefined,undefined,undefined]);
  });
});

describe("daily summary",()=>{
  const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"UTC"});
  it("lists an accepted plan whose review is not yet concluded",()=>{
    const accepted={...plan,evidence:{...plan.evidence!,choice:{proposal:decision,response:"Yes",accepted:true,receipt:"r"}}};
    const summary=dailySummary([accepted],"2026-01-05",date);
    expect(summary.lesson).toBe("In progress: Second pickup counter. Checked 2026-01-11.");
    expect(summary.basis).toContainEqual({id:"plan",revision:2});
  });
  it("keeps a non-empty brief on a quiet day",()=>{
    const summary=dailySummary([],"2026-01-05",date);
    expect(summary.lesson).toBe("Nothing new to report.");
    expect(summary.basis).toEqual([]);
  });
  it("does not list a plan whose outcome is already recorded",()=>{
    const accepted={...plan,evidence:{...plan.evidence!,choice:{proposal:decision,response:"Yes",accepted:true,receipt:"r"}}};
    const finding={...record("finding",{basis:[decision],outcome:{decision,adoption:"observed",result:"met",comparison:"Owner reported 4 minutes."}}),
      recorded_at:"2026-01-05"};
    expect(dailySummary([accepted,finding],"2026-01-05",date).lesson).not.toContain("In progress");
  });
});
