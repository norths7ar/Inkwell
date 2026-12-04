import { flushCreativeDocuments } from "../lib/documentSaving";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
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
  Input,
  Menu,
  MenuItem,
  MenuSeparator,
  Select,
  Textarea,
} from "../components/ui";
import { Markdown } from "../components/Markdown";
import { errorText, remove, request } from "../lib/api";
import { useConnection, useEvents } from "../lib/events";
import {
  blockSchema,
  compactionSchema,
  messageSchema,
  modelSchema,
  providerSchema,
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
} from "../lib/schema";
import { modelLabel } from "../lib/modelLabels";
import "./chat.css";
type ChatModel = Model & { optionLabel: string };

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

function readDraft(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeDraft(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* Optional preference. */
  }
}

export type FocusTarget = {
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

type EntityReferenceItem = {
  key: string;
  targetType: "chapter" | "entry";
  targetId: string;
  title: string;
  label: string;
  selectedText?: string;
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
    }
  | {
      kind: "assistant";
      id: string;
      firstMessageId: string;
      lastMessageId: string;
      steps: ProcessStep[];
      finalText: string;
      reasoningDurationMs: number;
      malformed?: boolean;
    };

function groupMessagesIntoTurns(messages: Message[]): DisplayTurn[] {
  const turns: DisplayTurn[] = [];
  let current: {
    id: string;
    firstMessageId: string;
    lastMessageId: string;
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
        malformed: blocks === null,
      });
      continue;
    }

    if (!current) {
      current = {
        id: message.id,
        firstMessageId: message.id,
        lastMessageId: message.id,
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

function ToolStepRow({ step }: { step: ToolStep }) {
  const [open, setOpen] = useState(false);
  const hint = toolHint(step.args);
  const hasDetails = Boolean(step.args.trim() && step.args.trim() !== "{}") || Boolean(step.result);

  return (
    <div className={`process-tool ${step.isError ? "is-error" : ""}`}>
      <button
        type="button"
        className="process-tool-trigger"
        disabled={!hasDetails}
        aria-expanded={hasDetails ? open : undefined}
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
      {open && hasDetails && (
        <div className="process-tool-body">
          {step.args.trim() && step.args.trim() !== "{}" && (
            <div className="process-tool-detail">{toolSummary(step.args)}</div>
          )}
          {step.result && <div className="process-tool-detail">{toolSummary(step.result)}</div>}
        </div>
      )}
    </div>
  );
}

function ProcessDisclosure({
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
  const wasStreamingRef = useRef(streaming);
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (streaming) {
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
        onClick={() => {
          userToggledRef.current = true;
          setOpen((value) => !value);
        }}
      >
        <Brain size={13} className="process-toggle-icon" />
        <span>{label}</span>
        <ChevronRight size={13} className={`process-chevron ${open ? "is-open" : ""}`} />
      </button>
      {open && (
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
            return <ToolStepRow key={step.callId} step={step} />;
          })}
        </div>
      )}
    </div>
  );
}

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

function TurnView({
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
            <div className="message-user-text">{turn.text}</div>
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
}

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
  return [...chapterRefs, ...entryRefs];
}

function ComposerArea({
  text,
  onTextChange,
  mode,
  onModeChange,
  modelId,
  onModelChange,
  models,
  reasoningEffort,
  onReasoningEffortChange,
  visibilityScope,
  onVisibilityChange,
  visibilityPermanent,
  visibilityHint,
  references,
  onReferencesChange,
  currentFocus,
  onDismissFocus,
  candidates,
  running,
  waiting,
  locked,
  busy,
  availableModel,
  inputRef,
  onSend,
  onSteer,
  runStatusText,
  canCancel,
  onCancel,
}: {
  text: string;
  onTextChange: (value: string) => void;
  mode: Session["mode"];
  onModeChange: (value: Session["mode"]) => void;
  modelId: string;
  onModelChange: (value: string) => void;
  models: ChatModel[];
  reasoningEffort: string;
  onReasoningEffortChange: (value: string) => void;
  visibilityScope: Session["visibility_scope"];
  onVisibilityChange: (next: Session["visibility_scope"]) => void;
  visibilityPermanent: boolean;
  visibilityHint?: string;
  references: EntityReferenceItem[];
  onReferencesChange: (refs: EntityReferenceItem[]) => void;
  currentFocus?: FocusTarget | null;
  onDismissFocus?: () => void;
  candidates: EntityReferenceItem[];
  running: boolean;
  waiting: boolean;
  locked: boolean;
  busy: boolean;
  availableModel: boolean;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  onSend: () => void;
  onSteer?: () => void;
  runStatusText?: string;
  canCancel?: boolean;
  onCancel?: () => void;
}) {
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState("");
  const [mentionIndex, setMentionIndex] = useState(0);

  const filteredCandidates = useMemo(() => {
    if (!mentionOpen) return [];
    const q = mentionQuery.trim().toLowerCase();
    return candidates
      .filter(
        (item) =>
          !references.some(
            (ref) =>
              !ref.selectedText &&
              ref.targetType === item.targetType &&
              ref.targetId === item.targetId,
          ) &&
          (!q || item.title.toLowerCase().includes(q) || item.label.includes(q)),
      )
      .slice(0, 8);
  }, [mentionOpen, mentionQuery, candidates, references]);

  function handleTextChange(next: string) {
    onTextChange(next);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(next);
    if (match && candidates.length > 0) {
      setMentionOpen(true);
      setMentionQuery(match[1] ?? "");
      setMentionIndex(0);
    } else {
      setMentionOpen(false);
    }
  }

  function pickCandidate(item: EntityReferenceItem) {
    const cleaned = text.replace(/(?:^|\s)@([^\s@]*)$/, (full, _q, offset: number) =>
      offset === 0 ? "" : full.startsWith(" ") ? " " : "",
    );
    onTextChange(cleaned);
    onReferencesChange([...references, item]);
    setMentionOpen(false);
    window.setTimeout(() => inputRef?.current?.focus(), 0);
  }

  function insertAtTrigger() {
    if (candidates.length === 0) return;
    if (mentionOpen) {
      setMentionOpen(false);
      return;
    }
    const next = text && !text.endsWith(" ") && !text.endsWith("\n") ? `${text} @` : `${text}@`;
    onTextChange(next);
    setMentionOpen(true);
    setMentionQuery("");
    setMentionIndex(0);
    window.setTimeout(() => inputRef?.current?.focus(), 0);
  }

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
      {mentionOpen && filteredCandidates.length > 0 && (
        <div className="mention-popover" role="listbox" aria-label="引用章节或设定">
          {filteredCandidates.map((item, idx) => (
            <button
              key={item.key}
              type="button"
              role="option"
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
        {(currentFocus || references.length > 0) && (
          <div className="composer-refs" aria-label="本轮已引用资料">
            {currentFocus && (
              <span
                className="composer-ref-chip is-focus"
                title={`当前正在查看：${currentFocus.label} · ${currentFocus.title}（仅提供位置锚点，不整篇注入）`}
              >
                {currentFocus.targetType === "chapter" ? (
                  <BookOpen size={11} />
                ) : (
                  <NotebookPen size={11} />
                )}
                <span>
                  当前：{currentFocus.label} · {currentFocus.title}
                </span>
                {onDismissFocus && (
                  <button
                    type="button"
                    aria-label={`移除当前焦点 ${currentFocus.title}`}
                    onClick={onDismissFocus}
                  >
                    <X size={11} />
                  </button>
                )}
              </span>
            )}
            {references.map((ref) => {
              const rangeText =
                ref.startLine !== undefined
                  ? ref.endLine !== undefined && ref.endLine !== ref.startLine
                    ? ` L${ref.startLine}-${ref.endLine}`
                    : ` L${ref.startLine}`
                  : ref.selectedText
                    ? "（片段）"
                    : "";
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
                      onReferencesChange(references.filter((item) => item.key !== ref.key))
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
          placeholder={
            running
              ? "补充一句…"
              : candidates.length > 0
                ? "输入想法，或输入 @ 引用章节与设定…"
                : "输入想法或写作要求…"
          }
          value={text}
          onChange={(event) => handleTextChange(event.target.value)}
          disabled={waiting}
          rows={3}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (mentionOpen && filteredCandidates.length > 0) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setMentionIndex((idx) => (idx + 1) % filteredCandidates.length);
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setMentionIndex(
                  (idx) => (idx - 1 + filteredCandidates.length) % filteredCandidates.length,
                );
                return;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                const picked = filteredCandidates[mentionIndex] ?? filteredCandidates[0];
                if (picked) {
                  event.preventDefault();
                  pickCandidate(picked);
                  return;
                }
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setMentionOpen(false);
                return;
              }
            }
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !running) {
              event.preventDefault();
              onSend();
            }
          }}
        />
        <div className="composer-footer">
          <div className="composer-options">
            <Select
              compact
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
              compact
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
              compact
              label="思考强度"
              value={reasoningEffort}
              disabled={running || busy}
              icon={<Gauge size={12} />}
              options={[...reasoningEfforts]}
              onChange={onReasoningEffortChange}
            />
          </div>
          <div className="composer-actions">
            {candidates.length > 0 && !running && (
              <button
                type="button"
                className="composer-visibility-pill"
                disabled={locked}
                title="引用章节或设定（@）"
                aria-label="引用资料"
                onClick={insertAtTrigger}
              >
                <AtSign size={12} />
              </button>
            )}
            {visibilityPermanent && visibilityScope === "global" ? (
              <button
                type="button"
                className="composer-visibility-pill is-global"
                disabled
                title="已开启全局资料，本对话中不可退回仅公开"
              >
                <Globe size={12} />
                <span>全局</span>
                <Lock size={10} />
              </button>
            ) : (
              <button
                type="button"
                className={`composer-visibility-pill ${visibilityScope === "global" ? "is-global" : ""}`}
                disabled={locked}
                title={
                  visibilityScope === "global"
                    ? "点击切回仅公开资料"
                    : "当前仅读取公开资料；点击开启全局资料（开启后本对话不可退回）"
                }
                onClick={() =>
                  onVisibilityChange(visibilityScope === "global" ? "local" : "global")
                }
              >
                {visibilityScope === "global" ? <Globe size={12} /> : <BookOpen size={12} />}
                <span>{visibilityScope === "global" ? "全局" : "仅公开"}</span>
              </button>
            )}
            {running && onSteer ? (
              <Button
                variant="send"
                aria-label="插话"
                title="插话"
                disabled={busy || !text.trim()}
                onClick={onSteer}
              >
                <ArrowUp size={16} />
              </Button>
            ) : (
              <Button
                variant="send"
                aria-label="发送"
                title="发送 · Ctrl+Enter"
                disabled={locked || !text.trim() || !availableModel}
                onClick={onSend}
              >
                <ArrowUp size={16} />
              </Button>
            )}
          </div>
        </div>
      </div>
      {visibilityHint && <p className="chat-model-warning">{visibilityHint}</p>}
      {!availableModel && !waiting && <p className="chat-model-warning">尚未配置可用模型</p>}
    </div>
  );
}

function serializeReferences(references: EntityReferenceItem[]) {
  return references.map((ref) => ({
    target_type: ref.targetType,
    target_id: ref.targetId,
    ...(ref.selectedText !== undefined
      ? {
          selected_text: ref.selectedText,
          ...(ref.startLine !== undefined ? { start_line: ref.startLine } : {}),
          ...(ref.endLine !== undefined ? { end_line: ref.endLine } : {}),
        }
      : {}),
  }));
}

function SessionChat({
  session,
  models,
  defaultModelId,
  modelId,
  onModelChange,
  reasoningEffort,
  onReasoningEffortChange,
  chapters,
  entries,
  references,
  onReferencesChange,
  currentFocus,
  onDismissFocus,
  initialRuns,
  initialText,
  onRunsChange,
  onCompactionsChange,
  onUpdated,
  onForked,
  onPending,
  inputRef,
}: {
  session: Session;
  models: ChatModel[];
  defaultModelId: string | null;
  modelId: string;
  onModelChange: (value: string) => void;
  reasoningEffort: string;
  onReasoningEffortChange: (value: string) => void;
  chapters: Chapter[];
  entries: Entry[];
  references: EntityReferenceItem[];
  onReferencesChange: (refs: EntityReferenceItem[]) => void;
  currentFocus: FocusTarget | null;
  onDismissFocus: () => void;
  initialRuns?: Run[];
  initialText?: string;
  onRunsChange: (runs: Run[]) => void;
  onCompactionsChange: (compactions: Compaction[]) => void;
  onUpdated: (session: Session) => void;
  onForked: (session: Session) => void;
  onPending: (id: string) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const draftKey = `inkwell:chat-draft:s:${session.id}`;
  const [messages, setMessages] = useState<Message[]>([]);
  const [runs, setRuns] = useState<Run[]>(initialRuns ?? []);
  const [live, setLive] = useState<LiveTurn>(emptyTurn);
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);
  const [text, setText] = useState(() => initialText ?? readDraft(draftKey));
  const [pendingGlobal, setPendingGlobal] = useState(false);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<{ id: string; title: string }[]>([]);
  const mounted = useRef(true);
  const fetchSequence = useRef(0);
  const eventVersion = useRef(0);
  const [eventRunning, setEventRunning] = useState(false);
  const [liveQuestion, setLiveQuestion] = useState<LiveQuestion | null>(null);
  const [finishedIds, setFinishedIds] = useState<string[]>([]);
  const historyElement = useRef<HTMLDivElement>(null);
  const followOutput = useRef(true);
  const onRunsChangeRef = useRef(onRunsChange);
  onRunsChangeRef.current = onRunsChange;
  const onCompactionsChangeRef = useRef(onCompactionsChange);
  onCompactionsChangeRef.current = onCompactionsChange;

  const currentInput = useRef({ text, references });
  currentInput.current = { text, references };
  const updateText = useCallback(
    (next: string) => {
      currentInput.current.text = next;
      setText(next);
      writeDraft(draftKey, next);
    },
    [draftKey],
  );

  useEffect(() => {
    const element = historyElement.current;
    if (element && followOutput.current) element.scrollTop = element.scrollHeight;
  }, [messages, live, pending, notice]);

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
      const [history, records] = await Promise.all([
        request(`/sessions/${session.id}/messages`, z.array(messageSchema)),
        request(`/sessions/${session.id}/runs`, z.array(runSchema)),
      ]);
      if (!mounted.current || sequence !== fetchSequence.current) return;
      setMessages(history);
      setRuns(records);
      onRunsChangeRef.current(records);
      if (records.some((run) => run.input_tokens > 0)) {
        void request(`/sessions/${session.id}/compactions`, z.array(compactionSchema))
          .then((anchors) => {
            if (mounted.current && sequence === fetchSequence.current)
              onCompactionsChangeRef.current(anchors);
          })
          .catch(() => {
            /* Optional compaction status. */
          });
      } else {
        onCompactionsChangeRef.current([]);
      }
      setLive((old) =>
        records.some((run) => run.id === old.runId && run.status !== "running") ? emptyTurn() : old,
      );
      if (version === eventVersion.current)
        setEventRunning(records.some((run) => run.status === "running"));
      setLoading(false);
    } catch (reason) {
      if (mounted.current && sequence === fetchSequence.current) {
        setError(errorText(reason));
        setLoading(false);
      }
    }
  }, [session.id]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      fetchSequence.current += 1;
    };
  }, [refresh]);

  const receive = useCallback(
    (event: ServerEvent) => {
      if (event.type === "resync_required") {
        setLive(emptyTurn());
        setLiveQuestion(null);
        setNotice("");
        void refresh();
        return;
      }
      if (event.type === "content_changed") {
        if (event.resource !== "session_deleted" && event.session_id === session.id) void refresh();
        return;
      }
      if (event.session_id !== session.id) return;
      eventVersion.current += 1;
      if (event.type === "run_started") {
        setEventRunning(true);
        setLiveQuestion(null);
        setNotice("");
        setLive({ ...emptyTurn(), runId: event.run_id });
        void refresh();
      } else if (event.type === "text_delta" || event.type === "reasoning_delta") {
        setEventRunning(true);
        setLive((old) => {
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
        setLive((old) =>
          old.runId === event.run_id
            ? { ...old, reasoningDurationMs: old.reasoningDurationMs + event.duration_ms }
            : old,
        );
      } else if (event.type === "attempt_reset") {
        setLive({ ...emptyTurn(), runId: event.run_id });
        setNotice(`第 ${event.attempt} 次重试：${event.reason}`);
      } else if (event.type === "tool_start") {
        setLive((old) => ({
          ...emptyTurn(),
          runId: event.run_id,
          tools: [
            ...old.tools.filter((tool) => tool.id !== event.call_id),
            { id: event.call_id, name: event.name, status: "running" },
          ],
        }));
        void refresh();
      } else if (event.type === "tool_result") {
        setLive((old) => ({
          ...old,
          tools: old.tools.map((tool) =>
            tool.id === event.call_id
              ? { ...tool, status: event.is_error ? "error" : "done" }
              : tool,
          ),
        }));
      } else if (
        event.type === "pending_change_created" ||
        event.type === "pending_change_updated"
      ) {
        setPending((old) => [
          ...old.filter((item) => item.id !== event.change.id),
          { id: event.change.id, title: event.change.title || "待审建议" },
        ]);
      } else if (event.type === "waiting_user" || event.type === "run_done") {
        setEventRunning(false);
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
    [refresh, session.id],
  );
  useEvents(receive);

  const active = runs.find(
    (run) =>
      !finishedIds.includes(run.id) && (run.status === "running" || run.status === "waiting_user"),
  );
  const latest = runs[0];
  const persistedWaiting = active?.status === "waiting_user" ? active : undefined;
  const waiting = liveQuestion?.runId || persistedWaiting?.id;
  const running = !waiting && (eventRunning || active?.status === "running");
  const locked = Boolean(active) || Boolean(waiting) || eventRunning || busy;
  let question: z.infer<typeof questionSchema> | null = liveQuestion;
  if (!question && persistedWaiting?.pending_question_json) {
    try {
      const raw: unknown = JSON.parse(persistedWaiting.pending_question_json);
      question = questionSchema.parse(raw);
    } catch {
      /* Malformed question falls back to generic prompt. */
    }
  }
  const effectiveModel = modelId === "default" ? defaultModelId : modelId;
  const availableModel = models.some((model) => model.id === effectiveModel && model.enabled);

  const effectiveVisibility =
    session.visibility_scope === "global" || pendingGlobal ? "global" : "local";

  const candidates = useMemo(
    () => buildReferenceCandidates(chapters, entries, effectiveVisibility),
    [chapters, entries, effectiveVisibility],
  );
  const turns = useMemo(() => groupMessagesIntoTurns(messages), [messages]);
  const liveSteps: ProcessStep[] = [];
  if (live.reasoning) {
    liveSteps.push({ kind: "reasoning", id: "live-reasoning", text: live.reasoning });
  }
  for (const tool of live.tools) {
    if (tool.status === "running") {
      liveSteps.push({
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
  const showLiveStream = Boolean(live.text) || liveSteps.length > 0;
  const liveDuration = live.reasoningDurationMs > 0 ? live.reasoningDurationMs : liveElapsedMs;

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (reason) {
      if (mounted.current) setError(errorText(reason));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function send() {
    if (!text.trim() || locked) return;
    const sent = text;
    const sentRefs = serializeReferences(references);
    await perform(async () => {
      await flushCreativeDocuments(session.book_id);
      if (pendingGlobal && session.visibility_scope !== "global") {
        onUpdated(
          await request(`/sessions/${session.id}`, sessionSchema, {
            method: "PATCH",
            body: { visibility_scope: "global" },
          }),
        );
        setPendingGlobal(false);
      }
      const run = await request(`/sessions/${session.id}/runs`, runSchema, {
        method: "POST",
        body: {
          text: sent,
          model_id: modelId === "default" ? null : modelId,
          ...(reasoningEffort === "default" ? {} : { reasoning_effort: reasoningEffort }),
          ...(sentRefs.length > 0 ? { references: sentRefs } : {}),
          ...(currentFocus
            ? {
                current_focus: {
                  target_type: currentFocus.targetType,
                  target_id: currentFocus.targetId,
                },
              }
            : {}),
        },
      });
      if (!mounted.current) return;
      if (currentInput.current.text === sent) {
        updateText("");
        if (currentInput.current.references === references) onReferencesChange([]);
      }
      setRuns((old) => {
        const next = [run, ...old.filter((item) => item.id !== run.id)];
        onRunsChangeRef.current(next);
        return next;
      });
      await refresh();
    });
  }

  async function reply() {
    if (!waiting || !answer.trim()) return;
    const sent = answer;
    await perform(async () => {
      await flushCreativeDocuments(session.book_id);
      const run = await request(`/runs/${waiting}/answer`, runSchema, {
        method: "POST",
        body: {
          text: sent,
          ...(modelId === "default" ? {} : { model_id: modelId }),
          ...(reasoningEffort === "default" ? {} : { reasoning_effort: reasoningEffort }),
        },
      });
      if (!mounted.current) return;
      setLiveQuestion(null);
      setAnswer((current) => (current === sent ? "" : current));
      setRuns((old) => {
        const next = [run, ...old.filter((item) => item.id !== waiting && item.id !== run.id)];
        onRunsChangeRef.current(next);
        return next;
      });
      await refresh();
    });
  }

  function handleRollback(messageId: string) {
    void perform(async () => {
      const result = await request(`/sessions/${session.id}/rollback`, rollbackSchema, {
        method: "POST",
        body: { message_id: messageId },
      });
      if (!mounted.current) return;
      if (result.user_text) updateText(result.user_text);
      await refresh();
      window.setTimeout(() => inputRef.current?.focus(), 0);
    });
  }

  function handleFork(messageId: string) {
    void perform(async () => {
      const branch = await request(`/sessions/${session.id}/fork`, sessionSchema, {
        method: "POST",
        body: { message_id: messageId },
      });
      if (!mounted.current) return;
      onForked(branch);
    });
  }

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
      <div
        className="chat-history"
        aria-label="对话历史"
        ref={historyElement}
        onScroll={(event) => {
          const element = event.currentTarget;
          followOutput.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        }}
      >
        {loading ? (
          <p className="muted">正在载入对话…</p>
        ) : (
          turns.length === 0 && !showLiveStream && <EmptyState title="暂无消息" />
        )}
        {turns.map((turn) => (
          <TurnView
            key={turn.id}
            turn={turn}
            locked={locked}
            onRollback={handleRollback}
            onFork={handleFork}
          />
        ))}
        {showLiveStream && (
          <article className="message message-assistant stream" aria-label="正在生成">
            <ProcessDisclosure
              steps={liveSteps}
              durationMs={liveDuration}
              streaming={running && !live.text}
              defaultOpen={!live.text}
            />
            {live.text && <Markdown content={live.text} className="message-markdown" />}
          </article>
        )}
        {pending.length > 0 && (
          <div className="stack">
            <span className="section-title">待审建议</span>
            {pending.map((item) => (
              <Button key={item.id} onClick={() => onPending(item.id)}>
                {item.title} · 去审阅
              </Button>
            ))}
          </div>
        )}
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
                  <Button key={index} onClick={() => setAnswer(option)}>
                    {option}
                  </Button>
                ))}
              </div>
            )}
            <Textarea
              label="你的想法"
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              rows={3}
            />
            <Button
              variant="primary"
              disabled={busy || !answer.trim()}
              onClick={() => {
                void reply();
              }}
            >
              继续对话
            </Button>
          </section>
        )}
      </div>
      <ComposerArea
        text={text}
        onTextChange={updateText}
        mode={session.mode}
        onModeChange={(nextMode) => {
          void perform(async () =>
            onUpdated(
              await request(`/sessions/${session.id}`, sessionSchema, {
                method: "PATCH",
                body: { mode: nextMode },
              }),
            ),
          );
        }}
        modelId={modelId}
        onModelChange={onModelChange}
        models={models}
        reasoningEffort={reasoningEffort}
        onReasoningEffortChange={onReasoningEffortChange}
        visibilityScope={effectiveVisibility}
        onVisibilityChange={(nextScope) => {
          if (session.visibility_scope === "global") return;
          setPendingGlobal(nextScope === "global");
        }}
        visibilityPermanent={session.visibility_scope === "global"}
        visibilityHint={
          pendingGlobal && session.visibility_scope !== "global"
            ? "发送下条消息后将永久切换为全局资料范围（不可退回），发送前可点击切回仅公开"
            : undefined
        }
        references={references}
        onReferencesChange={onReferencesChange}
        currentFocus={currentFocus}
        onDismissFocus={onDismissFocus}
        candidates={candidates}
        running={running}
        waiting={Boolean(waiting)}
        locked={locked}
        busy={busy}
        availableModel={availableModel}
        inputRef={inputRef}
        onSend={() => void send()}
        onSteer={() => {
          const id = active?.id || live.runId;
          if (!id) return;
          const sent = text;
          void perform(async () => {
            await flushCreativeDocuments(session.book_id);
            await request(
              `/runs/${id}/steer`,
              z.object({ run_id: z.string(), status: z.string() }),
              {
                method: "POST",
                body: { text: sent },
              },
            );
            if (mounted.current && currentInput.current.text === sent) updateText("");
          });
        }}
        runStatusText={waiting ? "等待你的决定" : running ? "正在生成…" : undefined}
        canCancel={Boolean(active || eventRunning || waiting)}
        onCancel={() => {
          const id = waiting || active?.id || live.runId;
          if (!id) return;
          void perform(async () => {
            await request(`/runs/${id}/cancel`, runSchema, { method: "POST" });
            setEventRunning(false);
            setLiveQuestion(null);
            setFinishedIds((old) => [...old.filter((item) => item !== id), id]);
            setLive(emptyTurn());
            await refresh();
          });
        }}
      />
    </>
  );
}

type ChatPanelProps = {
  bookId: string;
  chapters?: Chapter[];
  entries?: Entry[];
  currentFocus?: FocusTarget | null;
  pendingExcerpt?: { seq: number; item: ExcerptReferenceInput } | null;
  onPending: (id: string) => void;
  expanded?: boolean;
  toolbarStart?: ReactNode;
  sidebarTarget?: HTMLElement | null;
};

function BookChat({
  bookId,
  chapters = [],
  entries = [],
  currentFocus = null,
  pendingExcerpt = null,
  onPending,
  expanded = false,
  toolbarStart,
  sidebarTarget,
}: ChatPanelProps) {
  const draftKey = `inkwell:chat-draft:b:${bookId}`;
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [sortBy, setSortBy] = useState<"updated" | "title">("updated");
  const [sessionFilter, setSessionFilter] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [draftText, setDraftText] = useState(() => readDraft(draftKey));
  const [draftMode, setDraftMode] = useState<Session["mode"]>("discuss");
  const [draftModelId, setDraftModelId] = useState("default");
  const [reasoningEffort, setReasoningEffort] = useState(() => {
    try {
      return localStorage.getItem(REASONING_EFFORT_KEY) ?? "default";
    } catch {
      return "default";
    }
  });
  const [draftVisibility, setDraftVisibility] = useState<Session["visibility_scope"]>("local");
  const [draftRefs, setDraftRefs] = useState<EntityReferenceItem[]>([]);
  const [refsBySession, setRefsBySession] = useState<Record<string, EntityReferenceItem[]>>({});
  const [dismissedFocusKey, setDismissedFocusKey] = useState("");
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

  const draftInput = useRef({ text: draftText, references: draftRefs });
  draftInput.current = { text: draftText, references: draftRefs };
  const [createdDraft, setCreatedDraft] = useState<{ id: string; text: string } | null>(null);
  useEffect(() => {
    if (createdDraft && sessionId !== createdDraft.id) setCreatedDraft(null);
  }, [createdDraft, sessionId]);
  const updateDraftText = useCallback(
    (value: string) => {
      draftInput.current.text = value;
      setDraftText(value);
      writeDraft(draftKey, value);
    },
    [draftKey],
  );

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
  const selectedRuns = selected ? runsBySession[selected.id] : undefined;
  const selectedCompactions = selected ? compactionsBySession[selected.id] : undefined;
  const selectedRefs = selected ? (refsBySession[selected.id] ?? []) : [];

  const currentFocusKey = currentFocus ? `${currentFocus.targetType}:${currentFocus.targetId}` : "";
  useEffect(() => {
    setDismissedFocusKey("");
  }, [currentFocusKey, sessionId]);

  useEffect(() => {
    if (!pendingExcerpt || pendingExcerpt.seq <= lastExcerptSeq.current) return;
    lastExcerptSeq.current = pendingExcerpt.seq;
    const item = pendingExcerpt.item;
    const entryItem: EntityReferenceItem = {
      key: `excerpt:${item.targetType}:${item.targetId}:${pendingExcerpt.seq}`,
      targetType: item.targetType,
      targetId: item.targetId,
      title: item.title,
      label: item.label,
      selectedText: item.selectedText,
      startLine: item.startLine,
      endLine: item.endLine,
    };
    if (selected) {
      setRefsBySession((old) => ({
        ...old,
        [selected.id]: [...(old[selected.id] ?? []), entryItem],
      }));
    } else {
      setDraftRefs((old) => [...old, entryItem]);
    }
    focusComposer();
  }, [pendingExcerpt, selected, focusComposer]);

  function resolveVisibleFocus(
    scope: Session["visibility_scope"],
    refs: EntityReferenceItem[],
  ): FocusTarget | null {
    if (!currentFocus || currentFocusKey === dismissedFocusKey) return null;
    if (scope === "local" && currentFocus.visibility === "global") return null;
    if (
      refs.some(
        (ref) =>
          !ref.selectedText &&
          ref.targetType === currentFocus.targetType &&
          ref.targetId === currentFocus.targetId,
      )
    ) {
      return null;
    }
    return currentFocus;
  }

  const activeSessionFocus = selected
    ? resolveVisibleFocus(selected.visibility_scope, selectedRefs)
    : null;
  const draftFocus = !selected ? resolveVisibleFocus(draftVisibility, draftRefs) : null;

  const draftCandidates = useMemo(
    () => buildReferenceCandidates(chapters, entries, draftVisibility),
    [chapters, entries, draftVisibility],
  );

  function openNewBlankChat() {
    setError("");
    setDrafting(true);
    setSessionId("");
    focusComposer();
  }

  function selectExistingSession(id: string) {
    setError("");
    setDrafting(false);
    setSessionId(id);
  }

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

  async function sendBlankDraft() {
    if (!draftText.trim() || busy) return;
    const sent = draftText;
    const sentRefs = serializeReferences(draftRefs);
    const sentFocus = draftFocus;
    setBusy(true);
    setError("");
    let createdSession: Session | null = null;
    try {
      await flushCreativeDocuments(bookId);
      createdSession = await request(`/books/${bookId}/sessions`, sessionSchema, {
        method: "POST",
        body: {
          title: "",
          mode: draftMode,
          visibility_scope: draftVisibility,
        },
      });
      const run = await request(`/sessions/${createdSession.id}/runs`, runSchema, {
        method: "POST",
        body: {
          text: sent,
          model_id: draftModelId === "default" ? null : draftModelId,
          ...(reasoningEffort === "default" ? {} : { reasoning_effort: reasoningEffort }),
          ...(sentRefs.length > 0 ? { references: sentRefs } : {}),
          ...(sentFocus
            ? {
                current_focus: {
                  target_type: sentFocus.targetType,
                  target_id: sentFocus.targetId,
                },
              }
            : {}),
        },
      });
      if (!mounted.current) return;
      const remainingDraft = draftInput.current.text;
      if (remainingDraft !== sent)
        writeDraft(`inkwell:chat-draft:s:${createdSession.id}`, remainingDraft);
      setCreatedDraft({
        id: createdSession.id,
        text: remainingDraft === sent ? "" : remainingDraft,
      });
      if (remainingDraft !== sent || draftInput.current.references !== draftRefs) {
        setRefsBySession((old) => ({
          ...old,
          [createdSession!.id]: draftInput.current.references,
        }));
      }
      updateDraftText("");
      setDraftRefs([]);
      setDrafting(false);
      setRunsBySession((old) => ({ ...old, [createdSession!.id]: [run] }));
      setSessions((old) => [createdSession!, ...old]);
      setSessionId(createdSession.id);
      await refresh();
    } catch (reason) {
      if (mounted.current) {
        if (createdSession) {
          const failedSessionId = createdSession.id;
          const unsentText = draftInput.current.text;
          writeDraft(`inkwell:chat-draft:s:${failedSessionId}`, unsentText);
          setCreatedDraft({ id: failedSessionId, text: unsentText });
          setRefsBySession((old) => ({ ...old, [failedSessionId]: draftInput.current.references }));
          setSessions((old) => [
            createdSession!,
            ...old.filter((item) => item.id !== failedSessionId),
          ]);
          updateDraftText("");
          setDraftRefs([]);
          setDrafting(false);
          setSessionId(createdSession.id);
          await refresh();
        }
        setError(errorText(reason));
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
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

  const effectiveDraftModel = draftModelId === "default" ? defaultModelId : draftModelId;
  const availableDraftModel = models.some(
    (model) => model.id === effectiveDraftModel && model.enabled,
  );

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
                <div
                  className={`chat-session-row ${session.id === sessionId ? "selected" : ""}`}
                  key={session.id}
                >
                  <button
                    type="button"
                    className="chat-session-button"
                    onClick={() => selectExistingSession(session.id)}
                  >
                    <span className="chat-session-title">{session.title || "新对话"}</span>
                    <span className="chat-session-meta">
                      {session.pinned && <Pin size={10} />}
                      <span>
                        {formatRelativeTime(session.updated_at || session.created_at) || "刚才"}
                      </span>
                      <span>·</span>
                      <span>{modeLabels[session.mode]}</span>
                      {session.visibility_scope === "global" && <Globe size={11} />}
                    </span>
                  </button>
                  <div className="chat-session-actions">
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
                </div>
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
                  {sortedSessions.map((session) => (
                    <MenuItem key={session.id} onSelect={() => selectExistingSession(session.id)}>
                      <Check
                        size={14}
                        className={session.id === sessionId ? "opacity-100" : "opacity-0"}
                      />
                      {session.pinned && <Pin size={12} />}
                      {session.title || "新对话"}
                    </MenuItem>
                  ))}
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
          <SessionChat
            key={selected.id}
            session={selected}
            models={models}
            defaultModelId={defaultModelId}
            modelId={draftModelId}
            onModelChange={setDraftModelId}
            reasoningEffort={reasoningEffort}
            onReasoningEffortChange={updateReasoningEffort}
            chapters={chapters}
            entries={entries}
            references={selectedRefs}
            onReferencesChange={(refs) =>
              setRefsBySession((old) => ({ ...old, [selected.id]: refs }))
            }
            currentFocus={activeSessionFocus}
            onDismissFocus={() => setDismissedFocusKey(currentFocusKey)}
            initialRuns={runsBySession[selected.id]}
            initialText={createdDraft?.id === selected.id ? createdDraft.text : undefined}
            onRunsChange={(records) =>
              setRunsBySession((old) => ({ ...old, [selected.id]: records }))
            }
            onCompactionsChange={(anchors) =>
              setCompactionsBySession((old) => ({ ...old, [selected.id]: anchors }))
            }
            onUpdated={(updated) =>
              setSessions((old) => old.map((item) => (item.id === updated.id ? updated : item)))
            }
            onForked={(branch) => {
              setSessions((old) => [branch, ...old]);
              setDrafting(false);
              setSessionId(branch.id);
              void refresh();
            }}
            onPending={onPending}
            inputRef={composerInputRef}
          />
        ) : (
          <>
            <div className="chat-history" aria-label="空白对话">
              {!loaded ? (
                <EmptyState title="正在载入对话…" />
              ) : (
                <EmptyState title="开始一段新对话">
                  <p className="muted">输入想法即可直接开始，对话标题会自动生成。</p>
                </EmptyState>
              )}
            </div>
            {loaded && (
              <ComposerArea
                text={draftText}
                onTextChange={updateDraftText}
                mode={draftMode}
                onModeChange={setDraftMode}
                modelId={draftModelId}
                onModelChange={setDraftModelId}
                models={models}
                reasoningEffort={reasoningEffort}
                onReasoningEffortChange={updateReasoningEffort}
                visibilityScope={draftVisibility}
                onVisibilityChange={setDraftVisibility}
                visibilityPermanent={false}
                references={draftRefs}
                onReferencesChange={setDraftRefs}
                currentFocus={draftFocus}
                onDismissFocus={() => setDismissedFocusKey(currentFocusKey)}
                candidates={draftCandidates}
                running={false}
                waiting={false}
                locked={busy || !loaded}
                busy={busy}
                availableModel={availableDraftModel}
                inputRef={composerInputRef}
                onSend={() => void sendBlankDraft()}
              />
            )}
          </>
        )}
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
              variant={editing === "delete" || editing === "clear_all" ? "danger" : "primary"}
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
