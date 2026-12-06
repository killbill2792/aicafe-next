import {expect,it} from "vitest";
import {buildPresentParameters} from "@assistant-ui/generative-ui/react";
import {toSpecCatalog} from "@assistant-ui/generative-ui/spec";
import {createSpecTools,specGuidanceModule,SPEC_TOOL_RESULTS_RULE} from "generative-frame/spec/tools";
import {createPresentationTools,employeeComponentSchemas,presentTool,promptUserTool} from "./generative-ui";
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
