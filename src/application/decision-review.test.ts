import { describe,expect,it } from "vitest";
import type { CafeKnowledge, KnowledgeEvidence } from "../business/workforce-store";
import { dailySummary,reviewDayCount,reviewFinding } from "./decision-review";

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
const applied = {...record("report",{basis:[decision],implementation:{decision,adoption:"observed",day:"2026-01-01"}}),
  author:"owner" as const,author_id:"owner"};
// The owner reports the measured period; the review compares only what the owner reported.
function ownerMeasure(amount:number,over:Partial<NonNullable<KnowledgeEvidence["measurement"]>>={}) {
  return {...record("measure",{basis:[decision],report:{kind:"measurement",source:"Ledger",date:"2026-01-09",values:{}},
    measurement:{amount,metric:"Wait",unit:"minutes",method:"Reported",period:period.from+" through "+period.through,
      grain:"Owner observation",coverage:"partial",...over}}),author:"owner" as const,author_id:"owner"};
}

describe("decision review",()=>{
  it.each([[4,"met"],[5,"met"],[6,"missed"]] as const)("compares a lower target to the owner's reported %d",(amount,result)=>{
    const value = reviewFinding(plan,[applied,ownerMeasure(amount)],"event");
    expect(value).toMatchObject({status:"proposed",evidence:{invocation:"event",measurement:{amount},
      basis:[decision,{id:"report",revision:1},{id:"measure",revision:1}],outcome:{decision,result,adoption:"observed"}}});
    expect(value.lesson).toContain("Owner reported "+amount);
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
  it("records an unimplemented plan and a changed basis without a measurement",()=>{
    const skipped = {...applied,evidence:{...applied.evidence!,implementation:{decision,adoption:"unimplemented" as const}}};
    expect(reviewFinding(plan,[skipped]).evidence?.outcome).toMatchObject({result:"unimplemented",adoption:"unimplemented"});
    expect(reviewFinding({...plan,basis_changed:true},[applied],"event").evidence?.outcome)
      .toMatchObject({result:"inconclusive",basisChangedAtReview:true});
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

describe("daily summary",()=>{
  const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"UTC"});
  it("lists an accepted plan whose review is not yet concluded",()=>{
    const accepted={...plan,evidence:{...plan.evidence!,choice:{proposal:decision,response:"Yes",accepted:true,receipt:"r"}}};
    const summary=dailySummary([accepted],"2026-01-05",date,"owner");
    expect(summary.lesson).toContain("Pickup · review due 2026-01-11.");
    expect(summary.basis).toContainEqual({id:"plan",revision:2});
  });
  it("keeps a non-empty brief on a quiet day",()=>{
    const summary=dailySummary([],"2026-01-05",date,"owner");
    expect(summary.lesson).toBe("Nothing new to report.");
    expect(summary.basis).toEqual([]);
  });
  it("does not list a plan whose outcome is already recorded",()=>{
    const accepted={...plan,evidence:{...plan.evidence!,choice:{proposal:decision,response:"Yes",accepted:true,receipt:"r"}}};
    const finding={...record("finding",{basis:[decision],outcome:{decision,adoption:"observed",result:"met",comparison:"Owner reported 4 minutes."}}),
      recorded_at:"2026-01-05"};
    expect(dailySummary([accepted,finding],"2026-01-05",date,"owner").lesson).not.toContain("review due");
  });
});
