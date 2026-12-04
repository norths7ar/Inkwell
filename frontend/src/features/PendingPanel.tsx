import { useState, type ReactNode } from "react";
import { Check, RotateCcw, X } from "lucide-react";
import { ContentDiff } from "../components/ContentDiff";
import { Alert, Badge, Button, EmptyState } from "../components/ui";
import { errorText, request } from "../lib/api";
import { pendingSchema, type PendingChange, type Volume } from "../lib/schema";

const fieldLabels: Readonly<Record<string, string>> = {
  title: "标题",
  volume_id: "所属分卷",
  summary: "摘要",
  sort_order: "排序值",
  kind: "资料类型",
  category: "分类",
  visibility: "可见范围",
  meta_json: "附带属性",
};
const kindLabels: Readonly<Record<string, string>> = {
  character: "角色",
  world: "世界观",
  outline: "提纲",
  note: "笔记",
};

function fieldValue(field: string, value: string | number | null, volumes: Volume[]): string {
  if (value === null || value === "") return "（无）";
  if (field === "volume_id")
    return volumes.find((volume) => volume.id === value)?.title ?? "已删除的分卷";
  if (field === "visibility") return value === "local" ? "公开" : "仅全局";
  if (field === "kind") return kindLabels[String(value)] ?? String(value);
  return String(value);
}

function actionLabel(action: PendingChange["action"]) {
  return action === "create" ? "新增" : action === "delete" ? "删除" : "修改";
}

export function PendingPanel({
  changes,
  totalCount,
  onChanged,
  beforeApply,
  focusedId,
  showHeading = true,
  toolbarStart,
  onOpenTarget,
  canOpenTarget,
  volumes = [],
  emptyTitle = "暂无待审变更",
}: {
  changes: PendingChange[];
  totalCount?: number;
  onChanged: (change?: PendingChange) => void;
  beforeApply: (change: PendingChange) => boolean | Promise<boolean>;
  focusedId: string | null;
  showHeading?: boolean;
  toolbarStart?: ReactNode;
  onOpenTarget?: (change: PendingChange) => void;
  canOpenTarget?: (change: PendingChange) => boolean;
  volumes?: Volume[];
  emptyTitle?: string;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  const [resolved, setResolved] = useState<PendingChange | null>(null);

  async function resolve(change: PendingChange, action: "apply" | "reject" | "reopen") {
    setBusy(change.id);
    setError(null);
    try {
      if (action === "apply" && !(await beforeApply(change))) {
        setError({ id: change.id, text: "本地修改尚未保存，请处理保存失败后再应用此变更。" });
        return;
      }
      const updated = await request(`/pending-changes/${change.id}/${action}`, pendingSchema, {
        method: "POST",
        body: change.revision_token ? { expected_revision: change.revision_token } : undefined,
      });
      setResolved(action === "reopen" ? null : updated);
      onChanged(updated);
    } catch (failure) {
      setError({ id: change.id, text: errorText(failure) });
    } finally {
      setBusy(null);
    }
  }

  function openButton(change: PendingChange) {
    if (!onOpenTarget || !change.target_id) return null;
    return (
      <Button
        variant="ghost"
        disabled={busy !== null || (canOpenTarget && !canOpenTarget(change))}
        onClick={() => onOpenTarget(change)}
      >
        打开当前文档
      </Button>
    );
  }

  const visibleError =
    error && (changes.some((change) => change.id === error.id) || resolved?.id === error.id)
      ? error.text
      : "";

  return (
    <section className="pending-panel" aria-label="待审变更">
      {showHeading && (
        <div className="panel-toolbar">
          <div className="row">
            {toolbarStart}
            <h2>待审变更</h2>
          </div>
          <Badge>{totalCount ?? changes.length} 项待确认</Badge>
        </div>
      )}
      {!showHeading && changes.length === 0 && toolbarStart && (
        <div className="pending-review-header">{toolbarStart}</div>
      )}
      {resolved && (
        <div className="pending-feedback" role="status">
          <span>
            已{resolved.status === "rejected" ? "拒绝" : "应用"}“{resolved.title || "正文变更"}”。
          </span>
          {resolved.status === "rejected" ? (
            <Button
              variant="link"
              disabled={busy !== null}
              onClick={() => void resolve(resolved, "reopen")}
            >
              <RotateCcw size={14} />
              撤销拒绝
            </Button>
          ) : (
            openButton(resolved)
          )}
        </div>
      )}
      <Alert>{visibleError}</Alert>
      {visibleError && (
        <Button
          variant="link"
          disabled={busy !== null}
          onClick={() => {
            setError(null);
            onChanged();
          }}
        >
          刷新建议
        </Button>
      )}
      {changes.length === 0 ? (
        <EmptyState title={emptyTitle} />
      ) : (
        changes.map((change, index) => (
          <article
            key={change.id}
            id={`pending-${change.id}`}
            className={`pending-review ${focusedId === change.id ? "focused" : ""}`}
          >
            <div className="pending-review-header">
              <div className="pending-review-title">
                {!showHeading && index === 0 && toolbarStart && (
                  <>
                    {toolbarStart}
                    <span className="toolbar-divider" aria-hidden="true" />
                  </>
                )}
                <h3>
                  {actionLabel(change.action)}
                  {change.target_type === "chapter" ? "章节" : "资料"}：{change.title || "正文变更"}
                </h3>
              </div>
              <div className="pending-review-actions">
                {openButton(change)}
                {change.status === "rejected" ? (
                  <Button disabled={busy !== null} onClick={() => void resolve(change, "reopen")}>
                    <RotateCcw size={14} />
                    重新放回待审
                  </Button>
                ) : (
                  <>
                    <Button
                      variant="secondary"
                      tone="success"
                      disabled={busy !== null || change.baseline_available === false}
                      onClick={() => void resolve(change, "apply")}
                    >
                      <Check size={14} />
                      {busy === change.id ? "处理中" : "应用变更"}
                    </Button>
                    <Button
                      variant="ghost"
                      tone="danger"
                      disabled={busy !== null}
                      onClick={() => void resolve(change, "reject")}
                    >
                      <X size={14} />
                      拒绝
                    </Button>
                  </>
                )}
              </div>
            </div>
            <div className="pending-meta-strip">
              <span className="pending-meta-item">
                操作 <strong>{actionLabel(change.action)}</strong>
              </span>
              {change.status === "rejected" && <span>已拒绝</span>}
              {change.created_at && (
                <span className="pending-meta-item">
                  创建时间 <strong>{new Date(change.created_at).toLocaleString("zh-CN")}</strong>
                </span>
              )}
            </div>
            <div className="pending-review-body">
              {change.baseline_available === false && (
                <p className="muted">
                  这条旧建议未记录完整的修改基线，无法安全应用。请让 AI 根据当前文档重新提出建议。
                </p>
              )}
              {change.action === "delete" && <p>应用后，此文档将移入回收站，可从回收站恢复。</p>}
              {!!change.field_changes?.length && (
                <table className="review-fields">
                  <caption>文档信息变化</caption>
                  <thead>
                    <tr>
                      <th scope="col">项目</th>
                      <th scope="col">提出建议时</th>
                      <th scope="col">应用后</th>
                    </tr>
                  </thead>
                  <tbody>
                    {change.field_changes.map((field) => (
                      <tr key={field.field}>
                        <th scope="row">{fieldLabels[field.field] ?? field.field}</th>
                        <td>{fieldValue(field.field, field.before, volumes)}</td>
                        <td>{fieldValue(field.field, field.after, volumes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div className="pending-legend-row">
                <span className="pending-legend-label">正文对照</span>
                <div className="pending-legend-pills">
                  <span className="legend-pill legend-pill-added">新增</span>
                  <span className="legend-pill legend-pill-removed">删除</span>
                </div>
              </div>
              <ContentDiff
                key={change.id}
                before={change.before_content}
                after={change.action === "delete" ? "" : change.after_content}
                mode="split"
                beforeLabel="提出建议时的内容"
                afterLabel={change.action === "delete" ? "删除后" : "待采用版本"}
              />
            </div>
          </article>
        ))
      )}
    </section>
  );
}
