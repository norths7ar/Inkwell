import { useCallback, useEffect, useState } from "react";
import { errorText, head, request } from "../../lib/api";
import { trashSchema, type TrashPayload } from "../../lib/schema";

type TrashState = {
  bookId: string;
  count: number;
  contents?: TrashPayload;
  error?: string;
};

export function useTrash(bookId: string | null, visible: boolean) {
  const [state, setState] = useState<TrashState | null>(null);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    if (!bookId) {
      setState(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const path = `/books/${bookId}/trash`;
    async function load(id: string) {
      try {
        if (!visible) {
          const headers = await head(path, signal);
          if (!signal.aborted)
            setState({ bookId: id, count: Number(headers.get("X-Trash-Count")) });
          return;
        }
        const contents = await request(path, trashSchema, { signal });
        const count =
          contents.chapters.length + contents.entries.length + contents.rejected_changes.length;
        if (!signal.aborted) setState({ bookId: id, count, contents });
      } catch (failure) {
        if (!signal.aborted) setState({ bookId: id, count: 0, error: errorText(failure) });
      }
    }
    void load(bookId);
    return () => controller.abort();
  }, [bookId, visible, revision]);

  const current = state?.bookId === bookId ? state : null;
  return {
    count: current?.count ?? 0,
    contents: visible ? current?.contents : undefined,
    error: visible ? current?.error : undefined,
    refresh,
  };
}
