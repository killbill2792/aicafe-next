import { SimpleTextAttachmentAdapter, type PendingAttachment, type CompleteAttachment } from "@assistant-ui/react";

/** Native hosted files use a distinct safe path per attachment, including repeat names. */
const mountedName = (id: string, name: string) =>
  id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) + "--" + name.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(-120);
const escapeName = (name: string) => name.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const hostedDocumentPath = (id: string, name: string) => "/workspace/" + mountedName(id, name);

/** Assistant UI prepares the original file, not extracted PDF/Office text.
 * The existing onNew connector mounts it before posting the native input. */
export class HostedDocumentAttachmentAdapter extends SimpleTextAttachmentAdapter {
  override accept = new SimpleTextAttachmentAdapter().accept + ",.txt,.md,.csv,.tsv,.pdf,application/pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  override async add({file}: {file: File}): Promise<PendingAttachment> {
    if (file.size > 4_000_000) throw new Error("Attach a file of 4 MB or less.");
    return super.add({file});
  }
  override async send(attachment: PendingAttachment, options?: { signal?: AbortSignal }): Promise<CompleteAttachment> {
    options?.signal?.throwIfAborted();
    return { ...attachment, status: { type: "complete" }, content: [{
      type: "text", text: `<attachment name="${escapeName(attachment.name)}">\nOriginal file in the hosted workspace: ${hostedDocumentPath(attachment.id, attachment.name)}\n</attachment>`,
    }] };
  }
}

/** Preserve original bytes in multipart; the server chooses the same /workspace path. */
export function hostedDocumentFiles(attachments: readonly CompleteAttachment[] | undefined): File[] {
  return (attachments ?? []).flatMap(attachment => attachment.type === "document" && attachment.file
    ? [new File([attachment.file], mountedName(attachment.id, attachment.name), { type: attachment.file.type })] : []);
}
