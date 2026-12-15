import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Minus, X } from "lucide-react";
declare global {
  interface Window {
    chrome?: { webview?: EventTarget & { postMessage: (value: string) => void } };
  }
}
const host = window.chrome?.webview;
export function TitleSpace() {
  const start = useRef<{ x: number; y: number } | null>(null);

  function startDrag(e: PointerEvent<HTMLDivElement>) {
    if (!host || e.button !== 0) return;
    start.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function drag(e: PointerEvent<HTMLDivElement>) {
    const area = e.currentTarget;
    if (
      !start.current ||
      !area.hasPointerCapture(e.pointerId) ||
      Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) < 5
    )
      return;
    start.current = null;
    area.releasePointerCapture(e.pointerId);
    host?.postMessage("move");
  }

  return (
    <div
      className="titleSpace"
      onPointerDown={startDrag}
      onPointerMove={drag}
      onLostPointerCapture={() => (start.current = null)}
      onDoubleClick={() => host?.postMessage("max")}
    />
  );
}

export function WindowControls() {
  const [max, setMax] = useState(true);
  useEffect(() => {
    if (!host) return;
    function report(e: Event) {
      if ("data" in e && (e.data === "max" || e.data === "normal")) setMax(e.data === "max");
    }
    host.addEventListener("message", report);
    host.postMessage("state");
    return () => host.removeEventListener("message", report);
  }, []);
  if (!host) return null;

  return (
    <>
      <div className="window-caption" role="group" aria-label="窗口控制">
        <button type="button" title="最小化" onClick={() => host.postMessage("min")}>
          <Minus />
        </button>
        <button
          type="button"
          title={max ? "向下还原" : "最大化"}
          onClick={() => host.postMessage("max")}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor">
            {max ? (
              <path d="M5.5 5.5v-3h8v8h-3m-8-5h8v8h-8z" />
            ) : (
              <rect x="2.5" y="2.5" width="11" height="11" />
            )}
          </svg>
        </button>
        <button type="button" title="关闭窗口" onClick={() => host.postMessage("close")}>
          <X />
        </button>
      </div>
      {!max && <div className="window-resize" onPointerDown={() => host.postMessage("resize")} />}
    </>
  );
}
