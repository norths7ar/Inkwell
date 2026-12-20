import { useId, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  AtSign,
  BookOpen,
  Gauge,
  Lightbulb,
  NotebookPen,
  PenLine,
  SearchCheck,
  Settings,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { Badge, Button, Select, Textarea } from "../../components/ui";
import { modeSchema, type Model, type Session } from "../../lib/schema";
import { type Draft, type DraftReference as EntityReferenceItem } from "./chatDrafts";
import { referenceRange } from "./chatReferences";
export type ChatModel = Model & { optionLabel: string };
const modes = [
  { value: "discuss", label: "讨论" },
  { value: "write", label: "写作" },
  { value: "review", label: "审阅" },
] as const;

const reasoningEfforts = [
  { value: "default", label: "思考 · 默认" },
  { value: "low", label: "思考 · 低" },
  { value: "medium", label: "思考 · 中" },
  { value: "high", label: "思考 · 高" },
  { value: "xhigh", label: "思考 · 最高" },
] as const;

export function ComposerArea({
  draftKey,
  text,
  onTextChange,
  mode,
  onModeChange,
  modelId,
  onModelChange,
  models,
  reasoningEffort,
  onReasoningEffortChange,
  references,
  onDraftChange,
  candidates,
  blockedReference,
  running,
  waiting,
  locked,
  busy,
  canSendWithModel,
  showModelWarning,
  inputRef,
  onSend,
  onSettings,
  runStatusText,
  canCancel,
  onCancel,
}: {
  draftKey: string;
  text: string;
  onTextChange: (value: string) => void;
  mode: Session["mode"];
  onModeChange: (value: Session["mode"]) => void;
  modelId: string;
  onModelChange: (value: string) => void;
  models: ChatModel[];
  reasoningEffort: string;
  onReasoningEffortChange: (value: string) => void;
  references: EntityReferenceItem[];
  onDraftChange: (next: Pick<Draft, "text" | "references">) => void;
  candidates: EntityReferenceItem[];
  blockedReference: boolean;
  running: boolean;
  waiting: boolean;
  locked: boolean;
  busy: boolean;
  canSendWithModel: boolean;
  showModelWarning: boolean;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  onSend: () => void;
  onSettings?: () => void;
  runStatusText?: string;
  canCancel?: boolean;
  onCancel?: () => void;
}) {
  const menuId = useId();
  const [trigger, setMention] = useState<{
    key: string;
    value: string;
    start: number;
    end: number;
    query: string;
  } | null>(null);
  const mention = trigger?.key === draftKey && trigger.value === text ? trigger : null;
  const [mentionIndex, setMentionIndex] = useState(0);
  const composing = useRef(false);

  const filteredCandidates = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    return candidates
      .filter(
        (item) =>
          !references.some((ref) => ref.selectedText === undefined && ref.key === item.key) &&
          (!q || item.title.toLowerCase().includes(q) || item.label.includes(q)),
      )
      .slice(0, 8);
  }, [mention, candidates, references]);

  function updateMention(value: string, start: number, end: number) {
    const at = value.lastIndexOf("@", start - 1);
    if (
      start !== end ||
      start === 0 ||
      at < 0 ||
      /[a-z0-9._%+-]/i.test(value[at - 1] ?? "") ||
      /[\s@，。！？、；：]/u.test(value.slice(at + 1, start))
    ) {
      setMention(null);
      return;
    }
    setMention({ key: draftKey, value, start: at, end: start, query: value.slice(at + 1, start) });
    setMentionIndex(0);
  }

  function restoreCaret(caret: number) {
    window.setTimeout(() => {
      inputRef?.current?.focus();
      inputRef?.current?.setSelectionRange(caret, caret);
    }, 0);
  }

  function pickCandidate(item: EntityReferenceItem) {
    if (!mention) return;
    const { start, end } = mention;
    onDraftChange({
      text: text.slice(0, start) + text.slice(end),
      references: [...references, item],
    });
    setMention(null);
    restoreCaret(start);
  }

  function insertAtTrigger() {
    if (mention) {
      setMention(null);
      return;
    }
    const start = inputRef?.current?.selectionStart ?? text.length;
    const end = inputRef?.current?.selectionEnd ?? start;
    const next = text.slice(0, start) + "@" + text.slice(end);
    onTextChange(next);
    setMention({ key: draftKey, value: next, start, end: start + 1, query: "" });
    setMentionIndex(0);
    restoreCaret(start + 1);
  }

  const actionLabel = waiting ? "继续对话" : running ? "插话" : "发送";
  const submitDisabled =
    busy || blockedReference || !text.trim() || (!running && !canSendWithModel);
  const enabledModels = models.filter((model) => model.enabled);
  const unavailableSelection =
    showModelWarning &&
    modelId !== "default" &&
    !enabledModels.some((model) => model.id === modelId);
  const showMention = Boolean(mention && filteredCandidates.length);

  return (
    <div className="chat-composer-area">
      {(waiting || running) && runStatusText && (
        <div className="chat-run-status">
          <span>{runStatusText}</span>
          {canCancel && onCancel && (
            <Button variant="ghost" size="compact" disabled={busy} onClick={onCancel}>
              <Square size={13} />
              停止生成
            </Button>
          )}
        </div>
      )}
      {showMention && (
        <div className="mention-popover" id={menuId} role="listbox" aria-label="引用章节或设定">
          {filteredCandidates.map((item, idx) => (
            <button
              key={item.key}
              type="button"
              role="option"
              id={menuId + "-" + idx}
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              aria-selected={idx === mentionIndex}
              className={`mention-option ${idx === mentionIndex ? "is-active" : ""}`}
              onClick={() => pickCandidate(item)}
            >
              <Badge>{item.label}</Badge>
              <span>{item.title}</span>
            </button>
          ))}
        </div>
      )}
      <div className="chat-composer">
        {references.length > 0 && (
          <div className="composer-refs" aria-label="本轮已引用资料">
            {references.map((ref) => {
              const rangeText = referenceRange(ref);
              return (
                <span
                  className={`composer-ref-chip ${ref.selectedText ? "is-excerpt" : ""}`}
                  key={ref.key}
                  title={
                    ref.selectedText
                      ? `${ref.label} · ${ref.title}${rangeText}\n${ref.selectedText.slice(0, 160)}`
                      : `${ref.label} · ${ref.title}`
                  }
                >
                  {ref.targetType === "chapter" ? (
                    <BookOpen size={11} />
                  ) : (
                    <NotebookPen size={11} />
                  )}
                  <span>
                    {ref.label} · {ref.title}
                    {rangeText}
                  </span>
                  <button
                    type="button"
                    aria-label={`移除引用 ${ref.title}`}
                    onClick={() =>
                      onDraftChange({
                        text,
                        references: references.filter((item) => item.key !== ref.key),
                      })
                    }
                  >
                    <X size={11} />
                  </button>
                </span>
              );
            })}
          </div>
        )}
        <div className="chat-compose-message">
          <Textarea
            baseline="composer"
            ref={inputRef}
            aria-label={running ? "中途补充要求" : "输入消息"}
            aria-controls={showMention ? menuId : undefined}
            aria-activedescendant={
              showMention
                ? menuId + "-" + Math.min(mentionIndex, filteredCandidates.length - 1)
                : undefined
            }
            placeholder={
              waiting
                ? "输入你的想法以继续…"
                : running
                  ? "补充一句…"
                  : candidates.length > 0
                    ? "输入想法，或输入 @ 引用章节与设定…"
                    : "输入想法或写作要求…"
            }
            value={text}
            rows={1}
            onChange={(event) => {
              const { value, selectionStart, selectionEnd } = event.currentTarget;
              onTextChange(value);
              if (!composing.current) updateMention(value, selectionStart, selectionEnd);
            }}
            onClick={(event) => {
              const { value, selectionStart, selectionEnd } = event.currentTarget;
              updateMention(value, selectionStart, selectionEnd);
            }}
            onBlur={() => setMention(null)}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={(event) => {
              composing.current = false;
              const { value, selectionStart, selectionEnd } = event.currentTarget;
              updateMention(value, selectionStart, selectionEnd);
            }}
            onKeyUp={(event) => {
              if (
                !composing.current &&
                ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
              ) {
                const { value, selectionStart, selectionEnd } = event.currentTarget;
                updateMention(value, selectionStart, selectionEnd);
              }
            }}
            onKeyDown={(event) => {
              if (
                composing.current ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229
              )
                return;
              if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                event.preventDefault();
                if (!submitDisabled) onSend();
                return;
              }
              if (mention && event.key === "Escape") {
                event.preventDefault();
                setMention(null);
                return;
              }
              if (showMention) {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const offset = event.key === "ArrowDown" ? 1 : -1;
                  setMentionIndex(
                    (idx) => (idx + filteredCandidates.length + offset) % filteredCandidates.length,
                  );
                } else if (event.key === "Enter" || event.key === "Tab") {
                  const picked = filteredCandidates[mentionIndex] ?? filteredCandidates[0];
                  if (picked) {
                    event.preventDefault();
                    pickCandidate(picked);
                  }
                }
              }
            }}
          />
          <Button
            variant="primary"
            size="toolbar-icon"
            className="chat-send"
            aria-label={actionLabel}
            title={actionLabel + " · Ctrl+Enter"}
            disabled={submitDisabled}
            onClick={onSend}
          >
            <ArrowUp size={16} />
          </Button>
        </div>
        <div className="composer-footer">
          <div className="composer-options">
            {candidates.length > 0 && (
              <Button
                variant="ghost"
                size="small-icon"
                title="引用章节或设定（@）"
                aria-label="引用资料"
                onMouseDown={(event) => event.preventDefault()}
                onClick={insertAtTrigger}
              >
                <AtSign size={14} />
              </Button>
            )}
            <Select
              baseline="toolbar"
              label="创作模式"
              value={mode}
              disabled={locked}
              icon={
                mode === "discuss" ? (
                  <Lightbulb size={12} />
                ) : mode === "write" ? (
                  <PenLine size={12} />
                ) : (
                  <SearchCheck size={12} />
                )
              }
              options={[...modes]}
              onChange={(value) => onModeChange(modeSchema.parse(value))}
            />
            <Select
              baseline="toolbar"
              label="协作模型"
              value={modelId}
              disabled={running || busy}
              icon={<Sparkles size={12} />}
              options={[
                { value: "default", label: "默认模型" },
                ...(unavailableSelection ? [{ value: modelId, label: "所选模型已不可用" }] : []),
                ...enabledModels.map((model) => ({
                  value: model.id,
                  label: model.optionLabel,
                })),
              ]}
              onChange={onModelChange}
            />
            <Select
              baseline="toolbar"
              label="思考强度"
              value={reasoningEffort}
              disabled={running || busy}
              icon={<Gauge size={12} />}
              options={[...reasoningEfforts]}
              onChange={onReasoningEffortChange}
            />
          </div>
        </div>
      </div>
      {showModelWarning && !canSendWithModel && !running && (
        <div className="chat-model-warning">
          <span>
            {enabledModels.length === 0
              ? "尚未配置可用模型"
              : unavailableSelection
                ? "所选模型已不可用，请重新选择。"
                : "默认模型不可用，请选择其他模型或检查设置。"}
          </span>
          {onSettings && (
            <Button variant="ghost" size="compact" onClick={onSettings}>
              <Settings size={13} /> 打开设置
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
