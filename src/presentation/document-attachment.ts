import { SimpleImageAttachmentAdapter, SimpleTextAttachmentAdapter, type PendingAttachment, type CompleteAttachment } from "@assistant-ui/react";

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

/** A photo as every service it can be posted on takes it: a JPEG, no larger than it is ever shown. One that already is stays
 * exactly as it was taken. */
export class PhotoAttachmentAdapter extends SimpleImageAttachmentAdapter {
  override async send(attachment: PendingAttachment): Promise<CompleteAttachment> {
    // A picture this browser cannot draw goes as it is, as before.
    const file = attachment.file && await postable(attachment.file).catch(() => undefined);
    return super.send(file ? { ...attachment, file } : attachment);
  }
}
const longestSide = 2048, lightEnough = 1_500_000;
async function postable(file: File) {
  if (file.type === "image/jpeg" && file.size <= lightEnough) return file;
  const picture = await createImageBitmap(file), scale = Math.min(1, longestSide / Math.max(picture.width, picture.height));
  const canvas = document.createElement("canvas"), context = canvas.getContext("2d");
  canvas.width = Math.round(picture.width * scale); canvas.height = Math.round(picture.height * scale);
  if (!context) return undefined;
  context.fillStyle = "#fff"; // what is see-through in a PNG
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, "image/jpeg", .9));
  return blob ? new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" }) : undefined;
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
