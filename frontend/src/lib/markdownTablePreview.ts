import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from "@codemirror/view";

type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];
type InlinePart = string | { tag: "strong" | "em" | "s" | "code" | "u"; parts: InlinePart[] };
interface TableCell {
  from: number;
  parts: InlinePart[];
}

export const tableComposition = StateEffect.define<boolean>();
export const tableFocus = StateEffect.define<boolean>();

function inlineParts(state: EditorState, node: SyntaxNode): InlinePart[] {
  const result: InlinePart[] = [];
  const stack = [result];
  let cursor = node.from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    const parts = stack[stack.length - 1] ?? result;
    if (cursor < child.from) parts.push(state.doc.sliceString(cursor, child.from));
    const raw = state.doc.sliceString(child.from, child.to);
    const tag =
      child.name === "StrongEmphasis"
        ? "strong"
        : child.name === "Emphasis"
          ? "em"
          : child.name === "Strikethrough"
            ? "s"
            : child.name === "InlineCode"
              ? "code"
              : null;
    if (tag) {
      parts.push({ tag, parts: inlineParts(state, child) });
    } else if (["EmphasisMark", "StrikethroughMark", "CodeMark"].includes(child.name)) {
      // Delimiters remain in the source document, not in the rendered cell.
    } else if (child.name === "HTMLTag" && raw === "<u>") {
      let closing = child.nextSibling;
      while (
        closing &&
        !(closing.name === "HTMLTag" && state.doc.sliceString(closing.from, closing.to) === "</u>")
      ) {
        closing = closing.nextSibling;
      }
      if (closing) {
        const inner: InlinePart[] = [];
        parts.push({ tag: "u", parts: inner });
        stack.push(inner);
      } else {
        parts.push(raw);
      }
    } else if (child.name === "HTMLTag" && raw === "</u>" && stack.length > 1) {
      stack.pop();
    } else if (child.name === "Escape") {
      parts.push(raw.slice(1));
    } else {
      parts.push(raw);
    }
    cursor = child.to;
  }
  if (cursor < node.to)
    (stack[stack.length - 1] ?? result).push(state.doc.sliceString(cursor, node.to));
  return result;
}

function rowCells(state: EditorState, row: SyntaxNode): TableCell[] {
  const delimiters = row.getChildren("TableDelimiter");
  const parsed = row.getChildren("TableCell");
  const spans: { from: number; to: number }[] = [];
  let from = row.from;
  for (const delimiter of delimiters) {
    spans.push({ from, to: delimiter.from });
    from = delimiter.to;
  }
  spans.push({ from, to: row.to });
  const first = spans[0];
  if (delimiters.length && first && !state.doc.sliceString(first.from, first.to).trim())
    spans.shift();
  const last = spans[spans.length - 1];
  if (delimiters.length && last && !state.doc.sliceString(last.from, last.to).trim()) spans.pop();
  return spans.map((span) => {
    const cell = parsed.find((candidate) => candidate.from >= span.from && candidate.to <= span.to);
    return { from: cell?.from ?? span.from, parts: cell ? inlineParts(state, cell) : [] };
  });
}

function appendParts(parent: HTMLElement, parts: InlinePart[]) {
  for (const part of parts) {
    if (typeof part === "string") parent.append(document.createTextNode(part));
    else {
      const child = document.createElement(part.tag);
      appendParts(child, part.parts);
      parent.append(child);
    }
  }
}

class TableWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly source: string,
    readonly rows: TableCell[][],
    readonly alignment: ("left" | "right" | "center")[],
  ) {
    super();
  }

  eq(other: TableWidget) {
    return this.from === other.from && this.source === other.source;
  }

  toDOM(view: EditorView) {
    const wrapper = document.createElement("div");
    wrapper.className = "cm-md-table-preview";
    wrapper.tabIndex = 0;
    const table = document.createElement("table");
    const head = document.createElement("thead");
    const body = document.createElement("tbody");
    const columns = this.rows[0]?.length ?? 0;
    const enter = (position: number) => {
      view.dispatch({
        selection: { anchor: position },
        effects: tableFocus.of(true),
        scrollIntoView: true,
      });
      view.focus();
    };
    this.rows.forEach((cells, index) => {
      const row = document.createElement("tr");
      for (let column = 0; column < columns; column++) {
        const cell = cells[column];
        const element = document.createElement(index === 0 ? "th" : "td");
        element.style.textAlign = this.alignment[column] ?? "left";
        appendParts(element, cell?.parts ?? []);
        element.addEventListener("pointerdown", (event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          enter(cell?.from ?? cells[cells.length - 1]?.from ?? this.from);
        });
        row.append(element);
      }
      (index === 0 ? head : body).append(row);
    });
    wrapper.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      enter(this.rows[0]?.[0]?.from ?? this.from);
    });
    table.append(head, body);
    wrapper.append(table);
    return wrapper;
  }

  ignoreEvent() {
    return true;
  }
}

function tableDecorations(state: EditorState, focused: boolean): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== "Table") return;
      if (
        focused &&
        state.selection.ranges.some((range) => range.from <= node.to && range.to >= node.from)
      ) {
        return false;
      }
      const rows = [
        ...node.node.getChildren("TableHeader"),
        ...node.node.getChildren("TableRow"),
      ].map((row) => rowCells(state, row));
      const delimiter = node.node.getChild("TableDelimiter");
      const alignment = delimiter
        ? state.doc
            .sliceString(delimiter.from, delimiter.to)
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((cell): "left" | "right" | "center" => {
              const trimmed = cell.trim();
              return trimmed.endsWith(":")
                ? trimmed.startsWith(":")
                  ? "center"
                  : "right"
                : "left";
            })
        : [];
      ranges.push(
        Decoration.replace({
          block: true,
          widget: new TableWidget(
            node.from,
            state.doc.sliceString(node.from, node.to),
            rows,
            alignment,
          ),
        }).range(node.from, node.to),
      );
      return false;
    },
  });
  return Decoration.set(ranges, true);
}

interface TablePreviewState {
  focused: boolean;
  composing: boolean;
  decorations: DecorationSet;
}

export const tablePreviewState = StateField.define<TablePreviewState>({
  create(state) {
    return { focused: false, composing: false, decorations: tableDecorations(state, false) };
  },
  update(previous, transaction) {
    let { focused, composing } = previous;
    for (const effect of transaction.effects) {
      if (effect.is(tableFocus)) focused = effect.value;
      if (effect.is(tableComposition)) composing = effect.value;
    }
    const changed =
      transaction.docChanged ||
      transaction.selection ||
      focused !== previous.focused ||
      composing !== previous.composing ||
      syntaxTree(transaction.startState) !== syntaxTree(transaction.state);
    return {
      focused,
      composing,
      decorations: composing
        ? previous.decorations.map(transaction.changes)
        : changed
          ? tableDecorations(transaction.state, focused)
          : previous.decorations,
    };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

function enterAdjacentTable(view: EditorView, forward: boolean, extend = false): boolean {
  const selection = view.state.selection.main;
  if (!selection.empty && !extend) return false;
  const next = view.moveVertically(selection, forward);
  let position: number | undefined;
  view.state
    .field(tablePreviewState)
    .decorations.between(
      Math.min(selection.head, next.head),
      Math.max(selection.head, next.head),
      (from, to) => {
        if (position !== undefined) return;
        if (forward && selection.head < from && next.head >= from) position = from;
        if (!forward && selection.head > to && next.head <= to) position = to;
      },
    );
  if (position === undefined) return false;
  view.dispatch({
    selection: { anchor: extend ? selection.anchor : position, head: position },
    effects: tableFocus.of(true),
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
}

export const markdownTablePreview = [
  tablePreviewState,
  keymap.of([
    {
      key: "ArrowDown",
      run: (view) => enterAdjacentTable(view, true),
      shift: (view) => enterAdjacentTable(view, true, true),
    },
    {
      key: "ArrowUp",
      run: (view) => enterAdjacentTable(view, false),
      shift: (view) => enterAdjacentTable(view, false, true),
    },
  ]),
  EditorView.focusChangeEffect.of((_state, focused) => tableFocus.of(focused)),
  EditorView.baseTheme({
    ".cm-md-table-preview": { overflowX: "auto", padding: "8px 0", outline: "none" },
    ".cm-md-table-preview:focus-visible": { outline: "1px solid #a1a1aa", outlineOffset: "2px" },
    ".cm-md-table-preview table": { width: "100%", borderCollapse: "collapse", fontSize: "0.95em" },
    ".cm-md-table-preview th, .cm-md-table-preview td": {
      border: "1px solid #d4d4d8",
      padding: "6px 10px",
      minWidth: "3em",
      cursor: "text",
    },
    ".cm-md-table-preview th": { fontWeight: "600", background: "#f4f4f5" },
    ".cm-md-table-preview code": {
      fontFamily: "ui-monospace, monospace",
      fontSize: "0.9em",
      background: "#f4f4f5",
    },
  }),
];
