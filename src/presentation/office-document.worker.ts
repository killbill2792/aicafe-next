import { extractOfficeText } from "./office-document";

// One worker per attachment. Browser termination stops parsing on cancel or
// deadline without inventing a background service or model/tool execution.
const worker = self as unknown as {
  onmessage: ((event: MessageEvent<{buffer:ArrayBuffer;kind:"docx"|"xlsx"}>)=>void) | null;
  postMessage: (message:{text:string}|{error:string})=>void;
};
worker.onmessage = async ({data}) => {
  try {
    worker.postMessage({text:await extractOfficeText(data.buffer,data.kind)});
  } catch (error) {
    // Parser diagnostics may contain private file contents. Only expose our
    // bounded policy messages; unexpected parser failures get a generic error.
    const message = error instanceof Error ? error.message : "";
    worker.postMessage({error:/^(Document (contains|expands|exceeds)|Spreadsheet (contains|exceeds)|The file is not a supported Office document)/.test(message) ? message : "The Office document could not be read safely."});
  }
};
