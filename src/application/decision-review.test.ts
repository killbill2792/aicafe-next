import { describe,expect,it } from "vitest";
import type { CafeKnowledge, KnowledgeEvidence } from "../business/workforce-store";
import { reviewFinding } from "./decision-review";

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
