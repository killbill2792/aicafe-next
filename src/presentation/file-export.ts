export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const safeName = (title: string) => title.replace(/[^a-zA-Z0-9 _-]/g, "_").slice(0, 100) || "report";

