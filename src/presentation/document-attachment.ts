import { SimpleTextAttachmentAdapter, type PendingAttachment, type CompleteAttachment } from "@assistant-ui/react";

/** A distinct safe name per attachment, including repeat names, in the café computer's uploads folder. */
const savedName = (id: string, name: string) =>
  id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) + "--" + name.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(-120);
const escapeName = (name: string) => name.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** uploadsFolder in src/integration/vercel-desktop.ts. */
export const workspaceDocumentPath = (id: string, name: string) => "/home/tools/workspace/uploads/" + savedName(id, name);

/** Assistant UI prepares the original file, not extracted PDF/Office text. The existing onNew connector writes it to
 * the café computer before posting the native input. Owner-accepted: attachments are kept on the café computer's
 * disk and its snapshot (30-day retention). */
export class WorkspaceDocumentAttachmentAdapter extends SimpleTextAttachmentAdapter {
  override accept = new SimpleTextAttachmentAdapter().accept + ",.txt,.md,.csv,.tsv,.pdf,application/pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  override async add({file}: {file: File}): Promise<PendingAttachment> {
    if (file.size > 3_000_000) throw new Error("Attach a file of 3 MB or less.");
    return super.add({file});
  }
  override async send(attachment: PendingAttachment, options?: { signal?: AbortSignal }): Promise<CompleteAttachment> {
    options?.signal?.throwIfAborted();
    return { ...attachment, status: { type: "complete" }, content: [{
      type: "text", text: `<attachment name="${escapeName(attachment.name)}">\nOriginal file on the café computer: ${workspaceDocumentPath(attachment.id, attachment.name)}\n</attachment>`,
    }] };
  }
}

/** Original bytes under the saved name; the server writes them to the same uploads path. */
export function workspaceDocumentFiles(attachments: readonly CompleteAttachment[] | undefined): File[] {
  return (attachments ?? []).flatMap(attachment => attachment.type === "document" && attachment.file
    ? [new File([attachment.file], savedName(attachment.id, attachment.name), { type: attachment.file.type })] : []);
}

/** A file's bytes as base64, for the café computer's upload. */
export async function fileBase64(file: Blob) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
