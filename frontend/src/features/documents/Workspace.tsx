import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BookOpen,
  Check,
  FilePlus2,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  Globe,
  ListTree,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  UserRound,
} from "lucide-react";
import {
  Alert,
  Button,
  ContextMenu,
  Dialog,
  DirectoryToolbar,
  EmptyState,
  Input,
  Menu,
  MenuItem,
  MenuSeparator,
  MenuSub,
  Select,
} from "../../components/ui";
import { errorText, remove, request } from "../../lib/api";
import {
  flushCreativeDocuments,
  saveCreativeDocument,
  type DocumentSaveMode,
} from "../../lib/documentSaving";
import { useEvents } from "../../lib/events";
import { hasDirtyDocumentDraft, useDirtyDocumentDrafts } from "../../lib/documentDrafts";
import {
  DEFAULT_EDITOR_VIEW_STATE,
  documentKey,
  loadWorkspaceSession,
  readWorkspaceLocation,
  reconcileWorkspaceSession,
  sameDocument,
  saveWorkspaceSession,
  workspaceHistoryIndex,
  workspaceUrl,
  type AppRoute,
  type DocumentSelection,
  type EditorViewState,
} from "../../lib/workspaceSession";
import {
  chapterSchema,
  entryFolderSchema,
  entrySchema,
  pendingSchema,
  trashSchema,
  volumeSchema,
  type Book,
  type Chapter,
  type Entry,
  type EntryFolder,
  type EntryKind,
  type Volume,
  type SearchHit,
  type PendingChange,
} from "../../lib/schema";
import { Editor, type DocumentValue, type EditorHandle } from "../editor/Editor";
import { PendingPanel } from "../review/PendingPanel";
import { ChatPanel, type ExcerptReferenceInput, type ChatDocument } from "../chat/ChatPanel";
import { RevisionDialog } from "../editor/RevisionDialog";
import { type TabCloseAction } from "./DocumentTabMenu";
import { BookSearch, type SearchDestination } from "../search/BookSearch";
import type { SearchNavigation } from "../../lib/searchNavigation";
import { ActivityRail } from "../../layouts/workspace/ActivityRail";
import { PaperSurface } from "./PaperSurface";
import { DocumentTabs } from "./DocumentTabs";
import { BrowserItem, ItemBrowser } from "../../components/item-browser/ItemBrowser";
import { WorkspaceLayout, useWorkspaceLayout } from "../../layouts/workspace/WorkspaceLayout";
import {
  DocumentDirectory,
  entryRouteConfig,
  entryKinds,
  isEntryRoute,
  formatRelativeTime,
  type EntryRoute,
  type DirectoryMenu,
} from "./DocumentDirectory";
import "./documents.css";

export type { AppRoute } from "../../lib/workspaceSession";
type BookRoute = Exclude<AppRoute, "shelf">;
type PendingSortMode = "newest" | "oldest";
type Selection = DocumentSelection;
type TrashTarget = { kind: "chapter" | "entry"; id: string; title: string };
type GroupForm = {
  target: "volume" | "folder";
  id?: string;
  entryKind?: EntryKind;
  title: string;
  description: string;
};
type RenameForm = {
  target: "chapter" | "entry";
  id: string;
  title: string;
};
type FolderPrompt = { entryId: string; title: string };
type WorkspaceData = {
  volumes: Volume[];
  chapters: Chapter[];
  entries: Entry[];
  folders: EntryFolder[];
  changes: z.infer<typeof pendingSchema>[];
  trashChapters: Chapter[];
  trashEntries: Entry[];
};

const emptyData: WorkspaceData = {
  volumes: [],
  chapters: [],
  entries: [],
  folders: [],
  changes: [],
  trashChapters: [],
  trashEntries: [],
};

function routeForEntryKind(kind: EntryKind): EntryRoute {
  if (kind === "character") return "characters";
  if (kind === "world") return "world";
  if (kind === "outline") return "outline";
  return "notes";
}

function entryKindLabel(kind: EntryKind): string {
  return entryRouteConfig[routeForEntryKind(kind)].label;
}

function docIcon(kind: "chapter" | EntryKind, size = 12): ReactNode {
  if (kind === "chapter") return <BookOpen size={size} />;
  if (kind === "character") return <UserRound size={size} />;
  if (kind === "world") return <Globe size={size} />;
  if (kind === "outline") return <ListTree size={size} />;
  return <FileText size={size} />;
}

export function Workspace({
  beforeNavigate,
  interactive = true,
  settingsPage,
  globalSettingsActive = false,
  books,
  activeBook,
  targetBook,
  route,
  searchOpen,
  onSearchOpenChange,
  onOpenBook,
  onRouteChange,
  onEditBook,
  onSettings,
}: {
  beforeNavigate?: () => boolean;
  books: Book[];
  interactive?: boolean;
  settingsPage?: ReactNode;
  globalSettingsActive?: boolean;
  activeBook: Book | null;
  targetBook: Book | null;
  route: AppRoute;
  searchOpen: boolean;
  onSearchOpenChange: (open: boolean) => void;
  onOpenBook: (book: Book, nextRoute?: BookRoute, openSearch?: boolean) => void;
  onRouteChange: (next: AppRoute) => void;
  onEditBook: (book: Book) => void;
  onSettings: () => void;
}) {
  const book = activeBook ?? targetBook;
  const bookId = book?.id ?? null;
  const [data, setData] = useState<WorkspaceData>(emptyData);
  const [loadedBookId, setLoadedBookId] = useState<string | null>(null);
  const refreshRequest = useRef<() => void>(() => undefined);
  const refresh = useCallback(() => refreshRequest.current(), []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [autoFocusTarget, setAutoFocusTarget] = useState<Selection | null>(null);
  const [openTabs, setOpenTabs] = useState<Selection[]>([]);
  const editorViews = useRef<Record<string, EditorViewState>>({});
  const editorViewsBookId = useRef<string | null>(null);
  const openTabKeys = useRef(new Set<string>());
  const tabScrollMemory = useRef(0);
  const lastWorkspaceUrl = useRef<string | null>(null);
  const historyIndex = useRef(workspaceHistoryIndex(window.history.state) ?? 0);
  const revertingHistory = useRef<(() => void) | null>(null);
  const approvedHistory = useRef(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const [pendingFilter, setPendingFilter] = useState("");
  const [pendingStatus, setPendingStatus] = useState<"pending" | "rejected">("pending");
  const [rejectedChanges, setRejectedChanges] = useState<PendingChange[]>([]);
  const [rejectedLoading, setRejectedLoading] = useState(false);
  const [rejectedError, setRejectedError] = useState("");
  const [reviewRefresh, setReviewRefresh] = useState(0);
  const [reviewReturnBook, setReviewReturnBook] = useState<string | null>(null);
  const [trashFilter, setTrashFilter] = useState("");
  const [pendingSort, setPendingSort] = useState<PendingSortMode>("newest");
  const [selectedTrash, setSelectedTrash] = useState<{
    kind: "chapter" | "entry";
    id: string;
  } | null>(null);

  const editing = route === "chapters" || isEntryRoute(route);
  const [reviewChatBook, setReviewChatBook] = useState<string | null>(null);
  const reviewing = route === "pending" && !settingsPage;
  if (reviewChatBook && (!reviewing || reviewChatBook !== bookId)) setReviewChatBook(null);
  const reviewChatOpen = reviewing && bookId !== null && reviewChatBook === bookId;
  const layout = useWorkspaceLayout({
    mode:
      route === "shelf"
        ? "hidden"
        : settingsPage
          ? "settings"
          : route === "discussion"
            ? "discussion"
            : reviewing
              ? "review"
              : editing
                ? "editing"
                : "main",
    companionRequested: reviewChatOpen,
  });
  const { sidebarToggle, companionToggle, setSidebarCollapsed, setCompanionOpen } = layout;
  const [sessionSidebar, setSessionSidebar] = useState<HTMLDivElement | null>(null);
  const [focusPending, setFocusPending] = useState<string | null>(null);
  const excerptSeqRef = useRef(0);
  const [pendingExcerpt, setPendingExcerpt] = useState<{
    bookId: string;
    seq: number;
    item: ExcerptReferenceInput;
  } | null>(null);

  const [groupForm, setGroupForm] = useState<GroupForm | null>(null);
  const [renameForm, setRenameForm] = useState<RenameForm | null>(null);
  const [folderPrompt, setFolderPrompt] = useState<FolderPrompt | null>(null);
  const [deletion, setDeletion] = useState<{
    path: string;
    title: string;
    id: string;
    kind: "volume" | "folder" | "chapter" | "entry";
  } | null>(null);
  const [trashConfirm, setTrashConfirm] = useState<TrashTarget | "empty" | null>(null);

  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [dirMenu, setDirMenu] = useState<DirectoryMenu | null>(null);
  const editor = useRef<EditorHandle>(null);
  const flushCurrentEditor = useCallback(async () => {
    await editor.current?.flush();
  }, []);
  const [editorDirty, setEditorDirty] = useState(false);
  const dirtyDrafts = useDirtyDocumentDrafts(
    openTabs.map((tab) => `${bookId}:${tab.kind}:${tab.id}`),
  );
  const navigationBusy = useRef(false);

  const [searchTarget, setSearchTarget] = useState<{
    document: Selection;
    navigation: SearchNavigation;
  } | null>(null);
  const searchRequest = useRef(0);
  const routeRef = useRef(route);
  useEffect(() => {
    routeRef.current = route;
  }, [route]);

  useEvents((event) => {
    if (
      event.type === "resync_required" ||
      (event.type === "content_changed" &&
        event.book_id === bookId &&
        event.resource === "pending_change")
    ) {
      setReviewRefresh((value) => value + 1);
    }
    if (
      event.type === "resync_required" ||
      (bookId &&
        event.type === "content_changed" &&
        event.book_id === bookId &&
        (event.resource
          ? !["session", "session_deleted", "message", "run"].includes(event.resource)
          : !event.session_id || Boolean(event.run_id)))
    )
      refresh();
  });

  useEffect(() => {
    setSelected(null);
    setAutoFocusTarget(null);
    setOpenTabs([]);
    tabScrollMemory.current = 0;
    setLoadedBookId(null);
    const savedSession = bookId ? loadWorkspaceSession(bookId) : null;
    editorViewsBookId.current = bookId;
    openTabKeys.current = new Set(savedSession?.tabs.map(documentKey));
    editorViews.current = savedSession?.views ?? {};
    setHistoryOpen(false);
    setPendingFilter("");
    setPendingStatus("pending");
    setReviewReturnBook(null);
    setRejectedChanges([]);
    setTrashFilter("");
    setSelectedTrash(null);
    setError("");
    if (!bookId) {
      setData(emptyData);
      setLoadedBookId(null);
      return;
    }
    let disposed = false;
    let running = false;
    let queued = false;
    let initialized = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const currentBookId = bookId;

    async function load() {
      if (running) {
        queued = true;
        return;
      }
      running = true;
      try {
        const [volumes, chapters, entries, folders, changes, trash] = await Promise.all([
          request(`/books/${currentBookId}/volumes`, z.array(volumeSchema)),
          request(`/books/${currentBookId}/chapters`, z.array(chapterSchema)),
          request(`/books/${currentBookId}/entries`, z.array(entrySchema)),
          request(`/books/${currentBookId}/folders`, z.array(entryFolderSchema)),
          request(`/books/${currentBookId}/pending-changes?status=pending`, z.array(pendingSchema)),
          request(`/books/${currentBookId}/trash`, trashSchema),
        ]);
        if (disposed) return;
        volumes.sort((a, b) => a.sort_order - b.sort_order);
        chapters.sort((a, b) => a.sort_order - b.sort_order);
        entries.sort((a, b) => a.sort_order - b.sort_order);
        folders.sort((a, b) => a.sort_order - b.sort_order);
        setData({
          volumes,
          chapters,
          entries,
          folders,
          changes,
          trashChapters: trash.chapters,
          trashEntries: trash.entries,
        });
        setLoadedBookId(currentBookId);
        const exists = (tab: Selection) =>
          tab.kind === "chapter"
            ? chapters.some((c) => c.id === tab.id)
            : entries.some((e) => e.id === tab.id);
        if (!initialized) {
          initialized = true;
          const restored = savedSession ? reconcileWorkspaceSession(savedSession, exists) : null;
          const requested = readWorkspaceLocation();
          const requestedDocument =
            requested.bookId === currentBookId && requested.document && exists(requested.document)
              ? requested.document
              : null;
          if (restored || requestedDocument) {
            const tabs = restored?.tabs ?? [];
            const selected = requestedDocument ?? restored?.selected ?? null;
            if (selected && !tabs.some((tab) => sameDocument(tab, selected))) tabs.push(selected);
            editorViews.current = restored?.views ?? {};
            setSelected(selected);
            setOpenTabs(tabs);
            return;
          }
          const activeRoute = routeRef.current;
          if (isEntryRoute(activeRoute)) {
            const targetKind = entryRouteConfig[activeRoute].kind;
            const firstEntry = entries.find((item) => item.kind === targetKind);
            if (firstEntry) {
              const initial: Selection = { kind: "entry", id: firstEntry.id };
              setSelected((cur) => cur ?? initial);
              setOpenTabs((cur) => (cur.length > 0 ? cur : [initial]));
            }
          } else {
            let lastId: string | null = null;
            try {
              lastId = localStorage.getItem(`inkwell:last-chapter:${currentBookId}`);
            } catch {
              /* Optional preference. */
            }
            const first =
              chapters.find((item) => item.id === lastId) ??
              chapters.find((item) => item.volume_id === null) ??
              volumes.flatMap((volume) =>
                chapters.filter((item) => item.volume_id === volume.id),
              )[0] ??
              chapters[0];
            if (first) {
              const initial: Selection = { kind: "chapter", id: first.id };
              setSelected((cur) => cur ?? initial);
              setOpenTabs((cur) => (cur.length > 0 ? cur : [initial]));
            }
          }
        } else {
          setOpenTabs((current) => current.filter(exists));
          setSelected((current) => (current && exists(current) ? current : null));
        }
      } catch (failure) {
        if (!disposed) setError(errorText(failure));
      } finally {
        running = false;
        if (queued && !disposed) {
          queued = false;
          schedule();
        }
      }
    }
    function schedule() {
      if (disposed) return;
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 60);
    }
    refreshRequest.current = schedule;
    void load();
    return () => {
      disposed = true;
      clearTimeout(timer);
      refreshRequest.current = () => undefined;
    };
  }, [bookId]);

  useEffect(() => {
    if (bookId && loadedBookId === bookId) {
      const keys = new Set(openTabs.map(documentKey));
      openTabKeys.current = keys;
      editorViews.current = Object.fromEntries(
        Object.entries(editorViews.current).filter(([key]) => keys.has(key)),
      );
      saveWorkspaceSession(bookId, {
        route: route === "shelf" ? (loadWorkspaceSession(bookId)?.route ?? "chapters") : route,
        tabs: openTabs,
        selected,
        views: editorViews.current,
      });
    }
  }, [bookId, loadedBookId, openTabs, selected, route]);

  useEffect(() => {
    if (route !== "shelf" && (!bookId || loadedBookId !== bookId)) return;
    const next = workspaceUrl({
      bookId,
      route,
      document: route === "shelf" ? null : selected,
    });
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== current) {
      if (lastWorkspaceUrl.current === null) {
        window.history.replaceState({ inkwellWorkspaceIndex: historyIndex.current }, "", next);
      } else {
        historyIndex.current += 1;
        window.history.pushState({ inkwellWorkspaceIndex: historyIndex.current }, "", next);
      }
    } else if (workspaceHistoryIndex(window.history.state) === null) {
      window.history.replaceState({ inkwellWorkspaceIndex: historyIndex.current }, "", next);
    }
    lastWorkspaceUrl.current = next;
  }, [bookId, loadedBookId, route, selected]);

  useEffect(() => {
    function restoreHistoryLocation(event: PopStateEvent) {
      if (revertingHistory.current) {
        const resume = revertingHistory.current;
        revertingHistory.current = null;
        resume();
        return;
      }
      const location = readWorkspaceLocation();
      const target = books.find((item) => item.id === location.bookId);
      const targetIndex = workspaceHistoryIndex(event.state);
      const delta = targetIndex === null ? 0 : targetIndex - historyIndex.current;
      if (beforeNavigate && !beforeNavigate()) {
        if (delta !== 0) {
          revertingHistory.current = () => {};
          window.history.go(-delta);
        } else if (lastWorkspaceUrl.current) {
          window.history.replaceState(
            { inkwellWorkspaceIndex: historyIndex.current },
            "",
            lastWorkspaceUrl.current,
          );
        }
        return;
      }
      if (editor.current?.dirty && !approvedHistory.current && delta !== 0) {
        revertingHistory.current = () => {
          void flushCurrentEditor()
            .then(() => {
              approvedHistory.current = true;
              window.history.go(delta);
            })
            .catch((failure: unknown) => setError(errorText(failure)));
        };
        window.history.go(-delta);
        return;
      }
      // Entries not created by this workspace have no replay index. Keep the draft
      // before following them instead of replacing an existing history entry.
      if (editor.current?.dirty && !approvedHistory.current && !editor.current.stash()) return;
      approvedHistory.current = false;
      historyIndex.current = targetIndex ?? historyIndex.current;
      const apply = () => {
        setSearchTarget(null);
        setAutoFocusTarget(null);
        onSearchOpenChange(false);
        if (location.route === "shelf" || !target) {
          onRouteChange("shelf");
        } else {
          if (target.id === bookId) {
            const document = location.document;
            const exists =
              document &&
              (document.kind === "chapter"
                ? data.chapters.some((item) => item.id === document.id)
                : data.entries.some((item) => item.id === document.id));
            setSelected(exists ? document : null);
            if (exists)
              setOpenTabs((tabs) =>
                tabs.some((tab) => sameDocument(tab, document)) ? tabs : [...tabs, document],
              );
          }
          onOpenBook(target, location.route);
        }
        // A history traversal must not create another entry.
        lastWorkspaceUrl.current = null;
      };
      void flushCurrentEditor()
        .then(apply)
        .catch((failure: unknown) => setError(errorText(failure)));
    }
    window.addEventListener("popstate", restoreHistoryLocation);
    return () => window.removeEventListener("popstate", restoreHistoryLocation);
  }, [
    bookId,
    books,
    data.chapters,
    data.entries,
    onOpenBook,
    onRouteChange,
    onSearchOpenChange,
    flushCurrentEditor,
    beforeNavigate,
  ]);

  useEffect(() => {
    if (bookId && selected?.kind === "chapter") {
      try {
        localStorage.setItem(`inkwell:last-chapter:${bookId}`, selected.id);
      } catch {
        /* Optional preference. */
      }
    }
  }, [bookId, selected]);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        interactive &&
        route !== "shelf" &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "k" &&
        bookId
      ) {
        event.preventDefault();
        if (!navigationBusy.current) onSearchOpenChange(!searchOpen);
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [bookId, searchOpen, onSearchOpenChange, interactive, route]);

  function navigate(action: () => void) {
    if (beforeNavigate && !beforeNavigate()) return;
    if (navigationBusy.current) return;
    navigationBusy.current = true;
    void flushCurrentEditor()
      .then(() => {
        setSearchTarget(null);
        action();
      })
      .catch((failure: unknown) => setError(errorText(failure)))
      .finally(() => {
        navigationBusy.current = false;
      });
  }

  function targetRouteFor(selection: Selection): BookRoute {
    if (selection.kind === "chapter") return "chapters";
    const found = data.entries.find((item) => item.id === selection.id);
    return found ? routeForEntryKind(found.kind) : "notes";
  }

  function activateDocument(selection: Selection, targetRoute: BookRoute) {
    setOpenTabs((prev) =>
      prev.some((tab) => sameDocument(tab, selection)) ? prev : [...prev, selection],
    );
    setAutoFocusTarget(null);
    setSelected(selection);
    onRouteChange(targetRoute);
  }

  function choose(selection: Selection, explicitRoute?: BookRoute, beforeActivate?: () => void) {
    const targetRoute = explicitRoute ?? targetRouteFor(selection);
    if (selected?.id === selection.id && selected.kind === selection.kind) {
      setSearchTarget(null);
      beforeActivate?.();
      onRouteChange(targetRoute);
      return;
    }
    navigate(() => {
      setSearchTarget(null);
      beforeActivate?.();
      activateDocument(selection, targetRoute);
    });
  }

  async function openSearchResult(hit: SearchHit, destination: SearchDestination) {
    if (navigationBusy.current) throw new Error("正在切换文档，请稍后再试。");
    navigationBusy.current = true;
    try {
      await flushCurrentEditor();
      const selection: Selection = { kind: hit.target_type, id: hit.target_id };
      const document =
        selection.kind === "chapter"
          ? data.chapters.find((item) => item.id === selection.id)
          : data.entries.find((item) => item.id === selection.id);
      if (!document) throw new Error("该文档已不存在，请重新搜索。");
      if (document.updated_at !== hit.updated_at) {
        throw new Error("该文档已更新，请重新搜索。");
      }
      const sourceContent = destination.field === "body" ? document.content : undefined;
      setSearchTarget({
        document: selection,
        navigation: {
          ...destination,
          sourceContent,
          requestId: ++searchRequest.current,
        },
      });
      activateDocument(selection, targetRouteFor(selection));
    } finally {
      navigationBusy.current = false;
    }
  }

  function reorderTab(key: string, beforeKey: string | null) {
    setOpenTabs((tabs) => {
      const from = tabs.findIndex((tab) => documentKey(tab) === key);
      const before =
        beforeKey === null ? tabs.length : tabs.findIndex((tab) => documentKey(tab) === beforeKey);
      const moving = tabs[from];
      if (!moving || before < 0 || before === from || before === from + 1) return tabs;
      const next = tabs.filter((_, index) => index !== from);
      next.splice(from < before ? before - 1 : before, 0, moving);
      return next;
    });
  }

  function closeTabs(tab: Selection, action: TabCloseAction) {
    const targetIndex = openTabs.findIndex((item) => sameDocument(item, tab));
    const remaining = openTabs.filter((item, index) => {
      if (action === "all") return false;
      if (action === "others") return sameDocument(item, tab);
      if (action === "right") return index <= targetIndex;
      return !sameDocument(item, tab);
    });
    const closesSelected =
      selected !== null && !remaining.some((item) => sameDocument(item, selected));
    const apply = () => {
      setOpenTabs(remaining);
      const remainingKeys = new Set(remaining.map(documentKey));
      openTabKeys.current = remainingKeys;
      editorViews.current = Object.fromEntries(
        Object.entries(editorViews.current).filter(([key]) => remainingKeys.has(key)),
      );
      if (closesSelected) {
        const selectedIndex = openTabs.findIndex((item) => sameDocument(item, selected));
        const next = remaining[Math.min(selectedIndex, remaining.length - 1)] ?? null;
        setAutoFocusTarget(null);
        setSelected(next);
        if (next) onRouteChange(targetRouteFor(next));
      }
    };
    navigate(apply);
  }

  function switchRoute(next: AppRoute) {
    if (beforeNavigate && !beforeNavigate()) return;
    if (next === "shelf") {
      navigate(() => onRouteChange("shelf"));
      return;
    }
    if (!bookId) return;
    setSidebarCollapsed(false);
    if (next === "chapters") {
      if (selected?.kind === "chapter") {
        onRouteChange("chapters");
        return;
      }
      const firstChapter =
        data.chapters.find((c) => c.volume_id === null) ??
        data.volumes.flatMap((v) => data.chapters.filter((c) => c.volume_id === v.id))[0] ??
        data.chapters[0];
      if (firstChapter) choose({ kind: "chapter", id: firstChapter.id }, "chapters");
      else
        navigate(() => {
          setAutoFocusTarget(null);
          setSelected(null);
          onRouteChange("chapters");
        });
      return;
    }
    if (isEntryRoute(next)) {
      const targetKind = entryRouteConfig[next].kind;
      const currentEntry =
        selected?.kind === "entry" ? data.entries.find((e) => e.id === selected.id) : undefined;
      if (currentEntry && currentEntry.kind === targetKind) {
        onRouteChange(next);
        return;
      }
      const firstEntry =
        data.entries.find((item) => item.kind === targetKind && !item.category.trim()) ??
        data.entries.find((item) => item.kind === targetKind);
      if (firstEntry) choose({ kind: "entry", id: firstEntry.id }, next);
      else
        navigate(() => {
          setAutoFocusTarget(null);
          setSelected(null);
          onRouteChange(next);
        });
      return;
    }
    navigate(() => onRouteChange(next));
  }

  async function mutate(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
      refresh();
      return true;
    } catch (failure) {
      setError(errorText(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function createChapterDirect(volumeId: string | null = null) {
    if (!bookId || busy) return;
    navigate(() => {
      void (async () => {
        const siblings = data.chapters.filter((item) => item.volume_id === volumeId);
        const sortOrder =
          volumeId === null
            ? siblings.length > 0
              ? Math.min(...siblings.map((c) => c.sort_order)) - 1
              : 0
            : siblings.length > 0
              ? Math.max(...siblings.map((c) => c.sort_order)) + 1
              : 0;
        setBusy(true);
        setError("");
        try {
          const created = await request(`/books/${bookId}/chapters`, chapterSchema, {
            method: "POST",
            body: {
              title: "新章节",
              volume_id: volumeId,
              sort_order: sortOrder,
            },
          });
          await flushCurrentEditor();
          if (volumeId) {
            setCollapsedGroups((cur) => ({
              ...cur,
              [`volume:${volumeId}`]: false,
            }));
          }
          setData((cur) => ({
            ...cur,
            chapters: [...cur.chapters, created].sort((a, b) => a.sort_order - b.sort_order),
          }));
          const nextSel: Selection = { kind: "chapter", id: created.id };
          setOpenTabs((prev) =>
            prev.some((tab) => tab.kind === nextSel.kind && tab.id === nextSel.id)
              ? prev
              : [...prev, nextSel],
          );
          setSelected(nextSel);
          setAutoFocusTarget(nextSel);
          onRouteChange("chapters");
          refresh();
        } catch (failure) {
          setError(errorText(failure));
        } finally {
          setBusy(false);
        }
      })();
    });
  }

  function createEntryDirect(kind: EntryKind, category = "") {
    if (!bookId || busy) return;
    const cleanCat = category.trim();
    const targetRoute = routeForEntryKind(kind);
    const cfg = entryRouteConfig[targetRoute];
    navigate(() => {
      void (async () => {
        const siblings = data.entries.filter(
          (item) => item.kind === kind && item.category.trim() === cleanCat,
        );
        const sortOrder =
          cleanCat === ""
            ? siblings.length > 0
              ? Math.min(...siblings.map((e) => e.sort_order)) - 1
              : 0
            : siblings.length > 0
              ? Math.max(...siblings.map((e) => e.sort_order)) + 1
              : 0;
        setBusy(true);
        setError("");
        try {
          const created = await request(`/books/${bookId}/entries`, entrySchema, {
            method: "POST",
            body: {
              title: cfg.newTitle,
              kind,
              category: cleanCat,
              visibility: "local",
              sort_order: sortOrder,
            },
          });
          await flushCurrentEditor();
          if (cleanCat) {
            setCollapsedGroups((cur) => ({
              ...cur,
              [`folder:${kind}:${cleanCat}`]: false,
            }));
          }
          setData((cur) => ({
            ...cur,
            entries: [...cur.entries, created].sort((a, b) => a.sort_order - b.sort_order),
          }));
          const nextSel: Selection = { kind: "entry", id: created.id };
          setOpenTabs((prev) =>
            prev.some((tab) => tab.kind === nextSel.kind && tab.id === nextSel.id)
              ? prev
              : [...prev, nextSel],
          );
          setSelected(nextSel);
          setAutoFocusTarget(nextSel);
          onRouteChange(targetRoute);
          refresh();
        } catch (failure) {
          setError(errorText(failure));
        } finally {
          setBusy(false);
        }
      })();
    });
  }

  async function submitGroupForm() {
    if (!groupForm || !groupForm.title.trim() || !bookId) return;
    const snapshot = groupForm;
    const ok = await mutate(async () => {
      if (snapshot.target === "volume") {
        const url = snapshot.id ? `/volumes/${snapshot.id}` : `/books/${bookId}/volumes`;
        await request(url, volumeSchema, {
          method: snapshot.id ? "PATCH" : "POST",
          body: {
            title: snapshot.title.trim(),
            description: snapshot.description.trim(),
            ...(snapshot.id ? {} : { sort_order: data.volumes.length }),
          },
        });
      } else {
        const kind = snapshot.entryKind ?? "note";
        const url = snapshot.id ? `/folders/${snapshot.id}` : `/books/${bookId}/folders`;
        await request(url, entryFolderSchema, {
          method: snapshot.id ? "PATCH" : "POST",
          body: snapshot.id
            ? {
                title: snapshot.title.trim(),
                description: snapshot.description.trim(),
              }
            : {
                kind,
                title: snapshot.title.trim(),
                description: snapshot.description.trim(),
                sort_order: data.folders.filter((f) => f.kind === kind).length,
              },
        });
      }
    });
    if (ok) setGroupForm(null);
  }

  async function submitRenameForm() {
    if (!renameForm || !renameForm.title.trim()) return;
    const snapshot = renameForm;
    const ok = await mutate(async () => {
      await flushCreativeDocuments(bookId ?? undefined, [
        `${bookId}:${snapshot.target}:${snapshot.id}`,
      ]);
      if (snapshot.target === "chapter") {
        const renamed = await request(`/chapters/${snapshot.id}`, chapterSchema, {
          method: "PATCH",
          body: { title: snapshot.title.trim() },
        });
        setData((current) => ({
          ...current,
          chapters: current.chapters.map((item) => (item.id === renamed.id ? renamed : item)),
        }));
      } else {
        const renamed = await request(`/entries/${snapshot.id}`, entrySchema, {
          method: "PATCH",
          body: { title: snapshot.title.trim() },
        });
        setData((current) => ({
          ...current,
          entries: current.entries.map((item) => (item.id === renamed.id ? renamed : item)),
        }));
      }
    });
    if (ok) setRenameForm(null);
  }

  async function reorderVolumes(id: string, direction: number) {
    const items = data.volumes;
    const index = items.findIndex((item) => item.id === id);
    const target = index + direction;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    const current = next[index];
    const other = next[target];
    if (!current || !other) return;
    next[index] = other;
    next[target] = current;
    await mutate(() =>
      Promise.all(
        next.map((item, order) =>
          request(`/volumes/${item.id}`, volumeSchema, {
            method: "PATCH",
            body: { sort_order: order },
          }),
        ),
      ),
    );
  }

  async function reorderFolders(kind: EntryKind, id: string, direction: number) {
    const items = data.folders.filter((f) => f.kind === kind);
    const index = items.findIndex((item) => item.id === id);
    const target = index + direction;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    const current = next[index];
    const other = next[target];
    if (!current || !other) return;
    next[index] = other;
    next[target] = current;
    await mutate(() =>
      Promise.all(
        next.map((item, order) =>
          request(`/folders/${item.id}`, entryFolderSchema, {
            method: "PATCH",
            body: { sort_order: order },
          }),
        ),
      ),
    );
  }

  async function toggleEntryVisibility(item: Entry) {
    const next = item.visibility === "local" ? "global" : "local";
    setData((cur) => ({
      ...cur,
      entries: cur.entries.map((entry) =>
        entry.id === item.id ? { ...entry, visibility: next } : entry,
      ),
    }));
    const ok = await mutate(() =>
      request(`/entries/${item.id}`, entrySchema, {
        method: "PATCH",
        body: { visibility: next },
      }),
    );
    if (!ok) refresh();
  }

  async function moveEntry(item: Entry, nextKind: EntryKind, nextCategory: string) {
    const cleanCategory = nextCategory.trim();
    if (item.kind === nextKind && item.category.trim() === cleanCategory) return true;
    return mutate(() =>
      request(`/entries/${item.id}`, entrySchema, {
        method: "PATCH",
        body: { kind: nextKind, category: cleanCategory },
      }),
    );
  }

  async function moveChapterToVolume(item: Chapter, nextVolumeId: string | null) {
    if (item.volume_id === nextVolumeId) return;
    await mutate(() =>
      request(`/chapters/${item.id}`, chapterSchema, {
        method: "PATCH",
        body: { volume_id: nextVolumeId },
      }),
    );
  }

  async function dropEntryOnEntry(dragId: string, target: Entry) {
    if (dragId === target.id) return;
    const dragged = data.entries.find((item) => item.id === dragId);
    if (!dragged) return;
    const targetCategory = target.category.trim();
    const bucket = data.entries.filter(
      (item) =>
        item.id !== dragId && item.kind === target.kind && item.category.trim() === targetCategory,
    );
    const targetIndex = bucket.findIndex((item) => item.id === target.id);
    const insertAt = targetIndex >= 0 ? targetIndex : bucket.length;
    const updatedDragged: Entry = {
      ...dragged,
      kind: target.kind,
      category: targetCategory,
    };
    bucket.splice(insertAt, 0, updatedDragged);
    await mutate(() =>
      Promise.all(
        bucket.map((item, order) =>
          request(`/entries/${item.id}`, entrySchema, {
            method: "PATCH",
            body:
              item.id === dragId
                ? {
                    kind: target.kind,
                    category: targetCategory,
                    sort_order: order,
                  }
                : { sort_order: order },
          }),
        ),
      ),
    );
  }

  async function dropChapterOnChapter(dragId: string, target: Chapter) {
    if (dragId === target.id) return;
    const dragged = data.chapters.find((item) => item.id === dragId);
    if (!dragged) return;
    const bucket = data.chapters.filter(
      (item) => item.id !== dragId && item.volume_id === target.volume_id,
    );
    const targetIndex = bucket.findIndex((item) => item.id === target.id);
    const insertAt = targetIndex >= 0 ? targetIndex : bucket.length;
    bucket.splice(insertAt, 0, { ...dragged, volume_id: target.volume_id });
    await mutate(() =>
      Promise.all(
        bucket.map((item, order) =>
          request(`/chapters/${item.id}`, chapterSchema, {
            method: "PATCH",
            body:
              item.id === dragId
                ? { volume_id: target.volume_id, sort_order: order }
                : { sort_order: order },
          }),
        ),
      ),
    );
  }

  async function restoreTrashItem(target: TrashTarget) {
    if (!bookId) return;
    const ok = await mutate(() =>
      request(`/books/${bookId}/trash/restore`, z.union([chapterSchema, entrySchema]), {
        method: "POST",
        body: { target_type: target.kind, target_id: target.id },
      }),
    );
    if (ok && selectedTrash?.kind === target.kind && selectedTrash.id === target.id) {
      setSelectedTrash(null);
    }
  }

  async function confirmPurgeTrash() {
    if (!bookId || !trashConfirm) return;
    const ok = await mutate(async () => {
      if (trashConfirm === "empty") {
        await remove(`/books/${bookId}/trash`);
        setSelectedTrash(null);
      } else {
        await remove(`/books/${bookId}/trash/${trashConfirm.kind}/${trashConfirm.id}`);
        if (selectedTrash?.kind === trashConfirm.kind && selectedTrash.id === trashConfirm.id) {
          setSelectedTrash(null);
        }
      }
    });
    if (ok) setTrashConfirm(null);
  }

  const loaded = bookId !== null && loadedBookId === bookId;
  const chapter =
    selected?.kind === "chapter"
      ? data.chapters.find((item) => item.id === selected.id)
      : undefined;
  const entry =
    selected?.kind === "entry" ? data.entries.find((item) => item.id === selected.id) : undefined;
  const documentValue = chapter ?? entry ?? null;

  async function save(value: DocumentValue, baseline: DocumentValue, mode: DocumentSaveMode) {
    if (!selected || !bookId) return;
    if (selected.kind === "chapter") {
      const updated = await saveCreativeDocument(
        bookId,
        "chapter",
        selected.id,
        value,
        baseline,
        mode,
      );
      setData((cur) => ({
        ...cur,
        chapters: cur.chapters.map((item) => (item.id === updated.id ? updated : item)),
      }));
    } else {
      const updated = await saveCreativeDocument(
        bookId,
        "entry",
        selected.id,
        value,
        baseline,
        mode,
      );
      setData((cur) => ({
        ...cur,
        entries: cur.entries.map((item) => (item.id === updated.id ? updated : item)),
      }));
    }
  }

  function renderChapterMenuItems(item: Chapter) {
    return (
      <>
        <MenuSub label="移动到分卷" icon={<FolderInput size={14} />}>
          <MenuItem onSelect={() => void moveChapterToVolume(item, null)}>
            <Check size={13} className={item.volume_id === null ? "opacity-100" : "opacity-0"} />
            不分卷
          </MenuItem>
          {data.volumes.map((volume) => (
            <MenuItem key={volume.id} onSelect={() => void moveChapterToVolume(item, volume.id)}>
              <Check
                size={13}
                className={item.volume_id === volume.id ? "opacity-100" : "opacity-0"}
              />
              {volume.title}
            </MenuItem>
          ))}
        </MenuSub>
        <MenuItem
          onSelect={() => setRenameForm({ target: "chapter", id: item.id, title: item.title })}
        >
          <Pencil size={14} />
          重命名
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          onSelect={() =>
            setDeletion({
              path: `/chapters/${item.id}`,
              title: item.title,
              id: item.id,
              kind: "chapter",
            })
          }
        >
          <Trash2 size={14} />
          删除
        </MenuItem>
      </>
    );
  }

  function renderEntryMenuItems(item: Entry) {
    const foldersInKind = data.folders.filter((f) => f.kind === item.kind);
    return (
      <>
        <MenuSub label="移动到…" icon={<FolderInput size={14} />}>
          {foldersInKind.map((folder) => (
            <MenuItem
              key={folder.id}
              onSelect={() => void moveEntry(item, item.kind, folder.title)}
            >
              <Check
                size={13}
                className={item.category.trim() === folder.title ? "opacity-100" : "opacity-0"}
              />
              {folder.title}
            </MenuItem>
          ))}
          {item.category.trim() && (
            <MenuItem onSelect={() => void moveEntry(item, item.kind, "")}>
              <Folder size={13} />
              移出文件夹
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem onSelect={() => setFolderPrompt({ entryId: item.id, title: "" })}>
            <FolderPlus size={13} />
            新建文件夹…
          </MenuItem>
          <MenuSeparator />
          {entryKinds
            .filter((option) => option.value !== item.kind)
            .map((option) => (
              <MenuItem key={option.value} onSelect={() => void moveEntry(item, option.value, "")}>
                移至{option.label}
              </MenuItem>
            ))}
        </MenuSub>
        <MenuItem
          onSelect={() => setRenameForm({ target: "entry", id: item.id, title: item.title })}
        >
          <Pencil size={14} />
          重命名
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          onSelect={() =>
            setDeletion({
              path: `/entries/${item.id}`,
              title: item.title,
              id: item.id,
              kind: "entry",
            })
          }
        >
          <Trash2 size={14} />
          删除
        </MenuItem>
      </>
    );
  }

  function renderFolderMenuItems(
    folder: EntryFolder,
    kind: EntryKind,
    index: number,
    total: number,
    includeCreate = false,
  ) {
    const cfg = entryRouteConfig[routeForEntryKind(kind)];
    return (
      <>
        {includeCreate && (
          <>
            <MenuItem onSelect={() => createEntryDirect(kind, folder.title)}>
              <FilePlus2 size={14} />
              新建{cfg.itemLabel}
            </MenuItem>
            <MenuSeparator />
          </>
        )}
        <MenuItem
          onSelect={() =>
            setGroupForm({
              target: "folder",
              id: folder.id,
              entryKind: kind,
              title: folder.title,
              description: folder.description,
            })
          }
        >
          <Pencil size={14} />
          编辑名称与副标题
        </MenuItem>
        <MenuItem
          disabled={busy || index === 0}
          onSelect={() => void reorderFolders(kind, folder.id, -1)}
        >
          <ArrowUp size={14} />
          上移
        </MenuItem>
        <MenuItem
          disabled={busy || index === total - 1}
          onSelect={() => void reorderFolders(kind, folder.id, 1)}
        >
          <ArrowDown size={14} />
          下移
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          danger
          onSelect={() =>
            setDeletion({
              path: `/folders/${folder.id}`,
              title: folder.title,
              id: folder.id,
              kind: "folder",
            })
          }
        >
          <Trash2 size={14} />
          删除文件夹
        </MenuItem>
      </>
    );
  }

  function renderVolumeMenuItems(
    volume: Volume,
    index: number,
    total: number,
    includeCreate = false,
  ) {
    return (
      <>
        {includeCreate && (
          <>
            <MenuItem onSelect={() => createChapterDirect(volume.id)}>
              <FilePlus2 size={14} />
              新建章节
            </MenuItem>
            <MenuSeparator />
          </>
        )}
        <MenuItem
          onSelect={() =>
            setGroupForm({
              target: "volume",
              id: volume.id,
              title: volume.title,
              description: volume.description,
            })
          }
        >
          <Pencil size={14} />
          编辑名称与副标题
        </MenuItem>
        <MenuItem
          disabled={busy || index === 0}
          onSelect={() => void reorderVolumes(volume.id, -1)}
        >
          <ArrowUp size={14} />
          上移
        </MenuItem>
        <MenuItem
          disabled={busy || index === total - 1}
          onSelect={() => void reorderVolumes(volume.id, 1)}
        >
          <ArrowDown size={14} />
          下移
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          danger
          onSelect={() =>
            setDeletion({
              path: `/volumes/${volume.id}`,
              title: volume.title,
              id: volume.id,
              kind: "volume",
            })
          }
        >
          <Trash2 size={14} />
          删除
        </MenuItem>
      </>
    );
  }

  useEffect(() => {
    if (!bookId || route !== "pending" || pendingStatus !== "rejected") return;
    const controller = new AbortController();
    setRejectedLoading(true);
    setRejectedError("");
    void request(`/books/${bookId}/pending-changes?status=rejected`, z.array(pendingSchema), {
      signal: controller.signal,
    })
      .then((items) => {
        if (!controller.signal.aborted) setRejectedChanges(items);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setRejectedError(errorText(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setRejectedLoading(false);
      });
    return () => controller.abort();
  }, [bookId, route, pendingStatus, reviewRefresh]);

  function reviewChanged(change?: PendingChange) {
    if (editorViewsBookId.current !== bookId || (change && change.book_id !== bookId)) return;
    if (change) {
      setData((current) => ({
        ...current,
        changes:
          change.status === "pending"
            ? [...current.changes.filter((item) => item.id !== change.id), change]
            : current.changes.filter((item) => item.id !== change.id),
      }));
      setRejectedChanges((current) =>
        change.status === "rejected"
          ? [...current.filter((item) => item.id !== change.id), change]
          : current.filter((item) => item.id !== change.id),
      );
      if (change.status === "pending") {
        setPendingStatus("pending");
        setPendingFilter("");
        setFocusPending(change.id);
      }
    }
    setReviewRefresh((value) => value + 1);
    refresh();
  }

  const visiblePending = useMemo(() => {
    const q = pendingFilter.trim().toLowerCase();
    const filtered = (pendingStatus === "pending" ? data.changes : rejectedChanges).filter(
      (change) =>
        !q ||
        change.title.toLowerCase().includes(q) ||
        change.after_content.toLowerCase().includes(q),
    );
    filtered.sort((a, b) => {
      const ta = a.created_at ?? "";
      const tb = b.created_at ?? "";
      return pendingSort === "newest" ? tb.localeCompare(ta) : ta.localeCompare(tb);
    });
    return filtered;
  }, [data.changes, rejectedChanges, pendingStatus, pendingFilter, pendingSort]);

  const currentPending =
    visiblePending.find((change) => change.id === focusPending) ?? visiblePending[0];

  const trashItems = useMemo(() => {
    const combined = [
      ...data.trashChapters.map((c) => ({
        kind: "chapter" as const,
        id: c.id,
        title: c.title,
        content: c.content,
        kindLabel: "章节",
        deletedAt: c.deleted_at ?? c.updated_at,
      })),
      ...data.trashEntries.map((e) => ({
        kind: "entry" as const,
        id: e.id,
        title: e.title,
        content: e.content,
        kindLabel: entryKindLabel(e.kind),
        deletedAt: e.deleted_at ?? e.updated_at,
      })),
    ];
    combined.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
    const q = trashFilter.trim().toLowerCase();
    return q
      ? combined.filter(
          (item) => item.title.toLowerCase().includes(q) || item.content.toLowerCase().includes(q),
        )
      : combined;
  }, [data.trashChapters, data.trashEntries, trashFilter]);

  const activeTrashItem =
    trashItems.find((item) => item.kind === selectedTrash?.kind && item.id === selectedTrash.id) ??
    trashItems[0] ??
    null;

  const trashTotalCount = data.trashChapters.length + data.trashEntries.length;
  const reviewReturn = bookId !== null && reviewReturnBook === bookId;

  const currentDocPending = useMemo(
    () =>
      selected
        ? data.changes.filter(
            (change) => change.target_type === selected.kind && change.target_id === selected.id,
          )
        : [],
    [data.changes, selected],
  );

  const currentDocument: ChatDocument | null = useMemo(() => {
    if (!editing || !selected) return null;
    if (selected.kind === "chapter") {
      const ch = data.chapters.find((item) => item.id === selected.id);
      if (!ch) return null;
      return {
        targetType: "chapter",
        targetId: ch.id,
        title: ch.title,
        label: "章节",
      };
    }
    const en = data.entries.find((item) => item.id === selected.id);
    if (!en) return null;
    return {
      targetType: "entry",
      targetId: en.id,
      title: en.title,
      label: entryKindLabel(en.kind),
      visibility: en.visibility,
    };
  }, [editing, selected, data.chapters, data.entries]);

  return (
    <WorkspaceLayout
      layout={layout}
      ready={loaded || !!error}
      rail={
        route !== "shelf" && (
          <ActivityRail
            route={route}
            pendingCount={data.changes.length}
            trashCount={trashTotalCount}
            onRouteChange={switchRoute}
            searchOpen={searchOpen}
            onSearch={() => onSearchOpenChange(true)}
            bookSettingsActive={!!settingsPage && !globalSettingsActive}
            globalSettingsActive={globalSettingsActive}
            onBookSettings={book ? () => navigate(() => onEditBook(book)) : undefined}
            onSettings={() => navigate(onSettings)}
          />
        )
      }
      directory={
        <ItemBrowser title={book?.title}>
          <DocumentDirectory
            bookId={bookId}
            route={route}
            data={data}
            selected={selected}
            loaded={loaded}
            busy={busy}
            collapsedGroups={collapsedGroups}
            setCollapsedGroups={setCollapsedGroups}
            setGroupForm={setGroupForm}
            setDirMenu={setDirMenu}
            choose={choose}
            createChapterDirect={createChapterDirect}
            createEntryDirect={createEntryDirect}
            moveEntry={moveEntry}
            moveChapterToVolume={moveChapterToVolume}
            dropEntryOnEntry={dropEntryOnEntry}
            dropChapterOnChapter={dropChapterOnChapter}
            toggleEntryVisibility={toggleEntryVisibility}
            renderChapterMenuItems={renderChapterMenuItems}
            renderEntryMenuItems={renderEntryMenuItems}
            renderFolderMenuItems={renderFolderMenuItems}
            renderVolumeMenuItems={renderVolumeMenuItems}
          />
          <div
            ref={setSessionSidebar}
            hidden={route !== "discussion"}
            className="session-sidebar-target"
          />

          {route === "pending" && !settingsPage && (
            <>
              <DirectoryToolbar
                searchValue={pendingFilter}
                onSearchChange={setPendingFilter}
                searchLabel="筛选待审变更"
                searchPlaceholder="筛选待审变更…"
                badge={
                  data.changes.length > 0 ? (
                    <span className="directory-toolbar-badge">{data.changes.length}</span>
                  ) : null
                }
                more={
                  <Menu label="待审变更排序" iconOnly size="toolbar-icon">
                    <MenuItem onSelect={() => setPendingSort("newest")}>
                      <Check
                        size={14}
                        className={pendingSort === "newest" ? "opacity-100" : "opacity-0"}
                      />
                      最新优先
                    </MenuItem>
                    <MenuItem onSelect={() => setPendingSort("oldest")}>
                      <Check
                        size={14}
                        className={pendingSort === "oldest" ? "opacity-100" : "opacity-0"}
                      />
                      最旧优先
                    </MenuItem>
                  </Menu>
                }
              />
              {visiblePending.map((change) => (
                <BrowserItem
                  key={change.id}
                  selected={currentPending?.id === change.id}
                  title={change.title || "正文变更"}
                  meta={
                    <>
                      {change.action === "create"
                        ? "新增"
                        : change.action === "delete"
                          ? "删除"
                          : "修改"}
                      {" · "}
                      {change.target_type === "chapter" ? "章节" : "设定"}
                      {change.created_at ? ` · ${formatRelativeTime(change.created_at)}` : ""}
                    </>
                  }
                  onActivate={() => setFocusPending(change.id)}
                />
              ))}
              {visiblePending.length === 0 && (
                <p className="directory-empty">
                  {pendingStatus === "rejected" ? "暂无已拒绝建议" : "暂无待审变更"}
                </p>
              )}
            </>
          )}

          {route === "trash" && (
            <>
              <DirectoryToolbar
                searchValue={trashFilter}
                onSearchChange={setTrashFilter}
                searchLabel="筛选回收站"
                searchPlaceholder="筛选回收站…"
                more={
                  <Menu label="回收站操作" iconOnly size="toolbar-icon">
                    <MenuItem
                      danger
                      disabled={busy || trashTotalCount === 0}
                      onSelect={() => setTrashConfirm("empty")}
                    >
                      <Trash2 size={14} />
                      清空回收站
                    </MenuItem>
                  </Menu>
                }
              />
              {trashItems.map((item) => {
                const isSelected =
                  activeTrashItem?.kind === item.kind && activeTrashItem.id === item.id;
                const deletedTime = formatRelativeTime(item.deletedAt);
                return (
                  <BrowserItem
                    key={`${item.kind}:${item.id}`}
                    className="trash-row"
                    selected={isSelected}
                    title={item.title || "无标题"}
                    meta={`${item.kindLabel}${deletedTime ? ` · 删除于 ${deletedTime}` : ""}`}
                    onActivate={() => setSelectedTrash({ kind: item.kind, id: item.id })}
                    actions={
                      <div className="directory-actions">
                        <Button
                          variant="ghost"
                          size="small-icon"
                          title="还原"
                          aria-label={`还原 ${item.title}`}
                          disabled={busy}
                          onClick={() =>
                            void restoreTrashItem({
                              kind: item.kind,
                              id: item.id,
                              title: item.title,
                            })
                          }
                        >
                          <RotateCcw size={14} />
                        </Button>
                      </div>
                    }
                  />
                );
              })}
              {trashItems.length === 0 && <p className="directory-empty">回收站为空</p>}
            </>
          )}
        </ItemBrowser>
      }
      main={
        <>
          <Alert>{error}</Alert>
          {settingsPage}

          {editing && !settingsPage && (
            <div className="document-content">
              {loaded && documentValue && selected && bookId ? (
                <>
                  <PaperSurface documentKey={documentKey(selected)} />
                  <Editor
                    key={`${selected.kind}:${selected.id}`}
                    documentKey={`${bookId}:${selected.kind}:${selected.id}`}
                    onDirtyChange={setEditorDirty}
                    searchNavigation={
                      searchTarget && sameDocument(searchTarget.document, selected)
                        ? searchTarget.navigation
                        : undefined
                    }
                    tabsBar={
                      openTabs.length > 0 ? (
                        <DocumentTabs
                          scrollMemory={tabScrollMemory}
                          tabs={openTabs.flatMap((tab) => {
                            const item = (
                              tab.kind === "chapter" ? data.chapters : data.entries
                            ).find((item) => item.id === tab.id);
                            if (!item) return [];
                            const active = sameDocument(selected, tab);
                            const tabEntry =
                              tab.kind === "entry"
                                ? data.entries.find((item) => item.id === tab.id)
                                : undefined;
                            return [
                              {
                                key: documentKey(tab),
                                title: item.title,
                                dirty: active
                                  ? editorDirty
                                  : dirtyDrafts.has(`${bookId}:${tab.kind}:${tab.id}`),
                                icon: docIcon(
                                  tab.kind === "chapter" ? "chapter" : (tabEntry?.kind ?? "note"),
                                ),
                              },
                            ];
                          })}
                          activeKey={selected ? documentKey(selected) : null}
                          onActivate={(key) => {
                            const tab = openTabs.find((tab) => documentKey(tab) === key);
                            if (tab) choose(tab);
                          }}
                          onClose={(key, action) => {
                            const tab = openTabs.find((tab) => documentKey(tab) === key);
                            if (tab) closeTabs(tab, action);
                          }}
                          onReorder={reorderTab}
                        />
                      ) : undefined
                    }
                    viewState={
                      editorViews.current[documentKey(selected)] ?? DEFAULT_EDITOR_VIEW_STATE
                    }
                    onViewStateChange={(view) => {
                      if (
                        editorViewsBookId.current !== bookId ||
                        !openTabKeys.current.has(documentKey(selected))
                      )
                        return;
                      editorViews.current[documentKey(selected)] = view;
                      saveWorkspaceSession(bookId, {
                        route,
                        tabs: openTabs,
                        selected,
                        views: editorViews.current,
                      });
                    }}
                    value={documentValue}
                    kind={
                      selected.kind === "chapter" ? "章节" : entryKindLabel(entry?.kind ?? "note")
                    }
                    onSave={save}
                    onHistory={() => navigate(() => setHistoryOpen(true))}
                    pendingCount={currentDocPending.length}
                    onOpenPending={() => {
                      setPendingStatus("pending");
                      setPendingFilter("");
                      const first = currentDocPending[0];
                      if (first) setFocusPending(first.id);
                      navigate(() => onRouteChange("pending"));
                      setSidebarCollapsed(false);
                    }}
                    onQuoteSelection={({ selectedText, startLine, endLine }) => {
                      if (!bookId) return;
                      setCompanionOpen(true);
                      setPendingExcerpt({
                        bookId,
                        seq: ++excerptSeqRef.current,
                        item: {
                          targetType: selected.kind,
                          targetId: selected.id,
                          title: documentValue.title,
                          label:
                            selected.kind === "chapter"
                              ? "章节"
                              : entryKindLabel(entry?.kind ?? "note"),
                          selectedText,
                          startLine,
                          endLine,
                        },
                      });
                    }}
                    ref={editor}
                    active={editing}
                    autoFocusTitle={
                      autoFocusTarget?.kind === selected.kind && autoFocusTarget.id === selected.id
                    }
                    toolbarStart={
                      <>
                        {sidebarToggle}
                        {reviewReturn && (
                          <Button
                            variant="ghost"
                            size="icon"
                            title="返回待审变更"
                            aria-label="返回待审变更"
                            onClick={() =>
                              navigate(() => {
                                setReviewReturnBook(null);
                                onRouteChange("pending");
                              })
                            }
                          >
                            <ArrowLeft size={15} />
                          </Button>
                        )}
                      </>
                    }
                    toolbarEnd={companionToggle}
                  />
                  <RevisionDialog
                    open={historyOpen}
                    onOpenChange={setHistoryOpen}
                    bookId={bookId}
                    targetType={selected.kind}
                    targetId={selected.id}
                    currentTitle={documentValue.title}
                    currentContent={documentValue.content}
                    onRestored={(restored) => {
                      setData((current) =>
                        "volume_id" in restored
                          ? {
                              ...current,
                              chapters: current.chapters.map((item) =>
                                item.id === restored.id ? restored : item,
                              ),
                            }
                          : {
                              ...current,
                              entries: current.entries.map((item) =>
                                item.id === restored.id ? restored : item,
                              ),
                            },
                      );
                      refresh();
                    }}
                  />
                </>
              ) : (
                <>
                  <div className="panel-toolbar">
                    {sidebarToggle}
                    {companionToggle}
                  </div>
                  <EmptyState
                    title={
                      loaded
                        ? isEntryRoute(route)
                          ? entryRouteConfig[route].emptyTitle
                          : "暂无章节"
                        : "正在载入"
                    }
                  >
                    {loaded && (
                      <Button
                        onClick={() =>
                          isEntryRoute(route)
                            ? createEntryDirect(entryRouteConfig[route].kind, "")
                            : createChapterDirect(null)
                        }
                      >
                        <Plus size={14} />
                        {isEntryRoute(route)
                          ? `新建${entryRouteConfig[route].itemLabel}`
                          : "新建章节"}
                      </Button>
                    )}
                  </EmptyState>
                </>
              )}
            </div>
          )}

          {(reviewing || reviewReturn) && (
            <div
              className={`pending-content${reviewing ? "" : " is-parked"}`}
              aria-hidden={!reviewing}
              inert={!reviewing}
            >
              <div className="panel-toolbar review-toolbar">
                <Select
                  label="建议状态"
                  baseline="toolbar"
                  value={pendingStatus}
                  options={[
                    { value: "pending", label: "待审建议" },
                    { value: "rejected", label: "已拒绝" },
                  ]}
                  onChange={(value) => {
                    setPendingStatus(value === "rejected" ? "rejected" : "pending");
                    setPendingFilter("");
                    setFocusPending(null);
                  }}
                />
                <span className="muted">
                  {pendingStatus === "pending"
                    ? `${data.changes.length} 项待确认`
                    : "重新放回待审后，仍需检查并应用"}
                </span>
                <Button
                  variant="ghost"
                  size="toolbar-icon"
                  className="review-chat-toggle"
                  aria-label={reviewChatOpen ? "收起讨论面板" : "展开讨论面板"}
                  title={reviewChatOpen ? "收起讨论面板" : "展开讨论面板"}
                  aria-expanded={reviewChatOpen}
                  aria-controls="workspace-chat"
                  disabled={!bookId}
                  onClick={() => setReviewChatBook(reviewChatOpen ? null : bookId)}
                >
                  {reviewChatOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
                </Button>
              </div>
              {pendingStatus === "rejected" && <Alert>{rejectedError}</Alert>}
              {pendingStatus === "rejected" && rejectedLoading && (
                <p role="status">正在读取已拒绝建议…</p>
              )}
              {pendingStatus === "rejected" && rejectedError && (
                <Button variant="link" onClick={() => setReviewRefresh((value) => value + 1)}>
                  重新读取
                </Button>
              )}
              <PendingPanel
                key={bookId}
                showHeading={false}
                toolbarStart={sidebarToggle}
                changes={currentPending ? [currentPending] : []}
                totalCount={data.changes.length}
                emptyTitle={
                  pendingFilter
                    ? "没有匹配的建议"
                    : pendingStatus === "rejected"
                      ? rejectedLoading
                        ? "正在读取"
                        : "暂无已拒绝建议"
                      : "暂无待审变更"
                }
                onChanged={reviewChanged}
                volumes={data.volumes}
                canOpenTarget={(change) =>
                  (change.target_type === "chapter" ? data.chapters : data.entries).some(
                    (item) => item.id === change.target_id,
                  )
                }
                onOpenTarget={(change) => {
                  if (change.target_id) {
                    choose({ kind: change.target_type, id: change.target_id }, undefined, () =>
                      setReviewReturnBook(bookId),
                    );
                  }
                }}
                focusedId={currentPending?.id ?? null}
                beforeApply={async (change) => {
                  await flushCreativeDocuments(bookId ?? undefined, [
                    `${bookId}:${change.target_type}:${change.target_id}`,
                  ]);
                  return (
                    !(
                      editor.current?.dirty &&
                      change.target_type === selected?.kind &&
                      change.target_id === selected?.id
                    ) &&
                    !hasDirtyDocumentDraft(`${bookId}:${change.target_type}:${change.target_id}`)
                  );
                }}
              />
            </div>
          )}

          {route === "trash" && !settingsPage && (
            <div className="trash-content">
              <div className="panel-toolbar">
                <div className="row editor-info">
                  {sidebarToggle}
                  <span className="toolbar-divider" aria-hidden="true" />
                  <span className="row muted">
                    <Trash2 size={14} />
                    <span>回收站</span>
                    {activeTrashItem && (
                      <>
                        <span className="muted" aria-hidden="true">
                          ·
                        </span>
                        <span>{activeTrashItem.kindLabel}</span>
                      </>
                    )}
                  </span>
                </div>
                {activeTrashItem && (
                  <div className="row editor-actions">
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void restoreTrashItem({
                          kind: activeTrashItem.kind,
                          id: activeTrashItem.id,
                          title: activeTrashItem.title,
                        })
                      }
                    >
                      <RotateCcw size={14} />
                      还原
                    </Button>
                    <Button
                      tone="danger"
                      disabled={busy}
                      onClick={() =>
                        setTrashConfirm({
                          kind: activeTrashItem.kind,
                          id: activeTrashItem.id,
                          title: activeTrashItem.title,
                        })
                      }
                    >
                      <Trash2 size={14} />
                      彻底删除
                    </Button>
                  </div>
                )}
              </div>
              {activeTrashItem ? (
                <div className="trash-preview">
                  <h2 className="trash-preview-title">{activeTrashItem.title || "无标题"}</h2>
                  <p className="trash-preview-meta">
                    {activeTrashItem.kindLabel}
                    {activeTrashItem.deletedAt
                      ? ` · 删除于 ${new Date(activeTrashItem.deletedAt).toLocaleString("zh-CN")}`
                      : ""}
                  </p>
                  <pre className="trash-preview-body">{activeTrashItem.content || "（空白）"}</pre>
                </div>
              ) : (
                <EmptyState title="回收站为空">
                  删除的章节和设定会暂存在这里，支持还原或彻底清除。
                </EmptyState>
              )}
            </div>
          )}
        </>
      }
      chat={
        bookId && (
          <ChatPanel
            key={bookId}
            bookId={bookId}
            chapters={data.chapters}
            entries={data.entries}
            currentDocument={currentDocument}
            onSettings={() => navigate(onSettings)}
            pendingExcerpt={pendingExcerpt}
            onExcerptConsumed={(seq) => {
              setPendingExcerpt((pending) => (pending?.seq === seq ? null : pending));
            }}
            expanded={route === "discussion"}
            toolbarStart={sidebarToggle}
            sidebarTarget={sessionSidebar}
            onPending={(id) => {
              setPendingStatus("pending");
              setPendingFilter("");
              setFocusPending(id);
              navigate(() => onRouteChange("pending"));
              setSidebarCollapsed(false);
            }}
          />
        )
      }
    >
      {bookId && (
        <BookSearch
          key={bookId}
          bookId={bookId}
          open={searchOpen}
          onOpenChange={onSearchOpenChange}
          onNavigate={openSearchResult}
          describe={(hit) => {
            const entry =
              hit.target_type === "entry"
                ? data.entries.find((item) => item.id === hit.target_id)
                : undefined;
            return {
              label:
                hit.target_type === "chapter"
                  ? "章节"
                  : entry
                    ? entryKindLabel(entry.kind)
                    : "设定",
              icon: docIcon(
                hit.target_type === "chapter" ? "chapter" : (entry?.kind ?? "note"),
                16,
              ),
            };
          }}
        />
      )}

      <Dialog
        open={groupForm !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setGroupForm(null);
        }}
        title={
          groupForm?.target === "volume"
            ? groupForm.id
              ? "编辑分卷"
              : "新建分卷"
            : groupForm?.id
              ? "编辑文件夹"
              : "新建文件夹"
        }
      >
        <Alert>{error}</Alert>
        {groupForm && (
          <div className="stack">
            <Input
              label="名称"
              autoFocus
              value={groupForm.title}
              onChange={(event) => setGroupForm({ ...groupForm, title: event.target.value })}
            />
            <Input
              label="副标题（可选）"
              placeholder="一句话说明本分组的内容…"
              value={groupForm.description}
              onChange={(event) => setGroupForm({ ...groupForm, description: event.target.value })}
            />
            <div className="dialog-actions">
              <Button disabled={busy} onClick={() => setGroupForm(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                disabled={busy || !groupForm.title.trim()}
                onClick={() => void submitGroupForm()}
              >
                {busy ? "保存中" : "确认"}
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={renameForm !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setRenameForm(null);
        }}
        title={renameForm?.target === "chapter" ? "重命名章节" : "重命名条目"}
      >
        <Alert>{error}</Alert>
        {renameForm && (
          <div className="stack">
            <Input
              label="名称"
              autoFocus
              value={renameForm.title}
              onChange={(event) => setRenameForm({ ...renameForm, title: event.target.value })}
            />
            <div className="dialog-actions">
              <Button disabled={busy} onClick={() => setRenameForm(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                disabled={busy || !renameForm.title.trim()}
                onClick={() => void submitRenameForm()}
              >
                {busy ? "保存中" : "确认"}
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={folderPrompt !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setFolderPrompt(null);
        }}
        title="新建文件夹并移动"
      >
        <Alert>{error}</Alert>
        {folderPrompt && (
          <div className="stack">
            <Input
              label="文件夹名称"
              autoFocus
              value={folderPrompt.title}
              onChange={(event) => setFolderPrompt({ ...folderPrompt, title: event.target.value })}
            />
            <div className="dialog-actions">
              <Button disabled={busy} onClick={() => setFolderPrompt(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                disabled={busy || !folderPrompt.title.trim()}
                onClick={() => {
                  const targetEntry = data.entries.find((e) => e.id === folderPrompt.entryId);
                  if (!targetEntry) return;
                  void moveEntry(targetEntry, targetEntry.kind, folderPrompt.title).then((ok) => {
                    if (ok) setFolderPrompt(null);
                  });
                }}
              >
                确认移动
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={deletion !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setDeletion(null);
        }}
        title="确认删除"
        description={
          deletion?.kind === "volume"
            ? `删除分卷「${deletion.title}」？其中的章节将保留为未分卷。`
            : deletion?.kind === "folder"
              ? `删除文件夹「${deletion.title}」？其中的条目将移出文件夹。`
              : `将「${deletion?.title ?? ""}」移入回收站？可以在回收站中恢复。`
        }
      >
        <Alert>{error}</Alert>
        <div className="dialog-actions">
          <Button disabled={busy} onClick={() => setDeletion(null)}>
            取消
          </Button>
          <Button
            tone={deletion?.kind === "volume" || deletion?.kind === "folder" ? "danger" : undefined}
            disabled={busy}
            onClick={() => {
              const item = deletion;
              if (item)
                void mutate(async () => {
                  if (item.kind === "chapter" || item.kind === "entry") {
                    await flushCreativeDocuments(bookId ?? undefined, [
                      `${bookId}:${item.kind}:${item.id}`,
                    ]);
                  }
                  await remove(item.path);
                  if (item.kind === "chapter" || item.kind === "entry") {
                    setOpenTabs((prev) =>
                      prev.filter((t) => !(t.kind === item.kind && t.id === item.id)),
                    );
                    if (selected?.id === item.id) setSelected(null);
                  }
                  setDeletion(null);
                });
            }}
          >
            {deletion?.kind === "chapter" || deletion?.kind === "entry" ? "移入回收站" : "删除"}
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={trashConfirm !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setTrashConfirm(null);
        }}
        title={trashConfirm === "empty" ? "清空回收站" : "彻底删除"}
        description={
          trashConfirm === "empty"
            ? `确定永久清除回收站中的全部 ${trashTotalCount} 个项目吗？此操作无法撤销。`
            : `确定永久删除「${trashConfirm?.title ?? ""}」吗？此操作无法撤销。`
        }
      >
        <Alert>{error}</Alert>
        <div className="dialog-actions">
          <Button disabled={busy} onClick={() => setTrashConfirm(null)}>
            取消
          </Button>
          <Button tone="danger" disabled={busy} onClick={() => void confirmPurgeTrash()}>
            确认清除
          </Button>
        </div>
      </Dialog>

      <ContextMenu
        open={dirMenu !== null}
        position={dirMenu ?? { x: 0, y: 0 }}
        onOpenChange={(open) => {
          if (!open) setDirMenu(null);
        }}
      >
        {dirMenu &&
          (() => {
            const { target } = dirMenu;
            if (target.kind === "chapter") {
              const found = data.chapters.find((c) => c.id === target.id);
              return found ? renderChapterMenuItems(found) : null;
            }
            if (target.kind === "entry") {
              const found = data.entries.find((e) => e.id === target.id);
              return found ? renderEntryMenuItems(found) : null;
            }
            if (target.kind === "volume") {
              const index = data.volumes.findIndex((v) => v.id === target.id);
              const found = index >= 0 ? data.volumes[index] : undefined;
              return found ? renderVolumeMenuItems(found, index, data.volumes.length, true) : null;
            }
            const kindFolders = data.folders.filter((f) => f.kind === target.entryKind);
            const index = kindFolders.findIndex((f) => f.id === target.id);
            const found = index >= 0 ? kindFolders[index] : undefined;
            return found
              ? renderFolderMenuItems(found, target.entryKind, index, kindFolders.length, true)
              : null;
          })()}
      </ContextMenu>
    </WorkspaceLayout>
  );
}
