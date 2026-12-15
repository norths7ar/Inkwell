import { flushCreativeDocuments } from "../../lib/documentSaving";
export async function downloadBook(id: string, format: "zip" | "txt" | "md") {
  await flushCreativeDocuments(id);
  const link = document.createElement("a");
  link.href = "/api/books/" + id + "/export?format=" + format;
  link.download = "";
  link.click();
}
