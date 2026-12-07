"use client";
import { useRef, useState } from "react";
import { TextMessagePartProvider } from "@assistant-ui/react";
import { MarkdownText } from "./assistant-ui/elements/markdown-text";

import { download, safeName } from "./file-export";

/** Manual edits are a local draft, not a rewrite of native agent history. */
export function DocumentWorkspace({title, byline, markdown, plainText, onDraftChange, readOnly}: {title: string; byline?: string; markdown: string; plainText?: boolean; onDraftChange?: (markdown:string)=>void; readOnly?:boolean}) {
  const [localDraft, setLocalDraft] = useState(markdown);
  const draft = onDraftChange || readOnly ? markdown : localDraft;
  const setDraft = onDraftChange ?? setLocalDraft;
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState("");
  const report = useRef<HTMLElement>(null);
  const file = safeName(title);
  async function exportTables(format: "xlsx" | "csv") {
    try {
      const tables = Array.from(report.current?.querySelectorAll("table") ?? []);
      if (!tables.length) { setMessage("This report does not contain any tables to export."); return; }
      const { Workbook } = await import("exceljs");
      const workbook = new Workbook();
      tables.forEach((table,index) => {
        const sheet = workbook.addWorksheet("Table " + (index+1));
        Array.from(table.rows).forEach(row => sheet.addRow(Array.from(row.cells).map(cell => {
          const value = cell.textContent ?? "";
          // OWASP: CSV readers may interpret leading control/whitespace and
          // full-width formula characters. XLSX retains typed string cells.
          return format === "csv" && (/^[\t\r\n]/.test(value) || /^[\s\u0000-\u001f]*[=+@\-＝＋－＠]/u.test(value)) ? "'" + value : value;
        })));
      });
      if (format === "csv") {
        if (tables.length > 1) { setMessage("This report has multiple tables. Use Excel export to preserve every table."); return; }
        const data = await workbook.csv.writeBuffer();
        download(new Blob([new Uint8Array(data)], {type:"text/csv;charset=utf-8"}), file+".csv");
      } else {
        const data = await workbook.xlsx.writeBuffer();
        download(new Blob([new Uint8Array(data)], {type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}), file+".xlsx");
      }
      setMessage("Export ready.");
    } catch { setMessage("Export failed. The report is unchanged."); }
  }
  return <div className="panel-body document-workspace">
    <div className="document-controls">
      <button className="chip-btn" disabled={readOnly} onClick={()=>setEditing(!editing)}>{editing ? "Preview" : "Edit draft"}</button>
      <button className="chip-btn" onClick={()=>download(new Blob([draft],{type:"text/markdown;charset=utf-8"}),file+".md")}>Markdown</button>
      <button className="chip-btn" onClick={()=>{setEditing(false); requestAnimationFrame(()=>window.print());}}>Print / PDF</button>
      <button className="chip-btn" disabled={editing} onClick={()=>void exportTables("xlsx")}>Excel</button>
      <button className="chip-btn" disabled={editing} onClick={()=>void exportTables("csv")}>CSV</button>
      <button className="chip-btn" aria-label="Copy document" onClick={()=>void navigator.clipboard.writeText(draft).then(()=>setMessage("Copied"),()=>setMessage("Copy unavailable"))}>Copy</button>
    </div>
    {editing && <><p className="foot">{onDraftChange ? "Your edits are shared with your employee on your next message." : "Local draft. Download to retain your edits; the original conversation remains unchanged."}</p><textarea aria-label="Edit document draft" readOnly={readOnly} value={draft} onChange={event=>setDraft(event.target.value)} rows={14} className="document-editor" /></>}
    <article className="doc printable-document" ref={report} hidden={editing}><h1>{title}</h1>{byline && <div className="byline">{byline}</div>}{plainText ? <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{draft}</pre> : <TextMessagePartProvider text={draft}><MarkdownText smooth={false}/></TextMessagePartProvider>}</article>
    {message && <p role="status" className="foot">{message}</p>}
  </div>;
}
