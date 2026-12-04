import { syntaxTree } from "@codemirror/language";
import { EditorSelection, StateEffect, type EditorState, type Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { markdownTablePreview, tableComposition, tableFocus } from "./markdownTablePreview";
import { getSearchMatch } from "./searchNavigation";

const refreshPreview = StateEffect.define<null>();

class BulletWidget extends WidgetType {
  toDOM() {
    const bullet = document.createElement("span");
    bullet.className = "cm-md-bullet";
    bullet.textContent = "•";
    bullet.setAttribute("aria-hidden", "true");
    return bullet;
  }
}

class RuleWidget extends WidgetType {
  toDOM() {
    const rule = document.createElement("span");
    rule.className = "cm-md-hr";
    rule.setAttribute("aria-hidden", "true");
    return rule;
  }
}

function touchesSelection(state: EditorState, from: number, to: number, focused: boolean) {
  return focused && state.selection.ranges.some((range) => range.from <= to && range.to >= from);
}

/** Display decorations never rewrite the source document or its selection coordinates. */
export function markdownDecorations(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
  focused: boolean,
): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const lineClasses = new Map<number, Set<string>>();
  const underlineStack: { from: number; to: number }[] = [];
  const tree = syntaxTree(state);
  const searchMatch = getSearchMatch(state);
  const searchReveals = (from: number, to: number) =>
    searchMatch !== null && searchMatch.from < to && searchMatch.to > from;
  const visible = (from: number, to: number) =>
    visibleRanges.some((range) => range.from <= to && range.to >= from);
  const mark = (from: number, to: number, className: string) => {
    if (from < to) ranges.push(Decoration.mark({ class: className }).range(from, to));
  };
  const hide = (from: number, to: number) => {
    if (from >= to || searchReveals(from, to)) return false;
    ranges.push(Decoration.replace({}).range(from, to));
    return true;
  };
  const styleLines = (from: number, to: number, className: string) => {
    const first = state.doc.lineAt(from).number;
    const last = state.doc.lineAt(to).number;
    for (let number = first; number <= last; number++) {
      const line = state.doc.line(number);
      if (!visible(line.from, line.to)) continue;
      const classes = lineClasses.get(line.from) ?? new Set<string>();
      classes.add(className);
      lineClasses.set(line.from, classes);
    }
  };

  tree.iterate({
    enter(node) {
      const name = node.name;
      // Inline HTML pairs may straddle the viewport within a long paragraph.
      // Traverse inline containers outside it, but still skip unrelated blocks.
      if (
        !visible(node.from, node.to) &&
        !["HTMLTag", "StrongEmphasis", "Emphasis", "Strikethrough", "Link"].includes(name)
      ) {
        return false;
      }
      if (name === "Paragraph" || name === "TableCell" || name.includes("Heading")) {
        underlineStack.length = 0;
      }
      const active = touchesSelection(state, node.from, node.to, focused);
      const className =
        name === "StrongEmphasis"
          ? "cm-md-strong"
          : name === "Emphasis"
            ? "cm-md-emphasis"
            : name === "Strikethrough"
              ? "cm-md-strike"
              : name === "InlineCode"
                ? "cm-md-code"
                : null;
      if (className) {
        mark(node.from, node.to, className);
        if (!active) {
          for (let child = node.node.firstChild; child; child = child.nextSibling) {
            if (["EmphasisMark", "StrikethroughMark", "CodeMark"].includes(child.name)) {
              hide(child.from, child.to);
            }
          }
        }
        if (name === "InlineCode") return false;
      }

      const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(name);
      if (heading) {
        styleLines(node.from, node.to, `cm-md-heading cm-md-h${heading[1]}`);
        if (!active) {
          for (let child = node.node.firstChild; child; child = child.nextSibling) {
            if (child.name === "HeaderMark") {
              let end = child.to;
              if (state.sliceDoc(end, end + 1) === " ") end++;
              hide(child.from, end);
            }
          }
        }
      } else if (name === "Blockquote") {
        styleLines(node.from, node.to, "cm-md-quote");
      } else if (name === "QuoteMark") {
        const line = state.doc.lineAt(node.from);
        if (!touchesSelection(state, node.from, line.to, focused)) {
          const end = state.sliceDoc(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
          hide(node.from, end);
        }
      } else if (name === "ListMark" && !/^\d/.test(state.sliceDoc(node.from, node.to))) {
        const line = state.doc.lineAt(node.from);
        if (
          !touchesSelection(state, node.from, line.to, focused) &&
          !searchReveals(node.from, node.to)
        ) {
          ranges.push(Decoration.replace({ widget: new BulletWidget() }).range(node.from, node.to));
        }
      } else if (name === "FencedCode") {
        styleLines(node.from, node.to, "cm-md-code-line");
        if (!active) {
          for (let child = node.node.firstChild; child; child = child.nextSibling) {
            if (child.name === "CodeMark" || child.name === "CodeInfo") {
              if (hide(child.from, child.to) && child.name === "CodeMark") {
                styleLines(child.from, child.to, "cm-md-code-fence");
              }
            }
          }
        }
        return false;
      } else if (name === "CodeBlock") {
        styleLines(node.from, node.to, "cm-md-code-line");
        return false;
      } else if (name === "Table") {
        styleLines(node.from, node.to, "cm-md-table-line");
        return false;
      } else if (name === "HorizontalRule") {
        if (!active && !searchReveals(node.from, node.to)) {
          ranges.push(Decoration.replace({ widget: new RuleWidget() }).range(node.from, node.to));
        }
      } else if (name === "Link") {
        mark(node.from, node.to, "cm-md-link");
        if (!active) {
          let openMark: { from: number; to: number } | null = null;
          let closeMark: { from: number; to: number } | null = null;
          for (let child = node.node.firstChild; child; child = child.nextSibling) {
            if (child.name !== "LinkMark") continue;
            const text = state.sliceDoc(child.from, child.to);
            if (!openMark && text === "[") openMark = { from: child.from, to: child.to };
            else if (openMark && !closeMark && text === "]") {
              closeMark = { from: child.from, to: child.to };
              break;
            }
          }
          if (openMark && closeMark) {
            hide(openMark.from, openMark.to);
            hide(closeMark.from, node.to);
          }
        }
      } else if (name === "HTMLTag") {
        const tag = state.sliceDoc(node.from, node.to).toLowerCase();
        if (tag === "<u>") {
          underlineStack.push({ from: node.from, to: node.to });
        } else if (tag === "</u>") {
          const open = underlineStack.pop();
          if (open) {
            mark(open.to, node.from, "cm-md-underline");
            if (!touchesSelection(state, open.from, node.to, focused)) {
              hide(open.from, open.to);
              hide(node.from, node.to);
            }
          }
        }
      }
    },
  });
  for (const [from, classes] of lineClasses) {
    ranges.push(Decoration.line({ class: [...classes].join(" ") }).range(from));
  }
  return Decoration.set(ranges, true);
}

function paragraphDecorations(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  syntaxTree(view.state).iterate({
    enter(node) {
      if (node.name === "Document") return;
      if (node.name !== "Paragraph" || node.node.prevSibling?.name !== "Paragraph") return false;
      if (!view.visibleRanges.some(({ from, to }) => from <= node.from && to >= node.from))
        return false;
      ranges.push(
        Decoration.line({ class: "cm-prose-paragraph-start" }).range(
          view.state.doc.lineAt(node.from).from,
        ),
      );
      return false;
    },
  });
  return Decoration.set(ranges, true);
}

// Typography also applies in source mode without hiding or rewriting Markdown.
export const paragraphSpacing = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = paragraphDecorations(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = paragraphDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const previewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    composing = false;
    destroyed = false;

    constructor(view: EditorView) {
      this.decorations = markdownDecorations(view.state, view.visibleRanges, view.hasFocus);
      // Re-entering live mode may create the field while the editor already has focus.
      queueMicrotask(() => {
        if (!this.destroyed && view.hasFocus) view.dispatch({ effects: tableFocus.of(true) });
      });
    }

    update(update: ViewUpdate) {
      if (this.composing || update.view.composing) {
        this.decorations = this.decorations.map(update.changes);
        return;
      }
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.focusChanged ||
        getSearchMatch(update.startState) !== getSearchMatch(update.state) ||
        syntaxTree(update.startState) !== syntaxTree(update.state) ||
        update.transactions.some((transaction) =>
          transaction.effects.some((effect) => effect.is(refreshPreview)),
        )
      ) {
        this.decorations = markdownDecorations(
          update.state,
          update.view.visibleRanges,
          update.view.hasFocus,
        );
      }
    }

    destroy() {
      this.destroyed = true;
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    eventHandlers: {
      compositionstart(_event, view) {
        this.composing = true;
        view.dispatch({ effects: tableComposition.of(true) });
      },
      compositionend(_event, view) {
        this.composing = false;
        // Let CodeMirror finish the IME transaction before changing hidden ranges.
        requestAnimationFrame(() => {
          if (!this.destroyed) {
            view.dispatch({ effects: [refreshPreview.of(null), tableComposition.of(false)] });
          }
        });
      },
    },
  },
);

export const markdownPreview = [
  markdownTablePreview,
  previewPlugin,
  EditorView.baseTheme({
    ".cm-md-strong": { fontWeight: "700" },
    ".cm-md-emphasis": { fontStyle: "italic" },
    ".cm-md-strike": { textDecoration: "line-through" },
    ".cm-md-underline": { textDecoration: "underline", textUnderlineOffset: "3px" },
    ".cm-md-heading": { fontWeight: "700", lineHeight: "1.6", paddingTop: "0.35em" },
    ".cm-md-h1": { fontSize: "1.65em" },
    ".cm-md-h2": { fontSize: "1.4em" },
    ".cm-md-h3": { fontSize: "1.2em" },
    ".cm-md-h4, .cm-md-h5, .cm-md-h6": { fontSize: "1.05em" },
    ".cm-md-quote": {
      borderLeft: "3px solid var(--accent)",
      backgroundColor: "var(--bg-quote)",
      paddingLeft: "1em",
      color: "var(--ink-2)",
    },
    ".cm-md-bullet": { color: "var(--accent)" },
    ".cm-md-link": {
      color: "var(--accent)",
      textDecoration: "underline",
      textDecorationColor: "color-mix(in srgb, var(--accent) 35%, transparent)",
      textUnderlineOffset: "3px",
    },
    ".cm-md-code": {
      fontFamily: "ui-monospace, monospace",
      fontSize: "0.9em",
      backgroundColor: "var(--accent-soft)",
      borderRadius: "4px",
      padding: "1px 4px",
    },
    ".cm-md-code-line, .cm-md-table-line": {
      fontFamily: "ui-monospace, monospace",
      fontSize: "0.9em",
      backgroundColor: "var(--bg-quote)",
    },
    ".cm-md-code-fence": {
      fontSize: "0.4em",
      lineHeight: "1",
    },
    ".cm-md-hr": {
      display: "inline-block",
      width: "100%",
      height: "1px",
      backgroundColor: "var(--line)",
      verticalAlign: "middle",
    },
  }),
];

/** Toggle source delimiters in a single undoable edit, preserving selected text. */
export function toggleMarkdownFormat(view: EditorView, prefix: string, suffix = prefix): boolean {
  if (view.state.readOnly) return false;
  const state = view.state;
  const changes = state.changeByRange((range) => {
    const selected = state.sliceDoc(range.from, range.to);
    const surrounded =
      range.from >= prefix.length &&
      state.sliceDoc(range.from - prefix.length, range.from) === prefix &&
      state.sliceDoc(range.to, range.to + suffix.length) === suffix;
    const includesMarks =
      selected.length >= prefix.length + suffix.length &&
      selected.startsWith(prefix) &&
      selected.endsWith(suffix);
    if (surrounded || includesMarks) {
      const from = surrounded ? range.from - prefix.length : range.from;
      const to = surrounded ? range.to + suffix.length : range.to;
      const text = surrounded ? selected : selected.slice(prefix.length, -suffix.length);
      const length = range.to - range.from - (surrounded ? 0 : prefix.length + suffix.length);
      return {
        changes: { from, to, insert: text },
        range: EditorSelection.range(from, from + length),
      };
    }
    return {
      changes: { from: range.from, to: range.to, insert: prefix + selected + suffix },
      range: EditorSelection.range(range.from + prefix.length, range.to + prefix.length),
    };
  });
  view.dispatch({ ...changes, scrollIntoView: true, userEvent: "input.format" });
  view.focus();
  return true;
}
