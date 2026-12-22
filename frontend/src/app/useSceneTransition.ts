import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { flushSync } from "react-dom";
import type { HomeSceneHandle } from "../features/home/types";
import { surfaceTransition, waitForWorkspace } from "./surfaceTransition";
import { turnPage } from "./turnPage";
import "./book-arrival.css";

import type { DocumentSelection, AppRoute } from "../lib/workspaceSession";
export type ShelfTarget = {
  route: Exclude<AppRoute, "shelf">;
  document?: DocumentSelection;
  sessionId?: string;
};
export type Destination = "workspace" | ShelfTarget;
type Options = {
  activeBookId: string | null;
  showHome: boolean;
  home: RefObject<HTMLDivElement | null>;
  homeScene: RefObject<HomeSceneHandle | null>;
  workspace: RefObject<HTMLDivElement | null>;
  onPrepare: (id: string, destination: Destination, signal: AbortSignal) => void;
  onReturn: () => void;
  onError: (error: unknown) => void;
};

/** Owns the visual bridge, not book data, routing, or document state. */
export function useSceneTransition({
  activeBookId,
  showHome,
  home,
  homeScene,
  workspace,
  onPrepare,
  onReturn,
  onError,
}: Options) {
  const [motion, setMotion] = useState<"preparing" | "entering" | "leaving" | null>(null);
  const busy = useRef(false);
  const preparation = useRef<AbortController | null>(null);
  const animation = useRef<ReturnType<typeof surfaceTransition> | null>(null);

  // A direct book switch remounts the desk without passing through the shelf.
  const deskBook = showHome ? null : activeBookId;
  const previousDeskBook = useRef(deskBook);
  useLayoutEffect(() => {
    const previous = previousDeskBook.current;
    previousDeskBook.current = deskBook;
    const scene = workspace.current;
    if (!scene || !previous || !deskBook || previous === deskBook || motion) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    scene.classList.add("switching-book");
    function finish(event: AnimationEvent) {
      if (event.animationName === "book-side-arrive") cleanup();
    }
    function cleanup() {
      scene?.removeEventListener("animationend", finish);
      scene?.classList.remove("switching-book");
    }
    scene.addEventListener("animationend", finish);
    return cleanup;
  }, [deskBook, motion, workspace]);

  const cancel = useCallback(() => {
    preparation.current?.abort();
    animation.current?.cancel();
    animation.current = null;
    busy.current = false;
    setMotion(null);
  }, []);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !busy.current || animation.current) return;
      event.preventDefault();
      cancel();
      onReturn();
    };
    window.addEventListener("popstate", cancel);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("popstate", cancel);
      window.removeEventListener("keydown", escape);
    };
  }, [cancel, onReturn]);

  useEffect(
    () => () => {
      preparation.current?.abort();
      animation.current?.cancel();
    },
    [],
  );

  // The browser has already hit-tested the control. Settle before its handler
  // replaces content, so the next sheet doesn't replay the page entrance.
  function finishOnInput(event: SyntheticEvent) {
    if (
      event.type === "click" &&
      event.target instanceof Element &&
      event.target.closest("button")
    ) {
      document.activeViewTransition?.skipTransition();
    }
    if (!animation.current) return;
    flushSync(() => {
      cancel();
      if (motion === "leaving") onReturn();
    });
  }

  async function transitionBook(
    id: string,
    reverse = false,
    destination: Destination = "workspace",
  ) {
    if (busy.current || !home.current || !workspace.current) return false;
    busy.current = true;
    const pending = new AbortController();
    preparation.current = pending;
    try {
      if (reverse) {
        home.current.classList.add("reset-to-desk");
        flushSync(() => homeScene.current?.returnToDesk());
        home.current.getBoundingClientRect();
      }
      if (!reverse) {
        flushSync(() => setMotion("preparing"));
        onPrepare(id, destination, pending.signal);
        if (pending.signal.aborted) return false;
        await waitForWorkspace(workspace.current, pending.signal);
        if (pending.signal.aborted) return false;
      }

      const arrive = () => {
        if (pending.signal.aborted) return;
        if (reverse) onReturn();
        setMotion(null);
      };
      // Review has its own queue and sheets, with no editor for the cover to land on.
      if (workspace.current.querySelector(".review-stage")) {
        await turnPage(arrive, "review")?.updateCallbackDone;
        if (pending.signal.aborted) return false;
      } else {
        flushSync(() => setMotion(reverse ? "leaving" : "entering"));
        const region = workspace.current.querySelector<HTMLElement>(
          ".workspace-document:not([inert])",
        );
        const paper =
          region?.querySelector<HTMLElement>(".global-settings-page, .document-content") ??
          region ??
          workspace.current.querySelector<HTMLElement>(".workspace-chat:not([inert])");
        if (paper && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
          const running = surfaceTransition({
            home: home.current,
            workspace: workspace.current,
            paper,
            bookId: id,
            duration: 550,
            reverse,
          });
          animation.current = running;
          home.current.classList.remove("reset-to-desk");
          await running.finished;
          if (pending.signal.aborted || animation.current !== running) return false;
        }
        flushSync(arrive);
      }
      const target = reverse ? home.current : workspace.current;
      if (target.contains(document.activeElement)) return true;
      target
        .querySelector<HTMLButtonElement>(
          reverse ? '[aria-label="墨匣，返回创作桌面"]' : '[aria-label="返回书架"]',
        )
        ?.focus({ preventScroll: true });
      return true;
    } catch (error) {
      if (!pending.signal.aborted) onError(error);
      return false;
    } finally {
      if (preparation.current === pending) {
        home.current?.classList.remove("reset-to-desk");
        animation.current?.cancel();
        animation.current = null;
        busy.current = false;
        setMotion(null);
      }
    }
  }
  return { motion, transitionBook, finishOnInput, cancel };
}
