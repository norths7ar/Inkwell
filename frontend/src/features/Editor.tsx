import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
  type ReactNode,
} from "react";
import { readDocumentDraft, writeDocumentDraft } from "../lib/documentDrafts";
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

export interface DocumentValue {
  title: string;
  content: string;
}
export interface EditorHandle {
  dirty: boolean;
  save: () => Promise<boolean>;
  stash: () => boolean;
}
function equal(a: DocumentValue, b: DocumentValue) {
  return a.title === b.title && a.content === b.content;
}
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
}: {
  documentKey: string;
  value: DocumentValue;
  kind: string;
  onSave: (value: DocumentValue, baseline: DocumentValue) => Promise<void>;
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
}) {
  const [initial] = useState(() => readDocumentDraft(documentKey));
  const [form, setForm] = useState<DocumentValue>(
    initial?.success
      ? { title: initial.data.title, content: initial.data.content }
      : { title: value.title, content: value.content },
  );
  const [baseline, setBaseline] = useState(initial?.success ? initial.data.base : value);
  const [savedLocal, setSavedLocal] = useState(Boolean(initial?.success));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reloadOpen, setReloadOpen] = useState(false);
  const [editorViewState, setEditorViewState] = useState(viewState);
  const prefs = useEditorPrefs();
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
  const dirty = !equal(form, baseline);
  const current = useRef({ form, baseline, dirty });
  const titleInputRef = useRef<HTMLInputElement>(null);
  const bodyEditor = useRef<EditorView | null>(null);
  useEffect(() => {
    if (!autoFocusTitle) return;
    const id = window.setTimeout(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(id);
  }, [autoFocusTitle]);
  useEffect(() => {
    current.current = { form, baseline, dirty };
    onDirtyChange?.(dirty);
  }, [form, baseline, dirty, onDirtyChange]);
  useEffect(() => {
    return () => onDirtyChange?.(false);
  }, [onDirtyChange]);
  const stash = useCallback(() => {
    try {
      if (dirty) writeDocumentDraft(documentKey, { ...form, base: baseline });
      else writeDocumentDraft(documentKey, null);
      setSavedLocal(dirty);
      return true;
    } catch {
      setError("无法暂存本地草稿，请先保存到作品后再离开。");
      return false;
    }
  }, [documentKey, dirty, form, baseline]);
  useEffect(() => {
    const timer = setTimeout(stash, 500);
    return () => clearTimeout(timer);
  }, [stash]);
  useEffect(() => {
    if (!dirty && !busy && !equal(value, baseline)) {
      setForm(value);
      setBaseline(value);
    }
  }, [value, baseline, dirty, busy]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (current.current.dirty) {
        try {
          writeDocumentDraft(documentKey, {
            ...current.current.form,
            base: current.current.baseline,
          });
        } catch {
          /* Browser warns below even if local storage is unavailable. */
        }
        event.preventDefault();
      }
    };
    const pageHide = () => {
      if (current.current.dirty) {
        try {
          writeDocumentDraft(documentKey, {
            ...current.current.form,
            base: current.current.baseline,
          });
        } catch {
          /* No UI can be shown during unload. */
        }
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("pagehide", pageHide);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("pagehide", pageHide);
    };
  }, [documentKey]);
  const save = useCallback(async () => {
    if (busy) return false;
    if (!dirty) return true;
    setBusy(true);
    setError("");
    try {
      await onSave(
        { title: form.title, content: form.content },
        { title: baseline.title, content: baseline.content },
      );
      writeDocumentDraft(documentKey, null);
      setBaseline(form);
      setSavedLocal(false);
      return true;
    } catch (error) {
      setError(errorText(error));
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, dirty, onSave, form, baseline, documentKey]);
  useImperativeHandle(ref, () => ({ dirty, save, stash }), [dirty, save, stash]);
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
    void navigator.clipboard.writeText(view.state.sliceDoc(from, to)).catch(() => {
      setError("无法写入剪贴板，请使用 Ctrl+C 复制。");
    });
  }, []);

  const cutSelection = useCallback(() => {
    const view = bodyEditor.current;
    if (!view || busy) return;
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
  }, [busy]);

  const pasteFromClipboard = useCallback(() => {
    const view = bodyEditor.current;
    if (!view || busy) return;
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
  }, [busy]);

  const selectAllContent = useCallback(() => {
    const view = bodyEditor.current;
    if (!view) return;
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    view.focus();
  }, []);

  const formatSelection = useCallback(
    (prefix: string, suffix = prefix) => {
      const view = bodyEditor.current;
      if (!view || busy) return;
      toggleMarkdownFormat(view, prefix, suffix);
    },
    [busy],
  );
  const changedElsewhere = dirty && !equal(value, baseline);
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
            onClick={() => setReloadOpen(true)}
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
                  : "已保存"
            }
            disabled={busy || !dirty}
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
      {initial?.success && dirty && <div className="draft-restored">已恢复本地草稿</div>}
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
          disabled={busy || kind === "单书规则"}
          onChange={(event) => {
            setForm({ ...form, title: event.target.value });
            setSavedLocal(false);
          }}
        />
        <MarkdownInput
          value={form.content}
          label={kind === "单书规则" ? "写作规则 · Markdown" : "正文 · Markdown"}
          disabled={busy}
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
          onChange={(content) => {
            setForm((previous) => ({ ...previous, content }));
            setSavedLocal(false);
          }}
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
        {hasSelection && !busy && (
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
        {hasSelection && (onQuoteSelection || !busy) && <MenuSeparator />}
        <MenuItem disabled={!hasSelection || busy} onSelect={cutSelection}>
          <Scissors size={14} />
          剪切
        </MenuItem>
        <MenuItem disabled={!hasSelection} onSelect={copySelection}>
          <Copy size={14} />
          复制
        </MenuItem>
        <MenuItem disabled={busy} onSelect={pasteFromClipboard}>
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
        <div className="row end">
          <Button onClick={() => setReloadOpen(false)}>继续编辑</Button>
          <Button
            variant="danger"
            onClick={() => {
              try {
                writeDocumentDraft(documentKey, null);
                setForm({ title: value.title, content: value.content });
                setBaseline(value);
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
