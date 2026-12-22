import { ApiError, request } from "./api";
import { isDirtyDocumentDraft, readDocumentDraft, type DocumentValue } from "./documentDrafts";
import { chapterSchema, entrySchema, type Chapter, type Entry } from "./schema";

export type DocumentSaveMode = "auto" | "manual";
type DocumentKind = "chapter" | "entry";

export function documentPath(kind: DocumentKind, id: string) {
  return `/${kind === "chapter" ? "chapters" : "entries"}/${encodeURIComponent(id)}`;
}

export function saveCreativeDocument(
  bookId: string,
  kind: "chapter",
  id: string,
  value: DocumentValue,
  base: DocumentValue,
  mode: DocumentSaveMode,
): Promise<Chapter>;
export function saveCreativeDocument(
  bookId: string,
  kind: "entry",
  id: string,
  value: DocumentValue,
  base: DocumentValue,
  mode: DocumentSaveMode,
): Promise<Entry>;
export function saveCreativeDocument(
  bookId: string,
  kind: DocumentKind,
  id: string,
  value: DocumentValue,
  base: DocumentValue,
  mode: DocumentSaveMode,
): Promise<Chapter | Entry>;
export function saveCreativeDocument(
  _bookId: string,
  kind: DocumentKind,
  id: string,
  { title, content }: DocumentValue,
  base: DocumentValue,
  mode: DocumentSaveMode,
): Promise<Chapter | Entry> {
  const options = { method: "PUT", body: { title, content, base, mode } };
  const path = `${documentPath(kind, id)}/document`;
  return kind === "chapter"
    ? request(path, chapterSchema, options)
    : request(path, entrySchema, options);
}

export function saveWasRejected(error: unknown) {
  return (
    error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408
  );
}

// A mounted editor owns this failure. Callers abort the action without reporting it again.
export class EditorSaveError extends Error {}

const editors = new Map<string, () => Promise<void>>();

export function registerCreativeEditor(key: string, flush: () => Promise<void>) {
  editors.set(key, flush);
  return () => {
    if (editors.get(key) === flush) editors.delete(key);
  };
}

export async function flushCreativeDocuments(bookId?: string, documentKeys?: readonly string[]) {
  const keys = documentKeys ?? [...editors.keys()];
  for (const key of keys) {
    if (bookId !== undefined && !key.startsWith(`${bookId}:`)) continue;
    const flush = editors.get(key);
    if (flush) {
      await flush();
    } else {
      const draft = readDocumentDraft(key);
      if (draft?.success && isDirtyDocumentDraft(draft.data)) {
        throw new Error(
          `《${draft.data.title.trim() || draft.data.base.title.trim() || "未命名文档"}》有未恢复的本地草稿，请先打开并保存后再操作。`,
        );
      }
    }
  }
}
