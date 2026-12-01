import { SimpleTextAttachmentAdapter, type PendingAttachment, type CompleteAttachment } from "@assistant-ui/react";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_TEXT = 48_000;
const MAX_PAGES = 100;
const fileKind = (file: File) => /\.pdf$/i.test(file.name) || file.type === "application/pdf" ? "pdf"
  : /\.docx$/i.test(file.name) || file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ? "docx"
  : /\.xlsx$/i.test(file.name) || file.type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ? "xlsx" : "text";

function checked(text: string) {
  if (!text.trim()) throw new Error("No readable text found. Scanned documents need text recognition before upload.");
  if (text.length > MAX_TEXT) throw new Error("This document has more than 48,000 characters of extracted text. Attach a smaller section to control model context costs.");
  return text;
}

/** Browser extraction through maintained format libraries and the existing native text envelope. */
export class LocalDocumentAttachmentAdapter extends SimpleTextAttachmentAdapter {
  override accept = new SimpleTextAttachmentAdapter().accept + ",.txt,.md,.csv,.tsv,.pdf,application/pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  override async add({file}: {file: File}): Promise<PendingAttachment> {
    if (file.size > MAX_BYTES) throw new Error("Attach a file of 5 MB or less.");
    return super.add({file});
  }
  override async send(attachment: PendingAttachment, options?: { signal?: AbortSignal }): Promise<CompleteAttachment> {
    const file = attachment.file;
    options?.signal?.throwIfAborted();
    let text: string;
    switch (fileKind(file)) {
      case "pdf": {
        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
        const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
        const abort = () => { void task.destroy().catch(() => {}); };
        options?.signal?.addEventListener("abort", abort, {once:true});
        try {
          options?.signal?.throwIfAborted();
          const pdf = await task.promise;
          if (pdf.numPages > MAX_PAGES) throw new Error("Attach a PDF of 100 pages or fewer.");
          const pages: string[] = [];
          let length = 0;
          for (let number = 1; number <= pdf.numPages; number++) {
            options?.signal?.throwIfAborted();
            const page = await pdf.getPage(number);
            const reader = page.streamTextContent().getReader();
            const parts: string[] = [];
            try {
              for (;;) {
                options?.signal?.throwIfAborted();
                const {done,value} = await reader.read();
                if (done) break;
                for (const item of value.items) {
                  if (!("str" in item)) continue;
                  const part = item.str + (item.hasEOL ? "\n" : " ");
                  length += part.length;
                  if (length > MAX_TEXT) throw new Error("PDF text exceeds the attachment context limit.");
                  parts.push(part);
                }
              }
            } finally {
              await reader.cancel().catch(() => {});
              reader.releaseLock();
              page.cleanup();
            }
            pages.push(parts.join(""));
          }
          text = pages.some(p => p.trim()) ? pages.map((p,i)=>"Page "+(i+1)+"\n"+p).join("\n\n") : "";
        } finally {
          options?.signal?.removeEventListener("abort",abort);
          await task.destroy();
        }
        break;
      }
      case "docx": {
        const mammoth = await import("mammoth");
        const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
        text = result.value;
        break;
      }
      case "xlsx": {
        const { Workbook } = await import("exceljs");
        const workbook = new Workbook();
        await workbook.xlsx.load(await file.arrayBuffer() as Parameters<typeof workbook.xlsx.load>[0]);
        const lines: string[] = [];
        let length = 0;
        workbook.eachSheet(sheet => {
          const header = "Sheet: " + sheet.name;
          lines.push(header); length += header.length;
          sheet.eachRow(row => {
            const cells: string[] = [];
            row.eachCell({ includeEmpty: true }, (cell, index) => { cells[index-1] = cell.text; });
            const line = JSON.stringify(cells);
            length += line.length + 1;
            if (length > MAX_TEXT) throw new Error("Spreadsheet exceeds the attachment context limit.");
            lines.push(line);
          });
        });
        text = lines.join("\n");
        break;
      }
      default: text = await file.text();
    }
    options?.signal?.throwIfAborted();
    const converted = new File([checked(text)], file.name, {type: "text/plain"});
    const result = await super.send({...attachment, file: converted}, options);
    return {...result, file, contentType: file.type};
  }
}
