import { useSyncExternalStore } from "react";
import { z } from "zod";

const documentValueSchema = z.object({
  title: z.string(),
  content: z.string(),
});
export const documentDraftSchema = documentValueSchema.extend({
  base: documentValueSchema,
  pending: z
    .object({ mode: z.enum(["auto", "manual"]), value: documentValueSchema.optional() })
    .optional(),
});

export type DocumentValue = z.infer<typeof documentValueSchema>;
export type DocumentDraft = z.infer<typeof documentDraftSchema>;

export function equalDocument(a: DocumentValue, b: DocumentValue) {
  return a.title === b.title && a.content === b.content;
}

export function equalDocumentDraft(a: DocumentDraft | null, b: DocumentDraft | null) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function isDirtyDocumentDraft(draft: DocumentDraft) {
  return (
    !equalDocument(draft, draft.base) ||
    (draft.pending?.value !== undefined && !equalDocument(draft.pending.value, draft.base))
  );
}

const DRAFT_EVENT = "inkwell:document-draft-changed";
const PREFIX = "inkwell:draft:";

export function readDocumentDraft(documentKey: string) {
  try {
    const raw = localStorage.getItem(`${PREFIX}${documentKey}`);
    return raw ? documentDraftSchema.safeParse(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function writeDocumentDraft(documentKey: string, draft: DocumentDraft | null) {
  const key = `${PREFIX}${documentKey}`;
  if (draft) localStorage.setItem(key, JSON.stringify(draft));
  else localStorage.removeItem(key);
  window.dispatchEvent(new Event(DRAFT_EVENT));
}

export function replaceDocumentDraft(
  documentKey: string,
  expected: DocumentDraft | null,
  next: DocumentDraft | null,
) {
  const seen = readDocumentDraft(documentKey);
  const current = seen?.success ? seen.data : null;
  if (!equalDocumentDraft(current, expected)) return false;
  if (!equalDocumentDraft(expected, next)) writeDocumentDraft(documentKey, next);
  return true;
}

export function hasDirtyDocumentDraft(documentKey: string) {
  const draft = readDocumentDraft(documentKey);
  return Boolean(draft?.success && isDirtyDocumentDraft(draft.data));
}

export function storedDocumentKeys() {
  const keys: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key?.startsWith(PREFIX)) continue;
    const documentKey = key.slice(PREFIX.length);
    if (hasDirtyDocumentDraft(documentKey)) keys.push(documentKey);
  }
  return keys;
}

function subscribe(callback: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PREFIX)) callback();
  };
  window.addEventListener(DRAFT_EVENT, callback);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(DRAFT_EVENT, callback);
    window.removeEventListener("storage", onStorage);
  };
}

export function useDirtyDocumentDrafts(documentKeys: string[]) {
  const snapshot = useSyncExternalStore(subscribe, () =>
    JSON.stringify(documentKeys.filter(hasDirtyDocumentDraft)),
  );
  return new Set(z.array(z.string()).parse(JSON.parse(snapshot)));
}
