"use client";

import { TextMessagePartProvider, defineToolkit, unstable_interactableTool, useAuiState, useAui } from "@assistant-ui/react";
import { Component, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Chart } from "diagrammatic/spec";
import { download, safeName } from "./file-export";
import { Maximize2, Monitor } from "lucide-react";
import { MarkdownText } from "./assistant-ui/elements/markdown-text";
import { styledGenerativeUILibrary } from "./assistant-ui/elements/generative-ui";
import { CollapsibleRoot, CollapsibleTrigger, CollapsibleContent } from "./assistant-ui/elements/collapsible-root";
import { toSpecCatalog } from "@assistant-ui/generative-ui/spec";
import { createWidgetToolkit } from "generative-frame/assistant-ui";
import { createSpecToolkit } from "generative-frame/spec/assistant-ui";
import {
  JSONGenerativeUI, defaultGenerativeUILibrary, type ActionRegistry, type GenerativeUILibrary,
} from "@assistant-ui/generative-ui/react";
import { checkedChart, chartTool, documentComponent, documentDraftTool } from "../application/generative-ui";
import { Icon } from "./icons";
import { useNav } from "./ui";
import { DocumentWorkspace } from "./documents";

/** Use the same maintained Markdown renderer inside and outside conversations. */
export function Markdown({text}:{text:string}) {
  return <TextMessagePartProvider text={text}><MarkdownText smooth={false}/></TextMessagePartProvider>;
}

function DocumentLink({ title, byline, markdown }: { title?: string; byline?: string; markdown?: string }) {
  const nav = useNav();
  const name = title || "Document";
  return (
    <button className="artifact-chip" onClick={() => nav.openPanel({ kind: "document", title: name, byline, markdown: markdown ?? "" })}>
      <span className="ic"><Icon n="doc" /></span>
      <span style={{ minWidth: 0 }}><b>{name}</b><small>Document{byline ? " · " + byline : ""}</small></span>
      <span className="go">Open</span>
    </button>
  );
}

/**
 * The vocabulary the owner's client renders: Assistant UI's default generative UI library, plus `Document`, which
 * opens beside the conversation. The names and schemas are the ones employees are given (`generative-ui.ts`).
 */
const NativeMap = styledGenerativeUILibrary.Map!;
const MapSummary = defaultGenerativeUILibrary.Map!.render;
const MapGraphic = NativeMap.render;

export const ownerComponentLibrary = {
  ...defaultGenerativeUILibrary,
  Diagram: styledGenerativeUILibrary.Diagram!,
  Map: { ...NativeMap, render: (props: React.ComponentProps<typeof MapGraphic>) => (
    <CollapsibleRoot>
      <MapSummary {...props}/>
      <CollapsibleTrigger className="chip-btn">Load map from OpenStreetMap</CollapsibleTrigger>
      <CollapsibleContent><MapGraphic {...props}/></CollapsibleContent>
    </CollapsibleRoot>
  ) },
  Document: { ...documentComponent, render: (props: { title?: string; byline?: string; markdown?: string }) => <DocumentLink {...props} /> },
} satisfies GenerativeUILibrary;

/**
 * Every action the owner takes in a `prompt_user` UI answers it: Assistant UI makes a handler's return value the
 * tool result, so the action itself (its `type`, its fields and any form values under `$input`) returns to the
 * employee as the owner's answer. A `present` UI creates no result, so its actions return nothing to anyone.
 */
export const ownerAnswers: ActionRegistry = { dispatch: (action) => action, has: () => true };

const generative = new JSONGenerativeUI({ library: ownerComponentLibrary, actions: ownerAnswers, imageOrigins: [] });

const promptUser = generative.promptUser();
const RenderPrompt = promptUser.render;

function OwnerPrompt(props: React.ComponentProps<NonNullable<typeof RenderPrompt>>) {
  const disabled = useAuiState((state) => state.thread.isDisabled);
  const closed = props.artifact === "prompt_closed";
  if (!RenderPrompt) return null;
  // Assistant UI derives a result-less tool's status from its message. OpenAI
  // can finish this call's arguments while the surrounding turn is still running.
  const status = closed || props.artifact === "prompt_ready" ? { type: "complete" as const } : props.status;
  if (!closed && !disabled) return <>
    <RenderPrompt {...props} status={status} />
    {(props.artifact === "prompt_pending" || props.artifact === "prompt_ready") && (
      <button className="chip-btn prompt-recovery" type="button"
        onClick={() => props.addResult("I couldn't use the form. Please ask me again in plain text before taking any action.")}>
        Ask again in chat
      </button>
    )}
  </>;
  return <fieldset className="closed-prompt" disabled>
    <RenderPrompt {...props} status={status} />
    {closed && <p className="form-note">This question has closed.</p>}
  </fieldset>;
}

/** Keep the native renderer and its iframe in the same DOM parent. The
 * browser's top layer and CSS anchor position it over the existing canvas.
 * No portal, frame relocation, second render or state copy is needed. */
function ExpandablePresentation({ toolCallId, title, children }: { toolCallId: string; title: string; children: ReactNode }) {
  const nav = useNav();
  const id = useAuiState(s => s.threadListItem.remoteId);
  const surface = useRef<HTMLDivElement>(null);
  const expanded = nav.panel?.kind === "generated" && nav.panel.conversationId === id && nav.panel.toolCallId === toolCallId;
  useLayoutEffect(() => {
    const element = surface.current;
    if (!expanded || !element) return;
    element.setAttribute("popover", "manual");
    element.showPopover();
    return () => {
      if (element.matches(":popover-open")) element.hidePopover();
      element.removeAttribute("popover");
    };
  }, [expanded]);
  return <div ref={surface} className="generated-presentation">
    {id && !expanded && <button className="chip-btn generated-open" type="button" aria-label="Open generated content" onClick={() => {
      if (!surface.current || typeof surface.current.showPopover !== "function") {
        nav.toast("This browser cannot expand the content. It remains available here.");
        return;
      }
      nav.openPanel({kind:"generated", conversationId:id, toolCallId, title});
    }}><Maximize2 size={14} /> Open</button>}
    {children}
  </div>;
}
const { catalog, components } = toSpecCatalog(ownerComponentLibrary, { imageOrigins: [] });
const widgets = createWidgetToolkit({
  execution: "backend", display: "standalone", widgetId: false, renderReport: false,
  widget: { opaqueOrigin: true, csp: { cdnOrigins: [], connectOrigins: [], frameOrigins: [], allowEval: false }, maxHeight: 720 },
  spec: createSpecToolkit(catalog, { components, toolResults: true }),
  extraTools: { render_chart: chartTool },
});
// Import the native frontend preview executor only. All other entries keep
// their existing backend ownership; reuse the same native widget registry.
const { toolkit: previewToolkit } = createWidgetToolkit({
  registry: widgets.registry, execution: "frontend", previewScreenshot: false,
  widget: { opaqueOrigin: true, csp: { cdnOrigins: [], connectOrigins: [], frameOrigins: [], allowEval: false }, maxHeight: 720 },
});
const presentEntry = generative.present({ display: "standalone" });
type PresentProps = React.ComponentProps<NonNullable<typeof presentEntry.render>>;
function PresentSurface(props: PresentProps) {
  const Renderer = presentEntry.render;
  if (!Renderer) return null;
  if (props.args._type === "Document") return <Renderer {...props} />;
  return <ExpandablePresentation toolCallId={props.toolCallId} title="Generated content"><Renderer {...props} /></ExpandablePresentation>;
}
function SavedWidgetSurface({props,Renderer}:{props:PresentProps;Renderer:React.ComponentType<PresentProps>}) {
  const debugId=useRef(Math.random().toString(36).slice(2));
  useEffect(()=>{console.log("WIDGET_MOUNT",debugId.current,props.toolCallId);return()=>console.log("WIDGET_UNMOUNT",debugId.current,props.toolCallId)},[]);
  useEffect(()=>console.log("WIDGET_UPDATE",debugId.current,props.toolCallId,props.artifact,JSON.stringify(props.unstable_interactions)),[props.artifact,props.unstable_interactions]);

  const aui=useAui();
  if(props.artifact==="widget_state_loading") return <p role="status">Loading widget settings…</p>;
  const latest=props.unstable_interactions?.entries.at(-1);
  const state=latest?.type==="action"?latest.payload:undefined;
  return <ExpandablePresentation toolCallId={props.toolCallId} title={typeof props.args.title==="string"?props.args.title:"Generated content"}>
    <Renderer {...props}/>
    <div className="document-controls"><button className="chip-btn" onClick={()=>download(new Blob([JSON.stringify({args:props.args,settings:state??null},null,2)],{type:"application/json"}),safeName(typeof props.args.title==="string"?props.args.title:"widget")+".json")}>Export widget</button></div>
    {state && <div className="document-controls"><button className="chip-btn" onClick={()=>download(new Blob([JSON.stringify(state,null,2)],{type:"application/json"}),"widget-settings.json")}>Export settings</button><button className="chip-btn" onClick={()=>{const composer=aui.thread.composer();const text="Use these widget selections as data for my next request: "+JSON.stringify(state);composer.setText([composer.getState().text,text].filter(Boolean).join("\n\n"));}}>Share settings</button></div>}
  </ExpandablePresentation>;
}
const expandedWidgets = Object.fromEntries(Object.entries(widgets.toolkit).map(([name, entry]) => {
  if (!["show_widget", "edit_widget", "render_spec"].includes(name) || !entry || typeof entry !== "object" || !("render" in entry) || typeof entry.render !== "function") return [name, entry];
  const Renderer = entry.render as React.ComponentType<PresentProps>;
  return [name, { ...entry, render: (props: PresentProps) => <SavedWidgetSurface props={props} Renderer={Renderer} /> }];
})) as typeof widgets.toolkit;

class ChartBoundary extends Component<{children:ReactNode},{failed:boolean}> {
  state = {failed:false};
  static getDerivedStateFromError() { return {failed:true}; }
  render() { return this.state.failed ? <p role="status">This chart could not be drawn. The conversation and its data remain available.</p> : this.props.children; }
}

function ChartSurface({spec:input}:{spec:unknown}) {
  const area = useRef<HTMLDivElement>(null);
  let spec;
  try { spec = checkedChart(input); } catch { return <p role="status">This chart specification is incomplete or invalid.</p>; }
  const title = safeName(typeof spec.title === "string" ? spec.title : "chart");
  function saveSvg() {
    const svg = area.current?.querySelector("svg");
    if (!svg) return;
    const copy = svg.cloneNode(true) as SVGSVGElement;
    const originals = [svg,...svg.querySelectorAll("*")], copies = [copy,...copy.querySelectorAll("*")];
    originals.forEach((node,index)=>{
      const style = getComputedStyle(node);
      const target = copies[index] as SVGElement;
      for (const property of ["fill","stroke","stroke-width","opacity","font-family","font-size","font-weight","color","text-anchor"]) target.style.setProperty(property,style.getPropertyValue(property));
    });
    copy.setAttribute("xmlns","http://www.w3.org/2000/svg");
    download(new Blob([new XMLSerializer().serializeToString(copy)],{type:"image/svg+xml"}),title+".svg");
  }
  return <div>
    <div ref={area} className="diagrammatic-chart"><ChartBoundary key={JSON.stringify(spec)}><Chart spec={spec}/></ChartBoundary></div>
    <div className="document-controls"><button className="chip-btn" onClick={saveSvg}>SVG</button><button className="chip-btn" onClick={()=>download(new Blob([JSON.stringify(spec,null,2)],{type:"application/json"}),title+".json")}>Chart data</button></div>
  </div>;
}
const chartEntry = {
  ...widgets.toolkit.render_chart,
  display: "standalone" as const,
  render: (props: PresentProps) => <ExpandablePresentation toolCallId={props.toolCallId} title="Chart"><ChartSurface spec={props.args.spec}/></ExpandablePresentation>,
};

function ComputerActivityLink() {
  const id = useAuiState(s => s.threadListItem.remoteId);
  const { openPanel } = useNav();
  return <button type="button" className="chip-btn" disabled={!id} onClick={() => { if (id) openPanel({ kind: "computer", conversationId: id }); }}><Monitor size={16} />View computer activity</button>;
}

/** Assistant UI's backend and generative UI renderers, registered once by native tool name. */
export const generativeToolkit = defineToolkit({
  // Presented UI is an answer in its own right, so it renders on its own surface, not inside the working steps.
  ...expandedWidgets,
  preview_widget: previewToolkit.preview_widget!,
  document_draft: unstable_interactableTool({
    description:documentDraftTool.description,
    stateSchema:documentComponent.properties,
    render:({state,setState,version,streaming}) => {
      const readOnly=streaming || (version ? !version.isLatest : false);
      const shown=readOnly && version ? version.state : state;
      return <div>
        <DocumentWorkspace title={shown.title??"Document"} byline={shown.byline} markdown={shown.markdown??""} readOnly={readOnly}
          {...(!readOnly ? {onDraftChange:(markdown:string)=>setState(previous=>({...previous,markdown}))} : {})}/>
        {version && !version.isLatest && <button className="chip-btn" onClick={version.restore}>Restore this version</button>}
      </div>;
    },
  }),
  computer_use_call: { type: "backend", render: ComputerActivityLink },
  command_execution: { type: "backend", render: ComputerActivityLink },
  render_chart: chartEntry,
  present: { ...presentEntry, render: PresentSurface },
  prompt_user: { ...promptUser, render: OwnerPrompt },
});
