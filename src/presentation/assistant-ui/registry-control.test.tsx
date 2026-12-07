import { renderToStaticMarkup } from "react-dom/server";
import { AssistantRuntimeProvider, useLocalRuntime, useExternalStoreRuntime, TextMessagePartProvider, type ThreadMessageLike, type ChatModelAdapter } from "@assistant-ui/react";
import { expect, it } from "vitest";
import { Thread } from "./elements/thread.aui";
import { ThreadList } from "./elements/thread-list.aui";

// Stock upstream reference, without AI Cafe conversation wrappers or a model call.
// Browser behaviour is covered separately by the existing owner-app journey.
const adapter: ChatModelAdapter = { async *run() {} };
function Control() {
  const runtime = useLocalRuntime(adapter);
  return <AssistantRuntimeProvider runtime={runtime}><ThreadList/><Thread autoFocus={false}/></AssistantRuntimeProvider>;
}
it("renders the maintained Thread and ThreadList together on the installed native runtime", () => {
  const html = renderToStaticMarkup(<Control/>);
  expect(html).toContain("aui-thread-root");
  expect(html).toContain("aui-composer-root");
  expect(html).toContain('data-slot="aui_thread-list-root"');
  expect(html).toContain("How can I help you today?");
  expect(html).toContain("New Thread");
});

import { AgentStatus, TaskTray } from "./elements/agent-status.aui";
import { MarkdownText } from "./elements/markdown-text";

function TaskControl({running}:{running:boolean}) {
  const messages: ThreadMessageLike[] = [{
    id:"parent",role:"assistant",content:[{
      type:"tool-call",toolCallId:"task-1",toolName:"ask_coworker",args:{description:"Check stock"},
      messages:[{id:"child",role:"assistant",content:[{type:"text",text:"Stock found"}],status:{type:"complete",reason:"stop"},createdAt:new Date(0),metadata:{unstable_state:null,unstable_annotations:[],unstable_data:[],steps:[],custom:{}}}],
      ...(!running?{result:"Done"}:{})
    }],status:running?{type:"running"}:{type:"complete",reason:"stop"}
  }];
  const runtime=useExternalStoreRuntime({messages,convertMessage:(message:ThreadMessageLike)=>message,isRunning:running,onNew:async()=>{}});
  return <AssistantRuntimeProvider runtime={runtime}><AgentStatus/><TaskTray/></AssistantRuntimeProvider>;
}
it("native task selectors and tray use nested runtime messages without a second task store",()=>{
  const running=renderToStaticMarkup(<TaskControl running/>);
  expect(running).toContain("Check stock");
  expect(running).toContain('data-slot="agent-status"');
  const finished=renderToStaticMarkup(<TaskControl running={false}/>);
  expect(finished).toContain("1 task done");
});
it("maintained markdown blocks remote image requests until owner chooses to load",()=>{
  const html=renderToStaticMarkup(<TextMessagePartProvider text={"# Stock\n\n![Private image](https://example.invalid/stock.png)"}><MarkdownText imageOrigins={[]}/></TextMessagePartProvider>);
  expect(html).toContain("Load from");
  expect(html).toContain("example.invalid");
  expect(html).not.toContain('src="https://example.invalid/stock.png"');
});

import { CanvasSplit, CanvasSplitThread, CanvasSplitDocument } from "./elements/canvas-split";
it("maintained canvas split accepts the actual conversation and document surfaces without a second thread",()=>{
  const html=renderToStaticMarkup(<CanvasSplit><CanvasSplitThread><Control/></CanvasSplitThread><CanvasSplitDocument>Document surface</CanvasSplitDocument></CanvasSplit>);
  expect(html).toContain('data-slot="canvas-split-thread"');
  expect(html).toContain('data-slot="canvas-split-document"');
  expect(html.match(/class="[^"]*\baui-thread-root\b[^"]*"/g)?.length).toBe(1);
});

import { ConnectionState } from "./elements/connection-state";
it("native connection state renders only actual reconnect evidence",()=>{
  expect(renderToStaticMarkup(<ConnectionState phase="online"/>)).toBe("");
  const html=renderToStaticMarkup(<ConnectionState phase="reconnecting"/>);
  expect(html).toContain('data-slot="connection-state"');
  expect(html).toContain("Reconnecting");
  expect(html).not.toContain("run kept going");
});

import { getMcpAppFromToolPart } from "@assistant-ui/react";
it("native MCP Apps detects only the actual trusted UI resource metadata",()=>{
 expect(getMcpAppFromToolPart({mcp:{app:{resourceUri:"ui://fixture/report",serverId:"fixture"}}})).toMatchObject({resourceUri:"ui://fixture/report",serverId:"fixture"});
 expect(getMcpAppFromToolPart({mcp:{app:{resourceUri:"https://example.invalid/unsafe"}}})).toBeUndefined();
 expect(getMcpAppFromToolPart({})).toBeUndefined();
});
