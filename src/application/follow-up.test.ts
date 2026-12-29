import {describe,it,expect} from "vitest";
import type {CafeKnowledge,KnowledgeEvidence} from "../business/workforce-store";
import {calculateReport,availableReports,type ReportInput} from "./follow-up";
import {actionId,approvedText,orderTerms} from "./owner-actions";

const basis={id:"source",revision:2};
const run=(evidence:Partial<KnowledgeEvidence>,kind:ReportInput["kind"],values:ReportInput["values"])=>
  calculateReport({evidence,author:"owner"} as CafeKnowledge,{basis,revision:0,kind,source:"Physical count",date:"2026-12-01",values});
const plan={choice:{accepted:true}} as Partial<KnowledgeEvidence>;
describe("operating observations",()=>{
  it("distinguishes confirmed shifts and actual coverage",()=>{
    expect(run(plan,"coverage",{required:8,assigned:8,accepted:6})).toContain("Actual coverage unknown");
    expect(run(plan,"coverage",{required:8,assigned:8,accepted:6,worked:5})).toContain("3 hours uncovered");
  });
  it("recognizes only actual receipts and keeps response, visits and impact distinct",()=>{
    const receipt=(purpose:string,state="sent")=>({delivery:{purpose,state}} as Partial<KnowledgeEvidence>);
    const values={realized:0,currency:"USD",replies:2};
    expect(run(receipt("event","unknown"),"event",values)).toBeUndefined();
    expect(run(receipt("event"),"event",{...values,quotes:1,bookings:0})).toContain("0 bookings. Realized revenue 0 USD");
    expect(run(receipt("outreach"),"outreach",{...values,visits:2})).toContain("Incremental impact unknown");
  });
  it("binds the displayed commitment to the approval and respects currency precision",()=>{
    const purpose={type:"order" as const,item:"Milk",packSize:"1 L",packs:3,price:2.01,currency:"USD",expiresAt:"2027-02-02T01:00:00Z"};
    expect(approvedText("Deliver",purpose)).toContain("Maximum total 6.03 USD");
    expect(orderTerms({...purpose,price:0.005})).toBeUndefined();
    const asked=(terms:object)=>actionId({name:"send_email",turn_id:"a",call_id:"b",arguments:{purpose:terms}});
    expect(asked(purpose)).not.toEqual(asked({...purpose,packs:4}));
  });
});

describe("report forms",()=>{
  it("offers only the forms the saved record supports",()=>{
    const kinds=(evidence:Partial<KnowledgeEvidence>,extra:Partial<CafeKnowledge>={})=>availableReports({evidence,author:"owner",...extra} as CafeKnowledge).map(r=>r.kind);
    expect(kinds(plan)).toEqual(["coverage","measurement"]);
    expect(kinds({delivery:{state:"sent",purpose:"event"}} as Partial<KnowledgeEvidence>)).toEqual(["event","measurement"]);
    expect(kinds(plan,{basis_changed:true})).toEqual([]);
    expect(kinds(plan,{role:"private"})).toEqual([]);
    expect(kinds({})).toEqual([]);
  });
});
