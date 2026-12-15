import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Check, ChevronDown, X } from "lucide-react";
import { Menu, MenuItem } from "../../components/ui";
import { DocumentTabMenu, type TabCloseAction } from "./DocumentTabMenu";
import { draggedDocument, dragStayedInside, isHandDrag, setDocumentDrag } from "./documentTransfer";
import "./document-tabs.css";

type DocumentTab = {
  key: string;
  title: string;
  dirty: boolean;
  icon?: ReactNode;
};

export function DocumentTabs({
  tabs,
  activeKey,
  onActivate,
  onClose,
  onReorder,
  onDropFromHand,
  scrollMemory,
}: {
  tabs: readonly DocumentTab[];
  activeKey: string | null;
  onActivate: (key: string) => void;
  onClose: (key: string, action: TabCloseAction) => void;
  onReorder: (key: string, beforeKey: string | null) => void;
  onDropFromHand?: (key: string, beforeKey: string | null) => void;
  scrollMemory: RefObject<number>;
}) {
  const container = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [marker, setMarker] = useState<number | null>(null);
  const drag = useRef<{ x: number; frame: number | null } | null>(null);
  const dropFocus = useRef<HTMLButtonElement | null>(null);
  const hasTabs = tabs.length > 0;

  // Editor remounts when the document changes; keep the strip's spatial position.
  useLayoutEffect(() => {
    if (track.current) track.current.scrollLeft = scrollMemory.current;
  }, [scrollMemory]);

  useLayoutEffect(() => {
    if (!dropFocus.current) return;
    dropFocus.current.focus({ preventScroll: true });
    dropFocus.current = null;
  }, [dragKey]);

  useEffect(() => {
    function stop() {
      const frame = drag.current?.frame;
      if (frame != null) cancelAnimationFrame(frame);
      drag.current = null;
    }
    function clearMarker() {
      stop();
      setMarker(null);
    }
    window.addEventListener("dragend", clearMarker);
    return () => {
      window.removeEventListener("dragend", clearMarker);
      stop();
    };
  }, []);

  useEffect(() => {
    const available = container.current;
    const contents = strip.current;
    if (!available || !contents) return;

    // Compare against the whole row so mounting the menu cannot affect the result.
    const observer = new ResizeObserver(() => {
      setOverflow(contents.getBoundingClientRect().width > available.getBoundingClientRect().width);
    });
    observer.observe(available);
    observer.observe(contents);
    return () => observer.disconnect();
  }, [hasTabs]);

  useEffect(() => {
    const viewport = track.current;
    if (!viewport) return;

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY))
        return;
      if (viewport.scrollWidth <= viewport.clientWidth) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientWidth : 1;
      if (event.cancelable) event.preventDefault();
      viewport.scrollLeft += event.deltaY * unit;
    };

    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [hasTabs]);

  useEffect(() => {
    const viewport = track.current;
    const tab = active.current?.parentElement;
    if (!viewport || !tab) return;

    function reveal(behavior: ScrollBehavior) {
      if (!viewport || !tab) return;
      const visible = viewport.getBoundingClientRect();
      const item = tab.getBoundingClientRect();
      const delta =
        item.left < visible.left
          ? item.left - visible.left
          : item.right > visible.right
            ? item.right - visible.right
            : 0;
      if (delta) viewport.scrollTo({ left: viewport.scrollLeft + delta, behavior });
    }

    const revealActive = () =>
      reveal(matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth");
    revealActive();
    // The overflow arrow can mount a frame later and reduce the viewport width.
    // Retarget smoothly instead of cancelling the selection's movement.
    const observer = new ResizeObserver(revealActive);
    observer.observe(viewport);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [activeKey, tabs.length]);

  function insertionAt(x: number) {
    const contents = strip.current;
    if (!contents) return null;
    const bounds = contents.getBoundingClientRect();
    for (const tab of contents.querySelectorAll<HTMLButtonElement>("[data-tab-key]")) {
      const box = tab.parentElement?.getBoundingClientRect();
      if (!box || x >= (box.left + box.right) / 2) continue;
      return { beforeKey: tab.dataset.tabKey ?? null, offset: Math.max(2, box.left - bounds.left) };
    }
    return { beforeKey: null, offset: bounds.width - 2 };
  }

  function moveAtEdge() {
    const state = drag.current;
    const viewport = track.current;
    if (!state || !viewport) return;
    const box = viewport.getBoundingClientRect();
    const edge = Math.min(44, box.width / 3);
    const left = Math.max(0, box.left + edge - state.x);
    const right = Math.max(0, state.x - (box.right - edge));
    const delta = edge > 0 ? ((right - left) / edge) * 12 : 0;
    const previous = viewport.scrollLeft;
    if (delta) viewport.scrollBy({ left: delta, behavior: "instant" });
    if (viewport.scrollLeft !== previous) {
      setMarker(insertionAt(state.x)?.offset ?? null);
      state.frame = requestAnimationFrame(moveAtEdge);
    } else {
      state.frame = null;
    }
  }

  function endDrag() {
    stopTracking();
    setDragKey(null);
  }

  function stopTracking() {
    const frame = drag.current?.frame;
    if (frame != null) cancelAnimationFrame(frame);
    drag.current = null;
    setMarker(null);
  }

  function isInside(event: DragEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return (
      event.clientX >= bounds.left &&
      event.clientX < bounds.right &&
      event.clientY >= bounds.top &&
      event.clientY < bounds.bottom
    );
  }

  if (!hasTabs) return null;

  return (
    <div ref={container} className="document-tabs">
      <div
        ref={track}
        className="doc-tabs-bar"
        data-document-tab-drop=""
        onScroll={(event) => {
          scrollMemory.current = event.currentTarget.scrollLeft;
        }}
        onDragOver={(event) => {
          const fromHand = isHandDrag(event.dataTransfer);
          if ((!dragKey && !(fromHand && onDropFromHand)) || !isInside(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = fromHand ? "copy" : "move";
          const state = (drag.current ??= { x: event.clientX, frame: null });
          state.x = event.clientX;
          setMarker(insertionAt(state.x)?.offset ?? null);
          state.frame ??= requestAnimationFrame(moveAtEdge);
        }}
        onDragLeave={(event) => {
          if (!dragStayedInside(event)) stopTracking();
        }}
        onDrop={(event) => {
          const fromHand = isHandDrag(event.dataTransfer);
          if ((!dragKey && !(fromHand && onDropFromHand)) || !isInside(event)) return;
          event.preventDefault();
          const insertion = insertionAt(event.clientX);
          if (insertion && fromHand) {
            onDropFromHand?.(draggedDocument(event.dataTransfer), insertion.beforeKey);
          } else if (insertion && dragKey && dragKey !== insertion.beforeKey) {
            const focused = document.activeElement;
            if (focused instanceof HTMLButtonElement && strip.current?.contains(focused)) {
              dropFocus.current = focused;
            }
            onReorder(dragKey, insertion.beforeKey);
          }
          endDrag();
        }}
      >
        <div ref={strip} className="document-tab-strip" role="tablist" aria-label="已打开文档">
          {tabs.map((tab, index) => (
            <DocumentTabMenu
              key={tab.key}
              className={`doc-tab ${tab.key === activeKey ? "is-active" : ""} ${tab.key === dragKey ? "is-dragging" : ""}`}
              hasOthers={tabs.length > 1}
              hasRight={index < tabs.length - 1}
              onClose={(action) => onClose(tab.key, action)}
            >
              <button
                ref={tab.key === activeKey ? active : undefined}
                type="button"
                role="tab"
                aria-selected={tab.key === activeKey}
                className="doc-tab-trigger"
                title={tab.title}
                data-tab-key={tab.key}
                draggable
                onDragStart={(event) => {
                  setDocumentDrag(event.dataTransfer, tab.key);
                  event.dataTransfer.setDragImage(
                    event.currentTarget.parentElement ?? event.currentTarget,
                    24,
                    22,
                  );
                  setDragKey(tab.key);
                }}
                onDragEnd={endDrag}
                onClick={() => onActivate(tab.key)}
              >
                {tab.dirty && <span className="doc-tab-dirty-dot" role="img" aria-label="未保存" />}
                {tab.icon}
                <span>{tab.title}</span>
              </button>
              <button
                type="button"
                className="doc-tab-close"
                aria-label={`关闭 ${tab.title}`}
                onClick={() => onClose(tab.key, "current")}
              >
                <X size={12} />
              </button>
            </DocumentTabMenu>
          ))}
          {marker !== null && (
            <span className="tab-insertion" style={{ left: marker }} aria-hidden="true" />
          )}
        </div>
      </div>
      {overflow && (
        <Menu
          label="查看所有已打开文档"
          iconOnly
          icon={<ChevronDown size={15} />}
          size="toolbar-icon"
          triggerClassName="document-tabs-overflow"
        >
          <div className="document-tabs-list">
            {tabs.map((tab) => (
              <MenuItem key={tab.key} onSelect={() => onActivate(tab.key)}>
                <span className="document-tabs-option">
                  <span className="document-tabs-selected" aria-hidden={tab.key !== activeKey}>
                    {tab.key === activeKey && <Check size={14} aria-label="当前文档" />}
                  </span>
                  <span className="document-tabs-label">{tab.title}</span>
                  {tab.dirty && (
                    <span className="doc-tab-dirty-dot" role="img" aria-label="未保存" />
                  )}
                </span>
              </MenuItem>
            ))}
          </div>
        </Menu>
      )}
    </div>
  );
}
