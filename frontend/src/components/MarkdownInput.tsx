import { useEffect, useLayoutEffect, useRef, type MouseEvent, type RefObject } from "react";
import {
  Annotation,
  Compartment,
  EditorSelection,
  EditorState,
  Transaction,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownKeymap } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { markdownPreview, paragraphSpacing, toggleMarkdownFormat } from "../lib/markdownPreview";
import type { EditorViewState } from "../lib/workspaceSession";
import { useEditorPrefs, type EditorMode } from "../lib/editorPrefs";
import { searchMatchHighlight } from "../lib/searchNavigation";
import "./MarkdownInput.css";

export interface SelectionQuote {
  selectedText: string;
  startLine: number;
  endLine: number;
}

export function quoteSelection(state: EditorState): SelectionQuote | null {
  const { from, to } = state.selection.main;
  if (from === to) return null;
  return {
    selectedText: state.sliceDoc(from, to),
    // Count source newlines, including imported documents with mixed LF / CRLF.
    startLine: state.sliceDoc(0, from).split("\n").length,
    endLine: state.sliceDoc(0, to - 1).split("\n").length,
  };
}

interface MarkdownInputProps {
  value: string;
  label: string;
  disabled: boolean;
  mode: EditorMode;
  viewState: EditorViewState;
  editorRef: RefObject<EditorView | null>;
  onChange: (value: string) => void;
  onViewStateChange: (state: EditorViewState) => void;
  onSelectionChange: (selected: boolean) => void;
  onQuoteSelection?: (quote: SelectionQuote) => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
}

export function MarkdownInput(props: MarkdownInputProps) {
  const prefs = useEditorPrefs();
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  const preview = useRef(new Compartment());
  const editable = useRef(new Compartment());
  useLayoutEffect(() => {
    latest.current = props;
  });
  const { editorRef, disabled, value, mode } = props;

  useLayoutEffect(() => {
    if (!host.current) return;
    const initial = latest.current;
    const length = initial.value.replace(/\r\n/g, "\n").length;
    const position = (n: number) => Math.min(n, length);
    let restoring = true;
    const report = () => {
      if (restoring) return;
      const { anchor, head } = view.state.selection.main;
      latest.current.onViewStateChange({
        anchor,
        head,
        scrollTop: view.scrollDOM.scrollTop,
      });
    };
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: initial.value,
        selection: EditorSelection.single(
          position(initial.viewState.anchor),
          position(initial.viewState.head),
        ),
        extensions: [
          // Keep the document's existing line-ending convention on serialization.
          EditorState.lineSeparator.of(initial.value.includes("\r\n") ? "\r\n" : "\n"),
          markdown({ extensions: GFM }),
          paragraphSpacing,
          history(),
          searchMatchHighlight,
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({
            "aria-label": initial.label,
            "aria-multiline": "true",
            role: "textbox",
          }),
          editable.current.of([
            EditorState.readOnly.of(initial.disabled),
            EditorView.editable.of(!initial.disabled),
          ]),
          preview.current.of(initial.mode === "live" ? markdownPreview : []),
          keymap.of([
            { key: "Mod-b", run: (editor) => toggleMarkdownFormat(editor, "**") },
            { key: "Mod-i", run: (editor) => toggleMarkdownFormat(editor, "*") },
            { key: "Mod-u", run: (editor) => toggleMarkdownFormat(editor, "<u>", "</u>") },
            { key: "Mod-Shift-x", run: (editor) => toggleMarkdownFormat(editor, "~~") },
            {
              key: "Mod-Shift-l",
              run: (editor) => {
                const quote = quoteSelection(editor.state);
                if (!quote || !latest.current.onQuoteSelection) return false;
                latest.current.onQuoteSelection(quote);
                return true;
              },
            },
            ...markdownKeymap,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.updateListener.of((update) => {
            if (
              update.docChanged &&
              update.transactions.some((tr) => !tr.annotation(externalUpdate))
            ) {
              latest.current.onChange(update.state.sliceDoc());
            }
            if (update.selectionSet || update.docChanged) {
              latest.current.onSelectionChange(Boolean(quoteSelection(update.state)));
              report();
            }
          }),
        ],
      }),
    });
    editorRef.current = view;
    view.scrollDOM.addEventListener("scroll", report);
    const frame = requestAnimationFrame(() => {
      view.scrollDOM.scrollTop = initial.viewState.scrollTop;
      restoring = false;
      initial.onSelectionChange(Boolean(quoteSelection(view.state)));
    });
    // Flush the actual scroll position before the browser captures a refreshed session.
    window.addEventListener("pagehide", report);
    window.addEventListener("beforeunload", report);
    return () => {
      report();
      cancelAnimationFrame(frame);
      view.scrollDOM.removeEventListener("scroll", report);
      window.removeEventListener("pagehide", report);
      window.removeEventListener("beforeunload", report);
      view.destroy();
      editorRef.current = null;
    };
  }, [editorRef]);

  useEffect(() => {
    editorRef.current?.dispatch({
      effects: preview.current.reconfigure(mode === "live" ? markdownPreview : []),
    });
  }, [editorRef, mode]);

  useEffect(() => {
    editorRef.current?.requestMeasure();
  }, [editorRef, prefs]);

  useEffect(() => {
    editorRef.current?.dispatch({
      effects: editable.current.reconfigure([
        EditorState.readOnly.of(disabled),
        EditorView.editable.of(!disabled),
      ]),
    });
  }, [disabled, editorRef]);

  useEffect(() => {
    const view = editorRef.current;
    if (!view || view.state.sliceDoc() === value) return;
    const { anchor, head } = view.state.selection.main;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      selection: EditorSelection.single(
        Math.min(anchor, view.state.toText(value).length),
        Math.min(head, view.state.toText(value).length),
      ),
      annotations: [externalUpdate.of(true), Transaction.addToHistory.of(false)],
    });
  }, [editorRef, value]);

  return (
    <div ref={host} className="manuscript markdown-input" onContextMenu={props.onContextMenu} />
  );
}

// External reloads must not feed back into the draft's onChange callback.
const externalUpdate = Annotation.define<boolean>();
