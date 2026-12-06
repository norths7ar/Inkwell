import { useCallback, useSyncExternalStore } from "react";
import { z } from "zod";
import { clientId } from "../../lib/clientId";

const referenceSchema = z.object({
  key: z.string(),
  targetType: z.enum(["chapter", "entry"]),
  targetId: z.string(),
  title: z.string(),
  label: z.string(),
  selectedText: z.string().optional(),
  startLine: z.number().optional(),
  endLine: z.number().optional(),
});
const draftSchema = z.object({
  text: z.string(),
  references: z.array(referenceSchema),
});
const storedSchema = z.object({ draft: draftSchema });

export type Draft = z.infer<typeof draftSchema>;
export type DraftReference = z.infer<typeof referenceSchema>;
type StoredDraft = { draft: Draft; problem?: string };

const emptyDraft: Draft = { text: "", references: [] };
const cache = new Map<string, StoredDraft>();
const listeners = new Map<string, Set<() => void>>();

export { clientId as chatUuid };

export const chatDraftKey = (scope: "s" | "b", id: string) => `inkwell:chat-draft:${scope}:${id}`;

function read(key: string): StoredDraft {
  const cached = cache.get(key);
  if (cached) return cached;
  let draft = emptyDraft;
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      try {
        const previous = storedSchema.safeParse(JSON.parse(raw));
        if (previous.success) draft = previous.data.draft;
        else draft = { ...emptyDraft, text: raw };
      } catch {
        // Older versions stored the message as plain text.
        draft = { ...emptyDraft, text: raw };
      }
    }
  } catch {
    // The draft can still be edited in memory.
  }
  const value = { draft };
  cache.set(key, value);
  return value;
}

export function useChatDraft(key: string) {
  const subscribe = useCallback(
    (listener: () => void) => {
      const subscribers = listeners.get(key) ?? new Set<() => void>();
      subscribers.add(listener);
      listeners.set(key, subscribers);
      return () => {
        subscribers.delete(listener);
        if (!subscribers.size) listeners.delete(key);
      };
    },
    [key],
  );
  const snapshot = useCallback(() => read(key), [key]);
  return useSyncExternalStore(subscribe, snapshot);
}

export function getChatDraft(key: string) {
  return read(key).draft;
}

export function setChatDraft(key: string, draft: Draft) {
  let problem: string | undefined;
  try {
    if (draft.text || draft.references.length) localStorage.setItem(key, JSON.stringify({ draft }));
    else localStorage.removeItem(key);
  } catch {
    problem = "无法保存草稿，当前更改仅在此标签页保留。";
  }
  cache.set(key, { draft, problem });
  listeners.get(key)?.forEach((listener) => listener());
}

export function finishChatDraft(key: string, sent: Draft) {
  // A response only clears the snapshot that was submitted.
  if (getChatDraft(key) === sent) setChatDraft(key, emptyDraft);
}

export function serializeReferences(references: DraftReference[]) {
  return references.map((ref) => ({
    target_type: ref.targetType,
    target_id: ref.targetId,
    ...(ref.selectedText !== undefined
      ? {
          selected_text: ref.selectedText,
          ...(ref.startLine !== undefined ? { start_line: ref.startLine } : {}),
          ...(ref.endLine !== undefined ? { end_line: ref.endLine } : {}),
        }
      : {}),
  }));
}
