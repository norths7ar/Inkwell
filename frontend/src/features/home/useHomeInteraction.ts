import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { HomeBook } from "./types";

export const SINGLE_CLICK_DELAY_MS = 300;

export function useHomeInteraction(
  books: readonly HomeBook[],
  onEnterWorkspace: (id: string) => void,
  onInspectBook?: (id: string) => void,
) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const pending = useRef<number | undefined>(undefined);
  const cancelPending = useCallback(() => {
    window.clearTimeout(pending.current);
    pending.current = undefined;
  }, []);

  useEffect(() => {
    // A second press or a different action cancels the pending single click.
    document.addEventListener("pointerdown", cancelPending, true);
    return () => {
      document.removeEventListener("pointerdown", cancelPending, true);
      cancelPending();
    };
  }, [cancelPending]);

  const current = books.find((book) => book.id === selectedId) ?? null;
  function returnToDesk() {
    cancelPending();
    setSelectedId(null);
  }
  function inspectBook(id: string) {
    setSelectedId(id);
    onInspectBook?.(id);
  }
  function selectBook(id: string, clickCount: number) {
    cancelPending();
    if (id === current?.id) {
      onEnterWorkspace(id);
      return;
    }
    if (clickCount === 0) inspectBook(id);
    else if (clickCount === 1)
      pending.current = window.setTimeout(() => {
        pending.current = undefined;
        inspectBook(id);
      }, SINGLE_CLICK_DELAY_MS);
  }
  function enterWorkspace(id: string) {
    cancelPending();
    onEnterWorkspace(id);
  }
  function stepBook(by: number) {
    if (!current) return;
    cancelPending();
    const index = books.findIndex((book) => book.id === current.id);
    const next = books[(index + by + books.length) % books.length];
    if (next) inspectBook(next.id);
  }
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      returnToDesk();
      return;
    }
    if (!current || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    if (
      event.target instanceof Element &&
      event.target.closest("input, textarea, select, [contenteditable='true']")
    )
      return;
    event.preventDefault();
    stepBook(event.key === "ArrowRight" ? 1 : -1);
  }
  return { current, selectBook, stepBook, enterWorkspace, returnToDesk, cancelPending, onKeyDown };
}
