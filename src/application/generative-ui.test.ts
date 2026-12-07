import {expect,it} from "vitest";
import {buildPresentParameters} from "@assistant-ui/generative-ui/react";
import {toSpecCatalog} from "@assistant-ui/generative-ui/spec";
import {createSpecTools,specGuidanceModule,SPEC_TOOL_RESULTS_RULE} from "generative-frame/spec/tools";
import {createPresentationTools,employeeComponentSchemas,presentTool,promptUserTool,presentationInstructions,restorePresentationTools,ownerPresentationObjective,previewWidgetTool} from "./generative-ui";
import {buildWidgetInstructions} from "generative-frame/tools";
import type {AgentSessionItem} from "../ai/managed-agents";
it("uses upstream present and prompt schemas without a second grammar",()=>{
  const upstream=buildPresentParameters(employeeComponentSchemas);
  expect(presentTool.parameters).toEqual(upstream);
  expect(promptUserTool.parameters).toEqual(upstream);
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
  expect(await presentationInstructions()).toBe([ownerPresentationObjective,await buildWidgetInstructions(createPresentationTools(),{preload:{modules:[]}})].join("\n\n"));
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
