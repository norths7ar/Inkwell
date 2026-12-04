import { ApiError, errorText, request } from "./api";
import {
  equalDocument,
  isDirtyDocumentDraft,
  readDocumentDraft,
  replaceDocumentDraft,
  storedDocumentKeys,
  type DocumentDraft,
  type DocumentValue,
} from "./documentDrafts";
import { chapterSchema, entrySchema, type Chapter, type Entry } from "./schema";

export type DocumentSaveMode = "auto" | "manual";
type DocumentKind = "chapter" | "entry";
type SavedDocument = { kind: "chapter"; document: Chapter } | { kind: "entry"; document: Entry };

function documentPath(kind: DocumentKind, id: string) {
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
  // A transport error can leave a successful write without an acknowledgement.
  return (
    error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408
  );
}

const editors = new Map<string, () => Promise<void>>();
const saves = new Map<string, Promise<void>>();
const saveListeners = new Set<(event: SavedDocument) => void>();

function publishSave(event: SavedDocument) {
  for (const listener of saveListeners) listener(event);
}

export function subscribeToCreativeDocumentSaves(listener: (event: SavedDocument) => void) {
  saveListeners.add(listener);
  return () => {
    saveListeners.delete(listener);
  };
}

function lockName(key: string) {
  return `inkwell:creative-document:${key}`;
}

export function registerCreativeEditor(
  key: string,
  flush: () => Promise<void>,
  needsReload: () => boolean,
  onReady: (fresh?: DocumentValue) => void,
) {
  editors.set(key, flush);
  function unregister() {
    if (editors.get(key) === flush) editors.delete(key);
  }

  const identity = parseDocumentIdentity(key);
  const locks = navigator.locks;
  if (!identity || !locks) {
    onReady();
    return { ready: Promise.resolve(), release: unregister };
  }

  const ownedDocument = identity;
  const abort = new AbortController();
  let releaseLock = () => {};
  const lifetime = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  const ready = new Promise<void>((resolve, reject) => {
    async function own(reload: boolean) {
      if (abort.signal.aborted) return;
      const fresh =
        reload || needsReload()
          ? await reloadCreativeDocument(ownedDocument, abort.signal)
          : undefined;
      if (abort.signal.aborted) return;
      if (fresh) publishSave(fresh);
      onReady(fresh?.document);
      resolve();
      await lifetime;
    }

    // Shared editor locks permit author-controlled saves in another tab, but prevent
    // a background operation from taking over any editor's local recovery draft.
    void locks
      .request(lockName(key), { mode: "shared", ifAvailable: true }, (lock) => {
        if (lock) return own(false);
        if (abort.signal.aborted) return;
        return locks.request(lockName(key), { mode: "shared", signal: abort.signal }, () =>
          own(true),
        );
      })
      .catch(reject);
    abort.signal.addEventListener("abort", () => reject(abort.signal.reason), { once: true });
  });

  return {
    ready,
    release() {
      unregister();
      abort.abort();
      releaseLock();
    },
  };
}

export function queueDocumentSave<T>(key: string, save: () => Promise<T>) {
  const result = (saves.get(key) ?? Promise.resolve()).then(save);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  saves.set(key, settled);
  void settled.then(() => {
    if (saves.get(key) === settled) saves.delete(key);
  });
  return result;
}

type DocumentIdentity = { bookId: string; kind: DocumentKind; id: string };

function parseDocumentIdentity(key: string): DocumentIdentity | null {
  const [bookId, kind, id, extra] = key.split(":");
  return bookId && id && extra === undefined && (kind === "chapter" || kind === "entry")
    ? { bookId, kind, id }
    : null;
}

async function reloadCreativeDocument(
  { kind, id }: DocumentIdentity,
  signal: AbortSignal,
): Promise<SavedDocument> {
  const path = documentPath(kind, id);
  return kind === "chapter"
    ? { kind, document: await request(path, chapterSchema, { signal }) }
    : { kind, document: await request(path, entrySchema, { signal }) };
}

const changedDraft = "本地草稿已在其他标签页更新，请先保存该草稿后重试。";

async function flushStoredDraft(key: string, { bookId, kind, id }: DocumentIdentity) {
  while (!editors.has(key)) {
    const recovered = readDocumentDraft(key);
    if (!recovered?.success) return;
    const draft = recovered.data;
    const { title, content, base } = draft;
    const form = { title, content };
    const pending = draft.pending ?? { mode: "auto" };
    const value = pending.value ?? form;
    if (equalDocument(form, base) && equalDocument(value, base)) return;

    const sent = { ...draft, pending };
    if (!replaceDocumentDraft(key, draft, sent)) throw new Error(`《${title}》：${changedDraft}`);
    let saved: SavedDocument;
    try {
      saved =
        kind === "chapter"
          ? {
              kind,
              document: await saveCreativeDocument(bookId, kind, id, value, base, pending.mode),
            }
          : {
              kind,
              document: await saveCreativeDocument(bookId, kind, id, value, base, pending.mode),
            };
    } catch (error) {
      // Deleted documents are not included in the operation that requested this flush.
      if (error instanceof ApiError && error.status === 404) {
        replaceDocumentDraft(key, sent, draft);
        return;
      }
      if (saveWasRejected(error)) replaceDocumentDraft(key, sent, { ...form, base });
      const message = `《${title}》保存失败：${errorText(error)}`;
      throw error instanceof ApiError ? new ApiError(error.status, message) : new Error(message);
    }

    const next: DocumentDraft | null = equalDocument(form, value) ? null : { ...form, base: value };
    if (!replaceDocumentDraft(key, sent, next)) throw new Error(`《${title}》：${changedDraft}`);
    publishSave(saved);
    if (!next) return;
  }
}

async function flushInactiveDocument(key: string, identity: DocumentIdentity) {
  if (editors.has(key)) return;
  const recovered = readDocumentDraft(key);
  if (!recovered?.success || !isDirtyDocumentDraft(recovered.data)) return;
  const title = recovered.data.title;
  if (!navigator.locks) throw new Error(`请先打开并保存《${title}》的本地草稿，再重试。`);
  await navigator.locks.request(lockName(key), { ifAvailable: true }, (lock) => {
    if (!lock) throw new Error(`《${title}》正在另一标签页编辑，请在该页保存后重试。`);
    return flushStoredDraft(key, identity);
  });
}

export async function flushCreativeDocuments(bookId?: string, documentKeys?: readonly string[]) {
  const selected = documentKeys ? new Set(documentKeys) : null;
  const keys = selected ?? new Set([...editors.keys(), ...storedDocumentKeys()]);
  function identityInScope(key: string) {
    if (selected && !selected.has(key)) return null;
    const identity = parseDocumentIdentity(key);
    return identity && (bookId === undefined || identity.bookId === bookId) ? identity : null;
  }

  const pending: Promise<void>[] = [];
  for (const key of keys) {
    const identity = identityInScope(key);
    if (!identity) continue;
    const flush = editors.get(key);
    if (flush) pending.push(flush());
    else {
      pending.push(
        queueDocumentSave(key, () => flushInactiveDocument(key, identity)).then(() =>
          editors.get(key)?.(),
        ),
      );
    }
  }
  const outcomes = await Promise.allSettled(pending);
  for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;

  // The author can keep writing while an inactive draft is saving.
  for (const [key, flush] of editors) if (identityInScope(key)) await flush();
}
