import { CHART_TYPES, validateSpec } from "diagrammatic/spec";
import type { ChartSpec } from "diagrammatic/spec";

export const chartTool = {
  name: "render_chart",
  description: "Draw a chart from actual authorized data. For advanced chart shapes, load the diagrammatic module using read_me. Send a complete JSON spec; ordinary text answers do not need this tool.",
  inputSchema: {type:"object",properties:{spec:{type:"object",additionalProperties:true,description:"Diagrammatic chart spec with type and data."}},required:["spec"],additionalProperties:false} as const,
  async execute({spec}:{spec:unknown}) {
    try { checkedChart(spec); return {ok:true}; }
    catch { return {ok:false,error:"Invalid or excessive chart specification. Check the requested chart's schema."}; }
  },
};
export const diagrammaticGuidance = {
  name:"diagrammatic",summary:"Advanced native SVG chart forms and data shapes",
  guidance: () => [
    "Use render_chart with a complete Diagrammatic JSON spec. Types: "+CHART_TYPES.join(", ")+".",
    'For example: {"type":"column","v":"dg/1","title":"Weekly sales","items":[{"label":"W1","value":120},{"label":"W2","value":140}]}',
    'A gauge uses {"type":"gauge","value":0.7}; a sparkline uses {"type":"sparkline","data":[1,2,3]}. Use actual values, not invented data.',
    "Use documented data props for each form. No arbitrary SVG attributes, event handlers, styles, raw markup or links. If uncertain, choose a supported simpler chart."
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
        if (/^(on[A-Z]|on[a-z]|dangerouslySetInnerHTML$|__proto__$|prototype$|constructor$|href$|xlinkHref$|style$|ref$|children$|src$|filter$|clipPath$|mask$)/.test(key)) throw new Error("Unsafe chart property.");
        if (depth===0&&key==="title"&&typeof child!=="string") throw new Error("Invalid chart title.");
        if (depth===0&&["width","height"].includes(key)&&(typeof child!=="number"||child<1||child>1600)) throw new Error("Chart size is outside the local limit.");
        if (typeof child==="string" && /url\s*\(|(?:https?:|data:|javascript:|file:)\/\//i.test(child)) throw new Error("External resources are not supported in charts.");
        check(child,depth+1);
      }
    }
  }
  check(input);
  return validateSpec(input);
}
