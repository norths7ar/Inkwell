import { useState } from "react";
import { z } from "zod";
import type { PendingChange } from "./schema";

const draftSchema = z.object({ revision: z.string(), text: z.string() });
function draftKey(change: PendingChange) {
  return "inkwell:review:" + change.book_id + ":" + change.id;
}

export function clearReviewDraft(change: PendingChange) {
  sessionStorage.removeItem(draftKey(change));
}

export function useReviewDraft(change: PendingChange, suggested: string) {
  const key = draftKey(change);
  const revision = JSON.stringify([change.revision_token, change.preview?.document_revision]);
  const [draft, setDraft] = useState(() => {
    const raw = sessionStorage.getItem(key);
    return raw ? draftSchema.parse(JSON.parse(raw)) : null;
  });
  const stale = !!draft && draft.revision !== revision;
  function reset() {
    clearReviewDraft(change);
    setDraft(null);
  }
  function write(text: string) {
    if (!stale && text === suggested) return reset();
    const next = { revision: draft?.revision ?? revision, text };
    sessionStorage.setItem(key, JSON.stringify(next));
    setDraft(next);
  }
  return { text: draft?.text ?? suggested, write, stale, reset };
}
