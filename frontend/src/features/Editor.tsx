import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type ReactNode,
} from "react";
import {
  equalDocument,
  equalDocumentDraft,
  readDocumentDraft,
  replaceDocumentDraft,
  type DocumentDraft,
  type DocumentValue,
} from "../lib/documentDrafts";
import {
  queueDocumentSave,
  registerCreativeEditor,
  saveWasRejected,
  type DocumentSaveMode,
} from "../lib/documentSaving";
import {
  Bold,
  ClipboardPaste,
  Copy,
  Eye,
  FileCode2,
  FileText,
  GitCompareArrows,
  History,
  Italic,
  MessageSquareQuote,
  RotateCcw,
  Save,
  Scissors,
  Strikethrough,
  TextSelect,
  Underline,
} from "lucide-react";
import {
  Alert,
  Button,
  ContextMenu,
  Dialog,
  Input,
  MenuItem,
  MenuSeparator,
  MenuSub,
} from "../components/ui";
import { EditorView } from "@codemirror/view";
import { MarkdownInput, quoteSelection } from "../components/MarkdownInput";
import { toggleMarkdownFormat } from "../lib/markdownPreview";
import { DEFAULT_EDITOR_VIEW_STATE, type EditorViewState } from "../lib/workspaceSession";
import { errorText } from "../lib/api";
import { saveEditorPrefs, useEditorModeShortcut, useEditorPrefs } from "../lib/editorPrefs";
import { useEditorFontStatus } from "../lib/editorFonts";
import {
  clearSearchMatch,
  locateSearchOccurrence,
  setSearchMatch,
  type SearchNavigation,
} from "../lib/searchNavigation";

export type { DocumentValue } from "../lib/documentDrafts";
export interface EditorHandle {
  dirty: boolean;
  save: (mode?: DocumentSaveMode) => Promise<boolean>;
  flush: () => Promise<void>;
  stash: () => boolean;
}

type SaveAttempt = { value: DocumentValue; mode: DocumentSaveMode };
type EditorDocument = {
  form: DocumentValue;
  baseline: DocumentValue;
  pending: SaveAttempt | null;
};

function dirtyDocument({ form, baseline, pending }: EditorDocument) {
  return (
    !equalDocument(form, baseline) || (pending !== null && !equalDocument(pending.value, baseline))
  );
}

function restoredDocumentDraft(key: string) {
  const restored = readDocumentDraft(key);
  return restored?.success ? restored.data : null;
}

function initializeDocument(value: DocumentValue, draft: DocumentDraft | null): EditorDocument {
  const { title, content } = draft ?? value;
  const form = { title, content };
  return {
    form,
    baseline: draft?.base ?? form,
    pending: draft?.pending
      ? { value: draft.pending.value ?? form, mode: draft.pending.mode }
      : null,
  };
}

const AUTOSAVE_INTERVAL = 60_000;
const LOCAL_DRAFT_ERROR = "无法暂存本地草稿，请先保存到作品后再离开。";

export function Editor({
  documentKey,
  value,
  kind,
  onSave,
  onHistory,
  onQuoteSelection,
  pendingCount = 0,
  onOpenPending,
  ref,
  toolbarStart,
  toolbarEnd,
  tabsBar,
  onDirtyChange,
  active = true,
  autoFocusTitle = false,
  viewState = DEFAULT_EDITOR_VIEW_STATE,
  onViewStateChange,
  searchNavigation,
}: {
  documentKey: string;
  value: DocumentValue;
  kind: string;
  onSave: (value: DocumentValue, baseline: DocumentValue, mode: DocumentSaveMode) => Promise<void>;
  onHistory?: () => void;
  onQuoteSelection?: (payload: {
    selectedText: string;
    startLine: number;
    endLine: number;
  }) => void;
  pendingCount?: number;
  onOpenPending?: () => void;
  ref?: Ref<EditorHandle>;
  toolbarStart?: ReactNode;
  toolbarEnd?: ReactNode;
  tabsBar?: ReactNode;
  onDirtyChange?: (dirty: boolean) => void;
  active?: boolean;
  autoFocusTitle?: boolean;
  viewState?: EditorViewState;
  onViewStateChange?: (state: EditorViewState) => void;
  searchNavigation?: SearchNavigation;
}) {
  const [initial] = useState(() => restoredDocumentDraft(documentKey));
  const [editorDocument, setEditorDocument] = useState(() => initializeDocument(value, initial));
  const { form, baseline } = editorDocument;
  const current = useRef(editorDocument);
  const stored = useRef(initial);
  const acceptedValue = useRef(value);
  const saveCallback = useRef(onSave);
  const editorReady = useRef(Promise.resolve());
  const canEdit = useRef(false);
  const lastSave = useRef<Promise<boolean> | null>(null);
  const saveError = useRef<unknown>(null);
  const [available, setAvailable] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [restoredDraft, setRestoredDraft] = useState(Boolean(initial));
  const [savedLocal, setSavedLocal] = useState(Boolean(initial));
  const [error, setError] = useState("");
  const [searchError, setSearchError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reloadOpen, setReloadOpen] = useState(false);
  const [editorViewState, setEditorViewState] = useState(viewState);
  const prefs = useEditorPrefs();
  const fontStatus = useEditorFontStatus(prefs.fontId);
  useEditorModeShortcut(active);
  const updateViewState = useCallback(
    (next: EditorViewState) => {
      setEditorViewState(next);
      onViewStateChange?.(next);
    },
    [onViewStateChange],
  );
  const [hasSelection, setHasSelection] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const dirty = dirtyDocument(editorDocument);
  const updateDocument = useCallback((next: EditorDocument) => {
    current.current = next;
    setEditorDocument(next);
  }, []);
  const edit = useCallback(
    (change: Partial<DocumentValue>) => {
      if (!canEdit.current) return;
      const snapshot = current.current;
      updateDocument({ ...snapshot, form: { ...snapshot.form, ...change } });
      setSavedLocal(false);
      setSearchError(false);
    },
    [updateDocument],
  );
  const titleInputRef = useRef<HTMLInputElement>(null);
  const bodyEditor = useRef<EditorView | null>(null);
  const appliedSearch = useRef<number | null>(null);
  useEffect(() => {
    if (!autoFocusTitle) return;
    const id = window.setTimeout(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(id);
  }, [autoFocusTitle]);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    return () => onDirtyChange?.(false);
  }, [onDirtyChange]);
  const stash = useCallback(
    (showError = true) => {
      if (!canEdit.current) return true;
      const snapshot = current.current;
      const { form, baseline, pending } = snapshot;
      const draft: DocumentDraft | null = dirtyDocument(snapshot)
        ? { ...form, base: baseline }
        : null;
      if (draft && pending) {
        draft.pending = equalDocument(form, pending.value)
          ? { mode: pending.mode }
          : { mode: pending.mode, value: pending.value };
      }
      try {
        if (replaceDocumentDraft(documentKey, stored.current, draft)) {
          stored.current = draft;
        } else if (draft) {
          throw new Error("本地草稿已在其他标签页更新。");
        }
        if (showError) {
          setSavedLocal(Boolean(draft));
          setError((previous) => (previous === LOCAL_DRAFT_ERROR ? "" : previous));
        }
        return true;
      } catch {
        if (showError) {
          setSavedLocal(false);
          setError(LOCAL_DRAFT_ERROR);
        }
        return false;
      }
    },
    [documentKey],
  );
  useEffect(() => {
    const timer = setTimeout(() => stash(), 500);
    return () => clearTimeout(timer);
  }, [stash, editorDocument]);
  useLayoutEffect(() => {
    const snapshot = current.current;
    if (snapshot.pending || dirtyDocument(snapshot) || equalDocument(value, acceptedValue.current))
      return;
    acceptedValue.current = value;
    const next = { title: value.title, content: value.content };
    updateDocument({ form: next, baseline: next, pending: null });
  }, [editorDocument, updateDocument, value]);
  useLayoutEffect(() => {
    saveCallback.current = onSave;
  }, [onSave]);
  useLayoutEffect(() => {
    if (!dirty || !available) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyDocument(current.current)) return;
      stash(false);
      event.preventDefault();
      event.returnValue = true;
    };
    const pageHide = () => stash(false);
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("pagehide", pageHide);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("pagehide", pageHide);
    };
  }, [available, dirty, stash]);
  const save = useCallback(
    (mode: DocumentSaveMode = "manual") => {
      const ready = editorReady.current;
      const result = queueDocumentSave(documentKey, async () => {
        try {
          await ready;
        } catch (error) {
          saveError.current = error;
          return false;
        }
        const retry = current.current.pending;
        if (mode === "auto" && !retry && !dirtyDocument(current.current)) return true;
        const write = async (pending: SaveAttempt) => {
          const snapshot = current.current;
          updateDocument({ ...snapshot, pending });
          stash();
          try {
            await saveCallback.current(pending.value, snapshot.baseline, pending.mode);
          } catch (error) {
            if (saveWasRejected(error)) updateDocument({ ...current.current, pending: null });
            stash();
            throw error;
          }
          updateDocument({ ...current.current, baseline: pending.value, pending: null });
          stash();
        };

        setBusy(true);
        setError("");
        try {
          if (retry) await write(retry);
          const { form, baseline } = current.current;
          if (!equalDocument(form, baseline) || (mode === "manual" && retry?.mode !== "manual")) {
            await write({ value: form, mode });
          }
          return true;
        } catch (error) {
          saveError.current = error;
          setError(errorText(error));
          return false;
        } finally {
          setBusy(false);
        }
      });
      lastSave.current = result;
      void result.then(() => {
        if (lastSave.current === result) lastSave.current = null;
      });
      return result;
    },
    [documentKey, stash, updateDocument],
  );
  const flush = useCallback(async () => {
    await editorReady.current;
    while (lastSave.current || dirtyDocument(current.current)) {
      if (!(await (lastSave.current ?? save("auto")))) throw saveError.current;
    }
  }, [save]);
  const flushBeforeLeaving = useCallback(async () => {
    try {
      await editorReady.current;
    } catch {
      // Initialization failed before this view could accept edits. Recovery is untouched.
      return;
    }
    await flush();
  }, [flush]);
  useLayoutEffect(() => {
    const registration = registerCreativeEditor(
      documentKey,
      flush,
      () =>
        loadAttempt > 0 || !equalDocumentDraft(stored.current, restoredDocumentDraft(documentKey)),
      (fresh) => {
        if (fresh) {
          const recovered = restoredDocumentDraft(documentKey);
          stored.current = recovered;
          updateDocument(initializeDocument(fresh, recovered));
          setRestoredDraft(Boolean(recovered));
          setSavedLocal(Boolean(recovered));
        }
        canEdit.current = true;
        setAvailable(true);
      },
    );
    editorReady.current = registration.ready;
    let mounted = true;
    void registration.ready.catch((error) => {
      if (mounted) {
        setLoadFailed(true);
        setError(`无法载入最新正文，请重新载入或关闭后再打开。${errorText(error)}`);
      }
    });
    return () => {
      mounted = false;
      stash(false);
      canEdit.current = false;
      registration.release();
    };
  }, [documentKey, flush, loadAttempt, stash, updateDocument]);
  useEffect(() => {
    if (!active) {
      if (bodyEditor.current) clearSearchMatch(bodyEditor.current);
      return;
    }
    if (!available || !searchNavigation || appliedSearch.current === searchNavigation.requestId)
      return;
    // The editor restores the saved scroll on its first frame. Run after that
    // restoration and after controlled document updates have reached CodeMirror.
    const frame = requestAnimationFrame(() => {
      const view = bodyEditor.current;
      if (!view) return;
      appliedSearch.current = searchNavigation.requestId;
      if (searchNavigation.field === "title") {
        clearSearchMatch(view);
        setSearchError(false);
        const title = titleInputRef.current;
        if (!title) return;
        title.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        title.focus({ preventScroll: true });
        title.setSelectionRange(title.value.length, title.value.length);
        return;
      }
      const { occurrence, sourceContent } = searchNavigation;
      // CodeMirror positions count UTF-16 units with one unit per line break,
      // even if sliceDoc() serializes the document using CRLF.
      const source = view.state.doc.toString().replaceAll("\r", "\n");
      const sourceVerified =
        sourceContent !== undefined && source === sourceContent.replace(/\r\n?/g, "\n");
      const range = occurrence ? locateSearchOccurrence(source, occurrence, sourceVerified) : null;
      setSearchError(!range);
      if (!range) {
        clearSearchMatch(view);
        return;
      }
      view.dispatch({
        selection: { anchor: range.from },
        effects: [setSearchMatch.of(range), EditorView.scrollIntoView(range.from, { y: "center" })],
      });
      view.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [active, available, searchNavigation]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (canEdit.current && !lastSave.current && dirtyDocument(current.current)) void save("auto");
    }, AUTOSAVE_INTERVAL);
    return () => window.clearInterval(timer);
  }, [save]);
  useImperativeHandle(ref, () => ({ dirty, save, flush: flushBeforeLeaving, stash }), [
    dirty,
    save,
    flushBeforeLeaving,
    stash,
  ]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!active || document.querySelector('[role="dialog"]')) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const keyName = event.key.toLowerCase();
      if (keyName === "s") {
        event.preventDefault();
        if (canEdit.current) void save();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [save, active]);

  const quoteCurrentSelection = useCallback(() => {
    if (!bodyEditor.current || !onQuoteSelection) return;
    const quote = quoteSelection(bodyEditor.current.state);
    if (quote) onQuoteSelection(quote);
  }, [onQuoteSelection]);

  const copySelection = useCallback(() => {
    const view = bodyEditor.current;
    if (!view) return;
    const { from, to } = view.state.selection.main;
    if (to <= from) return;
    void navigator.clipboard.writeText(view.state.sliceDoc(from, to)).catch(() => {
      setError("无法写入剪贴板，请使用 Ctrl+C 复制。");
    });
  }, []);

  const cutSelection = useCallback(() => {
    const view = bodyEditor.current;
    if (!view || !canEdit.current) return;
    const { from, to } = view.state.selection.main;
    if (to <= from) return;
    const originalDoc = view.state.doc;
    const text = view.state.sliceDoc(from, to);
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        if (bodyEditor.current !== view || view.state.doc !== originalDoc) return;
        view.dispatch({ changes: { from, to, insert: "" }, userEvent: "delete.cut" });
        view.focus();
      })
      .catch(() => {
        setError("无法写入剪贴板，请使用 Ctrl+X 剪切。");
      });
  }, []);

  const pasteFromClipboard = useCallback(() => {
    const view = bodyEditor.current;
    if (!view || !canEdit.current) return;
    void navigator.clipboard
      .readText()
      .then((text) => {
        if (!text || bodyEditor.current !== view) return;
        view.dispatch({
          ...view.state.replaceSelection(text),
          scrollIntoView: true,
          userEvent: "input.paste",
        });
        view.focus();
      })
      .catch(() => {
        setError("无法读取剪贴板，请使用 Ctrl+V 粘贴。");
      });
  }, []);

  const selectAllContent = useCallback(() => {
    const view = bodyEditor.current;
    if (!view) return;
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    view.focus();
  }, []);

  const formatSelection = useCallback((prefix: string, suffix = prefix) => {
    const view = bodyEditor.current;
    if (view && canEdit.current) toggleMarkdownFormat(view, prefix, suffix);
  }, []);
  const changedElsewhere = dirty && !busy && !equalDocument(value, baseline);
  return (
    <section className="editor-panel">
      <div className="panel-toolbar">
        <div className="editor-info">
          {toolbarStart && (
            <>
              {toolbarStart}
              <span className="toolbar-divider" aria-hidden="true" />
            </>
          )}
          {tabsBar ?? (
            <span className="editor-word-count">
              <FileText size={14} />
              {kind}
            </span>
          )}
        </div>
        <div className="editor-actions">
          <span className="editor-word-count">
            {[...form.content].filter((char) => !/\s/.test(char)).length.toLocaleString()} 字
          </span>
          {pendingCount > 0 && onOpenPending && (
            <button
              type="button"
              className="editor-pending-pill"
              title={`查看当前文档的 ${pendingCount} 条待审变更`}
              onClick={onOpenPending}
            >
              <GitCompareArrows size={13} />
              <span>待审 {pendingCount}</span>
            </button>
          )}
          {onQuoteSelection && hasSelection && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="引用选中内容到对话"
              title="引用选中内容到对话 · Ctrl+Shift+L"
              onClick={quoteCurrentSelection}
            >
              <MessageSquareQuote size={15} />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className={`${prefs.mode === "source" ? "is-active" : ""}`}
            aria-label={prefs.mode === "live" ? "切换到源码模式" : "切换到实时预览"}
            title={
              prefs.mode === "live"
                ? "当前：实时预览 · Ctrl+E 切换到源码模式"
                : "当前：源码模式 · Ctrl+E 切换到实时预览"
            }
            onClick={() =>
              saveEditorPrefs({ ...prefs, mode: prefs.mode === "live" ? "source" : "live" })
            }
          >
            {prefs.mode === "live" ? <Eye size={15} /> : <FileCode2 size={15} />}
          </Button>
          {onHistory && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="修订历史"
              title="修订历史"
              disabled={busy || !available}
              onClick={onHistory}
            >
              <History size={15} />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label="重新载入"
            title={loadFailed ? "重试载入最新正文" : "放弃草稿并重新载入"}
            disabled={!loadFailed && (busy || !dirty || !available)}
            onClick={() => {
              if (!loadFailed) {
                setReloadOpen(true);
                return;
              }
              setLoadFailed(false);
              setError("");
              setLoadAttempt((attempt) => attempt + 1);
            }}
          >
            <RotateCcw size={15} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className={`editor-save-icon ${dirty ? "is-dirty" : ""}`}
            aria-label="保存"
            title={
              !available
                ? "正文尚未载入"
                : busy
                  ? "保存中…"
                  : dirty
                    ? savedLocal
                      ? "未保存（已暂存本地） · Ctrl+S 保存"
                      : "未保存 · Ctrl+S 保存"
                    : "已保存 · Ctrl+S 保留手动版本"
            }
            disabled={!available}
            onClick={() => void save()}
          >
            <Save size={15} />
          </Button>
          {toolbarEnd && (
            <>
              <span className="toolbar-divider" aria-hidden="true" />
              {toolbarEnd}
            </>
          )}
        </div>
      </div>
      <Alert>{error}</Alert>
      <Alert>{active && searchError ? "无法定位这处正文匹配，请重新搜索。" : ""}</Alert>
      <Alert>
        {fontStatus === "failed" ? "所选字体加载失败，当前暂用替代字体。请刷新后重试。" : ""}
      </Alert>
      {restoredDraft && dirty && <div className="draft-restored">已恢复本地草稿</div>}
      {changedElsewhere && (
        <div className="notice">
          内容已在别处更新，当前未保存的修改已暂存。如需覆盖，请先复制保留后再重新载入。
        </div>
      )}
      <div className="editor-page">
        <Input
          baseline="title"
          ref={titleInputRef}
          label="标题"
          value={form.title}
          disabled={!available || kind === "单书规则"}
          onChange={(event) => edit({ title: event.target.value })}
        />
        <MarkdownInput
          value={form.content}
          label={kind === "单书规则" ? "写作规则 · Markdown" : "正文 · Markdown"}
          disabled={!available}
          mode={prefs.mode}
          editorRef={bodyEditor}
          viewState={editorViewState}
          onViewStateChange={updateViewState}
          onSelectionChange={setHasSelection}
          onQuoteSelection={onQuoteSelection}
          onContextMenu={(event) => {
            if (event.shiftKey) return;
            event.preventDefault();
            setContextMenu({ x: event.clientX, y: event.clientY });
          }}
          onChange={(content) => edit({ content })}
        />
      </div>
      <ContextMenu
        open={contextMenu !== null}
        position={contextMenu ?? { x: 0, y: 0 }}
        onOpenChange={(open) => {
          if (!open) setContextMenu(null);
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          bodyEditor.current?.focus();
        }}
      >
        {hasSelection && onQuoteSelection && (
          <MenuItem onSelect={quoteCurrentSelection}>
            <MessageSquareQuote size={14} />
            引用选中内容到对话
          </MenuItem>
        )}
        {hasSelection && available && (
          <MenuSub label="格式" icon={<Bold size={14} />}>
            <MenuItem onSelect={() => formatSelection("**")}>
              <Bold size={14} />
              加粗
            </MenuItem>
            <MenuItem onSelect={() => formatSelection("*")}>
              <Italic size={14} />
              斜体
            </MenuItem>
            <MenuItem onSelect={() => formatSelection("<u>", "</u>")}>
              <Underline size={14} />
              下划线
            </MenuItem>
            <MenuItem onSelect={() => formatSelection("~~")}>
              <Strikethrough size={14} />
              删除线
            </MenuItem>
          </MenuSub>
        )}
        {hasSelection && <MenuSeparator />}
        <MenuItem disabled={!hasSelection || !available} onSelect={cutSelection}>
          <Scissors size={14} />
          剪切
        </MenuItem>
        <MenuItem disabled={!hasSelection} onSelect={copySelection}>
          <Copy size={14} />
          复制
        </MenuItem>
        <MenuItem disabled={!available} onSelect={pasteFromClipboard}>
          <ClipboardPaste size={14} />
          粘贴
        </MenuItem>
        <MenuItem onSelect={selectAllContent}>
          <TextSelect size={14} />
          全选
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          onSelect={() =>
            saveEditorPrefs({ ...prefs, mode: prefs.mode === "live" ? "source" : "live" })
          }
        >
          {prefs.mode === "live" ? <FileCode2 size={14} /> : <Eye size={14} />}
          {prefs.mode === "live" ? "切换到源码模式" : "切换到实时预览"}
        </MenuItem>
        {onHistory && (
          <MenuItem disabled={busy || !available} onSelect={onHistory}>
            <History size={14} />
            修订历史
          </MenuItem>
        )}
      </ContextMenu>
      <Dialog
        open={reloadOpen}
        onOpenChange={setReloadOpen}
        title="重新载入正文"
        description="这会放弃当前未保存的修改，恢复到上次保存的版本。"
      >
        <div className="row end">
          <Button onClick={() => setReloadOpen(false)}>继续编辑</Button>
          <Button
            variant="secondary"
            tone="danger"
            disabled={busy || !available}
            onClick={() => {
              try {
                if (!replaceDocumentDraft(documentKey, stored.current, null)) {
                  throw new Error("本地草稿已在其他标签页更新。");
                }
                stored.current = null;
                acceptedValue.current = value;
                const next = { title: value.title, content: value.content };
                updateDocument({ form: next, baseline: next, pending: null });
                setError("");
                setSavedLocal(false);
                setReloadOpen(false);
              } catch {
                setError("无法清除本地草稿，请检查浏览器存储权限。");
              }
            }}
          >
            放弃草稿并载入
          </Button>
        </div>
      </Dialog>
    </section>
  );
}
