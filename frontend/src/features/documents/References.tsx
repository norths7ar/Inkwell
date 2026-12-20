import { memo, useEffect, useMemo, useState, useRef } from "react";
import { Bookmark, GripHorizontal, ArrowLeftRight, PanelBottomClose, X } from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import { z } from "zod";
import type { Chapter, Entry } from "../../lib/schema";
import { type DocumentSelection, documentKey } from "../../lib/workspaceSession";
import { usePaperDrag } from "../../layouts/workspace/usePaperDrag";
import { documentTarget, type DocumentTransfer } from "./documentTransfer";
import "./reference.css";

const handCapacity = 3;
type Hand = { ids: string[]; age: string[] };
function discard(hand: Hand, key: string) {
  return { ids: hand.ids.filter((k) => k !== key), age: hand.age.filter((k) => k !== key) };
}
function arrange(hand: Hand, key: string, slot: number) {
  const known = hand.ids.includes(key);
  const old = discard(
    hand,
    known ? key : hand.ids.length === handCapacity ? (hand.age[0] ?? "") : "",
  );
  old.ids.splice(slot, 0, key);
  return { ids: old.ids, age: known ? hand.age : [...old.age, key] };
}
const saved = z.object({
  ids: z.array(z.string()).max(handCapacity),
  age: z.array(z.string()).max(handCapacity),
  pinned: z.string(),
  open: z.boolean(),
});
function read(key: string) {
  try {
    return saved.parse(JSON.parse(localStorage.getItem(key) ?? "null"));
  } catch {
    return { ids: [], age: [], pinned: "", open: false };
  }
}
export function useReferences(bookId: string | null, chapters: Chapter[], entries: Entry[]) {
  const scroll = useRef(new Map<string, number>());
  const key = "inkwell:references:" + bookId;
  const [state, set] = useState(() => ({ key, ...read(key) }));
  if (key !== state.key) set({ key, ...read(key) });
  useEffect(() => {
    if (bookId && key === state.key)
      try {
        localStorage.setItem(key, JSON.stringify(state));
      } catch {
        /* Optional desk position. */
      }
  }, [bookId, key, state]);
  const docs = useMemo(
    () =>
      new Map(
        [
          ...chapters.map((d) => ({ doc: d, kind: "chapter" as const })),
          ...entries.map((d) => ({ doc: d, kind: "entry" as const })),
        ].map(({ doc, kind }) => {
          const selection = { kind, id: doc.id };
          return [documentKey(selection), { ...doc, selection }];
        }),
      ),
    [chapters, entries],
  );
  function pin(selection: DocumentSelection) {
    set((current) => ({ ...current, pinned: documentKey(selection), open: true }));
  }
  function toggle() {
    set((current) => ({ ...current, open: !current.open }));
  }
  const hand = {
    ids: state.ids.filter((id) => docs.has(id)),
    age: state.age.filter((id) => docs.has(id)),
  };
  return {
    key,
    scroll,
    open: state.open,
    docs,
    hand,
    pin,
    toggle,
    choose: () => set((current) => ({ ...current, pinned: "", open: true })),
    swapPinned: (opening: DocumentSelection, previous: DocumentSelection) =>
      set((current) =>
        current.pinned === documentKey(opening)
          ? { ...current, pinned: documentKey(previous) }
          : current,
      ),
    pinned: docs.get(state.pinned),
    stack: (hand: Hand) => set((current) => ({ ...current, ...hand })),
  };
}
const ReferenceBody = memo(function ReferenceBody({ content }: { content: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm, remarkBreaks]}
      components={{ img: ({ alt }) => <span>{alt}</span> }}
    >
      {content}
    </Markdown>
  );
});
function pileSlot(x: number, node: HTMLElement) {
  const bounds = node.getBoundingClientRect();
  if (!bounds.width) return 0;
  const position = Math.floor(((x - bounds.left) / bounds.width) * handCapacity);
  return Math.max(0, Math.min(handCapacity - 1, position));
}

export function References({
  solo,
  desk,
  transfer,
  selected,
  swap,
}: {
  solo: boolean;
  transfer: DocumentTransfer;
  desk: ReturnType<typeof useReferences>;
  selected: DocumentSelection | null;
  swap: (doc: DocumentSelection) => void;
}) {
  const { docs, hand, pin, toggle, pinned, stack, scroll } = desk;
  const { sheet, handle } = usePaperDrag(desk.key + ":top", toggle);
  const moving = transfer.moving?.key ?? "";
  const [over, hover] = useState<"ref" | number | null>(null);
  const [query, search] = useState("");
  const id = pinned ? documentKey(pinned.selection) : "";
  const preview = typeof over === "number" && docs.has(moving) ? arrange(hand, moving, over) : hand;
  const incoming = !hand.ids.includes(moving) && preview.ids.includes(moving);
  const replacing = incoming && hand.ids.length === handCapacity;
  return (
    <>
      <section
        className="reference-sheet"
        aria-label="参考页"
        ref={documentTarget(({ key }) => {
          const item = docs.get(key);
          return item
            ? {
                preview: () => hover("ref"),
                leave: () => hover(null),
                drop: () => pin(item.selection),
              }
            : null;
        }, sheet)}
        inert={solo || (!desk.open && !moving)}
        data-open={desk.open}
        data-over={over === "ref"}
      >
        {!desk.open && moving ? (
          <div className="reference-target">在此展开参考页</div>
        ) : (
          <>
            <div className="ref-bar">
              <div className="grip" {...handle} title="上下拖动，拉至桌沿收起">
                <GripHorizontal size={18} />
                参考页
                <span className="paper-fold-hint">
                  <span>继续下拉收起</span>
                  <span>松开收起</span>
                </span>
              </div>
              <button
                title="交换主稿和参考页"
                disabled={!pinned || !selected || id === documentKey(selected)}
                onClick={() => pinned && swap(pinned.selection)}
              >
                <ArrowLeftRight size={16} />
              </button>
              <button title="收起参考页" onClick={toggle}>
                <PanelBottomClose size={16} />
              </button>
            </div>
            {pinned ? (
              <article
                key={id}
                className="ref-reading"
                ref={(node) => {
                  if (node) node.scrollTop = scroll.current.get(id) ?? 0;
                }}
                onScroll={(e) => scroll.current.set(id, e.currentTarget.scrollTop)}
              >
                <h2>{pinned.title}</h2>
                <ReferenceBody content={pinned.content} />
              </article>
            ) : (
              <div className="pick-reference">
                <input
                  placeholder="选择参考文档"
                  aria-label="查找参考文档"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                {Array.from(docs)
                  .filter(([, d]) => d.title.includes(query.trim()))
                  .map(([key, d]) => (
                    <button
                      key={key}
                      onClick={() => {
                        pin(d.selection);
                        search("");
                      }}
                    >
                      {d.title}
                    </button>
                  ))}
              </div>
            )}
          </>
        )}
      </section>
      <div
        className="desk-pile"
        inert={solo}
        role="group"
        aria-label="手边资料"
        data-dragging={!!moving}
        data-over={typeof over === "number"}
        ref={documentTarget(({ key }, x, node) => {
          const slot = pileSlot(x, node);
          return {
            preview: () => hover(slot),
            leave: () => hover(null),
            drop: () => stack(arrange(hand, key, slot)),
          };
        })}
      >
        <small>
          {replacing
            ? "移出手边：" + docs.get(hand.age[0] ?? "")?.title
            : moving
              ? "放到手边"
              : "手边资料"}
        </small>
        {hand.ids.map((key) => {
          const d = docs.get(key)!;
          const order = preview.ids.indexOf(key);
          return (
            <div
              className="desk-slip"
              key={key}
              hidden={order < 0}
              data-held={moving === key || undefined}
              style={{ order }}
            >
              <button
                className="slip-face"
                title={d.title}
                aria-pressed={desk.open && id === key}
                {...transfer.source("hand", key, d.title)}
                onClick={() => (desk.open && key === id ? toggle() : pin(d.selection))}
              >
                <Bookmark size={15} />
                <strong>{d.title}</strong>
              </button>
              <button
                className="slip-close"
                aria-label={"移出手边：" + d.title}
                onClick={() => stack(discard(hand, key))}
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
        {incoming && (
          <div className="empty-slip" style={{ order: preview.ids.indexOf(moving) }}>
            {docs.get(moving)?.title}
          </div>
        )}
        {Array.from({ length: handCapacity - preview.ids.length }, (_, i) => (
          <div className="empty-slip" key={i} style={{ order: preview.ids.length + i }}>
            {i === 0 ? "拖入资料" : ""}
          </div>
        ))}
      </div>
    </>
  );
}
