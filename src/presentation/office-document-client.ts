/** Existing attachment abort signal owns the browser worker lifetime. */
export async function extractOfficeDocument(file:File,kind:"docx"|"xlsx",signal?:AbortSignal):Promise<string> {
  signal?.throwIfAborted();
  const buffer = await file.arrayBuffer();
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const worker = new Worker(new URL("./office-document.worker.ts",import.meta.url),{type:"module"});
    let settled = false;
    const finish = (error?:unknown,text?:string) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      signal?.removeEventListener("abort",abort);
      worker.terminate();
      if (error) reject(error); else resolve(text ?? "");
    };
    const abort = () => finish(signal?.reason ?? new DOMException("Attachment cancelled","AbortError"));
    const deadline = setTimeout(()=>finish(new Error("Document processing exceeded the local time limit.")),15_000);
    worker.onmessage = (event:MessageEvent<{text?:string;error?:string}>) =>
      event.data.error ? finish(new Error(event.data.error)) : finish(undefined,event.data.text);
    worker.onerror = () => finish(new Error("The Office document could not be read safely."));
    worker.onmessageerror = () => finish(new Error("The Office document result could not be read."));
    signal?.addEventListener("abort",abort,{once:true});
    if (signal?.aborted) { abort(); return; }
    try { worker.postMessage({buffer,kind},[buffer]); }
    catch (error) { finish(error); }
  });
}
