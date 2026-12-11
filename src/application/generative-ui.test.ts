import { z } from "zod";
import { ownerQuestions } from "./conversation-contract";
import {expect,it} from "vitest";
import {buildPresentParameters} from "@assistant-ui/generative-ui/react";
import {toSpecCatalog} from "@assistant-ui/generative-ui/spec";
import {createSpecTools,specGuidanceModule,SPEC_TOOL_RESULTS_RULE} from "generative-frame/spec/tools";
import {createPresentationTools,employeeComponentSchemas,presentTool,promptUserTool,presentationInstructions,restorePresentationTools,ownerPresentationObjective,previewWidgetTool} from "./generative-ui";
import {buildWidgetInstructions} from "generative-frame/tools";
import type {AgentSessionItem} from "../ai/managed-agents";
it("uses the upstream present schema, and asks the owner in Assistant UI's question shape",()=>{
  const upstream=buildPresentParameters(employeeComponentSchemas);
  expect(presentTool.parameters).toEqual(upstream);
  // prompt_user is a question request, drawn by Assistant UI's own question card, not a composed UI.
  expect(promptUserTool.parameters).toEqual(z.toJSONSchema(ownerQuestions));
  expect(JSON.stringify(promptUserTool.parameters).length).toBeLessThan(4000);
});
it("uses native spec declaration and loads native catalog guidance on demand",async()=>{
  const {catalog}=toSpecCatalog(employeeComponentSchemas);
  const tools=createPresentationTools();
  const options={customRules:[SPEC_TOOL_RESULTS_RULE]};
  const native=createSpecTools(catalog,options).render_spec;
  expect(tools.render_spec.inputSchema).toEqual(native.inputSchema);
  expect(tools.render_spec.description).toEqual(native.description);
  const guidance=await tools.read_me.execute({modules:["spec"]});
  expect(guidance).toContain(specGuidanceModule(catalog,options).guidance());
});

it("uses unmodified upstream format guidance with on-demand catalog loading",async()=>{
  const tools=createPresentationTools();
  const onDemand=await buildWidgetInstructions(tools,{preload:{modules:[]}});
  const preloaded=await buildWidgetInstructions(tools,{preload:{modules:["spec"]}});
  const guidance=await tools.read_me.execute({modules:["spec"]});
  expect(await presentationInstructions()).toBe([ownerPresentationObjective,onDemand].join("\n\n"));
  // The guidance stays discoverable, not in every session's initial prompt.
  expect(preloaded).toContain(guidance);
  expect(onDemand).not.toContain(guidance);
  expect(Buffer.byteLength(onDemand)).toBeLessThan(Buffer.byteLength(preloaded));
  expect(await createPresentationTools().read_me.execute({modules:["spec"]})).toBe(guidance);
});
it("replays native completed widget and spec calls across requests, including repairable spec validation",async()=>{
  const items: AgentSessionItem[]=[];
  const first=createPresentationTools();
  const record=async(name:"show_widget"|"edit_widget"|"render_spec",args:unknown)=>{
    const result=await first[name].execute(args as never);
    items.push({type:"mcp_call",server_label:"aicafe",name,status:"completed",arguments:JSON.stringify(args),output:JSON.stringify({content:[{type:"text",text:JSON.stringify(result)}]}),error:null} as AgentSessionItem);
    return result;
  };
  await record("show_widget",{title:"same",widget_code:"<p>Old quantity</p>"});
  await record("render_spec",{title:"same",spec:{root:"fact",elements:{fact:{type:"Fact",props:{label:"Stock",value:"10"}}}}});
  // Native render_spec retains the partially invalid version for repair.
  expect(await record("render_spec",{title:"same",patches:JSON.stringify({op:"replace",path:"/elements/fact/type",value:"UnknownFixtureComponent"})})).toMatchObject({ok:false});
  await record("render_spec",{title:"same",patches:JSON.stringify({op:"replace",path:"/elements/fact/type",value:"Fact"})});
  async function* history(){yield* items;}
  const restored=await restorePresentationTools(history());
  const edit={title:"same",edits:[{old_string:"Old quantity",new_string:"New quantity"}]};
  expect(await restored.edit_widget.execute(edit)).toEqual(await first.edit_widget.execute(edit));
  const patch={title:"same",patches:JSON.stringify({op:"replace",path:"/elements/fact/props/value",value:"15"})};
  expect(await restored.render_spec.execute(patch)).toEqual(await first.render_spec.execute(patch));
  async function* empty(){}
  const other=await restorePresentationTools(empty());
  expect(await other.edit_widget.execute(edit)).toMatchObject({ok:false});
});

it("advertises the native browser preview schema as a nonblocking function",()=>{
 const upstream=createPresentationTools().preview_widget;
 expect(previewWidgetTool).toMatchObject({type:"function",name:upstream.name,parameters:upstream.inputSchema,description:upstream.description,async:true,defer_loading:true});
});

// Upstream-only controls: no AI Cafe renderer or history adapter participates.
// Keep these scoped to the installed library contract, not model prompt routing.
it("renders the native default card, table and SVG chart directly",async()=>{
  const {renderToStaticMarkup}=await import("react-dom/server");
  const {defaultGenerativeUILibrary:library,renderGenerativeUI}=await import("@assistant-ui/generative-ui/react");
  const render=(node:unknown)=>renderToStaticMarkup(renderGenerativeUI(node,library));
  expect(render({_type:"Card",title:"Inventory",children:[{_type:"Fact",label:"Cups",value:"42"}]})).toContain("42");
  const table=render({_type:"Table",columns:[{label:"Item"},{label:"Count"}],rows:[["Cups","42"]]});
  expect(table).toContain("<table");expect(table).toContain("Cups");expect(table).toContain("42");
  const chart=render({_type:"Chart",variant:"bar",data:[{label:"Cups",value:42},{label:"Lids",value:30}]});
  expect(chart).toContain("<svg");expect(chart).toContain("Cups: 42");
});

it("compares native registry seeding against uninterrupted state before replacing saved-call restoration",async()=>{
  const {createWidgetRegistry,createWidgetTools}=await import("generative-frame/tools");
  const registry=createWidgetRegistry(),tools=createWidgetTools({registry});
  expect(await tools.show_widget.execute({title:"stock",widget_code:"<p>10</p>"})).toMatchObject({ok:true,version:1});
  expect(await tools.edit_widget.execute({title:"stock",edits:[{old_string:"10",new_string:"20"}]})).toMatchObject({ok:true,version:2});
  const seeded=createWidgetRegistry(registry.list()),restored=createWidgetTools({registry:seeded});
  const patch={title:"stock",edits:[{old_string:"20",new_string:"30"}]};
  const [a,b]=await Promise.all([tools.edit_widget.execute(patch),restored.edit_widget.execute(patch)]);
  expect(registry.get("stock")?.code).toBe(seeded.get("stock")?.code);
  // Pinned 0.0.12 seed accepts code/title, not prior version. Reevaluate
  // this negative control on a pin upgrade; do not lose version parity.
  expect(a).toMatchObject({ok:true,version:3});
  expect(b).toMatchObject({ok:true,version:2});
});

it("uses the upstream spec state option to preserve version and next patch exactly",async()=>{
  const {catalog}=toSpecCatalog(employeeComponentSchemas);
  // Use the native option's type directly; no second representation.
  const source:NonNullable<NonNullable<Parameters<typeof createSpecTools>[1]>["specs"]>=new Map();
  const tools=createSpecTools(catalog,{specs:source});
  expect(await tools.render_spec.execute({title:"stock",spec:{root:"fact",elements:{fact:{type:"Fact",props:{label:"Count",value:"10"}}}}})).toMatchObject({ok:true});
  expect(await tools.render_spec.execute({title:"stock",patches:JSON.stringify({op:"replace",path:"/elements/fact/props/value",value:"20"})})).toMatchObject({ok:true});
  const seeded=new Map(structuredClone([...source]));
  const connectedState=new Map(structuredClone([...source]));
  const connected=createPresentationTools(connectedState);
  const resumed=createSpecTools(catalog,{specs:seeded});
  const patch={title:"stock",patches:JSON.stringify({op:"replace",path:"/elements/fact/props/value",value:"30"})};
  const expected=await tools.render_spec.execute(patch);
  expect(await resumed.render_spec.execute(patch)).toEqual(expected);
  expect(await connected.render_spec.execute(patch)).toEqual(expected);
  expect([...connectedState]).toEqual([...source]);
  expect([...seeded]).toEqual([...source]);expect(source.get("stock")?.version).toBe(3);
});

it("forwards the native Interactables create definition using the same upstream schema formatter as updates", async () => {
  const {unstable_interactableTool}=await import("@assistant-ui/react");
  const {toJSONSchema}=await import("assistant-stream");
  const {documentComponent,documentDraftTool}=await import("./generative-ui");
  const native=unstable_interactableTool({description:documentDraftTool.description,stateSchema:documentComponent.properties,render:()=>null});
  expect(native.parameters).toBe(documentComponent.properties);
  expect(documentDraftTool.parameters).toEqual(toJSONSchema(native.parameters!));
  expect(documentDraftTool.description).toBe(native.description);
  expect(await (native.execute as () => Promise<unknown>)()).toEqual({success:true});
});
