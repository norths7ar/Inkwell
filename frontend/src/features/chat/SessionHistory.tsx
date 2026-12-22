import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  ArrowDown,
  Brain,
  Check,
  ChevronRight,
  Copy,
  GitBranch,
  Loader2,
  PenTool,
  RotateCcw,
} from "lucide-react";
import { z } from "zod";
import { Alert, Badge, Button, Dialog, EmptyState, Expandable } from "../../components/ui";
import { Markdown } from "../../components/Markdown";
import { errorText, request } from "../../lib/api";
import { useEvents } from "../../lib/events";
import {
  blockSchema,
  compactionSchema,
  messageSchema,
  pendingSchema,
  referenceSchema,
  rollbackSchema,
  runSchema,
  sessionSchema,
  type Compaction,
  type Message,
  type Run,
  type ServerEvent,
  type Session,
} from "../../lib/schema";
import {
  chatDraftKey,
  getChatDraft,
  setChatDraft,
  useChatDraft,
  type Draft,
  type DraftReference as EntityReferenceItem,
} from "./chatDrafts";
import { referenceRange } from "./chatReferences";
export type Steer = Draft & {
  id: string;
  status: "sending" | "accepted" | "consumed" | "unprocessed";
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
  list_pending_changes: "查看建议列表",
  read_pending_change: "读取建议",
  revise_pending_change: "修订建议",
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
  pending_changes: "建议列表",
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
  pending_change: "建议",
  change: "建议",
  pending_change_id: "建议编号",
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

function formatDurationMs(ms: number): string {
  if (ms <= 0) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function parseBlocks(message: Message) {
  try {
    const raw: unknown = JSON.parse(message.blocks_json);
    return z.array(blockSchema).parse(raw);
  } catch {
    return null;
  }
}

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
  const fallback = `未能${proposalTools.has(tool) ? "保存" : "查看"}建议，请重试。`;
  const failure = proposalFailureSchema.safeParse(parseToolResult(result));
  if (!failure.success) return fallback;

  const { code, message } = failure.data.error;
  if (message.includes(" is ambiguous;")) return "找到多处匹配的文字，需要更具体的上下文。";
  if (message.includes(" search text was not found")) return "找不到要修改的文字，请重新读取原文。";
  if (message.includes(" has no meaningful search text")) return "没有可定位的原文片段。";
  if (message === "Deletion proposals have no draft content to revise")
    return "删除建议不含可修改的草稿。";
  if (code === "forbidden") {
    if (message.includes("mode")) return "当前协作模式不允许修订这类建议。";
    return "当前对话的资料权限不允许这项修改。";
  }
  if (code === "not_found") return "找不到要修改的文档或建议，请重新查阅。";
  if (code === "conflict") return "建议已修订或处理，请重新查阅。";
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
      <AssistantSignature />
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

export type RunActivity = { running?: string; waiting?: string; loading: boolean };
const pendingLinkSchema = pendingSchema.pick({ id: true, title: true, run_id: true, status: true });
type PendingChange = z.infer<typeof pendingLinkSchema>;

function AssistantSignature() {
  return (
    <div className="chat-assistant-signature">
      <PenTool size={14} aria-hidden="true" />
      墨匣
    </div>
  );
}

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
      <AssistantSignature />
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
    <div className="chat-review-links" aria-label="建议">
      {changes.map((item) => {
        const title = item.title || "建议";
        return item.status === "pending" ? (
          <Button key={item.id} size="compact" onClick={() => onPending(item.id)}>
            {title} · 去审阅
          </Button>
        ) : (
          <Badge key={item.id} tone={item.status === "applied" ? "success" : undefined}>
            {title} · {item.status === "applied" ? "已采纳" : "已拒绝"}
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

const historyBatch = 4;

export function SessionHistory({
  session,
  heading,
  visible,
  interactive,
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
  heading?: string;
  visible: boolean;
  interactive: boolean;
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
  const [historyError, setHistoryError] = useState("");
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

  // Open the cover onto the latest messages. Lay out earlier Markdown in
  // small batches after arrival, keeping it mounted on return to the shelf.
  const turns = useMemo(() => groupMessagesIntoTurns(messages), [messages]);
  const [limit, setLimit] = useState(interactive ? Infinity : historyBatch);
  const restorePosition = useRef<() => void>(undefined);
  useEffect(() => {
    if (!interactive || loading || limit === Infinity) return;
    const frame = requestAnimationFrame(() => {
      setLimit(limit + historyBatch >= turns.length ? Infinity : limit + historyBatch);
    });
    return () => cancelAnimationFrame(frame);
  }, [interactive, limit, loading, turns.length]);

  useLayoutEffect(() => {
    restorePosition.current?.();
  }, [limit]);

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
    // Keep the same message at the top while the sheets move and text reflows.
    let anchor: { item: HTMLElement; fraction: number } | undefined;
    let width = element.clientWidth;
    let restored: number | undefined;
    const rememberPosition = () => {
      if (
        jumpingToBottom.current ||
        element.clientWidth !== width ||
        element.scrollTop === restored
      )
        return;
      const top = element.scrollTop;
      followOutput.current = element.scrollHeight - top - element.clientHeight < 80;
      setAwayFromBottom(!followOutput.current);
      anchor = undefined;
      restored = undefined;
      if (followOutput.current) return;
      for (const item of element.children) {
        if (!(item instanceof HTMLElement) || item.offsetTop + item.offsetHeight <= top) continue;
        anchor = { item, fraction: (top - item.offsetTop) / Math.max(1, item.offsetHeight) };
        break;
      }
    };
    const restore = () => {
      width = element.clientWidth;
      if (jumpingToBottom.current) return;
      if (followOutput.current) element.scrollTop = element.scrollHeight;
      else if (anchor?.item.isConnected) {
        element.scrollTop = anchor.item.offsetTop + anchor.fraction * anchor.item.offsetHeight;
      }
      restored = element.scrollTop;
    };
    restorePosition.current = restore;
    const resize = new ResizeObserver(restore);
    element.addEventListener("scroll", rememberPosition);
    resize.observe(element);
    element.addEventListener("scrollend", finishJump);
    element.addEventListener("wheel", interruptJump, { passive: true });
    element.addEventListener("pointerdown", interruptJump);
    element.addEventListener("keydown", interruptJump);
    return () => {
      restorePosition.current = undefined;
      resize.disconnect();
      element.removeEventListener("scroll", rememberPosition);
      element.removeEventListener("scrollend", finishJump);
      element.removeEventListener("wheel", interruptJump);
      element.removeEventListener("pointerdown", interruptJump);
      element.removeEventListener("keydown", interruptJump);
    };
  }, []);

  useLayoutEffect(() => {
    const element = historyElement.current;
    if (visible && element && followOutput.current) element.scrollTop = element.scrollHeight;
  }, [visible, messages, live, pending, notice, steers, bridges]);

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
      setHistoryError("");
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
        setHistoryError(errorText(reason));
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
  const locked = Boolean(
    active || waiting || running || busy || submitting || loading || historyError,
  );
  useEffect(() => {
    onActivity(sessionId, { running, waiting, loading: busy || loading || Boolean(historyError) });
  }, [busy, loading, historyError, onActivity, running, sessionId, waiting]);
  let question: z.infer<typeof questionSchema> | null = liveQuestion;
  if (!question && persistedWaiting?.pending_question_json) {
    try {
      const raw: unknown = JSON.parse(persistedWaiting.pending_question_json);
      question = questionSchema.parse(raw);
    } catch {
      /* Malformed question falls back to generic prompt. */
    }
  }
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
      {historyError && (
        <div className="chat-load-recovery">
          <Alert>无法载入对话历史：{historyError}</Alert>
          <Button
            variant="ghost"
            disabled={loading}
            onClick={() => {
              setLoading(true);
              void refresh();
            }}
          >
            重新载入对话
          </Button>
        </div>
      )}
      <div className="chat-history-frame">
        <div className="chat-history" aria-label="对话历史" ref={historyElement}>
          {heading && <h2 className="chat-discussion-topic">{heading}</h2>}
          {loading ? (
            <p className="muted">正在载入对话…</p>
          ) : (
            !historyError &&
            turns.length === 0 &&
            !hasLiveStream &&
            outgoing.length === 0 && <EmptyState title="暂无消息" />
          )}
          {turns.slice(-limit).map((turn) => (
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
          {pendingError && <Alert>无法载入建议：{pendingError}</Alert>}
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
