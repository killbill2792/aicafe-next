import JSZip from "jszip";

// Local resource policy, not a ZIP or Office parser. Both existing Office
// readers already use this exact JSZip version. Normalize into a bounded STORE
// archive so downstream readers never receive the original compressed bytes.
const MAX_EXPANDED = 8 * 1024 * 1024;
const MAX_ENTRIES = 512;
const MAX_TEXT = 48_000;
const MAX_SHEETS = 32;
const MAX_ROWS = 10_000;
const MAX_COLUMNS = 256;

export async function boundedOfficeArchive(buffer: ArrayBuffer, kind: "docx" | "xlsx"): Promise<ArrayBuffer> {
  const archive = await JSZip.loadAsync(buffer);
  const entries = Object.values(archive.files);
  if (entries.length > MAX_ENTRIES) throw new Error("Document contains too many archive entries.");
  if (entries.some(entry => entry.unsafeOriginalName !== undefined && entry.unsafeOriginalName !== entry.name)) throw new Error("Document contains an invalid archive path.");
  if (!archive.file("[Content_Types].xml") || !archive.file(kind === "docx" ? "word/document.xml" : "xl/workbook.xml")) throw new Error("The file is not a supported Office document.");
  // The upstream STORE stream decompresses entries incrementally. Bound actual
  // emitted bytes, not attacker-controlled size declarations. Downstream parsers
  // read the normalized archive rather than interpreting the original twice.
  return await new Promise<ArrayBuffer>((resolve,reject) => {
    const stream = archive.generateInternalStream({type:"uint8array",compression:"STORE",streamFiles:true});
    let length = 0;
    const chunks: Uint8Array[] = [];
    stream.on("data", chunk => {
      length += chunk.byteLength;
      if (length > MAX_EXPANDED) {
        stream.pause();
        chunks.length = 0;
        reject(new Error("Document expands beyond the local processing limit."));
        return;
      }
      chunks.push(chunk);
    }).on("error",reject).on("end",() => {
      const output = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) { output.set(chunk,offset); offset += chunk.byteLength; }
      resolve(output.buffer);
    }).resume();
  });
}

export async function extractOfficeText(buffer: ArrayBuffer, kind: "docx" | "xlsx"): Promise<string> {
  const bounded = await boundedOfficeArchive(buffer,kind);
  if (kind === "docx") {
    // Use raw text only; Mammoth's default external file access remains off.
    const mammoth = await import("mammoth");
    const result = await mammoth.extractRawText({arrayBuffer:bounded});
    if (result.value.length > MAX_TEXT) throw new Error("Document exceeds the attachment context limit.");
    return result.value;
  }
  const {Workbook} = await import("exceljs");
  const workbook = new Workbook();
  await workbook.xlsx.load(bounded as Parameters<typeof workbook.xlsx.load>[0]);
  if (workbook.worksheets.length > MAX_SHEETS) throw new Error("Spreadsheet contains too many sheets.");
  const lines: string[] = [];
  let length = 0, rows = 0;
  const append = (line:string) => {
    length += line.length + 1;
    if (length > MAX_TEXT) throw new Error("Spreadsheet exceeds the attachment context limit.");
    lines.push(line);
  };
  workbook.eachSheet(sheet => {
    if (sheet.rowCount > MAX_ROWS || sheet.columnCount > MAX_COLUMNS) throw new Error("Spreadsheet exceeds the local row or column limit.");
    append("Sheet: " + sheet.name);
    sheet.eachRow(row => {
      if (++rows > MAX_ROWS || row.cellCount > MAX_COLUMNS) throw new Error("Spreadsheet exceeds the local row or column limit.");
      const cells: string[] = [];
      row.eachCell({includeEmpty:true},(cell,index)=>{cells[index-1]=cell.text;});
      append(JSON.stringify(cells));
    });
  });
  return lines.join("\n");
}
