import { renderToStaticMarkup } from "react-dom/server";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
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
