import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";

type Paper = { from: "directory" | "tab" | "hand"; key: string };
type Landing = { preview: () => void; leave: () => void; drop: () => void };
type Target = (paper: Paper, x: number, node: HTMLElement) => Landing | null;
const targets = new WeakMap<Element, Target>();

// Resolve against the mounted surface at release, even if its preview changed under the pointer.
export function documentTarget<T extends HTMLElement = HTMLDivElement>(
  target: Target,
  ref?: RefObject<T | null>,
) {
  return (node: T | null) => {
    if (ref) ref.current = node;
    if (!node) return;
    targets.set(node, target);
    return () => {
      targets.delete(node);
      if (ref) ref.current = null;
    };
  };
}

function hit(paper: Paper, x: number, y: number) {
  const element = document.elementFromPoint(x, y);
  if (!element || element.closest("[inert]")) return null;
  for (let node: Element | null = element; node; node = node.parentElement) {
    const target = targets.get(node);
    if (target && node instanceof HTMLElement) return { node, landing: target(paper, x, node) };
  }
  return null;
}

export type DocumentTransfer = ReturnType<typeof useDocumentTransfer>;

export function useDocumentTransfer() {
  const [moving, setMoving] = useState<Paper | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const dragged = useRef(false);
  useEffect(() => () => cancel.current?.(), []);

  function source(from: Paper["from"], key: string, title: string) {
    function onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!event.isPrimary || event.button !== 0 || event.pointerType === "touch") return;
      const node = event.currentTarget;
      if (event.target instanceof Element && !node.contains(event.target)) return;
      cancel.current?.();
      dragged.current = false;
      const { pointerId, clientX: startX, clientY: startY } = event;
      const paper = { from, key };
      let card: HTMLDivElement | undefined;
      let previous: ReturnType<typeof hit> = null;
      let frame = 0;
      let x = startX,
        y = startY;

      function preview() {
        const next = hit(paper, x, y);
        if (previous?.node !== next?.node || !next?.landing) previous?.landing?.leave();
        next?.landing?.preview();
        previous = next;
        const list = document.elementFromPoint(x, y)?.closest(".directory-scroll");
        if (!list || from !== "directory") return;
        const box = list.getBoundingClientRect();
        const delta = Math.max(0, y - box.bottom + 36) - Math.max(0, box.top + 36 - y);
        const top = list.scrollTop;
        if (delta) list.scrollTop += delta / 3;
        if (list.scrollTop !== top) frame = requestAnimationFrame(preview);
      }
      function track(e: globalThis.PointerEvent) {
        if (e.pointerId !== pointerId) return;
        x = e.clientX;
        y = e.clientY;
        if (!card) {
          if (Math.hypot(x - startX, y - startY) < 6) return;
          if (!node.isConnected || !e.buttons) return abort();
          node.setPointerCapture(pointerId);
          dragged.current = true;
          card = document.createElement("div");
          card.className = "document-drag-card";
          card.textContent = title;
          card.setAttribute("aria-hidden", "true");
          document.body.append(card);
          setMoving(paper);
        }
        card.style.left = x + "px";
        card.style.top = y + "px";
        cancelAnimationFrame(frame);
        preview();
      }
      function escape(e: KeyboardEvent) {
        if (e.key !== "Escape" || !card) return;
        e.stopPropagation();
        abort();
      }
      function abort() {
        finish();
      }
      function finish(e?: globalThis.PointerEvent) {
        if (e && e.pointerId !== pointerId) return;
        events.abort();
        cancel.current = null;
        cancelAnimationFrame(frame);
        if (!card) return;
        const ghost = card;
        const landing = e?.type === "pointerup" ? hit(paper, e.clientX, e.clientY)?.landing : null;
        previous?.landing?.leave();
        setMoving(null);
        if (matchMedia("(prefers-reduced-motion: reduce)").matches) ghost.remove();
        else {
          const end = landing
            ? { scale: ".78", opacity: 0 }
            : { left: startX + "px", top: startY + "px", opacity: 0 };
          ghost.animate([{}, end], { duration: landing ? 150 : 230, easing: "ease-out" }).onfinish =
            () => ghost.remove();
        }
        landing?.drop();
      }

      const events = new AbortController();
      const { signal } = events;
      cancel.current = abort;
      window.addEventListener("pointermove", track, { signal });
      window.addEventListener("pointerup", finish, { signal });
      window.addEventListener("pointercancel", finish, { signal });
      node.addEventListener("lostpointercapture", finish, { signal });
      window.addEventListener("blur", abort, { signal });
      window.addEventListener("keydown", escape, { signal, capture: true });
    }
    return {
      "data-document-source": from,
      onPointerDown,
      onClickCapture(e: MouseEvent) {
        if (dragged.current && e.detail) {
          e.stopPropagation();
          dragged.current = false;
        }
      },
    };
  }
  return { moving, source };
}

export function useManuscriptDrop(open: (key: string) => void) {
  const [over, setOver] = useState(false);
  return {
    "data-hand-over": over || undefined,
    ref: documentTarget(({ from, key }) =>
      from === "hand"
        ? {
            preview: () => setOver(true),
            leave: () => setOver(false),
            drop: () => open(key),
          }
        : null,
    ),
  };
}
