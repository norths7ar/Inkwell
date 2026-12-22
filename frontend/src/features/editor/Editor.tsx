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
  readDocumentDraft,
  writeDocumentDraft,
  type DocumentDraft,
  type DocumentValue,
} from "../../lib/documentDrafts";
import {
  EditorSaveError,
  registerCreativeEditor,
  saveWasRejected,
  type DocumentSaveMode,
} from "../../lib/documentSaving";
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
} from "../../components/ui";
import { EditorView } from "@codemirror/view";
import { MarkdownInput, quoteSelection } from "../../components/MarkdownInput";
import { toggleMarkdownFormat } from "../../lib/markdownPreview";
import { DEFAULT_EDITOR_VIEW_STATE, type EditorViewState } from "../../lib/workspaceSession";
import { ApiError, errorText } from "../../lib/api";
import { saveEditorPrefs, useEditorModeShortcut, useEditorPrefs } from "../../lib/editorPrefs";
import { useEditorFontStatus } from "../../lib/editorFonts";
import {
  clearSearchMatch,
  locateSearchOccurrence,
  setSearchMatch,
  type SearchNavigation,
} from "../../lib/searchNavigation";

export type { DocumentValue } from "../../lib/documentDrafts";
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

function documentForSave({ form, baseline }: Pick<EditorDocument, "form" | "baseline">) {
  if (form.title.trim()) return form;
  return { ...form, title: baseline.title.trim() ? baseline.title : "未命名文档" };
}

function dirtyDocument(snapshot: EditorDocument) {
  const { baseline, pending } = snapshot;
  // Merely opening a legacy document with a blank title must not rename it.
  if (pending && !equalDocument(pending.value, baseline)) return true;
  return (
    !equalDocument(snapshot.form, baseline) && !equalDocument(documentForSave(snapshot), baseline)
  );
}

function restoredDocumentDraft(key: string) {
  const restored = readDocumentDraft(key);
  return restored?.success ? restored.data : null;
}

function initializeDocument(value: DocumentValue, draft: DocumentDraft | null): EditorDocument {
  const { title, content } = draft ?? value;
  const baseline = draft?.base ?? { title, content };
  const form = draft ? documentForSave({ form: { title, content }, baseline }) : { title, content };
  return {
    form,
    baseline,
    pending: draft?.pending
      ? {
          value: documentForSave({ form: draft.pending.value ?? form, baseline }),
          mode: draft.pending.mode,
        }
      : null,
  };
}

import { InkWash } from "./InkWash";
const AUTOSAVE_INTERVAL = 60_000;
const CONFLICT = "文档已更新，请复制改动后重新载入。";
const LOCAL_DRAFT_ERROR = "无法暂存本地草稿，请先保存到作品后再离开。";

export function Editor({
  documentKey,
  value,
  kind,
  onSave,
  onConflict,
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
  onConflict?: () => void;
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
  const acceptedValue = useRef(value);
  const saveCallback = useRef(onSave);
  const lastSave = useRef<Promise<boolean> | null>(null);
  const [saveFailure, setSaveFailure] = useState<string>("");
  const [localFailure, setLocalFailure] = useState(false);
  const [reloadError, setReloadError] = useState("");
  const [restoredDraft, setRestoredDraft] = useState(Boolean(initial));
  const [savedLocal, setSavedLocal] = useState(Boolean(initial));
  const [clipboardError, setClipboardError] = useState("");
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
    if (!dirtyDocument(next)) {
      setSaveFailure("");
      setRestoredDraft(false);
    }
    current.current = next;
    setEditorDocument(next);
  }, []);
  const edit = useCallback(
    (change: Partial<DocumentValue>) => {
      const snapshot = current.current;
      updateDocument({ ...snapshot, form: { ...snapshot.form, ...change } });
      setSavedLocal(false);
      setSearchError(false);
      setClipboardError("");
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
      const snapshot = current.current;
      const { baseline, pending } = snapshot;
      const form = documentForSave(snapshot);
      const draft: DocumentDraft | null = dirtyDocument(snapshot)
        ? { ...form, base: baseline }
        : null;
      if (draft && pending) {
        draft.pending = equalDocument(form, pending.value)
          ? { mode: pending.mode }
          : { mode: pending.mode, value: pending.value };
      }
      try {
        writeDocumentDraft(documentKey, draft);
        if (showError) {
          setSavedLocal(Boolean(draft));
          setLocalFailure(false);
        }
        return true;
      } catch {
        if (showError) {
          setSavedLocal(false);
          setLocalFailure(true);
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
    if (equalDocument(value, snapshot.baseline)) return;
    const next = { title: value.title, content: value.content };
    updateDocument({ form: next, baseline: next, pending: null });
  }, [editorDocument, updateDocument, value]);
  useLayoutEffect(() => {
    saveCallback.current = onSave;
  }, [onSave]);
  useLayoutEffect(() => {
    if (!dirty) return;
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
  }, [dirty, stash]);
  // An automatic write must never replace the title under the author's cursor.
  const finishTitle = useCallback(() => {
    const snapshot = current.current;
    const form = documentForSave(snapshot);
    if (form !== snapshot.form) updateDocument({ ...snapshot, form });
  }, [updateDocument]);
  const save = useCallback(
    (mode: DocumentSaveMode = "manual") => {
      const result = (lastSave.current ?? Promise.resolve()).then(async () => {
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
        try {
          if (retry) await write(retry);
          if (mode === "manual") finishTitle();
          const { baseline } = current.current;
          const form = documentForSave(current.current);
          if (!equalDocument(form, baseline) || (mode === "manual" && retry?.mode !== "manual")) {
            await write({ value: form, mode });
          }
          setSaveFailure("");
          return true;
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) {
            setSaveFailure(CONFLICT);
            onConflict?.();
          } else setSaveFailure(errorText(error));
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
    [finishTitle, onConflict, stash, updateDocument],
  );
  const flush = useCallback(async () => {
    while (lastSave.current || dirtyDocument(current.current)) {
      if (!(await (lastSave.current ?? save("auto"))))
        throw new EditorSaveError("请先处理当前文档的保存问题。");
    }
    if (!equalDocument(current.current.form, current.current.baseline)) finishTitle();
  }, [save, finishTitle]);
  useLayoutEffect(() => {
    const unregister = registerCreativeEditor(documentKey, flush);
    return () => {
      stash(false);
      unregister();
    };
  }, [documentKey, flush, stash]);
  useEffect(() => {
    if (!active) {
      if (bodyEditor.current) clearSearchMatch(bodyEditor.current);
      return;
    }
    if (!searchNavigation || appliedSearch.current === searchNavigation.requestId) return;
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
  }, [active, searchNavigation]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!lastSave.current && dirtyDocument(current.current)) void save("auto");
    }, AUTOSAVE_INTERVAL);
    return () => window.clearInterval(timer);
  }, [save]);
  useImperativeHandle(ref, () => ({ dirty, save, flush, stash }), [dirty, save, flush, stash]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!active || document.querySelector('[role="dialog"]')) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const keyName = event.key.toLowerCase();
      if (keyName === "s") {
        event.preventDefault();
        void save();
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
    setClipboardError("");
    void navigator.clipboard.writeText(view.state.sliceDoc(from, to)).catch(() => {
      setClipboardError("无法写入剪贴板，请使用 Ctrl+C 复制。");
    });
  }, []);

  const cutSelection = useCallback(() => {
    const view = bodyEditor.current;
    if (!view) return;
    const { from, to } = view.state.selection.main;
    if (to <= from) return;
    setClipboardError("");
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
        setClipboardError("无法写入剪贴板，请使用 Ctrl+X 剪切。");
      });
  }, []);

  const pasteFromClipboard = useCallback(() => {
    const view = bodyEditor.current;
    if (!view) return;
    setClipboardError("");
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
        setClipboardError("无法读取剪贴板，请使用 Ctrl+V 粘贴。");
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
    if (view) toggleMarkdownFormat(view, prefix, suffix);
  }, []);
  const changedElsewhere = dirty && !busy && !equalDocument(value, baseline);
  const problem = changedElsewhere
    ? CONFLICT
    : saveFailure || (localFailure ? LOCAL_DRAFT_ERROR : clipboardError);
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
          {problem ? (
            <span className="editor-problem" role="alert">
              {problem}
            </span>
          ) : (
            <span className="editor-word-count">
              {[...form.content].filter((char) => !/\s/.test(char)).length.toLocaleString()} 字 ·{" "}
              {dirty ? (savedLocal ? "已暂存" : "未保存") : "已保存"}
              {fontStatus === "failed" && (
                <span role="status" title="所选字体加载失败，请刷新后重试。">
                  · 暂用替代字体
                </span>
              )}
            </span>
          )}
          {pendingCount > 0 && onOpenPending && (
            <button
              type="button"
              className="editor-pending-pill"
              title={`审阅当前文档的 ${pendingCount} 条建议`}
              onClick={onOpenPending}
            >
              <GitCompareArrows size={13} />
              <span>审阅 {pendingCount}</span>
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
              disabled={busy}
              onClick={onHistory}
            >
              <History size={15} />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label="重新载入"
            title="放弃草稿并重新载入"
            disabled={busy || !dirty}
            onClick={() => {
              setReloadError("");
              setReloadOpen(true);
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
              busy
                ? "保存中…"
                : dirty
                  ? savedLocal
                    ? "未保存（已暂存本地） · Ctrl+S 保存"
                    : "未保存 · Ctrl+S 保存"
                  : "已保存 · Ctrl+S 保留手动版本"
            }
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
      <Alert>{active && searchError ? "无法定位这处正文匹配，请重新搜索。" : ""}</Alert>
      {restoredDraft && dirty && <div className="draft-restored">已恢复本地草稿</div>}
      <div className="editor-page">
        <InkWash portrait={kind === "人物"} />
        <div className="manuscript-label">{kind}</div>
        <Input
          baseline="title"
          ref={titleInputRef}
          label="标题"
          value={form.title}
          disabled={kind === "单书规则"}
          onChange={(event) => edit({ title: event.target.value })}
        />
        <MarkdownInput
          value={form.content}
          label={kind === "单书规则" ? "写作规则 · Markdown" : "正文 · Markdown"}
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
        {hasSelection && (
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
        <MenuItem disabled={!hasSelection} onSelect={cutSelection}>
          <Scissors size={14} />
          剪切
        </MenuItem>
        <MenuItem disabled={!hasSelection} onSelect={copySelection}>
          <Copy size={14} />
          复制
        </MenuItem>
        <MenuItem onSelect={pasteFromClipboard}>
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
          <MenuItem disabled={busy} onSelect={onHistory}>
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
        <Alert>{reloadError}</Alert>
        <div className="row end">
          <Button onClick={() => setReloadOpen(false)}>继续编辑</Button>
          <Button
            variant="secondary"
            tone="danger"
            disabled={busy}
            onClick={() => {
              try {
                writeDocumentDraft(documentKey, null);
                acceptedValue.current = value;
                const next = { title: value.title, content: value.content };
                updateDocument({ form: next, baseline: next, pending: null });
                setClipboardError("");
                setLocalFailure(false);
                setSavedLocal(false);
                setReloadOpen(false);
              } catch {
                setReloadError("无法清除本地草稿，请检查浏览器存储权限。");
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
