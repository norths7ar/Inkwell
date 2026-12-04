import { useCallback, useSyncExternalStore } from "react";
import { z } from "zod";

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
  revision: z.string(),
});
const submissionSchema = draftSchema.extend({
  id: z.string(),
  kind: z.enum(["start", "answer", "steer"]),
  runId: z.string().optional(),
  dispatched: z.boolean().default(false),
  status: z.enum(["sending", "accepted", "consumed", "unprocessed", "failed"]),
  error: z.string().optional(),
});
const storedSchema = z.object({
  version: z.literal(1),
  draft: draftSchema,
  submissions: z.array(submissionSchema),
  recovery: draftSchema.omit({ revision: true }).optional(),
});

export type Draft = z.infer<typeof draftSchema>;
export type DraftReference = z.infer<typeof referenceSchema>;
export type Submission = z.infer<typeof submissionSchema>;
type Stored = z.infer<typeof storedSchema>;
type Record = Stored & { problem?: string };
type Cached = { raw: string | null; value: Record; unsaved?: boolean };

const emptyDraft: Draft = { text: "", references: [], revision: "" };
const empty: Record = { version: 1, draft: emptyDraft, submissions: [] };
const cache = new Map<string, Cached>();
const listeners = new Map<string, Set<() => void>>();

export function chatUuid() {
  // getRandomValues also works when connecting to Inkwell over LAN HTTP.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

export const chatDraftKey = (scope: "s" | "b", id: string) => `inkwell:chat-draft:${scope}:${id}`;

function notify(key: string) {
  listeners.get(key)?.forEach((listener) => listener());
}

function decode(raw: string | null): Record {
  if (!raw) return empty;
  try {
    const decoded = storedSchema.safeParse(JSON.parse(raw));
    if (decoded.success) return decoded.data;
  } catch {
    // Older versions wrote the message text directly.
  }
  return { ...empty, draft: { ...emptyDraft, text: raw, revision: `legacy:${raw}` } };
}

function read(key: string): Record {
  let raw: string | null;
  const entry = cache.get(key);
  try {
    raw = localStorage.getItem(key);
  } catch {
    return entry?.value ?? empty;
  }
  if (entry?.raw === raw) return entry.value;
  if (entry?.unsaved) {
    const value = {
      ...entry.value,
      problem: "此草稿也在另一标签页修改，当前更改仅在此标签页保留。",
    };
    cache.set(key, { raw, value, unsaved: true });
    return value;
  }
  const value = decode(raw);
  cache.set(key, { raw, value });
  return value;
}

function update(key: string, change: (previous: Record) => Record, expected?: string): boolean {
  const previous = read(key);
  const entry = cache.get(key);
  if (expected !== undefined && previous.draft.revision !== expected) {
    if (entry) {
      entry.value = {
        ...previous,
        problem: "草稿已在另一处修改。已载入最新版本，请重试此次编辑。",
      };
      notify(key);
    }
    return false;
  }
  const value = change(previous);
  if (value === previous) return true;
  if (entry?.unsaved && previous.problem?.includes("另一标签页")) {
    cache.set(key, { ...entry, value });
  } else {
    const { draft, submissions, recovery } = value;
    const raw =
      draft.text || draft.references.length || submissions.length || recovery
        ? JSON.stringify({ version: 1, draft, submissions, recovery })
        : null;
    try {
      if (raw === null) localStorage.removeItem(key);
      else localStorage.setItem(key, raw);
      cache.set(key, { raw, value: { ...value, problem: undefined } });
    } catch {
      cache.set(key, {
        raw: entry?.raw ?? null,
        value: { ...value, problem: "无法保存草稿，当前更改仅在此标签页保留。" },
        unsaved: true,
      });
    }
  }
  notify(key);
  return true;
}

export function useChatDraft(key: string) {
  const subscribe = useCallback(
    (listener: () => void) => {
      const subscribers = listeners.get(key) ?? new Set<() => void>();
      subscribers.add(listener);
      listeners.set(key, subscribers);
      const storage = (event: StorageEvent) => {
        if (event.key === key || event.key === null) listener();
      };
      window.addEventListener("storage", storage);
      return () => {
        subscribers.delete(listener);
        if (!subscribers.size) listeners.delete(key);
        window.removeEventListener("storage", storage);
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

export function setChatDraft(
  key: string,
  { text, references }: Omit<Draft, "revision">,
  expected?: string,
) {
  return update(
    key,
    (old) => ({ ...old, draft: { text, references, revision: chatUuid() } }),
    expected,
  );
}

export function transferChatDraft(source: string, destination: string, snapshot: Draft) {
  update(destination, (old) =>
    old.draft.text || old.draft.references.length ? old : { ...old, draft: snapshot },
  );
  finishChatDraft(source, snapshot);
}

export function finishChatDraft(key: string, sent: Draft) {
  // Never touch a newer snapshot, even if it happens to contain the same text.
  update(key, (old) =>
    old.draft.revision === sent.revision ? { ...old, draft: emptyDraft } : old,
  );
}

export function reserveSubmission(
  key: string,
  snapshot: Draft,
  kind: Submission["kind"],
  runId?: string,
  dispatched = false,
) {
  const known = read(key).submissions.find(
    (item) => item.revision === snapshot.revision && item.kind === kind && item.runId === runId,
  );
  const submission: Submission = {
    ...snapshot,
    id: known?.id ?? chatUuid(),
    kind,
    runId,
    dispatched: dispatched || Boolean(known?.dispatched),
    status: "sending",
  };
  update(key, (old) => ({
    ...old,
    submissions: [
      ...old.submissions.filter(
        (entry) =>
          entry.id !== submission.id && (entry.dispatched || entry.revision !== snapshot.revision),
      ),
      submission,
    ],
  }));
  return submission;
}

export function restoreSubmissionDraft(key: string, item: Submission, expected: string) {
  return update(
    key,
    (old) => {
      const latest = old.submissions.find((entry) => entry.id === item.id);
      if (!latest) return old;
      return {
        ...old,
        draft: { text: latest.text, references: latest.references, revision: latest.revision },
        submissions:
          latest.kind !== "steer" && latest.dispatched
            ? old.submissions
            : old.submissions.filter((entry) => entry.id !== latest.id),
      };
    },
    expected,
  );
}

export function alterSubmissions(key: string, change: (item: Submission) => Submission | null) {
  update(key, (old) => {
    const next = old.submissions.flatMap((item) => change(item) ?? []);
    return next.length === old.submissions.length &&
      next.every((item, index) => item === old.submissions[index])
      ? old
      : { ...old, submissions: next };
  });
}

export function reconcileSubmissions(
  key: string,
  committed: ReadonlySet<string>,
  change: (item: Submission) => Submission = (item) => item,
) {
  update(key, (old) => {
    let draft = old.draft;
    const submissions = old.submissions.flatMap((item) => {
      if (!committed.has(item.id)) return change(item);
      if (draft.revision === item.revision) draft = emptyDraft;
      return [];
    });
    return draft === old.draft &&
      submissions.length === old.submissions.length &&
      submissions.every((item, index) => item === old.submissions[index])
      ? old
      : { ...old, draft, submissions };
  });
}

export function restoreRollback(
  key: string,
  restored: Omit<Draft, "revision">,
  confirmedRevision: string,
) {
  update(key, (old) =>
    old.draft.revision === confirmedRevision
      ? { ...old, draft: { ...restored, revision: chatUuid() }, recovery: undefined }
      : { ...old, recovery: restored },
  );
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
