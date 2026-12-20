import {describe,it,expect} from "vitest";
import type {CafeKnowledge,KnowledgeEvidence} from "../business/workforce-store";
import {calculateReport,availableReports,type ReportInput} from "./follow-up";
import {approvedText,emailApprovalId,orderTerms} from "./conversation-contract";

const basis={id:"source",revision:2};
const run=(evidence:Partial<KnowledgeEvidence>,kind:ReportInput["kind"],values:ReportInput["values"])=>
  calculateReport({evidence,author:"owner"} as CafeKnowledge,{basis,revision:0,kind,source:"Physical count",date:"2026-12-01",values});
const sold={projection:{dimensions:["a","b"]},windows:[{}],measurement:{amount:6,coverage:"complete"},
  variants:[{label:"Small",amount:2},{label:"Large",amount:4}]} as Partial<KnowledgeEvidence>;
const plan={choice:{accepted:true}} as Partial<KnowledgeEvidence>;
describe("operating observations",()=>{
  it("uses each sold variant once, keeps uncertainty and separates legitimate usage",()=>{
    const recipe={unit:"oz",low0:1,high0:1,low1:3,high1:4};
    expect(run(sold,"inventory",recipe)).toContain("14–18 oz");
    expect(run(sold,"inventory",{...recipe,opening:25,received:6,moves:-1,closing:10,other:3})).toContain("difference -1–3 oz");
    expect(run(sold,"inventory",{...recipe,low1:5})).toBeUndefined();
    expect(()=>run(sold,"inventory",{...recipe,amount:100})).toThrow();
    expect(availableReports({evidence:sold,basis_changed:true} as CafeKnowledge)).toEqual([]);
    expect(availableReports({evidence:sold,role:"private"} as CafeKnowledge)).toEqual([]);
  });
  it("reports measured depletion before non-sale use is known",()=>{
    const evidence={...sold,measurement:{...sold.measurement,period:"20261201 through 20261201"}} as Partial<KnowledgeEvidence>;
    const recipe={unit:"oz",low0:1,high0:1,low1:3,high1:4};
    const movements={...recipe,opening:25,received:6,moves:-1};
    expect(run(evidence,"inventory",movements)).toContain("Record closing count including open stock in oz");
    const partial=run(evidence,"inventory",{...movements,closing:10});
    expect(partial).toContain("14–18 oz for 6 sold in 20261201 through 20261201");
    expect(partial).toContain("Depletion 20 oz. Unexplained difference and losses unknown. Record known non-sale use in oz.");
    expect(run(evidence,"inventory",{...movements,closing:10,other:0})).toContain("Unexplained difference 2–6 oz");
  });
  it("holds missing stock and rounds only after a measured offset",()=>{
    const supply={unit:"L",usage:0.3,buffer:25,pack:0.5,currency:"USD",price:3};
    expect(run(sold,"supply",supply)).toContain("Count available stock");
    expect(run(sold,"supply",{...supply,offset:0.3})).toContain("4 packs of 0.5 L after 0.3 L available. Estimate 12 USD");
  });
  it("distinguishes recorded margin, confirmed shifts and actual coverage",()=>{
    const sales={...sold,projection:{field:"amount",dimensions:[]},measurement:{...sold.measurement,unit:"USD"}} as Partial<KnowledgeEvidence>;
    expect(run(sales,"margin",{adjustments:-1,costs:2})).toContain("Recorded margin 3 USD");
    expect(run(plan,"coverage",{required:8,assigned:8,accepted:6})).toContain("Actual coverage unknown");
    expect(run(plan,"coverage",{required:8,assigned:8,accepted:6,worked:5})).toContain("3 hours uncovered");
  });
  it("identifies refunds already included in a signed net-sales basis",()=>{
    const day="20261201 through 20261201";
    const measurements=(field:string,amount:number)=>({
      ...sold,projection:{field,dimensions:[]},measurement:{...sold.measurement,amount,unit:"USD",period:day},
    }) as Partial<KnowledgeEvidence>;
    const gross=measurements("amount",100), net=measurements("netSales",92);
    const adjustments=(evidence:Partial<KnowledgeEvidence>)=>availableReports({evidence} as CafeKnowledge)
      .find(report=>report.kind==="margin")?.fields.find(field=>field.key==="adjustments")?.label;
    expect(adjustments(gross)).toContain("refunds missing from check amounts");
    expect(adjustments(net)).toContain("exclude item refunds already counted");
    expect(run(gross,"margin",{adjustments:-9,costs:15})).toContain("Recorded margin 76 USD");
    expect(run(net,"margin",{adjustments:-1,costs:15})).toContain("Recorded margin 76 USD");
    expect(run(net,"margin",{adjustments:-1,costs:15})).toContain("92 USD in sales after recorded item refunds for "+day);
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
    expect(emailApprovalId("a","b",{purpose})).not.toEqual(emailApprovalId("a","b",{purpose:{...purpose,packs:4}}));
  });
});
