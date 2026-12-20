import { flushCreativeDocuments } from "../../lib/documentSaving";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDownToLine,
  ArrowLeft,
  Check,
  ChevronDown,
  Globe,
  GripHorizontal,
  Info,
  Lock,
  Maximize2,
  Minimize2,
  Pencil,
  Pin,
  PinOff,
  Plus,
  SquarePen,
  Trash2,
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
} from "../../components/ui";
import { BrowserItem } from "../../components/item-browser/ItemBrowser";
import { errorText, remove, request } from "../../lib/api";
import { useConnection, useEvents } from "../../lib/events";
import {
  compactionSchema,
  modelSchema,
  providerSchema,
  steerResponseSchema,
  runSchema,
  sessionSchema,
  settingsSchema,
  type Chapter,
  type Compaction,
  type Entry,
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
import { SessionHistory, type RunActivity, type Steer } from "./SessionHistory";
import { ComposerArea, type ChatModel } from "./ComposerArea";
import {
  allowsReference,
  buildReferenceCandidates,
  type ChatDocument,
  type ExcerptReferenceInput,
} from "./chatReferences";
import { usePaperDrag } from "../../layouts/workspace/usePaperDrag";
import "./chat.css";
export type { ChatDocument, ExcerptReferenceInput } from "./chatReferences";

const emptySteers: Steer[] = [];

const REASONING_EFFORT_KEY = "inkwell:reasoning-effort";
const modeLabels: Readonly<Record<Session["mode"], string>> = {
  discuss: "讨论",
  write: "写作",
  review: "审阅",
};

function formatTokenCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
  return String(count);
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

type ChatPanelProps = {
  requestedSession?: string;
  onSessionOpened?: () => void;
  bookId: string;
  chapters?: Chapter[];
  entries?: Entry[];
  currentDocument?: ChatDocument | null;
  pendingExcerpt?: { bookId: string; seq: number; item: ExcerptReferenceInput } | null;
  onExcerptConsumed?: (seq: number) => void;
  onPending: (id: string) => void;
  onSettings?: () => void;
  expanded?: boolean;
  visible?: boolean;
  onExpand?: () => void;
  onCollapse?: () => void;
  sidebarTarget?: HTMLElement | null;
};

function BookChat({
  requestedSession,
  onSessionOpened,
  bookId,
  chapters = [],
  entries = [],
  currentDocument = null,
  pendingExcerpt = null,
  onExcerptConsumed,
  onPending,
  onSettings,
  expanded = false,
  visible = true,
  onExpand,
  onCollapse,
  sidebarTarget,
}: ChatPanelProps) {
  const bookDraftKey = chatDraftKey("b", bookId);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [sortBy, setSortBy] = useState<"updated" | "title">("updated");
  const [sessionFilter, setSessionFilter] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [editingTopic, setEditingTopic] = useState<string | null>(null);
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
  const paper = usePaperDrag(`inkwell:chat:${bookId}:top`, onCollapse, {
    expand: expanded ? undefined : onExpand,
    bottomClearance: 0,
  });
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
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [sessionsError, setSessionsError] = useState("");
  const [catalogueError, setCatalogueError] = useState("");
  const [catalogueReady, setCatalogueReady] = useState(false);
  const firstLoad = useRef(true);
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
    setLoadingSessions(true);
    setSessionsError("");
    try {
      const items = await request(`/books/${bookId}/sessions`, z.array(sessionSchema));
      if (!mounted.current || current !== sequence.current) return;
      setSessions(items);
      setSessionId((old) => {
        if (draftingRef.current) return "";
        return items.some((item) => item.id === old) ? old : items[0]?.id || "";
      });
      setLoaded(true);
    } catch (reason) {
      if (mounted.current && current === sequence.current) setSessionsError(errorText(reason));
    } finally {
      if (mounted.current && current === sequence.current) setLoadingSessions(false);
    }
  }, [bookId]);

  const catalogueRequest = useRef(0);
  const refreshCatalogue = useCallback(async () => {
    const current = ++catalogueRequest.current;
    setCatalogueError("");
    try {
      const [catalogue, settings, providers] = await Promise.all([
        request("/models", z.array(modelSchema)),
        request("/settings", settingsSchema),
        request("/providers", z.array(providerSchema)).catch(() => []),
      ]);
      if (!mounted.current || current !== catalogueRequest.current) return;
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
      setCatalogueReady(true);
    } catch (reason) {
      if (mounted.current && current === catalogueRequest.current) {
        setCatalogueError(errorText(reason));
      }
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      firstLoad.current = true;
      sequence.current += 1;
      catalogueRequest.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!firstLoad.current && !requestedSession) return;
    firstLoad.current = false;
    void refresh();
  }, [refresh, requestedSession]);

  useEffect(() => {
    void refreshCatalogue();
  }, [refreshCatalogue]);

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
        if (event.type === "resync_required") {
          void refresh();
          void refreshCatalogue();
        } else if (
          event.type === "content_changed" &&
          (event.book_id === null ||
            (event.book_id === bookId && event.session_id && !event.run_id))
        ) {
          if (event.book_id === null) void refreshCatalogue();
          else void refresh();
        }
      },
      [bookId, refresh, refreshCatalogue],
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

  const selected = sessions.find((session) => session.id === (requestedSession ?? sessionId));
  const shortcutPending = Boolean(requestedSession && !selected);
  const topic = (selected ? selected.title : draftTitle) || "新对话";
  const topicKey = selected?.id ?? "";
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
  const entryVisibility = useMemo(
    () => new Map(entries.map((entry) => [entry.id, entry.visibility])),
    [entries],
  );
  const getReferenceVisibility = useCallback(
    (item: Pick<EntityReferenceItem, "targetType" | "targetId">) => {
      if (item.targetType !== "entry") return undefined;
      return (
        entryVisibility.get(item.targetId) ??
        (item.targetId === currentDocument?.targetId ? currentDocument.visibility : undefined)
      );
    },
    [entryVisibility, currentDocument],
  );
  const canReference = useCallback(
    (item: Pick<EntityReferenceItem, "targetType" | "targetId">) =>
      allowsReference(getReferenceVisibility(item), effectiveVisibility),
    [getReferenceVisibility, effectiveVisibility],
  );
  const blockedReference = draft.references.some((item) => !canReference(item));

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
      shortcutPending ||
      !pendingExcerpt ||
      pendingExcerpt.bookId !== bookId ||
      pendingExcerpt.seq <= lastExcerptSeq.current
    )
      return;
    const item = pendingExcerpt.item;
    lastExcerptSeq.current = pendingExcerpt.seq;
    onExcerptConsumed?.(pendingExcerpt.seq);
    if (getReferenceVisibility(item) === "private") {
      setError("私密资料不能加入对话。");
      return;
    }
    const current = getChatDraft(draftKey);
    setChatDraft(draftKey, {
      ...current,
      references: [...current.references, { ...item, key: chatUuid() }],
    });
    focusComposer();
  }, [
    pendingExcerpt,
    draftKey,
    focusComposer,
    bookId,
    onExcerptConsumed,
    loaded,
    shortcutPending,
    getReferenceVisibility,
  ]);

  function openNewBlankChat() {
    if (requestedSession) onSessionOpened?.();
    actionGeneration.current += 1;
    setRestoration(null);
    setError("");
    setDrafting(true);
    setDraftTitle("");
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

  function openExistingSession(id: string) {
    selectExistingSession(id);
    if (requestedSession) onSessionOpened?.();
  }

  useEffect(() => {
    if (!requestedSession || !sessions.some((item) => item.id === requestedSession)) return;
    selectExistingSession(requestedSession);
    onSessionOpened?.();
  }, [requestedSession, sessions, selectExistingSession, onSessionOpened]);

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

  async function renameTopic(session: Session | undefined, value: string) {
    const next = value.trim();
    if (!session) {
      setDraftTitle(next);
      return;
    }
    if (!next || next === session.title) return;
    setBusy(true);
    setError("");
    try {
      const updated = await request(`/sessions/${session.id}`, sessionSchema, {
        method: "PATCH",
        body: { title: next },
      });
      if (mounted.current) {
        setSessions((old) => old.map((item) => (item.id === updated.id ? updated : item)));
      }
    } catch (reason) {
      if (mounted.current) setError(errorText(reason));
    } finally {
      if (mounted.current) setBusy(false);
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
    setLoadingSessions(false);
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
    if (!snapshot.text.trim() || (!running && !canSendWithModel)) return;
    if (snapshot.references.some((item) => !canReference(item))) return;

    const generation = actionGeneration.current;
    let session = selected;
    let destination = draftKey;
    const kind = running ? "steer" : waiting ? "answer" : "start";
    const upgradeToGlobal =
      kind === "start" &&
      effectiveVisibility === "global" &&
      session?.visibility_scope !== "global";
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
          body: { title: draftTitle, mode: draftMode, visibility_scope: "local" },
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
          if (upgradeToGlobal) {
            const id = session.id;
            setPendingGlobal((old) => ({ ...old, [id]: true }));
          }
          const remaining = getChatDraft(draftKey);
          if (!remaining.text && !remaining.references.length) setDraftVisibility("local");
          if (stayedOnDraft) {
            draftingRef.current = false;
            setDrafting(false);
            setSessionId(session.id);
          }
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
            ...(upgradeToGlobal ? { upgrade_to_global: true } : {}),
            ...(kind === "answer" && modelId === "default"
              ? {}
              : { model_id: modelId === "default" ? null : modelId }),
            ...(reasoningEffort === "default" ? {} : { reasoning_effort: reasoningEffort }),
          },
        });
        finishChatDraft(destination, snapshot);
        if (mounted.current) {
          if (upgradeToGlobal) {
            const id = run.session_id;
            setSessions((old) =>
              old.map((item) => (item.id === id ? { ...item, visibility_scope: "global" } : item)),
            );
            setPendingGlobal((old) => ({ ...old, [id]: false }));
          }
          markPosted(run);
        }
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
  const canSendWithModel = availableModel || (Boolean(waiting) && modelId === "default");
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
                  selected={session.id === selected?.id}
                  title={session.title || "新对话"}
                  titleClassName="chat-session-title"
                  triggerClassName="chat-session-button"
                  onActivate={() => openExistingSession(session.id)}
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
        ref={paper.sheet}
      >
        <header className="chat-header">
          <div className="chat-heading">
            {expanded && onExpand && (
              <Button variant="ghost" size="compact" onClick={onExpand}>
                <ArrowLeft size={15} /> 返回主稿
              </Button>
            )}
            {!expanded && (onExpand || onCollapse) && (
              <div
                className="chat-paper-grip"
                aria-hidden="true"
                title="上下拖动讨论，向左展开完整讨论"
                {...paper.handle}
              >
                <GripHorizontal size={15} />
                {onCollapse && (
                  <span className="chat-fold-hint">
                    <span>再向下拉一点可收起</span>
                    <span>松开收起</span>
                  </span>
                )}
              </div>
            )}
            <div className="chat-title-menu">
              {editingTopic === topicKey ? (
                <input
                  className="chat-topic"
                  aria-label="对话标题"
                  defaultValue={topic}
                  autoFocus
                  onBlur={(event) => {
                    setEditingTopic(null);
                    const value = event.currentTarget.value.trim() || topic;
                    if (value !== topic) void renameTopic(selected, value);
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                    if (event.key === "Escape") {
                      event.stopPropagation();
                      event.currentTarget.value = topic;
                      event.currentTarget.blur();
                    } else if (event.key === "Enter") event.currentTarget.blur();
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="chat-topic"
                  aria-label={`编辑对话标题：${topic}`}
                  title={topic}
                  disabled={!loaded || shortcutPending || busy || submitting}
                  onClick={() => setEditingTopic(topicKey)}
                >
                  {topic}
                </button>
              )}
              {sortedSessions.length > 0 && (
                <Menu
                  label="切换对话"
                  iconOnly
                  icon={<ChevronDown size={14} />}
                  size="small-icon"
                  align="start"
                >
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
                      <MenuItem key={session.id} onSelect={() => openExistingSession(session.id)}>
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
                  <MenuSeparator />
                  <MenuItem onSelect={openNewBlankChat}>
                    <Plus size={14} /> 新对话
                  </MenuItem>
                </Menu>
              )}
            </div>
            {optionsLocked || selected?.visibility_scope === "global" ? (
              <button
                type="button"
                className="chat-scope-pill"
                disabled
                title={
                  selected?.visibility_scope === "global"
                    ? "本对话已开启全局资料，不可退回仅公开"
                    : undefined
                }
              >
                {effectiveVisibility === "global" ? "全局资料" : "仅公开"}
                {selected?.visibility_scope === "global" && <Lock size={11} />}
              </button>
            ) : (
              <Menu
                label={effectiveVisibility === "global" ? "全局资料" : "仅公开"}
                size="compact"
                triggerClassName="chat-scope-pill"
              >
                <p className="chat-scope-help">
                  {effectiveVisibility === "global"
                    ? "发送后，本对话不能退回仅公开。"
                    : "升级后可引用「仅全局」资料。发送后不可降级。"}
                </p>
                <MenuItem
                  onSelect={() => {
                    const global = effectiveVisibility !== "global";
                    if (selected) setPendingGlobal((old) => ({ ...old, [selected.id]: global }));
                    else setDraftVisibility(global ? "global" : "local");
                  }}
                >
                  {effectiveVisibility === "global" ? "切回仅公开" : "升级到全局"}
                </MenuItem>
              </Menu>
            )}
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
            <div className="chat-panel-actions">
              {sortedSessions.length === 0 && (
                <Button
                  variant="ghost"
                  size="small-icon"
                  aria-label="新对话"
                  title="新对话"
                  onClick={openNewBlankChat}
                >
                  <SquarePen size={15} />
                </Button>
              )}
              {!expanded && onExpand && (
                <Button
                  variant="ghost"
                  size="small-icon"
                  aria-label="展开完整讨论"
                  title="展开完整讨论"
                  onClick={onExpand}
                >
                  <Maximize2 size={15} />
                </Button>
              )}
              {onCollapse && (
                <Button
                  variant="ghost"
                  size="small-icon"
                  aria-label="收起讨论"
                  title="收起讨论"
                  onClick={onCollapse}
                >
                  <ArrowDownToLine size={15} />
                </Button>
              )}
            </div>
          </div>
        </header>
        {connection !== "已连接" && connection !== "连接中" && (
          <p className="chat-connection-error" role="status">
            {connection}
          </p>
        )}
        <Alert>{error}</Alert>
        {catalogueError && (
          <div className="chat-load-recovery">
            <Alert>无法载入模型：{catalogueError}</Alert>
            <Button variant="ghost" onClick={() => void refreshCatalogue()}>
              重新载入模型
            </Button>
          </div>
        )}
        {(sessionsError || (shortcutPending && !loadingSessions)) && (
          <div className="chat-load-recovery">
            <Alert>
              {sessionsError
                ? `无法载入对话：${sessionsError}`
                : "这段对话已不存在或不属于当前作品。"}
            </Alert>
            <Button variant="ghost" onClick={() => void refresh()}>
              重新载入对话
            </Button>
            {shortcutPending && onSessionOpened && (
              <Button variant="ghost" onClick={onSessionOpened}>
                返回对话列表
              </Button>
            )}
          </div>
        )}
        {selected ? (
          <SessionHistory
            key={selected.id}
            session={selected}
            heading={expanded ? topic : undefined}
            visible={visible}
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
            {expanded && <h2 className="chat-discussion-topic">{topic}</h2>}
            {shortcutPending || !loaded ? (
              loadingSessions && <EmptyState title="正在载入对话…" />
            ) : (
              <EmptyState title="开始一段新对话">
                <p className="muted">输入想法即可开始，未命名的对话将自动生成标题。</p>
              </EmptyState>
            )}
          </div>
        )}
        {loaded && !shortcutPending && (
          <>
            {draftProblem && <Alert>{draftProblem}</Alert>}
            <Alert>{sendErrors[draftKey]}</Alert>
            {blockedReference && (
              <p className="chat-scope-warning">
                当前对话无法引用部分资料。请移除引用或调整对话范围。
              </p>
            )}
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
              blockedReference={blockedReference}
              running={Boolean(running)}
              waiting={Boolean(waiting)}
              locked={optionsLocked}
              busy={submitting || busy || acting || historyBusy}
              canSendWithModel={canSendWithModel}
              showModelWarning={catalogueReady && !catalogueError}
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
  return <LazyBookChat key={props.bookId} {...props} />;
}

function LazyBookChat(props: ChatPanelProps) {
  const visible = props.visible ?? true;
  const [opened, setOpened] = useState(visible);
  if (visible && !opened) setOpened(true);
  return visible || opened ? <BookChat {...props} /> : null;
}
