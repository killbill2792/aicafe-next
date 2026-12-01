import { CHART_TYPES, validateSpec } from "diagrammatic/spec";
import type { ChartSpec } from "diagrammatic/spec";

// Diagrammatic documents a loose spec object and native validateSpec, not
// an application-owned chart grammar. The MCP tool is only its transport.
export const chartTool = {
  name: "render_chart",
  description: "Draw a chart from a Diagrammatic spec. The diagrammatic read_me module exposes the installed chart types.",
  inputSchema: {type:"object",properties:{spec:{type:"object",additionalProperties:true,description:"Diagrammatic chart specification."}},required:["spec"],additionalProperties:false} as const,
  async execute({spec}:{spec:unknown}) {
    try { checkedChart(spec); return {ok:true}; }
    catch (error) { return {ok:false,error:error instanceof Error ? error.message : String(error)}; }
  },
};
export const diagrammaticGuidance = {
  name:"diagrammatic",summary:"Diagrammatic chart specifications",
  guidance: () => [
    "Installed Diagrammatic chart types: "+CHART_TYPES.join(", ")+".",
    "Upstream spec reference: https://www.assistant-ui.com/diagrammatic/docs/ai-specs"
  ].join("\n"),
};
// Upstream validates data shapes but forwards additional SVG props. Guard the
// resource and security boundary without implementing another chart renderer.
export function checkedChart(input:unknown):ChartSpec {
  if ((JSON.stringify(input)?.length ?? 0)>48_000) throw new Error("Chart is too large.");
  function check(value:unknown,depth=0) {
    if (depth>12) throw new Error("Chart is too deeply nested.");
    if (typeof value==="number"&&!Number.isFinite(value)) throw new Error("Invalid value.");
    if (Array.isArray(value)) {
      if(value.length>1000) throw new Error("Chart has too many values.");
      for(const entry of value) check(entry,depth+1);
    } else if(value&&typeof value==="object") {
      for (const [key,child] of Object.entries(value)) {
        if (/^(on[A-Z]|dangerouslySetInnerHTML$|__proto__$|prototype$|constructor$|href$|xlinkHref$|style$|ref$|children$|src$|filter$|clipPath$|mask$)/.test(key)) throw new Error("Unsafe chart property.");
        if (depth===0&&["width","height"].includes(key)&&(typeof child!=="number"||child<1||child>1600)) throw new Error("Chart size is outside the local limit.");
        if (typeof child==="string" && /url\s*\(|(?:https?:|data:|javascript:|file:)\/\//i.test(child)) throw new Error("External resources are not supported in charts.");
        check(child,depth+1);
      }
    }
  }
  check(input);
  return validateSpec(input);
}
