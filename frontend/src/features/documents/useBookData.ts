import { useEffect, useEffectEvent, useState, useCallback, useRef } from "react";
import { z } from "zod";
import { errorText, request } from "../../lib/api";
import { useEvents } from "../../lib/events";
import {
  volumeSchema,
  chapterSchema,
  entrySchema,
  entryFolderSchema,
  pendingSchema,
  type Volume,
  type Chapter,
  type Entry,
  type EntryFolder,
} from "../../lib/schema";

type WorkspaceData = {
  volumes: Volume[];
  chapters: Chapter[];
  entries: Entry[];
  folders: EntryFolder[];
  changes: z.infer<typeof pendingSchema>[];
};

const emptyData: WorkspaceData = {
  volumes: [],
  chapters: [],
  entries: [],
  folders: [],
  changes: [],
};

export function useBookData(
  bookId: string | null,
  refreshTrash: () => void,
  onLoaded: (snapshot: WorkspaceData, initial: boolean) => void,
) {
  const [data, commit] = useState(emptyData);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const receive = useEffectEvent(onLoaded);
  const refreshRequest = useRef(() => {});
  const refresh = useCallback(() => refreshRequest.current(), []);
  // A read started before a write or an invalidation cannot confirm the latest state.
  const revision = useRef(0);
  const setData = useCallback((update: (data: WorkspaceData) => WorkspaceData) => {
    revision.current++;
    commit(update);
  }, []);
  useEvents((event) => {
    if (
      event.type === "resync_required" ||
      (bookId &&
        event.type === "content_changed" &&
        event.book_id === bookId &&
        (event.resource
          ? !["session", "session_deleted", "message", "run"].includes(event.resource)
          : !event.session_id || Boolean(event.run_id)))
    )
      refresh();
  });
  useEffect(() => {
    if (!bookId) return;
    const controller = new AbortController();
    const { signal } = controller;
    let running = false,
      queued = false,
      initialized = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const currentBookId = bookId;
    async function load() {
      if (running) {
        queued = true;
        return;
      }
      running = true;
      const start = revision.current;
      try {
        const [volumes, chapters, entries, folders, changes] = await Promise.all([
          request(`/books/${currentBookId}/volumes`, z.array(volumeSchema), { signal }),
          request(`/books/${currentBookId}/chapters?view=full`, z.array(chapterSchema), { signal }),
          request(`/books/${currentBookId}/entries?view=full`, z.array(entrySchema), { signal }),
          request(`/books/${currentBookId}/folders`, z.array(entryFolderSchema), { signal }),
          request(
            `/books/${currentBookId}/pending-changes?status=pending&view=full`,
            z.array(pendingSchema),
            { signal },
          ),
        ]);
        if (signal.aborted) return;
        if (start !== revision.current) {
          queued = true;
          return;
        }
        volumes.sort((a, b) => a.sort_order - b.sort_order);
        chapters.sort((a, b) => a.sort_order - b.sort_order);
        entries.sort((a, b) => a.sort_order - b.sort_order);
        folders.sort((a, b) => a.sort_order - b.sort_order);
        const snapshot = { volumes, chapters, entries, folders, changes };
        commit(snapshot);
        setLoadError("");
        setLoaded(true);
        receive(snapshot, !initialized);
        initialized = true;
      } catch (reason) {
        if (!signal.aborted) setLoadError(errorText(reason));
      } finally {
        running = false;
        if (queued && !signal.aborted) {
          queued = false;
          schedule();
        }
      }
    }
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        refreshTrash();
        void load();
      }, 60);
    }
    refreshRequest.current = () => {
      revision.current++;
      schedule();
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
      refreshRequest.current = () => {};
    };
  }, [bookId, refreshTrash]);
  return { data, setData, loaded, loadError, refresh };
}
