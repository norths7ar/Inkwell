import { useEffect, useState } from "react";
import { z } from "zod";
import { RotateCcw } from "lucide-react";
import { ContentDiff } from "../../components/ContentDiff";
import { Alert, Badge, Button, Dialog, EmptyState } from "../../components/ui";
import { errorText, request } from "../../lib/api";
import { EditorSaveError, flushCreativeDocuments } from "../../lib/documentSaving";
import {
  restoreResultSchema,
  revisionSchema,
  type Revision,
  type Chapter,
  type Entry,
} from "../../lib/schema";

const sourceLabels: Readonly<Record<Revision["source"], string>> = {
  user: "手动保存",
  autosave: "自动保存",
  checkpoint: "操作前备份",
  pending_apply: "采纳建议",
  restore: "版本恢复",
};

function RevisionPreview({
  revision,
  currentTitle,
  currentContent,
  titleChanged,
  bodyChanged,
}: {
  revision: Revision;
  currentTitle: string;
  currentContent: string;
  titleChanged: boolean;
  bodyChanged: boolean;
}) {
  return (
    <div className="revision-diff-box">
      <div className="revision-diff-meta">
        <strong aria-label="历史标题">{revision.title || "无标题"}</strong>
        <span className="muted">
          {new Date(revision.created_at).toLocaleString("zh-CN")} ·{" "}
          {[...revision.content].filter((c) => !/\s/.test(c)).length} 字
        </span>
      </div>
      <div className="revision-diff-content">
        {titleChanged && (
          <p className="muted">
            当前标题：<strong aria-label="当前标题">{currentTitle || "无标题"}</strong>
          </p>
        )}
        {bodyChanged ? (
          <ContentDiff before={revision.content} after={currentContent} />
        ) : (
          <>
            <p className="muted">
              {titleChanged ? "仅标题有变化" : "与当前版本相同"}
              {revision.content ? "" : "，正文为空"}。
            </p>
            {revision.content && <pre className="revision-diff-pre">{revision.content}</pre>}
          </>
        )}
      </div>
    </div>
  );
}

export function RevisionDialog({
  open,
  onOpenChange,
  bookId,
  targetType,
  targetId,
  currentTitle,
  currentContent,
  onRestored,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bookId: string;
  targetType: "chapter" | "entry";
  targetId: string;
  currentTitle: string;
  currentContent: string;
  onRestored: (target: Chapter | Entry) => void;
}) {
  const [items, setItems] = useState<Revision[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showAutosaves, setShowAutosaves] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setItems([]);
    setSelectedId("");
    setShowAutosaves(false);
    setError("");
    void request(
      `/books/${bookId}/revisions?view=full&target_type=${targetType}&target_id=${targetId}`,
      z.array(revisionSchema),
    )
      .then((list) => {
        if (!active) return;
        setItems(list);
        setSelectedId(list[0]?.id ?? "");
      })
      .catch((failure: unknown) => {
        if (active) setError(errorText(failure));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, bookId, targetType, targetId]);

  const latestAutoId = items.find((item) => item.source === "autosave")?.id;
  const visibleItems = items.filter(
    (item) => showAutosaves || item.source !== "autosave" || item.id === latestAutoId,
  );
  const selected = visibleItems.find((item) => item.id === selectedId) ?? visibleItems[0] ?? null;

  const titleChanged = selected !== null && selected.title !== currentTitle;
  const bodyChanged = selected !== null && selected.content !== currentContent;
  const canRestore = titleChanged || bodyChanged;

  async function restore() {
    if (!selected || !canRestore || busy) return;
    setBusy(true);
    setError("");
    try {
      await flushCreativeDocuments(bookId, [`${bookId}:${targetType}:${targetId}`]);
      const prefix = targetType === "chapter" ? "chapters" : "entries";
      const result = await request(`/${prefix}/${targetId}/restore`, restoreResultSchema, {
        method: "POST",
        body: { revision_id: selected.id },
      });
      onRestored(result.target);
      onOpenChange(false);
    } catch (failure) {
      if (failure instanceof EditorSaveError) onOpenChange(false);
      else setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onOpenChange(false);
      }}
      title={`修订历史 · ${currentTitle || "当前文档"}`}
      wide
      className="revision-dialog"
    >
      <Alert>{error}</Alert>
      {items.some((item) => item.source === "autosave") && (
        <label className="row">
          <input
            type="checkbox"
            disabled={busy}
            checked={showAutosaves}
            onChange={(event) => setShowAutosaves(event.target.checked)}
          />
          显示所有自动保存
        </label>
      )}
      {loading ? (
        <p className="muted">正在读取修订历史…</p>
      ) : items.length === 0 ? (
        <EmptyState title="暂无修订历史" />
      ) : (
        <div className="revision-split">
          <div className="revision-list" role="listbox" aria-label="修订列表">
            {visibleItems.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={busy}
                role="option"
                aria-selected={selected?.id === item.id}
                className={`revision-item ${selected?.id === item.id ? "is-selected" : ""}`}
                onClick={() => {
                  setSelectedId(item.id);
                  setError("");
                }}
              >
                <div className="revision-item-top">
                  <Badge>{sourceLabels[item.source]}</Badge>
                  <span>{new Date(item.created_at).toLocaleString("zh-CN")}</span>
                </div>
                <strong className="revision-item-title" title={item.title}>
                  {item.title || "无标题"}
                </strong>
              </button>
            ))}
          </div>
          <div className="revision-detail">
            {selected && (
              <>
                <RevisionPreview
                  key={selected.id}
                  revision={selected}
                  currentTitle={currentTitle}
                  currentContent={currentContent}
                  titleChanged={titleChanged}
                  bodyChanged={bodyChanged}
                />
                <p className="muted">
                  仅恢复标题和正文，分卷、分类与排序等保持不变。恢复前的稿件会保留在历史中。
                </p>
                <div className="dialog-actions">
                  <Button disabled={busy} onClick={() => onOpenChange(false)}>
                    关闭
                  </Button>
                  <Button
                    variant="primary"
                    disabled={busy || !canRestore}
                    onClick={() => void restore()}
                  >
                    <RotateCcw size={14} />
                    {busy ? "恢复中…" : "恢复到此版本"}
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
