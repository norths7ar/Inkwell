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

export function hasDirtyDocumentDraft(documentKey: string) {
  const draft = readDocumentDraft(documentKey);
  return Boolean(draft?.success && isDirtyDocumentDraft(draft.data));
}

function subscribe(callback: () => void) {
  window.addEventListener(DRAFT_EVENT, callback);
  return () => {
    window.removeEventListener(DRAFT_EVENT, callback);
  };
}

export function useDirtyDocumentDrafts(documentKeys: string[]) {
  const snapshot = useSyncExternalStore(subscribe, () =>
    JSON.stringify(documentKeys.filter(hasDirtyDocumentDraft)),
  );
  return new Set(z.array(z.string()).parse(JSON.parse(snapshot)));
}
