import { useLayoutEffect, useRef, type PointerEvent } from "react";

const foldThreshold = 72;
const releaseThreshold = 48;
const overshootRange = 52;

type PaperDrag = {
  pointer: number;
  x: number;
  y: number;
  top: number;
  previousTop: string;
  limit: number;
  armed: boolean;
};

// Each sheet moves freely along the desk, then resists a pull past its lower stop.
export function usePaperDrag(
  key: string,
  fold?: () => void,
  { expand, bottomClearance = 108 }: { expand?: () => void; bottomClearance?: number } = {},
) {
  const sheet = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    sheet.current?.style.setProperty("--paper-top", localStorage.getItem(key) ?? "");
  }, [key]);
  const drag = useRef<PaperDrag | null>(null);

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    const el = sheet.current;
    const desk = el?.parentElement;
    if (e.button !== 0 || drag.current || !el || !desk) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      top: el.offsetTop,
      previousTop: el.style.getPropertyValue("--paper-top"),
      limit: Math.max(el.offsetTop, desk.clientHeight - el.offsetHeight - bottomClearance),
      armed: false,
    };
    el.classList.add("lifting");
  }

  function position(el: HTMLElement, active: PaperDrag, x: number, y: number) {
    const dx = x - active.x;
    const dy = y - active.y;
    const expanding = Boolean(expand && dx < -Math.abs(dy));
    const wantedTop = Math.max(0, active.top + (expanding ? 0 : dy));
    const extra = Math.max(0, wantedTop - active.limit);

    active.armed = Boolean(fold && extra >= (active.armed ? releaseThreshold : foldThreshold));

    const resistance = overshootRange * (1 - Math.exp(-extra / overshootRange));
    el.style.setProperty("--paper-top", Math.min(wantedTop, active.limit) + "px");
    el.style.setProperty("--paper-overshoot", resistance + "px");
    el.style.setProperty("--dx", Math.min(35, Math.max(-35, dx * 0.4)) + "px");
    el.style.setProperty("--paper-scale", String(1.008 - (resistance / overshootRange) * 0.055));
    el.classList.toggle("pulling", extra > 0);
    el.classList.toggle("tucking", active.armed);
    return { top: Math.min(wantedTop, active.limit), expandOnRelease: expanding && dx < -65 };
  }

  function finish(el: HTMLElement) {
    drag.current = null;
    el.classList.remove("lifting", "pulling", "tucking");
    el.style.removeProperty("--dx");
    el.style.removeProperty("--paper-scale");
    el.style.removeProperty("--paper-overshoot");
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const el = sheet.current;
    const active = drag.current;
    if (!el || active?.pointer !== e.pointerId) return;
    position(el, active, e.clientX, e.clientY);
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    const el = sheet.current;
    const active = drag.current;
    if (!el || active?.pointer !== e.pointerId) return;
    const { top, expandOnRelease } = position(el, active, e.clientX, e.clientY);
    finish(el);
    if (active.armed) {
      el.style.setProperty("--paper-top", "");
      fold?.();
    } else if (expandOnRelease || e.clientY === active.y) {
      el.style.setProperty("--paper-top", active.previousTop);
    } else {
      el.style.setProperty("--paper-top", (top / el.parentElement!.clientHeight) * 100 + "%");
    }
    localStorage.setItem(key, el.style.getPropertyValue("--paper-top"));
    if (expandOnRelease) expand?.();
  }

  function cancel(e: PointerEvent<HTMLDivElement>) {
    const el = sheet.current;
    const active = drag.current;
    if (!el || active?.pointer !== e.pointerId) return;
    finish(el);
    el.style.setProperty("--paper-top", active.previousTop);
  }

  function reset() {
    localStorage.removeItem(key);
    sheet.current?.style.removeProperty("--paper-top");
  }

  return {
    sheet,
    reset,
    handle: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
      onDoubleClick: reset,
    },
  };
}
