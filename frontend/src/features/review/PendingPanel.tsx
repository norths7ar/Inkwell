import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EditorView } from "@codemirror/view";
import {
  Check,
  Feather,
  ChevronLeft,
  ChevronRight,
  PencilLine,
  RotateCcw,
  Trash2,
  Plus,
  ArrowUpRight,
} from "lucide-react";
import { entryKinds, entryVisibilityLabels } from "../../lib/documentKinds";
import { useReviewDraft } from "../../lib/reviewDraft";
import { entryVisibilitySchema, type PendingChange, type Volume } from "../../lib/schema";
import { compare, ReviewText } from "./ReviewText";
import "./pending-review.css";

type Action = "apply" | "reject";
type Props = {
  changes: PendingChange[];
  focusedId: string | null;
  onSelect: (id: string) => void;
  volumes: Volume[];
  getLocation: (change: PendingChange) => string;
  onOpenTarget: (change: PendingChange) => void;
  canOpenTarget: (change: PendingChange) => boolean;
  onResolve: (
    change: PendingChange,
    action: Action,
    content?: string,
    confirmConflict?: boolean,
  ) => Promise<void>;
};
type PreviewProps = { change: PendingChange; volumes: Volume[] };

function creationLabel(change: PendingChange, volumes: Volume[]) {
  const value = (field: string) => change.field_changes?.find((f) => f.field === field)?.after;
  if (change.target_type === "chapter") {
    const id = value("volume_id");
    return (
      "章节　·　" + (id ? (volumes.find((v) => v.id === id)?.title ?? "分卷已移除") : "未分卷")
    );
  }
  const kind = entryKinds.find((k) => k.kind === value("kind"))?.label ?? "资料";
  const visibility = entryVisibilitySchema.parse(value("visibility") ?? "local");
  return [kind, value("category") || "未分类", entryVisibilityLabels[visibility]].join("　·　");
}

function currentTitle(change: PendingChange) {
  return (
    change.preview?.current_title ??
    String(change.field_changes?.find((f) => f.field === "title")?.before ?? change.title)
  );
}

function presentationKey(change: PendingChange) {
  return JSON.stringify([change.id, change.revision_token, change.preview?.document_revision]);
}
function blocked(change: PendingChange) {
  const preview = change.preview;
  if (!change.revision_token) return "无法核对建议版本，请刷新后再试。";
  if (change.action === "create") return "";
  if (!preview?.document_revision) return "无法核对当前稿，请刷新后再试。";
  if (
    preview.status === "conflict" &&
    (change.action === "delete" || !preview.conflict_fields.length)
  )
    return preview.message || "当前稿已变化，请重新提出建议。";
  if (
    change.action === "update" &&
    (preview.merged_title === null || preview.merged_content === null)
  )
    return preview.message || "无法核对建议稿，请刷新后再试。";
  return "";
}

export function PendingPanel({
  changes,
  focusedId,
  onSelect,
  onResolve,
  volumes,
  onOpenTarget,
  canOpenTarget,
  getLocation,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const lock = useRef(0);
  const index = Math.max(
    0,
    changes.findIndex((c) => c.id === focusedId),
  );
  const change = changes[index];
  const [reviewed, setReviewed] = useState(false);
  const queue = useRef<HTMLDivElement>(null);
  const selectedId = change?.id;
  useLayoutEffect(() => {
    if (selectedId && selectedId !== focusedId) onSelect(selectedId);
    queue.current?.querySelector(".on")?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId, focusedId, onSelect]);
  async function resolve(action: Action, content?: string, confirmConflict?: boolean) {
    if (!change || busy || Date.now() < lock.current) return;
    setBusy(true);
    setError(null);
    const next = changes[index + 1] ?? changes[index - 1];
    try {
      await onResolve(change, action, content, confirmConflict);
      lock.current = Date.now() + 390;
      setReviewed(true);
      if (next) onSelect(next.id);
    } catch (reason) {
      setError({
        key: presentationKey(change),
        message: reason instanceof Error ? reason.message : "未能处理建议，请重试。",
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="审阅" className="review-proof" aria-busy={busy}>
      <div className="queue" ref={queue}>
        <h2>
          审阅 <small>· {changes.length}</small>
        </h2>
        {changes.map((s) => (
          <button
            key={s.id}
            className={s === change ? "on" : ""}
            aria-pressed={s === change}
            disabled={busy}
            onClick={() => onSelect(s.id)}
            title={[s.source, s.created_at && new Date(s.created_at).toLocaleString("zh-CN")]
              .filter(Boolean)
              .join(" · ")}
          >
            {s.action === "create" ? <Plus /> : s.action === "delete" ? <Trash2 /> : <Feather />}
            <div>{currentTitle(s) || "无标题"}</div>
            <small>
              {s.action === "delete"
                ? "删除"
                : s.action === "create"
                  ? "新增"
                  : s.preview?.status === "conflict"
                    ? "冲突"
                    : ""}
            </small>
          </button>
        ))}
      </div>
      {change ? (
        <ActiveSuggestion
          key={change.id}
          change={change}
          volumes={volumes}
          busy={busy}
          error={error?.key === presentationKey(change) ? error.message : ""}
          resolve={resolve}
          location={change.action === "delete" ? getLocation(change) : undefined}
          open={change.target_id && canOpenTarget(change) ? () => onOpenTarget(change) : undefined}
        />
      ) : (
        <div className="review-end">
          <Check />
          <h2>{reviewed ? "已审完全部建议" : "暂无建议"}</h2>
        </div>
      )}
    </section>
  );
}

type Controls = {
  busy: boolean;
  error: string;
  open?: () => void;
  location?: string;
  resolve: (action: Action, content?: string, confirmConflict?: boolean) => Promise<void>;
};
function ActiveSuggestion(props: PreviewProps & Controls) {
  const { change } = props;
  const suggested = (
    change.action === "create" ? change.after_content : (change.preview?.merged_content ?? "")
  ).replace(/\r\n?/g, "\n");
  const draft = useReviewDraft(change, suggested);
  return (
    <Sheets
      key={presentationKey(change)}
      change={change}
      volumes={props.volumes}
      controls={props}
      draft={draft}
      suggested={suggested}
    />
  );
}

export function SuggestionPreview({ change, volumes }: PreviewProps) {
  return (
    <section className="review-proof rejected" aria-label="已拒绝建议">
      <Sheets
        change={change}
        volumes={volumes}
        suggested={change.after_content.replace(/\r\n?/g, "\n")}
      />
    </section>
  );
}
function Sheets({
  change,
  volumes,
  controls,
  draft,
  suggested,
}: PreviewProps & {
  controls?: Controls;
  draft?: ReturnType<typeof useReviewDraft>;
  suggested: string;
}) {
  const [step, move] = useState(0),
    [confirm, ask] = useState(false);
  const create = change.action === "create",
    remove = change.action === "delete";
  const preview = controls ? change.preview : null;
  const unavailable = controls ? blocked(change) : "";
  const a = (controls ? (preview?.current_content ?? "") : change.before_content).replace(
    /\r\n?/g,
    "\n",
  );
  const b = draft?.text ?? suggested;
  const title = currentTitle(change);
  const nextTitle = remove ? title : (preview?.merged_title ?? change.title);
  const rename = change.action === "update" && title !== nextTitle;
  const titleOnly = rename && suggested === a && b === a && !draft?.stale;
  const pair = !create && (draft?.stale || (!remove && !titleOnly && !unavailable));
  const editable = !!draft && !unavailable && !titleOnly && !remove && !draft.stale;
  const titleStop = Number(rename && pair);
  const { left, right, stops } = useMemo(
    () => (pair ? compare(a, b) : { left: [], right: [], stops: [] }),
    [pair, a, b],
  );
  const count = stops.length + titleStop;
  const pos = Math.min(step, Math.max(0, count - 1));
  const focus = count > 1 ? pos - titleStop : -1;
  const titleMark = rename ? (pos === 0 && pair ? "revision target-change" : "revision") : "";
  const originalView = useRef<EditorView | null>(null);
  const paper = useRef<HTMLElement | null>(null),
    mirror = useRef<HTMLElement | null>(null),
    view = useRef<EditorView | null>(null);
  const synced = useRef(new WeakMap<HTMLElement, number>());

  function position(el: HTMLElement, top: number) {
    el.scrollTop = top;
    synced.current.set(el, el.scrollTop);
  }
  function sync(from: HTMLElement, to: HTMLElement | null) {
    if (!to || synced.current.get(from) === from.scrollTop) return;
    synced.current.delete(from);
    position(
      to,
      (from.scrollTop / Math.max(1, from.scrollHeight - from.clientHeight)) *
        (to.scrollHeight - to.clientHeight),
    );
  }
  function jump(i: number, initial = false) {
    if (!count) return;
    const index = i - titleStop;
    for (const el of [mirror.current, paper.current]) {
      if (!el) continue;
      if (index < 0) {
        position(el, 0);
        continue;
      }
      const marked = el.querySelector<HTMLElement>('[data-change="' + index + '"]');
      const old = el === mirror.current;
      const v = old ? originalView.current : view.current;
      if (!v) continue;
      const stop = stops[index];
      if (!stop) continue;
      const offset = old ? stop.old : stop.new;
      const top =
        (marked?.getBoundingClientRect().top ?? v.documentTop + v.lineBlockAt(offset).top) -
        el.getBoundingClientRect().top;
      if (!initial || top > el.clientHeight - 65)
        position(
          el,
          i === 0 && top + el.scrollTop < el.clientHeight - 65
            ? 0
            : el.scrollTop + top - el.clientHeight * 0.32,
        );
    }
    move(i);
  }
  const revealFirst = useEffectEvent(() => jump(0, true));
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => revealFirst());
    return () => cancelAnimationFrame(frame);
  }, []);
  const conflict = [
    rename && preview?.conflict_fields.includes("title") ? "标题" : "",
    a !== b && preview?.conflict_fields.includes("content") ? "正文" : "",
  ]
    .filter(Boolean)
    .join("和");
  const unchanged = !draft?.stale && pair && !rename && a === b;
  const changed = draft && b !== suggested;
  const message = draft?.stale
    ? "建议或当前稿已更新。已保留你的润改，请先复制需要保留的文字，再读取新版。"
    : unavailable;
  const place = controls?.location ?? (change.target_type === "entry" ? "资料" : "章节");
  function apply() {
    if (conflict && !confirm) {
      ask(true);
      return;
    }
    void controls?.resolve("apply", changed ? b : undefined, preview?.status === "conflict");
  }
  const open = controls?.open && (
    <button title="打开当前文档" aria-label="打开当前文档" onClick={controls.open}>
      <ArrowUpRight />
    </button>
  );
  return (
    <div className={"diff" + (pair ? "" : " single")} inert={controls?.busy}>
      {pair && (
        <article
          ref={mirror}
          onScroll={(e) => sync(e.currentTarget, paper.current)}
          className="old"
        >
          <div className="folio">
            {controls ? "当前稿" : "提出建议时"}
            {open}
          </div>
          <h2>
            <mark className={titleMark}>{title}</mark>
          </h2>
          <ReviewText text={a} ranges={left} view={originalView} focus={focus} />
        </article>
      )}
      <article ref={paper} onScroll={(e) => sync(e.currentTarget, mirror.current)} className="new">
        <div className="folio">
          {draft?.stale
            ? "此前的润改"
            : create
              ? "新增" + creationLabel(change, volumes)
              : remove
                ? "删除" + place
                : unavailable
                  ? "当前稿"
                  : titleOnly
                    ? "修改标题"
                    : conflict || !controls
                      ? "建议稿"
                      : "拟采用稿"}
          {editable && <PencilLine />}
          {!pair && open}
        </div>
        <h2>
          {titleOnly && (
            <>
              <del>{title}</del>
              <span className="title-arrow">→</span>
            </>
          )}
          <mark className={titleMark}>{unavailable ? title : nextTitle}</mark>
        </h2>
        <ReviewText
          text={!draft?.stale && (remove || unavailable) ? a : b}
          ranges={right}
          view={view}
          focus={focus}
          edit={
            editable
              ? (t) => {
                  draft.write(t);
                  ask(false);
                }
              : undefined
          }
        />
      </article>
      <div className="decision">
        {pair && count > 1 && (
          <div className="flip">
            <button aria-label="上一处" onClick={() => jump((pos + count - 1) % count)}>
              <ChevronLeft />
            </button>
            改动 {pos + 1} / {count}
            <button aria-label="下一处" onClick={() => jump((pos + 1) % count)}>
              <ChevronRight />
            </button>
          </div>
        )}
        {controls ? (
          <>
            {controls.error && (
              <div role="alert" className="review-notice">
                {controls.error}
              </div>
            )}
            {message ? (
              <div role="alert" className="review-notice">
                {message}
              </div>
            ) : remove ? (
              preview?.message
            ) : conflict ? (
              confirm ? (
                a === b ? (
                  "将标题改为《" + nextTitle + "》？"
                ) : (
                  "以右侧稿件替换当前稿？"
                )
              ) : (
                conflict + "有不同改写"
              )
            ) : null}
            {draft && (changed || draft.stale) && (
              <button
                className="restore"
                onClick={() => {
                  draft.reset();
                  ask(false);
                }}
              >
                <RotateCcw />
                {draft.stale ? "读取新版" : "还原拟稿"}
              </button>
            )}
            <div className="actions">
              <button onClick={() => (confirm ? ask(false) : void controls.resolve("reject"))}>
                {confirm ? "取消" : "拒绝"}
              </button>
              {!unchanged && (
                <button
                  className={remove ? "remove" : "ink"}
                  disabled={!!unavailable || draft?.stale || controls.busy}
                  onClick={apply}
                >
                  {!remove && <Check />}
                  {remove
                    ? "确认删除"
                    : confirm
                      ? "确认采纳"
                      : conflict
                        ? a === b
                          ? "采纳标题"
                          : "采纳右稿"
                        : "采纳"}
                </button>
              )}
            </div>
          </>
        ) : (
          [
            change.source,
            change.resolved_at && "拒绝于 " + new Date(change.resolved_at).toLocaleString("zh-CN"),
          ]
            .filter(Boolean)
            .join(" · ")
        )}
      </div>
    </div>
  );
}
