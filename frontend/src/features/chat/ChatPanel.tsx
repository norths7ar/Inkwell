import { flushCreativeDocuments } from "../../lib/documentSaving";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  AtSign,
  BookOpen,
  Brain,
  Check,
  ChevronRight,
  Copy,
  Gauge,
  GitBranch,
  Globe,
  Info,
  Lightbulb,
  Loader2,
  Lock,
  Minimize2,
  NotebookPen,
  Pencil,
  PenLine,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  SearchCheck,
  Settings,
  Sparkles,
  Square,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { z } from "zod";
import {
  Alert,
  Badge,
  Button,
  Dialog,
  DirectoryToolbar,
  EmptyState,
  Expandable,
  Input,
  Menu,
  MenuItem,
  MenuSeparator,
  Select,
  Textarea,
} from "../../components/ui";
import { BrowserItem } from "../../components/item-browser/ItemBrowser";
import { Markdown } from "../../components/Markdown";
import { errorText, remove, request } from "../../lib/api";
import { useConnection, useEvents } from "../../lib/events";
import {
  blockSchema,
  compactionSchema,
  messageSchema,
  modelSchema,
  providerSchema,
  pendingSchema,
  referenceSchema,
  steerResponseSchema,
  modeSchema,
  rollbackSchema,
  runSchema,
  sessionSchema,
  settingsSchema,
  type Chapter,
  type Compaction,
  type Entry,
  type Message,
  type Model,
  type Run,
  type ServerEvent,
  type Session,
} from "../../lib/schema";
import { modelLabel } from "../../lib/modelLabels";
import {
  chatDraftKey,
  chatUuid,
  finishChatDraft,
  getChatDraft,
  serializeReferences,
  setChatDraft,
  useChatDraft,
  type Draft,
  type DraftReference as EntityReferenceItem,
} from "./chatDrafts";
import "./chat.css";
type ChatModel = Model & { optionLabel: string };
type Steer = Draft & {
  id: string;
  status: "sending" | "accepted" | "consumed" | "unprocessed";
};
const emptySteers: Steer[] = [];

const REASONING_EFFORT_KEY = "inkwell:reasoning-effort";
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

const modeLabels: Readonly<Record<Session["mode"], string>> = {
  discuss: "讨论",
  write: "写作",
  review: "审阅",
};

const questionSchema = z.object({ question: z.string(), options: z.array(z.string()) });

const toolNames: Readonly<Record<string, string>> = {
  list_chapters: "浏览章节目录",
  read_chapter: "读取章节",
  read_summaries: "读取章节摘要",
  read_entries: "查阅设定",
  search_content: "搜索作品",
  propose_entry_edit: "提出设定修改",
  propose_chapter_edit: "提出章节修改",
  list_pending_changes: "查看待审变更",
  read_pending_change: "读取待审变更",
  revise_pending_change: "修订待审变更",
  ask_user: "确认问题",
};

const fieldNames: Readonly<Record<string, string>> = {
  title: "标题",
  content: "正文",
  summary: "摘要",
  query: "关键词",
  question: "问题",
  options: "选项",
  message: "说明",
  error: "错误",
  code: "错误类型",
  data: "结果",
  chapters: "章节",
  entries: "设定",
  results: "搜索结果",
  hits: "匹配结果",
  kind: "类型",
  action: "操作",
  before_content: "修改前",
  after_content: "修改后",
  edits: "局部替换",
  expected_revision: "期望版本",
  pending_changes: "待审列表",
  status: "状态",
  visibility: "可见范围",
  category: "分类",
  count: "数量",
  text: "内容",
  snippet: "片段",
  target_type: "目标",
  target_id: "目标编号",
  chapter_id: "章节编号",
  entry_id: "设定编号",
  book_id: "作品编号",
  limit: "数量上限",
  offset: "起始位置",
  pending_change: "待审变更",
  change: "待审变更",
  pending_change_id: "待审编号",
  ok: "成功",
};

function toolName(name: string) {
  return toolNames[name] || name.replaceAll("_", " ");
}

function readableValue(value: unknown, depth = 0): string {
  if (value === null) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "是" : "否";
  if (Array.isArray(value)) {
    const values: unknown[] = value;
    return values.map((item) => readableValue(item, depth + 1)).join("\n\n") || "无结果";
  }
  if (typeof value === "object") {
    if (depth > 5) return "详细结果已记录";
    return (
      Object.entries(value)
        .filter(
          ([key]) => !["id", "run_id", "session_id", "created_at", "updated_at"].includes(key),
        )
        .map(
          ([key, item]: [string, unknown]) =>
            `${fieldNames[key] || key.replaceAll("_", " ")}：${readableValue(item, depth + 1)}`,
        )
        .join("\n") || "已完成"
    );
  }
  return "";
}

function toolSummary(content: string) {
  try {
    const value: unknown = JSON.parse(content);
    return readableValue(value);
  } catch {
    return content;
  }
}

function toolHint(argumentsJson: string): string {
  if (!argumentsJson.trim()) return "";
  try {
    const raw: unknown = JSON.parse(argumentsJson);
    const parsed = z.record(z.string(), z.unknown()).safeParse(raw);
    if (!parsed.success) return "";
    const record = parsed.data;
    for (const key of ["title", "query", "kind", "question", "category"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) {
        if (key === "kind") {
          return value === "character"
            ? "人物"
            : value === "world"
              ? "世界"
              : value === "note"
                ? "笔记"
                : value;
        }
        return value.trim().slice(0, 28);
      }
    }
  } catch {
    /* Ignore incomplete JSON. */
  }
  return "";
}

function formatTokenCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
  return String(count);
}

function formatDurationMs(ms: number): string {
  if (ms <= 0) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatRelativeTime(iso: string): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (seconds < 60) return "刚刚";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `大约 ${months} 个月前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

function parseBlocks(message: Message) {
  try {
    const raw: unknown = JSON.parse(message.blocks_json);
    return z.array(blockSchema).parse(raw);
  } catch {
    return null;
  }
}

export type ChatDocument = {
  targetType: "chapter" | "entry";
  targetId: string;
  title: string;
  label: string;
  visibility?: Session["visibility_scope"];
};

export type ExcerptReferenceInput = {
  targetType: "chapter" | "entry";
  targetId: string;
  title: string;
  label: string;
  selectedText: string;
  startLine?: number;
  endLine?: number;
};

type ToolStep = {
  kind: "tool";
  callId: string;
  name: string;
  args: string;
  result: string;
  isError: boolean;
  done: boolean;
};

type ProcessStep =
  | { kind: "reasoning"; id: string; text: string; durationMs?: number }
  | { kind: "note"; id: string; text: string }
  | ToolStep;

type DisplayTurn =
  | {
      kind: "user";
      id: string;
      firstMessageId: string;
      lastMessageId: string;
      text: string;
      malformed?: boolean;
      references: EntityReferenceItem[];
      runId: string | null;
    }
  | {
      kind: "assistant";
      id: string;
      firstMessageId: string;
      lastMessageId: string;
      steps: ProcessStep[];
      finalText: string;
      reasoningDurationMs: number;
      runId: string | null;
      malformed?: boolean;
    };

function groupMessagesIntoTurns(messages: Message[]): DisplayTurn[] {
  const turns: DisplayTurn[] = [];
  let current: {
    id: string;
    firstMessageId: string;
    lastMessageId: string;
    runId: string | null;
    segments: {
      id: string;
      hasToolCalls: boolean;
      steps: ProcessStep[];
      texts: string[];
      malformed: boolean;
    }[];
    toolById: Map<string, ToolStep>;
  } | null = null;

  function flushAssistantTurn() {
    if (!current) return;
    const steps: ProcessStep[] = [];
    let finalText = "";
    const segments = current.segments;
    const lastIdx = segments.length - 1;
    const lastSeg = segments[lastIdx];
    const hasFinalNoTool = Boolean(lastSeg && !lastSeg.hasToolCalls && lastSeg.texts.length > 0);
    const hasMalformed = segments.some((seg) => seg.malformed);

    segments.forEach((seg, idx) => {
      for (const step of seg.steps) {
        steps.push(step);
      }
      if (hasFinalNoTool && idx === lastIdx) {
        finalText = seg.texts.join("\n\n");
      } else if (seg.texts.length > 0) {
        steps.push({ kind: "note", id: `${seg.id}:note`, text: seg.texts.join("\n\n") });
      }
    });

    if (!finalText && steps.length > 0) {
      const lastStep = steps.at(-1);
      if (lastStep?.kind === "note") {
        steps.pop();
        finalText = lastStep.text;
      }
    }

    const reasoningDurationMs = steps.reduce(
      (sum, step) => sum + (step.kind === "reasoning" ? (step.durationMs ?? 0) : 0),
      0,
    );

    turns.push({
      kind: "assistant",
      id: current.id,
      firstMessageId: current.firstMessageId,
      lastMessageId: current.lastMessageId,
      steps,
      finalText,
      reasoningDurationMs,
      runId: current.runId,
      malformed: hasMalformed,
    });
    current = null;
  }

  for (const message of messages) {
    const blocks = parseBlocks(message);
    if (message.role === "user") {
      flushAssistantTurn();
      const userText = blocks
        ? blocks
            .map((block) =>
              block.type === "text"
                ? block.text
                : block.type === "image"
                  ? `[图片 · ${block.media_type}]`
                  : "",
            )
            .filter(Boolean)
            .join("\n")
        : "";
      turns.push({
        kind: "user",
        id: message.id,
        firstMessageId: message.id,
        lastMessageId: message.id,
        text: userText,
        runId: message.run_id,
        malformed: blocks === null,
        references: (blocks ?? []).flatMap((block, index) =>
          block.type === "reference"
            ? [fromHistoricalReference(block, message.id + ":" + index)]
            : [],
        ),
      });
      continue;
    }

    if (!current) {
      current = {
        id: message.id,
        firstMessageId: message.id,
        lastMessageId: message.id,
        runId: message.run_id,
        segments: [],
        toolById: new Map(),
      };
    } else {
      current.lastMessageId = message.id;
    }

    if (!blocks) {
      current.segments.push({
        id: message.id,
        hasToolCalls: false,
        steps: [],
        texts: [],
        malformed: true,
      });
      continue;
    }

    if (message.role === "tool") {
      for (const block of blocks) {
        if (block.type !== "tool_result") continue;
        const existing = current.toolById.get(block.call_id);
        if (existing) {
          existing.result = block.content;
          existing.isError = block.is_error;
          existing.done = true;
        } else {
          const orphan: ToolStep = {
            kind: "tool",
            callId: block.call_id,
            name: block.name,
            args: "",
            result: block.content,
            isError: block.is_error,
            done: true,
          };
          current.toolById.set(block.call_id, orphan);
          const lastSeg = current.segments.at(-1);
          if (lastSeg) {
            lastSeg.steps.push(orphan);
          } else {
            current.segments.push({
              id: message.id,
              hasToolCalls: true,
              steps: [orphan],
              texts: [],
              malformed: false,
            });
          }
        }
      }
      continue;
    }

    const segSteps: ProcessStep[] = [];
    const texts: string[] = [];
    let hasToolCalls = false;
    blocks.forEach((block, index) => {
      if (block.type === "reasoning" && block.text.trim()) {
        segSteps.push({
          kind: "reasoning",
          id: `${message.id}:r:${index}`,
          text: block.text,
          durationMs: block.duration_ms,
        });
      } else if (block.type === "text" && block.text.trim()) {
        texts.push(block.text);
      } else if (block.type === "tool_call") {
        hasToolCalls = true;
        const step: ToolStep = {
          kind: "tool",
          callId: block.call_id,
          name: block.name,
          args: block.arguments_json,
          result: "",
          isError: false,
          done: false,
        };
        current?.toolById.set(block.call_id, step);
        segSteps.push(step);
      } else if (block.type === "image") {
        texts.push(`[图片 · ${block.media_type}]`);
      }
    });

    current.segments.push({
      id: message.id,
      hasToolCalls,
      steps: segSteps,
      texts,
      malformed: false,
    });
  }

  flushAssistantTurn();
  return turns;
}

const proposalTools = new Set([
  "propose_chapter_edit",
  "propose_entry_edit",
  "revise_pending_change",
]);

const privateProposalTools = new Set([
  ...proposalTools,
  "list_pending_changes",
  "read_pending_change",
]);

const proposalResultSchema = z.union([
  z.object({ ok: z.literal(true), pending_change_id: z.string() }),
  z.object({ ok: z.literal(true), data: z.object({ id: z.string() }) }),
]);

const proposalFailureSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

function parseToolResult(result: string): unknown {
  try {
    return JSON.parse(result);
  } catch {
    return null;
  }
}

function proposalFailureReason(result: string, tool: string) {
  const fallback = `未能${proposalTools.has(tool) ? "保存" : "查看"}提案，请重试。`;
  const failure = proposalFailureSchema.safeParse(parseToolResult(result));
  if (!failure.success) return fallback;

  const { code, message } = failure.data.error;
  if (message.includes(" is ambiguous;")) return "找到多处匹配的文字，需要更具体的上下文。";
  if (message.includes(" search text was not found")) return "找不到要修改的文字，请重新读取原文。";
  if (message.includes(" has no meaningful search text")) return "没有可定位的原文片段。";
  if (message === "Deletion proposals have no draft content to revise")
    return "删除建议不含可修改的草稿。";
  if (code === "forbidden") {
    if (message.includes("mode")) return "当前协作模式不允许修订这类提案。";
    return "当前对话的资料权限不允许这项修改。";
  }
  if (code === "not_found") return "找不到要修改的文档或提案，请重新查阅。";
  if (code === "conflict") return "提案已变更或处理，请重新查阅。";
  if (code === "validation_error") return "修改信息不完整或不一致，请重新提出建议。";
  return fallback;
}

function ProposalToolStep({ step }: { step: ToolStep }) {
  return (
    <div className={step.isError ? "process-tool is-error" : "process-tool"}>
      <span className="process-tool-trigger process-tool-status">
        <span className="process-tool-icon" aria-hidden="true">
          {!step.done ? (
            <Loader2 size={12} className="spin" />
          ) : step.isError ? (
            <AlertCircle size={12} />
          ) : (
            <Check size={12} />
          )}
        </span>
        <span className="process-tool-name">
          {!step.done ? "正在" : ""}
          {toolName(step.name)}
          {step.isError ? "失败" : ""}
        </span>
      </span>
      {step.isError && (
        <div className="process-tool-detail">{proposalFailureReason(step.result, step.name)}</div>
      )}
    </div>
  );
}

function ToolStepRow({ step }: { step: ToolStep }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const hint = toolHint(step.args);
  const hasDetails = Boolean(step.args.trim() && step.args.trim() !== "{}") || Boolean(step.result);

  return (
    <div className={`process-tool ${step.isError ? "is-error" : ""}`}>
      <button
        type="button"
        className="process-tool-trigger"
        disabled={!hasDetails}
        aria-expanded={hasDetails ? open : undefined}
        aria-controls={hasDetails ? detailsId : undefined}
        onClick={() => {
          if (hasDetails) setOpen((value) => !value);
        }}
      >
        <span className="process-tool-icon" aria-hidden="true">
          {!step.done ? (
            <Loader2 size={12} className="spin" />
          ) : step.isError ? (
            <AlertCircle size={12} />
          ) : (
            <Check size={12} />
          )}
        </span>
        <span className="process-tool-name">{toolName(step.name)}</span>
        {hint && <span className="process-tool-hint">{hint}</span>}
        {hasDetails && (
          <ChevronRight size={12} className={`process-chevron ${open ? "is-open" : ""}`} />
        )}
      </button>
      {hasDetails && (
        <Expandable id={detailsId} open={open}>
          <div className="process-tool-body">
            {step.args.trim() && step.args.trim() !== "{}" && (
              <div className="process-tool-detail">{toolSummary(step.args)}</div>
            )}
            {step.result && <div className="process-tool-detail">{toolSummary(step.result)}</div>}
          </div>
        </Expandable>
      )}
    </div>
  );
}

const ProcessDisclosure = memo(function ProcessDisclosure({
  steps,
  durationMs = 0,
  streaming = false,
  defaultOpen = false,
}: {
  steps: ProcessStep[];
  durationMs?: number;
  streaming?: boolean;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [hasOpened, setHasOpened] = useState(defaultOpen || streaming);
  const timelineId = useId();
  const wasStreamingRef = useRef(streaming);
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (streaming) {
      setHasOpened(true);
      wasStreamingRef.current = true;
      if (!userToggledRef.current) setOpen(true);
      return;
    }
    if (wasStreamingRef.current) {
      wasStreamingRef.current = false;
      if (!userToggledRef.current) setOpen(false);
    }
  }, [streaming]);

  if (steps.length === 0) return null;

  const hasReasoning = steps.some((step) => step.kind === "reasoning");
  const tools = steps.filter((step): step is ToolStep => step.kind === "tool");
  const runningTool = tools.find((tool) => !tool.done);
  const durationLabel = formatDurationMs(durationMs);

  let label = "思考过程";
  if (streaming) {
    if (runningTool) {
      label = `正在${toolName(runningTool.name)}…`;
    } else if (hasReasoning) {
      label = durationLabel ? `正在思考 ${durationLabel}…` : "正在思考…";
    } else {
      label = "正在整理…";
    }
  } else if (hasReasoning && tools.length > 0) {
    label = durationLabel
      ? `已思考 ${durationLabel} · 调用 ${tools.length} 项工具`
      : `已思考 · 调用 ${tools.length} 项工具`;
  } else if (hasReasoning) {
    label = durationLabel ? `思考过程 · ${durationLabel}` : "思考过程";
  } else if (tools.length > 0) {
    label = `已调用 ${tools.length} 项工具`;
  }

  return (
    <div className={`process-block ${streaming ? "is-streaming" : ""}`}>
      <button
        type="button"
        className="process-toggle"
        aria-expanded={open}
        aria-controls={timelineId}
        onClick={() => {
          userToggledRef.current = true;
          setHasOpened(true);
          setOpen((value) => !value);
        }}
      >
        <Brain size={13} className="process-toggle-icon" />
        <span>{label}</span>
        <ChevronRight size={13} className={`process-chevron ${open ? "is-open" : ""}`} />
      </button>
      <Expandable id={timelineId} open={open}>
        {/* Defer history until first expansion and preserve its state on collapse. */}
        {hasOpened && (
          <div className="process-timeline">
            {steps.map((step) => {
              if (step.kind === "reasoning") {
                return (
                  <div className="process-reasoning" key={step.id}>
                    <Markdown content={step.text} />
                  </div>
                );
              }
              if (step.kind === "note") {
                return (
                  <div className="process-note" key={step.id}>
                    <Markdown content={step.text} />
                  </div>
                );
              }
              return privateProposalTools.has(step.name) ? (
                <ProposalToolStep key={step.callId} step={step} />
              ) : (
                <ToolStepRow key={step.callId} step={step} />
              );
            })}
          </div>
        )}
      </Expandable>
    </div>
  );
});

function CopyButton({ content }: { content: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      /* Clipboard unavailable. */
    }
  }

  return (
    <Button
      variant="ghost"
      size="compact"
      title={copied ? "已复制" : "复制"}
      aria-label="复制消息"
      onClick={() => void copy()}
    >
      {copied ? <Check size={12} /> : <Copy size={12} />}
      <span>{copied ? "已复制" : "复制"}</span>
    </Button>
  );
}

function fromHistoricalReference(
  ref: z.infer<typeof referenceSchema>,
  key: string,
): EntityReferenceItem {
  return {
    key,
    targetType: ref.target_type,
    targetId: ref.target_id,
    title: ref.title,
    label: ref.target_type === "chapter" ? "章节" : "设定",
    selectedText: ref.selected_text,
    startLine: ref.start_line,
    endLine: ref.end_line,
  };
}

function referenceRange(ref: EntityReferenceItem) {
  if (ref.startLine !== undefined) {
    return ref.endLine !== undefined && ref.endLine !== ref.startLine
      ? " L" + ref.startLine + "-" + ref.endLine
      : " L" + ref.startLine;
  }
  return ref.selectedText !== undefined ? "（片段）" : "";
}

function HistoricalReferences({ references }: { references: EntityReferenceItem[] }) {
  if (!references.length) return null;
  return (
    <div className="message-refs" aria-label="消息引用">
      {references.map((ref) => {
        const label = ref.label + " · " + ref.title + referenceRange(ref);
        return ref.selectedText === undefined ? (
          <Badge key={ref.key}>{label}</Badge>
        ) : (
          <details className="message-excerpt" key={ref.key}>
            <summary>{label}</summary>
            <div className="message-user-text">{ref.selectedText}</div>
          </details>
        );
      })}
    </div>
  );
}

const TurnView = memo(function TurnView({
  turn,
  locked,
  onRollback,
  onFork,
}: {
  turn: DisplayTurn;
  locked: boolean;
  onRollback: (messageId: string) => void;
  onFork: (messageId: string) => void;
}) {
  if (turn.kind === "user") {
    return (
      <article className="message message-user-wrap">
        <div className="message-user">
          {turn.malformed ? (
            <Alert>这条历史消息格式无法识别。</Alert>
          ) : (
            <>
              <div className="message-user-text">{turn.text}</div>
              <HistoricalReferences references={turn.references} />
            </>
          )}
        </div>
        {!turn.malformed && (
          <div className="message-hover-actions is-right">
            <CopyButton content={turn.text} />
            <Button
              variant="ghost"
              size="compact"
              disabled={locked}
              title="回滚并重改这条提问"
              onClick={() => onRollback(turn.firstMessageId)}
            >
              <RotateCcw size={12} />
              <span>回滚</span>
            </Button>
            <Button
              variant="ghost"
              size="compact"
              disabled={locked}
              title="从这里分支出新对话"
              onClick={() => onFork(turn.firstMessageId)}
            >
              <GitBranch size={12} />
              <span>分支</span>
            </Button>
          </div>
        )}
      </article>
    );
  }

  return (
    <article className="message message-assistant">
      {turn.malformed && <Alert>这条历史消息格式无法识别。</Alert>}
      <ProcessDisclosure steps={turn.steps} durationMs={turn.reasoningDurationMs} />
      {turn.finalText && <Markdown content={turn.finalText} className="message-markdown" />}
      {!turn.malformed && (
        <div className="message-hover-actions">
          {turn.finalText && <CopyButton content={turn.finalText} />}
          <Button
            variant="ghost"
            size="compact"
            disabled={locked}
            title="从这里分支出新对话"
            onClick={() => onFork(turn.lastMessageId)}
          >
            <GitBranch size={12} />
            <span>分支</span>
          </Button>
        </div>
      )}
    </article>
  );
});

type ToolState = { id: string; name: string; status: "running" | "done" | "error" };
type LiveTurn = {
  runId: string;
  text: string;
  reasoning: string;
  reasoningStartedAt: number | null;
  reasoningDurationMs: number;
  tools: ToolState[];
};
type LiveQuestion = { runId: string; question: string; options: string[] };
const emptyTurn = (): LiveTurn => ({
  runId: "",
  text: "",
  reasoning: "",
  reasoningStartedAt: null,
  reasoningDurationMs: 0,
  tools: [],
});

function buildReferenceCandidates(
  chapters: Chapter[],
  entries: Entry[],
  visibilityScope: Session["visibility_scope"],
  currentDocument?: ChatDocument | null,
): EntityReferenceItem[] {
  const chapterRefs: EntityReferenceItem[] = chapters.map((chapter) => ({
    key: `chapter:${chapter.id}`,
    targetType: "chapter",
    targetId: chapter.id,
    title: chapter.title,
    label: "章节",
  }));
  const entryRefs: EntityReferenceItem[] = entries
    .filter((entry) => visibilityScope === "global" || entry.visibility === "local")
    .map((entry) => ({
      key: `entry:${entry.id}`,
      targetType: "entry",
      targetId: entry.id,
      title: entry.title,
      label:
        entry.kind === "character"
          ? "人物"
          : entry.kind === "world"
            ? "世界"
            : entry.kind === "outline"
              ? "提纲"
              : "笔记",
    }));
  const all = [...chapterRefs, ...entryRefs];
  if (!currentDocument || (currentDocument.visibility === "global" && visibilityScope === "local"))
    return all;
  const { targetType, targetId, title, label } = currentDocument;
  const key = targetType + ":" + targetId;
  return [{ key, targetType, targetId, title, label }, ...all.filter((ref) => ref.key !== key)];
}

function ComposerArea({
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
  running,
  waiting,
  locked,
  busy,
  availableModel,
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
  running: boolean;
  waiting: boolean;
  locked: boolean;
  busy: boolean;
  availableModel: boolean;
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
  const submitDisabled = busy || !text.trim() || (!running && !waiting && !availableModel);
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
          rows={3}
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
        <div className="composer-footer">
          <div className="composer-options">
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
                ...models
                  .filter((model) => model.enabled)
                  .map((model) => ({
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
          <div className="composer-actions">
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
            <Button
              variant="primary"
              size="toolbar-icon"
              aria-label={actionLabel}
              title={actionLabel + " · Ctrl+Enter"}
              disabled={submitDisabled}
              onClick={onSend}
            >
              <ArrowUp size={16} />
            </Button>
          </div>
        </div>
      </div>
      {!availableModel && !waiting && !running && (
        <div className="chat-model-warning">
          <span>尚未配置可用模型</span>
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

type RunActivity = { running?: string; waiting?: string; loading: boolean };
const pendingLinkSchema = pendingSchema.pick({ id: true, title: true, run_id: true, status: true });
type PendingChange = z.infer<typeof pendingLinkSchema>;

function LiveStream({
  turn,
  duration,
  running,
}: {
  turn: LiveTurn;
  duration: number;
  running: boolean;
}) {
  const steps: ProcessStep[] = [];
  if (turn.reasoning) steps.push({ kind: "reasoning", id: "live-reasoning", text: turn.reasoning });
  for (const tool of turn.tools) {
    if (tool.status === "running") {
      steps.push({
        kind: "tool",
        callId: tool.id,
        name: tool.name,
        args: "",
        result: "",
        isError: false,
        done: false,
      });
    }
  }
  if (!turn.text && !steps.length) return null;
  return (
    <article className="message message-assistant stream" aria-label="正在生成">
      <ProcessDisclosure
        steps={steps}
        durationMs={duration}
        streaming={running && !turn.text}
        defaultOpen={!turn.text}
      />
      {turn.text && <Markdown content={turn.text} className="message-markdown" />}
    </article>
  );
}

function placePendingLinks(turns: DisplayTurn[], changes: PendingChange[]) {
  const turnByChange = new Map<string, string>();
  const lastAssistantByRun = new Map<string, string>();
  for (const turn of turns) {
    if (turn.kind !== "assistant") continue;
    if (turn.runId) lastAssistantByRun.set(turn.runId, turn.id);
    for (const step of turn.steps) {
      if (step.kind !== "tool" || !step.done || step.isError || !proposalTools.has(step.name))
        continue;
      const result = proposalResultSchema.safeParse(parseToolResult(step.result));
      if (!result.success) continue;
      const changeId =
        "pending_change_id" in result.data ? result.data.pending_change_id : result.data.data.id;
      // A later revision still uses the original proposal entry in this conversation.
      if (!turnByChange.has(changeId)) turnByChange.set(changeId, turn.id);
    }
  }

  const byTurn = new Map<string, PendingChange[]>();
  const unmatched: PendingChange[] = [];
  for (const change of changes) {
    // Render only actual records. Older records may only have a run association.
    const turnId =
      turnByChange.get(change.id) ??
      (change.run_id ? lastAssistantByRun.get(change.run_id) : undefined);
    if (!turnId) {
      unmatched.push(change);
    } else {
      const items = byTurn.get(turnId);
      if (items) items.push(change);
      else byTurn.set(turnId, [change]);
    }
  }
  return { byTurn, unmatched };
}

function PendingLinks({
  changes,
  onPending,
}: {
  changes: PendingChange[];
  onPending: (id: string) => void;
}) {
  if (!changes.length) return null;
  return (
    <div className="chat-review-links" aria-label="变更建议">
      {changes.map((item) => {
        const title = item.title || "变更建议";
        return item.status === "pending" ? (
          <Button key={item.id} size="compact" onClick={() => onPending(item.id)}>
            {title} · 去审阅
          </Button>
        ) : (
          <Badge key={item.id} tone={item.status === "applied" ? "success" : undefined}>
            {title} · {item.status === "applied" ? "已应用" : "已拒绝"}
          </Badge>
        );
      })}
    </div>
  );
}

function SteeringBubble({ item, onRestore }: { item: Steer; onRestore: (item: Steer) => void }) {
  const status =
    item.status === "sending"
      ? "正在发送插话…"
      : item.status === "accepted"
        ? "等待接入对话"
        : item.status === "consumed"
          ? "已接入对话"
          : "这条插话未被处理";
  return (
    <article className="message message-user-wrap">
      <div className="message-user">
        <div className="message-user-text">{item.text}</div>
        <HistoricalReferences references={item.references} />
        <p className="chat-steer-status" role="status">
          {status}
        </p>
      </div>
      {item.status === "unprocessed" && (
        <Button variant="ghost" size="compact" onClick={() => onRestore(item)}>
          放回草稿
        </Button>
      )}
    </article>
  );
}

function SessionHistory({
  session,
  initialRuns,
  postedRun,
  onRunsChange,
  onActivity,
  onCompactionsChange,
  onForked,
  onPending,
  onAnswerOption,
  steers,
  onSteersChange,
  onRestoreSteering,
  submitting,
  inputRef,
}: {
  session: Session;
  initialRuns?: Run[];
  postedRun?: Run;
  onRunsChange: (id: string, runs: Run[]) => void;
  onActivity: (id: string, activity: RunActivity) => void;
  onCompactionsChange: (id: string, compactions: Compaction[]) => void;
  onForked: (session: Session) => void;
  onPending: (id: string) => void;
  onAnswerOption: (option: string) => void;
  steers: Steer[];
  onSteersChange: (sessionId: string, change: (items: Steer[]) => Steer[]) => void;
  onRestoreSteering: (item: Steer) => void;
  submitting: boolean;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const { id: sessionId } = session;
  const draftKey = chatDraftKey("s", sessionId);
  const { draft } = useChatDraft(draftKey);
  const [messages, setMessages] = useState<Message[]>([]);
  const [runs, setRuns] = useState<Run[]>(initialRuns ?? []);
  const [live, setLive] = useState<LiveTurn>(emptyTurn);
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<PendingChange[]>([]);
  const [pendingError, setPendingError] = useState("");
  const pendingSequence = useRef(0);
  const [rollback, setRollback] = useState<string | null>(null);
  const [bridges, setBridges] = useState<{ messageId: string; turn: LiveTurn }[]>([]);
  const consumedSteers = useRef(new Set<string>());
  const liveRef = useRef(live);
  function updateLive(change: (old: LiveTurn) => LiveTurn) {
    const next = change(liveRef.current);
    liveRef.current = next;
    setLive(next);
  }
  const mounted = useRef(true);
  const fetchSequence = useRef(0);
  const eventVersion = useRef(0);
  const [eventRunning, setEventRunning] = useState("");
  const [liveQuestion, setLiveQuestion] = useState<LiveQuestion | null>(null);
  const [finishedIds, setFinishedIds] = useState<string[]>([]);
  const historyElement = useRef<HTMLDivElement>(null);
  const followOutput = useRef(true);
  const jumpingToBottom = useRef(false);
  const [awayFromBottom, setAwayFromBottom] = useState(false);

  useEffect(() => {
    const element = historyElement.current;
    if (!element) return;
    const finishJump = () => {
      if (!jumpingToBottom.current) return;
      if (element.scrollHeight - element.scrollTop - element.clientHeight > 1) {
        // Output can grow during the gesture; finish at the latest bottom.
        element.scrollTo({
          top: element.scrollHeight,
          behavior: "smooth",
        });
        return;
      }
      jumpingToBottom.current = false;
      followOutput.current = true;
      setAwayFromBottom(false);
    };
    const interruptJump = () => {
      if (!jumpingToBottom.current) return;
      jumpingToBottom.current = false;
      element.scrollTo({ top: element.scrollTop, behavior: "instant" });
    };
    element.addEventListener("scrollend", finishJump);
    element.addEventListener("wheel", interruptJump, { passive: true });
    element.addEventListener("pointerdown", interruptJump);
    element.addEventListener("keydown", interruptJump);
    return () => {
      element.removeEventListener("scrollend", finishJump);
      element.removeEventListener("wheel", interruptJump);
      element.removeEventListener("pointerdown", interruptJump);
      element.removeEventListener("keydown", interruptJump);
    };
  }, []);

  useEffect(() => {
    const element = historyElement.current;
    if (element && followOutput.current) element.scrollTop = element.scrollHeight;
  }, [messages, live, pending, notice, steers, bridges]);

  useEffect(() => {
    if (!live.reasoningStartedAt || live.reasoningDurationMs > 0) {
      setLiveElapsedMs(0);
      return;
    }
    const start = live.reasoningStartedAt;
    const id = window.setInterval(() => setLiveElapsedMs(Date.now() - start), 120);
    return () => window.clearInterval(id);
  }, [live.reasoningStartedAt, live.reasoningDurationMs]);

  const refresh = useCallback(async () => {
    const sequence = ++fetchSequence.current;
    const version = eventVersion.current;
    try {
      const records = await request("/sessions/" + sessionId + "/runs", z.array(runSchema));
      const history = await request("/sessions/" + sessionId + "/messages", z.array(messageSchema));
      if (!mounted.current || sequence !== fetchSequence.current) return;
      setMessages(history);
      setRuns(records);
      onRunsChange(sessionId, records);
      const committed = new Set(history.map((message) => message.id));
      setBridges((old) => old.filter((bridge) => !committed.has(bridge.messageId)));
      onSteersChange(sessionId, (items) => items.filter((item) => !committed.has(item.id)));
      if (records.some((run) => run.input_tokens > 0)) {
        void request(`/sessions/${sessionId}/compactions`, z.array(compactionSchema))
          .then((anchors) => {
            if (mounted.current && sequence === fetchSequence.current)
              onCompactionsChange(sessionId, anchors);
          })
          .catch(() => {
            /* Optional compaction status. */
          });
      } else {
        onCompactionsChange(sessionId, []);
      }
      if (version === eventVersion.current) {
        updateLive((old) =>
          records.some((run) => run.id === old.runId && run.status !== "running")
            ? emptyTurn()
            : old,
        );
        setEventRunning(records.find((run) => run.status === "running")?.id ?? "");
        setLiveQuestion((old) =>
          records.some((run) => run.id === old?.runId && run.status !== "waiting_user")
            ? null
            : old,
        );
      }
      setLoading(false);
    } catch (reason) {
      if (mounted.current && sequence === fetchSequence.current) {
        setError(errorText(reason));
        setLoading(false);
      }
    }
  }, [onCompactionsChange, onRunsChange, onSteersChange, sessionId]);

  const refreshPending = useCallback(async () => {
    const current = ++pendingSequence.current;
    try {
      const items = await request(
        "/sessions/" + sessionId + "/pending-changes",
        z.array(pendingLinkSchema),
      );
      if (mounted.current && current === pendingSequence.current) {
        setPending(items);
        setPendingError("");
      }
    } catch (reason) {
      if (mounted.current && current === pendingSequence.current)
        setPendingError(errorText(reason));
    }
  }, [sessionId]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    void refreshPending();
    return () => {
      mounted.current = false;
      fetchSequence.current += 1;
      pendingSequence.current += 1;
    };
  }, [refresh, refreshPending]);

  useEffect(() => {
    if (!postedRun) return;
    if (postedRun.status === "running") setLiveQuestion(null);
    else if (postedRun.status !== "waiting_user") {
      setLiveQuestion(null);
      setEventRunning("");
      setFinishedIds((old) => [...old.filter((id) => id !== postedRun.id), postedRun.id]);
    }
    setRuns((old) => [postedRun, ...old.filter((record) => record.id !== postedRun.id)]);
    void refresh();
  }, [postedRun, refresh]);

  const receive = useCallback(
    (event: ServerEvent) => {
      if (event.type === "resync_required") {
        updateLive(emptyTurn);
        setBridges([]);
        setLiveQuestion(null);
        setNotice("");
        void refresh();
        void refreshPending();
        return;
      }
      if (event.type === "content_changed") {
        if (event.session_id === sessionId && event.resource === "session_history") {
          void refresh();
          void refreshPending();
        } else if (
          (event.session_id === sessionId && event.resource === "pending_change") ||
          (event.book_id === session.book_id && event.resource === "trash")
        ) {
          void refreshPending();
        }
        return;
      }
      if (event.session_id !== sessionId) return;
      eventVersion.current += 1;
      if (event.type === "run_started") {
        setEventRunning(event.run_id);
        setLiveQuestion(null);
        setNotice("");
        updateLive(() => ({ ...emptyTurn(), runId: event.run_id }));
        void refresh();
      } else if (event.type === "text_delta" || event.type === "reasoning_delta") {
        setEventRunning(event.run_id);
        updateLive((old) => {
          const next = old.runId === event.run_id ? old : { ...emptyTurn(), runId: event.run_id };
          if (event.type === "text_delta") {
            return { ...next, text: next.text + event.delta };
          }
          return {
            ...next,
            reasoning: next.reasoning + event.delta,
            reasoningStartedAt: next.reasoningStartedAt ?? Date.now(),
          };
        });
      } else if (event.type === "reasoning_completed") {
        updateLive((old) =>
          old.runId === event.run_id
            ? { ...old, reasoningDurationMs: old.reasoningDurationMs + event.duration_ms }
            : old,
        );
      } else if (event.type === "attempt_reset") {
        updateLive(() => ({ ...emptyTurn(), runId: event.run_id }));
        setNotice(`第 ${event.attempt} 次重试：${event.reason}`);
      } else if (event.type === "tool_start") {
        updateLive((old) => ({
          ...emptyTurn(),
          runId: event.run_id,
          tools: [
            ...old.tools.filter((tool) => tool.id !== event.call_id),
            { id: event.call_id, name: event.name, status: "running" },
          ],
        }));
        void refresh();
      } else if (event.type === "tool_result") {
        updateLive((old) => ({
          ...old,
          tools: old.tools.map((tool) =>
            tool.id === event.call_id
              ? { ...tool, status: event.is_error ? "error" : "done" }
              : tool,
          ),
        }));
      } else if (event.type === "steer_consumed") {
        if (consumedSteers.current.has(event.message_id)) return;
        consumedSteers.current.add(event.message_id);
        const previous = liveRef.current;
        setBridges((old) => [
          ...old,
          {
            messageId: event.message_id,
            turn: previous.runId === event.run_id ? previous : emptyTurn(),
          },
        ]);
        updateLive(() => ({ ...emptyTurn(), runId: event.run_id }));
        void refresh();
      } else if (event.type === "waiting_user" || event.type === "run_done") {
        setEventRunning("");
        if (event.type === "waiting_user") {
          setLiveQuestion({
            runId: event.run_id,
            question: event.question,
            options: event.options,
          });
        } else {
          setLiveQuestion(null);
          setFinishedIds((old) => [...old.filter((id) => id !== event.run_id), event.run_id]);
          if (event.error) setNotice(event.error.message);
        }
        void refresh();
      }
    },
    [refresh, refreshPending, sessionId, session.book_id],
  );
  useEvents(receive);

  const active = runs.find(
    (run) =>
      !finishedIds.includes(run.id) && (run.status === "running" || run.status === "waiting_user"),
  );
  const latest = runs[0];
  const persistedWaiting = active?.status === "waiting_user" ? active : undefined;
  const waiting = liveQuestion?.runId || persistedWaiting?.id;
  const running = waiting
    ? undefined
    : eventRunning || (active?.status === "running" ? active.id : undefined);
  const locked = Boolean(active || waiting || running || busy || submitting || loading);
  useEffect(() => {
    onActivity(sessionId, { running, waiting, loading: busy || loading });
  }, [busy, loading, onActivity, running, sessionId, waiting]);
  let question: z.infer<typeof questionSchema> | null = liveQuestion;
  if (!question && persistedWaiting?.pending_question_json) {
    try {
      const raw: unknown = JSON.parse(persistedWaiting.pending_question_json);
      question = questionSchema.parse(raw);
    } catch {
      /* Malformed question falls back to generic prompt. */
    }
  }
  const turns = useMemo(() => groupMessagesIntoTurns(messages), [messages]);
  const recordedIds = useMemo(() => new Set(messages.map((message) => message.id)), [messages]);
  const outgoing = steers.filter((item) => !recordedIds.has(item.id));
  const hasLiveStream = Boolean(
    live.text || live.reasoning || live.tools.some((tool) => tool.status === "running"),
  );
  const pendingLinks = useMemo(() => placePendingLinks(turns, pending), [turns, pending]);

  const perform = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (reason) {
      if (mounted.current) setError(errorText(reason));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, []);

  function handleRollback() {
    if (!rollback || locked) return;
    const draft = getChatDraft(draftKey);
    setRollback(null);
    void perform(async () => {
      const result = await request("/sessions/" + sessionId + "/rollback", rollbackSchema, {
        method: "POST",
        body: { message_id: rollback },
      });
      const restored = {
        text: result.user_text ?? "",
        references: result.references.map((ref, index) =>
          fromHistoricalReference(ref, rollback + ":" + index),
        ),
      };
      if (getChatDraft(draftKey) === draft) setChatDraft(draftKey, restored);
      if (!mounted.current) return;
      await refresh();
      void refreshPending();
      window.setTimeout(() => inputRef.current?.focus(), 0);
    });
  }

  const handleFork = useCallback(
    (messageId: string) => {
      void perform(async () => {
        const branch = await request(`/sessions/${session.id}/fork`, sessionSchema, {
          method: "POST",
          body: { message_id: messageId },
        });
        if (!mounted.current) return;
        onForked(branch);
      });
    },
    [onForked, perform, session.id],
  );

  return (
    <>
      <Alert>{error}</Alert>
      {error && (
        <Button
          variant="ghost"
          onClick={() => {
            setError("");
            void refresh();
          }}
        >
          重新载入对话
        </Button>
      )}
      <div className="chat-history-frame">
        <div
          className="chat-history"
          aria-label="对话历史"
          ref={historyElement}
          onScroll={(event) => {
            if (jumpingToBottom.current) return;
            const element = event.currentTarget;
            followOutput.current =
              element.scrollHeight - element.scrollTop - element.clientHeight < 80;
            setAwayFromBottom(!followOutput.current);
          }}
        >
          {loading ? (
            <p className="muted">正在载入对话…</p>
          ) : (
            turns.length === 0 &&
            !hasLiveStream &&
            outgoing.length === 0 && <EmptyState title="暂无消息" />
          )}
          {turns.map((turn) => (
            <div key={turn.id} className="chat-history-item">
              <TurnView turn={turn} locked={locked} onRollback={setRollback} onFork={handleFork} />
              <PendingLinks
                changes={pendingLinks.byTurn.get(turn.id) ?? []}
                onPending={onPending}
              />
            </div>
          ))}
          {bridges
            .filter((bridge) => !recordedIds.has(bridge.messageId))
            .map((bridge) => (
              <div key={bridge.messageId}>
                <LiveStream
                  turn={bridge.turn}
                  duration={bridge.turn.reasoningDurationMs}
                  running={false}
                />
                {outgoing
                  .filter((item) => item.id === bridge.messageId)
                  .map((item) => (
                    <SteeringBubble key={item.id} item={item} onRestore={onRestoreSteering} />
                  ))}
              </div>
            ))}
          <LiveStream
            turn={live}
            duration={live.reasoningDurationMs || liveElapsedMs}
            running={Boolean(running)}
          />
          {outgoing
            .filter((item) => !bridges.some((bridge) => bridge.messageId === item.id))
            .map((item) => (
              <SteeringBubble key={item.id} item={item} onRestore={onRestoreSteering} />
            ))}
          <PendingLinks changes={pendingLinks.unmatched} onPending={onPending} />
          {pendingError && <Alert>无法载入待审建议：{pendingError}</Alert>}
          {notice && !(latest?.status === "failed" && latest.error) && (
            <p className="chat-notice" role="status">
              {notice}
            </p>
          )}
          {latest?.status === "failed" && latest.error && <Alert>{latest.error.message}</Alert>}
          {waiting && (
            <section className="question-card stack" aria-label="等待你的决定">
              <Badge tone="warning">需要你的决定</Badge>
              <Markdown content={question?.question || "请选择或输入你的想法以继续。"} />
              {question && question.options.length > 0 && (
                <div className="row">
                  {question.options.map((option, index) => (
                    <Button
                      key={index}
                      disabled={submitting}
                      onClick={() => onAnswerOption(option)}
                    >
                      {option}
                    </Button>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
        {awayFromBottom && (
          <Button
            variant="secondary"
            size="small-icon"
            className="chat-back-to-bottom"
            title="回到底部"
            aria-label="回到底部"
            onClick={() => {
              const element = historyElement.current;
              if (!element) return;
              const instantaneous =
                matchMedia("(prefers-reduced-motion: reduce)").matches ||
                !("onscrollend" in element) ||
                element.scrollHeight - element.scrollTop - element.clientHeight <= 1;
              if (instantaneous) {
                jumpingToBottom.current = false;
                followOutput.current = true;
                element.scrollTop = element.scrollHeight;
                setAwayFromBottom(false);
                return;
              }
              jumpingToBottom.current = true;
              followOutput.current = false;
              element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
            }}
          >
            <ArrowDown size={15} />
          </Button>
        )}
      </div>
      <Dialog
        title="回滚提问"
        open={rollback !== null}
        onOpenChange={(open) => {
          if (!open) setRollback(null);
        }}
      >
        <p>此操作会删除这条提问及之后的消息，并把提问和引用放回输入区。</p>
        {(draft.text || draft.references.length > 0) && <p>当前还未发送的草稿也会被替换。</p>}
        <div className="dialog-actions">
          <Button onClick={() => setRollback(null)}>取消</Button>
          <Button variant="secondary" tone="danger" disabled={locked} onClick={handleRollback}>
            确认回滚
          </Button>
        </div>
      </Dialog>
    </>
  );
}

type ChatPanelProps = {
  bookId: string;
  chapters?: Chapter[];
  entries?: Entry[];
  currentDocument?: ChatDocument | null;
  pendingExcerpt?: { bookId: string; seq: number; item: ExcerptReferenceInput } | null;
  onExcerptConsumed?: (seq: number) => void;
  onPending: (id: string) => void;
  onSettings?: () => void;
  expanded?: boolean;
  toolbarStart?: ReactNode;
  sidebarTarget?: HTMLElement | null;
};

function BookChat({
  bookId,
  chapters = [],
  entries = [],
  currentDocument = null,
  pendingExcerpt = null,
  onExcerptConsumed,
  onPending,
  onSettings,
  expanded = false,
  toolbarStart,
  sidebarTarget,
}: ChatPanelProps) {
  const bookDraftKey = chatDraftKey("b", bookId);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [sortBy, setSortBy] = useState<"updated" | "title">("updated");
  const [sessionFilter, setSessionFilter] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [draftMode, setDraftMode] = useState<Session["mode"]>("discuss");
  const [modelId, setModelId] = useState("default");
  const [reasoningEffort, setReasoningEffort] = useState(() => {
    try {
      return localStorage.getItem(REASONING_EFFORT_KEY) ?? "default";
    } catch {
      return "default";
    }
  });
  const [draftVisibility, setDraftVisibility] = useState<Session["visibility_scope"]>("local");
  const [pendingGlobal, setPendingGlobal] = useState<Record<string, boolean>>({});
  const [pickerFilter, setPickerFilter] = useState("");
  const focusPickerSearch = useCallback((input: HTMLInputElement | null) => {
    if (!input) return;
    const timer = window.setTimeout(() => input.focus(), 0);
    return () => window.clearTimeout(timer);
  }, []);
  const [activity, setActivity] = useState<Record<string, RunActivity>>({});
  const [postedRuns, setPostedRuns] = useState<Record<string, Run>>({});
  const [sendErrors, setSendErrors] = useState<Record<string, string>>({});
  const [steersBySession, setSteersBySession] = useState<Record<string, Steer[]>>({});
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const inFlight = useRef(new Set<string>());
  const messageIds = useRef(new WeakMap<Draft, { path: string; id: string }>());
  const actionGeneration = useRef(0);
  const [restoration, setRestoration] = useState<Steer | null>(null);
  const [acting, setActing] = useState(false);
  const lastExcerptSeq = useRef(0);
  const [runsBySession, setRunsBySession] = useState<Record<string, Run[]>>({});
  const [compactionsBySession, setCompactionsBySession] = useState<Record<string, Compaction[]>>(
    {},
  );
  const [compacting, setCompacting] = useState(false);
  const [models, setModels] = useState<ChatModel[]>([]);
  const [defaultModelId, setDefaultModelId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<"rename" | "delete" | "clear_all" | null>(null);
  const [editingId, setEditingId] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const sequence = useRef(0);
  const mounted = useRef(true);
  const draftingRef = useRef(false);
  draftingRef.current = drafting;
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const connection = useConnection();

  const updateReasoningEffort = useCallback((value: string) => {
    setReasoningEffort(value);
    try {
      localStorage.setItem(REASONING_EFFORT_KEY, value);
    } catch {
      /* Optional preference. */
    }
  }, []);

  const focusComposer = useCallback(() => {
    window.setTimeout(() => composerInputRef.current?.focus(), 0);
  }, []);

  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const [items, catalogue, settings, providers] = await Promise.all([
        request(`/books/${bookId}/sessions`, z.array(sessionSchema)),
        request("/models", z.array(modelSchema)),
        request("/settings", settingsSchema),
        request("/providers", z.array(providerSchema)).catch(() => []),
      ]);
      if (!mounted.current || current !== sequence.current) return;
      setSessions(items);
      setSessionId((old) => {
        if (draftingRef.current) return "";
        return items.some((item) => item.id === old) ? old : items[0]?.id || "";
      });
      setModels(
        catalogue.map((model) => ({
          ...model,
          enabled:
            model.enabled &&
            (providers.find((provider) => provider.id === model.provider_id)?.enabled ?? true),
          optionLabel: modelLabel(model, providers),
        })),
      );
      setDefaultModelId(settings.default_model_id);
      setLoaded(true);
    } catch (reason) {
      if (mounted.current && current === sequence.current) {
        setError(errorText(reason));
        setLoaded(true);
      }
    }
  }, [bookId]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      sequence.current += 1;
    };
  }, [refresh]);

  useEvents(
    useCallback(
      (event: ServerEvent) => {
        if (event.type === "steer_consumed" || event.type === "steer_discarded") {
          if (event.book_id !== bookId) return;
          const { session_id: id, message_id: messageId } = event;
          const status = event.type === "steer_consumed" ? "consumed" : "unprocessed";
          setSteersBySession((old) => {
            const items = old[id];
            if (!items?.some((item) => item.id === messageId)) return old;
            return {
              ...old,
              [id]: items.map((item) => (item.id === messageId ? { ...item, status } : item)),
            };
          });
          return;
        }
        if (
          event.type === "resync_required" ||
          (event.type === "content_changed" &&
            (event.book_id === null ||
              (event.book_id === bookId && event.session_id && !event.run_id)))
        )
          void refresh();
      },
      [bookId, refresh],
    ),
  );

  const sortedSessions = useMemo(() => {
    return [...sessions].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (sortBy === "title") return (a.title || "").localeCompare(b.title || "", "zh-CN");
      return (b.updated_at || b.created_at).localeCompare(a.updated_at || a.created_at);
    });
  }, [sessions, sortBy]);

  const visibleSessions = useMemo(() => {
    const q = sessionFilter.trim().toLowerCase();
    return q
      ? sortedSessions.filter((session) => (session.title || "新对话").toLowerCase().includes(q))
      : sortedSessions;
  }, [sortedSessions, sessionFilter]);

  const selected = sessions.find((session) => session.id === sessionId);
  const editingSession = sessions.find((session) => session.id === editingId);
  const draftKey = selected ? chatDraftKey("s", selected.id) : bookDraftKey;
  const { draft, problem: draftProblem } = useChatDraft(draftKey);
  const selectedActivity = selected ? activity[selected.id] : undefined;
  const selectedRuns = selected ? runsBySession[selected.id] : undefined;
  const selectedCompactions = selected ? compactionsBySession[selected.id] : undefined;
  const running = selectedActivity?.running;
  const waiting = selectedActivity?.waiting;
  const submitting = sending.has(draftKey);
  const historyBusy = Boolean(selected && (!selectedActivity || selectedActivity.loading));
  const optionsLocked = busy || submitting || historyBusy || acting || Boolean(running || waiting);
  const effectiveVisibility = selected
    ? selected.visibility_scope === "global" || pendingGlobal[selected.id]
      ? "global"
      : "local"
    : draftVisibility;
  const candidates = useMemo(
    () => buildReferenceCandidates(chapters, entries, effectiveVisibility, currentDocument),
    [chapters, entries, effectiveVisibility, currentDocument],
  );

  const updateRuns = useCallback((id: string, runs: Run[]) => {
    setRunsBySession((old) => ({ ...old, [id]: runs }));
  }, []);
  const updateActivity = useCallback((id: string, next: RunActivity) => {
    setActivity((old) => ({ ...old, [id]: next }));
  }, []);
  const updateCompactions = useCallback((id: string, compactions: Compaction[]) => {
    setCompactionsBySession((old) => ({ ...old, [id]: compactions }));
  }, []);

  const updateSteers = useCallback((id: string, change: (items: Steer[]) => Steer[]) => {
    setSteersBySession((old) => ({ ...old, [id]: change(old[id] ?? []) }));
  }, []);

  function updateDraft(next: Draft) {
    setChatDraft(draftKey, next);
  }

  function updateText(text: string) {
    updateDraft({ ...draft, text });
  }

  useEffect(() => {
    if (
      !loaded ||
      !pendingExcerpt ||
      pendingExcerpt.bookId !== bookId ||
      pendingExcerpt.seq <= lastExcerptSeq.current
    )
      return;
    const item = pendingExcerpt.item;
    const current = getChatDraft(draftKey);
    setChatDraft(draftKey, {
      ...current,
      references: [...current.references, { ...item, key: chatUuid() }],
    });
    lastExcerptSeq.current = pendingExcerpt.seq;
    onExcerptConsumed?.(pendingExcerpt.seq);
    focusComposer();
  }, [pendingExcerpt, draftKey, focusComposer, bookId, onExcerptConsumed, loaded]);

  function openNewBlankChat() {
    actionGeneration.current += 1;
    setRestoration(null);
    setError("");
    setDrafting(true);
    setSessionId("");
    focusComposer();
  }

  const selectExistingSession = useCallback((id: string) => {
    actionGeneration.current += 1;
    setRestoration(null);
    setError("");
    setDrafting(false);
    setSessionId(id);
  }, []);

  function editSession(action: "rename" | "delete", session: Session) {
    setEditingId(session.id);
    setTitle(session.title);
    setEditing(action);
  }

  async function togglePin(session: Session) {
    setError("");
    try {
      const updated = await request(`/sessions/${session.id}`, sessionSchema, {
        method: "PATCH",
        body: { pinned: !session.pinned },
      });
      setSessions((old) => old.map((item) => (item.id === updated.id ? updated : item)));
    } catch (reason) {
      setError(errorText(reason));
    }
  }

  async function saveSessionAction() {
    if (!editing) return;
    if (editing !== "clear_all" && !editingSession) {
      setEditing(null);
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (editing === "clear_all") {
        await remove(`/books/${bookId}/sessions`);
        setSessions([]);
        setSessionId("");
        setDrafting(true);
      } else if (editing === "delete" && editingSession) {
        const removedId = editingSession.id;
        await remove(`/sessions/${removedId}`);
        setSessions((old) => old.filter((item) => item.id !== removedId));
        if (sessionId === removedId) {
          setSessionId("");
        }
      } else if (editingSession) {
        await request(`/sessions/${editingSession.id}`, sessionSchema, {
          method: "PATCH",
          body: { title: title.trim() || "未命名对话" },
        });
      }
      if (mounted.current) {
        setEditing(null);
        await refresh();
      }
    } catch (reason) {
      if (mounted.current) setError(errorText(reason));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function changeSending(key: string, active: boolean) {
    if (active) inFlight.current.add(key);
    else inFlight.current.delete(key);
    if (mounted.current) setSending(new Set(inFlight.current));
  }

  function showSendError(key: string, message: string) {
    if (mounted.current) setSendErrors((old) => ({ ...old, [key]: message }));
  }

  const addSession = useCallback((session: Session) => {
    // Ignore responses from list fetches that predate this new session.
    sequence.current += 1;
    setSessions((old) => [session, ...old.filter((item) => item.id !== session.id)]);
  }, []);

  const handleForked = useCallback(
    (branch: Session) => {
      addSession(branch);
      selectExistingSession(branch.id);
      void refresh();
    },
    [addSession, selectExistingSession, refresh],
  );

  function markPosted(run: Run) {
    setPostedRuns((old) => ({ ...old, [run.session_id]: run }));
    setRunsBySession((old) => ({
      ...old,
      [run.session_id]: [run, ...(old[run.session_id] ?? []).filter((item) => item.id !== run.id)],
    }));
  }

  function messageIdFor(snapshot: Draft, path: string) {
    const previous = messageIds.current.get(snapshot);
    if (previous?.path === path) return previous.id;
    const id = chatUuid();
    messageIds.current.set(snapshot, { path, id });
    return id;
  }

  async function send() {
    if (inFlight.current.has(draftKey) || acting || busy || historyBusy) return;
    const snapshot = getChatDraft(draftKey);
    if (!snapshot.text.trim() || (!running && !waiting && !availableModel)) return;

    const generation = actionGeneration.current;
    let session = selected;
    let destination = draftKey;
    const kind = running ? "steer" : waiting ? "answer" : "start";
    const runId = running || waiting;
    const steer =
      running && selected
        ? { sessionId: selected.id, path: "/runs/" + running + "/steer" }
        : undefined;
    const steerId = steer ? messageIdFor(snapshot, steer.path) : undefined;
    if (steer && steerId) {
      updateSteers(steer.sessionId, (items) => [
        ...items,
        { ...snapshot, id: steerId, status: "sending" },
      ]);
    }
    changeSending(draftKey, true);
    showSendError(draftKey, "");
    let stage = "同步正文";
    try {
      await flushCreativeDocuments(bookId);
      if (!session) {
        stage = "创建对话";
        session = await request("/books/" + bookId + "/sessions", sessionSchema, {
          method: "POST",
          body: { title: "", mode: draftMode, visibility_scope: draftVisibility },
        });
        destination = chatDraftKey("s", session.id);
        const stayedOnDraft = mounted.current && actionGeneration.current === generation;
        // A newly activated conversation inherits the currently visible draft. If
        // the user has navigated away, only move the submitted snapshot.
        const latest = getChatDraft(draftKey);
        const migrating = stayedOnDraft ? latest : snapshot;
        setChatDraft(destination, migrating);
        finishChatDraft(draftKey, migrating);
        changeSending(destination, true);
        if (mounted.current) {
          addSession(session);
          if (stayedOnDraft) {
            draftingRef.current = false;
            setDrafting(false);
            setSessionId(session.id);
          }
        }
      } else if (
        kind === "start" &&
        session.visibility_scope !== "global" &&
        pendingGlobal[session.id]
      ) {
        stage = "开启全局资料";
        const updated = await request("/sessions/" + session.id, sessionSchema, {
          method: "PATCH",
          body: { visibility_scope: "global" },
        });
        if (mounted.current) {
          setSessions((old) => old.map((item) => (item.id === updated.id ? updated : item)));
          setPendingGlobal((old) => ({ ...old, [updated.id]: false }));
        }
      }
      stage = kind === "steer" ? "插话" : kind === "answer" ? "继续对话" : "发送";
      const path =
        steer?.path ??
        (kind === "answer" ? "/runs/" + runId + "/answer" : "/sessions/" + session.id + "/runs");
      const body = {
        text: snapshot.text,
        message_id: messageIdFor(snapshot, path),
        references: serializeReferences(snapshot.references),
      };
      if (steer) {
        const accepted = await request(path, steerResponseSchema, {
          method: "POST",
          body,
        });
        updateSteers(steer.sessionId, (items) =>
          items.map((item) =>
            item.id === accepted.message_id && item.status === "sending"
              ? { ...item, status: accepted.status }
              : item,
          ),
        );
        finishChatDraft(destination, snapshot);
      } else {
        const run = await request(path, runSchema, {
          method: "POST",
          body: {
            ...body,
            ...(kind === "answer" && modelId === "default"
              ? {}
              : { model_id: modelId === "default" ? null : modelId }),
            ...(reasoningEffort === "default" ? {} : { reasoning_effort: reasoningEffort }),
          },
        });
        finishChatDraft(destination, snapshot);
        if (mounted.current) markPosted(run);
      }
    } catch (reason) {
      if (steer) {
        updateSteers(steer.sessionId, (items) =>
          items.filter((item) => item.id !== steerId || item.status !== "sending"),
        );
      }
      showSendError(destination, stage + "失败：" + errorText(reason));
    } finally {
      changeSending(draftKey, false);
      if (destination !== draftKey) changeSending(destination, false);
    }
  }

  async function runAction(action: () => Promise<void>) {
    if (acting || submitting) return;
    setActing(true);
    showSendError(draftKey, "");
    try {
      await action();
    } catch (reason) {
      showSendError(draftKey, errorText(reason));
    } finally {
      if (mounted.current) setActing(false);
    }
  }

  function cancel() {
    const id = waiting || running;
    if (!id) return;
    void runAction(async () => {
      const run = await request("/runs/" + id + "/cancel", runSchema, { method: "POST" });
      if (mounted.current) markPosted(run);
    });
  }

  function changeMode(mode: Session["mode"]) {
    if (!selected) {
      setDraftMode(mode);
      return;
    }
    void runAction(async () => {
      const updated = await request("/sessions/" + selected.id, sessionSchema, {
        method: "PATCH",
        body: { mode },
      });
      if (mounted.current)
        setSessions((old) => old.map((item) => (item.id === updated.id ? updated : item)));
    });
  }

  function restoreToDraft(item: Steer) {
    if (!selected) return;
    setChatDraft(draftKey, { text: item.text, references: item.references });
    updateSteers(selected.id, (items) => items.filter((entry) => entry.id !== item.id));
    focusComposer();
    setRestoration(null);
  }

  function offerRestore(item: Steer) {
    if (draft.text || draft.references.length) setRestoration(item);
    else restoreToDraft(item);
  }

  async function compactSession() {
    if (!selected || compacting) return;
    setCompacting(true);
    setError("");
    try {
      const anchor = await request(`/sessions/${selected.id}/compact`, compactionSchema, {
        method: "POST",
        body: { keep_recent_turns: 4 },
      });
      setCompactionsBySession((old) => ({
        ...old,
        [selected.id]: [anchor, ...(old[selected.id] ?? [])],
      }));
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setCompacting(false);
    }
  }

  const effectiveModel = modelId === "default" ? defaultModelId : modelId;
  const availableModel = models.some((model) => model.id === effectiveModel && model.enabled);
  const pickerQuery = pickerFilter.trim().toLowerCase();
  const pickerSessions = pickerQuery
    ? sortedSessions.filter((item) =>
        ((item.title || "新对话") + " " + modeLabels[item.mode])
          .toLowerCase()
          .includes(pickerQuery),
      )
    : sortedSessions;

  const hasUsageData = Boolean(
    selected &&
    ((selectedRuns && selectedRuns.length > 0) || (selectedCompactions?.length ?? 0) > 0),
  );
  const canShowCompact = Boolean(selected && (selectedRuns?.length ?? 0) > 4);
  const hasActiveRun = (selectedRuns ?? []).some(
    (run) => run.status === "running" || run.status === "waiting_user",
  );

  let usageInfo: ReactNode = null;
  let highContextAlert: ReactNode = null;
  if (hasUsageData && selected) {
    const totals = (selectedRuns ?? []).reduce(
      (acc, run) => ({
        input: acc.input + run.input_tokens,
        output: acc.output + run.output_tokens,
        cache: acc.cache + run.cache_read_tokens,
      }),
      { input: 0, output: 0, cache: 0 },
    );
    const latestWithTokens = (selectedRuns ?? []).find((run) => run.input_tokens > 0);
    const latestModel = latestWithTokens?.model_id
      ? models.find((item) => item.id === latestWithTokens.model_id)
      : models.find((item) => item.id === defaultModelId);
    const contextLimit =
      latestModel?.effective_context_window ?? latestModel?.context_window ?? null;
    const latestInput = latestWithTokens?.input_tokens ?? 0;
    if (totals.input > 0 || totals.output > 0 || (selectedCompactions?.length ?? 0) > 0) {
      const ratio = contextLimit && contextLimit > 0 ? latestInput / contextLimit : null;
      const pct = ratio !== null ? Math.min(100, ratio * 100).toFixed(1) : null;
      const highContext = ratio !== null && ratio >= 0.75;
      if (highContext) {
        highContextAlert = (
          <button
            type="button"
            className="chat-compact-alert"
            title="上下文占用已超过 75%，建议压缩早期历史以保持响应质量"
            disabled={compacting || hasActiveRun}
            onClick={() => void compactSession()}
          >
            <Minimize2 size={10} />
            <span>{compacting ? "压缩中…" : "建议压缩"}</span>
          </button>
        );
      }
      usageInfo = (
        <div className="chat-telemetry-wrap">
          <Button
            variant="ghost"
            size="toolbar-icon"
            aria-label="会话上下文与用量"
            title="会话上下文与用量"
          >
            <Info size={15} />
          </Button>
          <div className="chat-telemetry-popover" role="tooltip">
            <div className="chat-telemetry-title">上下文与用量</div>
            {latestModel && (
              <div className="chat-telemetry-row">
                <span>模型</span>
                <span>{latestModel.display_name || latestModel.model_id}</span>
              </div>
            )}
            <div className="chat-telemetry-row">
              <span>输入 / 输出</span>
              <span>
                {formatTokenCount(totals.input)} · {formatTokenCount(totals.output)}
              </span>
            </div>
            {totals.cache > 0 && (
              <div className="chat-telemetry-row">
                <span>缓存命中</span>
                <span>{formatTokenCount(totals.cache)}</span>
              </div>
            )}
            {latestInput > 0 && (
              <div className="chat-telemetry-row">
                <span>当前上下文</span>
                <span>
                  {formatTokenCount(latestInput)}
                  {contextLimit ? ` / ${formatTokenCount(contextLimit)} (${pct}%)` : ""}
                </span>
              </div>
            )}
            {(selectedCompactions?.length ?? 0) > 0 && (
              <div className="chat-telemetry-row">
                <span>状态</span>
                <Badge>已压缩</Badge>
              </div>
            )}
          </div>
        </div>
      );
    }
  }

  return (
    <>
      {expanded &&
        sidebarTarget &&
        createPortal(
          <>
            <DirectoryToolbar
              searchValue={sessionFilter}
              onSearchChange={setSessionFilter}
              searchLabel="筛选对话"
              searchPlaceholder="筛选对话…"
              create={
                <Button
                  variant="ghost"
                  size="toolbar-icon"
                  aria-label="新对话"
                  title="新对话"
                  onClick={openNewBlankChat}
                >
                  <Plus size={15} />
                </Button>
              }
              more={
                <Menu label="对话列表操作" iconOnly size="toolbar-icon">
                  <MenuItem onSelect={() => setSortBy("updated")}>
                    <Check
                      size={14}
                      className={sortBy === "updated" ? "opacity-100" : "opacity-0"}
                    />
                    按最近更新排序
                  </MenuItem>
                  <MenuItem onSelect={() => setSortBy("title")}>
                    <Check size={14} className={sortBy === "title" ? "opacity-100" : "opacity-0"} />
                    按标题排序
                  </MenuItem>
                  {sessions.length > 0 && (
                    <>
                      <MenuSeparator />
                      <MenuItem danger onSelect={() => setEditing("clear_all")}>
                        <Trash2 size={14} />
                        清空全部对话
                      </MenuItem>
                    </>
                  )}
                </Menu>
              }
            />
            <div className="chat-session-list" aria-label="对话列表">
              {visibleSessions.map((session) => (
                <BrowserItem
                  className="chat-session-row"
                  key={session.id}
                  selected={session.id === sessionId}
                  title={session.title || "新对话"}
                  titleClassName="chat-session-title"
                  triggerClassName="chat-session-button"
                  onActivate={() => selectExistingSession(session.id)}
                  meta={
                    <span className="chat-session-meta">
                      {session.pinned && <Pin size={10} />}
                      <span>
                        {formatRelativeTime(session.updated_at || session.created_at) || "刚才"}
                      </span>
                      <span>·</span>
                      <span>{modeLabels[session.mode]}</span>
                      {session.visibility_scope === "global" && <Globe size={11} />}
                    </span>
                  }
                  actions={
                    <div className="directory-actions">
                      <Menu label={`${session.title || "新对话"}的操作`} iconOnly>
                        <MenuItem onSelect={() => void togglePin(session)}>
                          {session.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                          {session.pinned ? "取消置顶" : "置顶"}
                        </MenuItem>
                        <MenuItem onSelect={() => editSession("rename", session)}>
                          <Pencil size={14} />
                          重命名
                        </MenuItem>
                        <MenuSeparator />
                        <MenuItem danger onSelect={() => editSession("delete", session)}>
                          <Trash2 size={14} />
                          删除
                        </MenuItem>
                      </Menu>
                    </div>
                  }
                />
              ))}
              {loaded && visibleSessions.length === 0 && (
                <p className="directory-empty">
                  {sessionFilter.trim() ? "没有匹配的对话" : "暂无对话"}
                </p>
              )}
            </div>
          </>,
          sidebarTarget,
        )}
      <aside
        className={`chat-panel ${expanded ? "chat-panel-expanded" : ""}`}
        aria-label="AI 协作面板"
      >
        <header className="chat-header">
          <div className="chat-heading">
            {expanded && toolbarStart && (
              <>
                {toolbarStart}
                <span className="toolbar-divider" aria-hidden="true" />
              </>
            )}
            <div className="chat-title-menu">
              {sortedSessions.length > 0 ? (
                <Menu label={selected ? selected.title || "新对话" : "新对话"} align="start">
                  <div className="chat-picker-search">
                    <Input
                      ref={focusPickerSearch}
                      aria-label="搜索对话"
                      placeholder="搜索对话…"
                      value={pickerFilter}
                      onChange={(event) => setPickerFilter(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing) {
                          event.stopPropagation();
                          return;
                        }
                        if (event.key === "ArrowDown" || event.key === "Enter") {
                          const first = event.currentTarget
                            .closest('[role="menu"]')
                            ?.querySelector<HTMLElement>(".chat-picker-options [role=menuitem]");
                          event.preventDefault();
                          event.stopPropagation();
                          if (event.key === "ArrowDown") first?.focus();
                          else first?.click();
                        } else if (event.key !== "Escape" && event.key !== "Tab") {
                          event.stopPropagation();
                        }
                      }}
                    />
                  </div>
                  <div className="chat-picker-options">
                    {pickerSessions.map((session) => (
                      <MenuItem key={session.id} onSelect={() => selectExistingSession(session.id)}>
                        <Check
                          size={14}
                          className={session.id === sessionId ? "opacity-100" : "opacity-0"}
                        />
                        {session.pinned && <Pin size={12} />}
                        <span className="chat-picker-option">
                          <span>{session.title || "新对话"}</span>
                          <span className="chat-session-meta">
                            {formatRelativeTime(session.updated_at || session.created_at) || "刚才"}{" "}
                            · {modeLabels[session.mode]}
                            {session.visibility_scope === "global" && <Globe size={11} />}
                          </span>
                        </span>
                      </MenuItem>
                    ))}
                    {pickerSessions.length === 0 && (
                      <p className="directory-empty">没有匹配的对话</p>
                    )}
                  </div>
                  {selected && (
                    <>
                      <MenuSeparator />
                      <MenuItem onSelect={() => void togglePin(selected)}>
                        {selected.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                        {selected.pinned ? "取消置顶" : "置顶"}
                      </MenuItem>
                      <MenuItem onSelect={() => editSession("rename", selected)}>
                        <Pencil size={14} />
                        重命名对话
                      </MenuItem>
                      <MenuItem danger onSelect={() => editSession("delete", selected)}>
                        <Trash2 size={14} />
                        删除对话
                      </MenuItem>
                    </>
                  )}
                </Menu>
              ) : (
                <span className="chat-empty-title">新对话</span>
              )}
            </div>
            <button
              type="button"
              className={"chat-scope-pill" + (effectiveVisibility === "global" ? " is-global" : "")}
              disabled={optionsLocked || selected?.visibility_scope === "global"}
              title={
                selected?.visibility_scope === "global"
                  ? "本对话已开启全局资料，不可退回仅公开"
                  : effectiveVisibility === "global"
                    ? "发送下一条消息时开启全局资料；点击切回仅公开"
                    : "当前仅可读取公开资料；点击开启全局资料"
              }
              aria-label={effectiveVisibility === "global" ? "全局资料" : "仅公开资料"}
              onClick={() => {
                const next = effectiveVisibility === "global" ? "local" : "global";
                if (selected)
                  setPendingGlobal((old) => ({ ...old, [selected.id]: next === "global" }));
                else setDraftVisibility(next);
              }}
            >
              {effectiveVisibility === "global" ? <Globe size={13} /> : <BookOpen size={13} />}
              <span>{effectiveVisibility === "global" ? "全局" : "仅公开"}</span>
              {selected?.visibility_scope === "global" && <Lock size={10} />}
            </button>
            {highContextAlert}
            {usageInfo}
            {canShowCompact && (
              <Button
                variant="ghost"
                size="toolbar-icon"
                aria-label="压缩上下文"
                title={
                  compacting
                    ? "正在压缩上下文…"
                    : "压缩上下文（将早期历史压缩为前情摘要，保留最近 4 轮）"
                }
                disabled={compacting || hasActiveRun}
                onClick={() => void compactSession()}
              >
                <Minimize2 size={15} />
              </Button>
            )}
            <Button
              variant="ghost"
              size="toolbar-icon"
              aria-label="新对话"
              title="新对话"
              onClick={openNewBlankChat}
            >
              <SquarePen size={15} />
            </Button>
          </div>
        </header>
        {connection !== "已连接" && connection !== "连接中" && (
          <p className="chat-connection-error" role="status">
            {connection}
          </p>
        )}
        <Alert>{error}</Alert>
        {selected ? (
          <SessionHistory
            key={selected.id}
            session={selected}
            initialRuns={runsBySession[selected.id]}
            postedRun={postedRuns[selected.id]}
            onRunsChange={updateRuns}
            onActivity={updateActivity}
            onCompactionsChange={updateCompactions}
            onForked={handleForked}
            onPending={onPending}
            onAnswerOption={(option) => {
              const previous = draft.text.trim();
              if (!previous) updateText(option);
              else if (!draft.text.split("\n").includes(option))
                updateText(draft.text + "\n" + option);
              focusComposer();
            }}
            steers={steersBySession[selected.id] ?? emptySteers}
            onSteersChange={updateSteers}
            onRestoreSteering={offerRestore}
            submitting={submitting || acting}
            inputRef={composerInputRef}
          />
        ) : (
          <div className="chat-history" aria-label="空白对话">
            {!loaded ? (
              <EmptyState title="正在载入对话…" />
            ) : (
              <EmptyState title="开始一段新对话">
                <p className="muted">输入想法即可直接开始，对话标题会自动生成。</p>
              </EmptyState>
            )}
          </div>
        )}
        {loaded && (
          <>
            {draftProblem && <Alert>{draftProblem}</Alert>}
            <Alert>{sendErrors[draftKey]}</Alert>
            {effectiveVisibility === "global" && selected?.visibility_scope !== "global" && (
              <p className="chat-scope-warning">发送下一条消息后，本对话将永久开启全局资料。</p>
            )}
            <ComposerArea
              draftKey={draftKey}
              text={draft.text}
              onTextChange={updateText}
              mode={selected?.mode ?? draftMode}
              onModeChange={changeMode}
              modelId={modelId}
              onModelChange={setModelId}
              models={models}
              reasoningEffort={reasoningEffort}
              onReasoningEffortChange={updateReasoningEffort}
              references={draft.references}
              onDraftChange={updateDraft}
              candidates={candidates}
              running={Boolean(running)}
              waiting={Boolean(waiting)}
              locked={optionsLocked}
              busy={submitting || busy || acting || historyBusy}
              availableModel={availableModel}
              inputRef={composerInputRef}
              onSend={() => void send()}
              onSettings={onSettings}
              runStatusText={waiting ? "等待你的决定" : running ? "正在生成…" : undefined}
              canCancel={Boolean(running || waiting)}
              onCancel={cancel}
            />
          </>
        )}
        <Dialog
          title="恢复插话内容"
          open={restoration !== null}
          onOpenChange={(open) => {
            if (!open) setRestoration(null);
          }}
        >
          <p>恢复消息及引用会替换当前未发送的草稿。</p>
          <div className="dialog-actions">
            <Button onClick={() => setRestoration(null)}>取消</Button>
            <Button variant="primary" onClick={() => restoration && restoreToDraft(restoration)}>
              替换草稿
            </Button>
          </div>
        </Dialog>
        <Dialog
          title={
            editing === "clear_all"
              ? "清空全部对话"
              : editing === "delete"
                ? "删除对话"
                : "重命名对话"
          }
          open={editing !== null}
          onOpenChange={(open) => {
            if (!open && !busy) setEditing(null);
          }}
        >
          {editing === "clear_all" ? (
            <p>确定清空本书全部 {sessions.length} 段对话吗？清空后无法恢复。</p>
          ) : editing === "delete" ? (
            <p>确定删除「{editingSession?.title || "新对话"}」吗？删除后无法恢复。</p>
          ) : (
            <Input
              label="对话标题"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              autoFocus
            />
          )}
          <Alert>{error}</Alert>
          <div className="dialog-actions">
            <Button disabled={busy} onClick={() => setEditing(null)}>
              取消
            </Button>
            <Button
              variant={editing === "delete" || editing === "clear_all" ? "secondary" : "primary"}
              tone={editing === "delete" || editing === "clear_all" ? "danger" : "neutral"}
              disabled={busy}
              onClick={() => {
                void saveSessionAction();
              }}
            >
              {busy
                ? "处理中…"
                : editing === "clear_all"
                  ? "确认清空"
                  : editing === "delete"
                    ? "确认删除"
                    : "保存"}
            </Button>
          </div>
        </Dialog>
      </aside>
    </>
  );
}

export function ChatPanel(props: ChatPanelProps) {
  return <BookChat key={props.bookId} {...props} />;
}
