import { useRef, useLayoutEffect } from "react";
import { EditorView, Decoration, keymap } from "@codemirror/view";
import { EditorState, StateField, StateEffect } from "@codemirror/state";
import { history, historyKeymap, defaultKeymap } from "@codemirror/commands";
import { diffChars } from "diff";
type Point = { group: number; a: number; b: number };
export function compare(a: string, b: string) {
  const left: Point[] = [],
    right: Point[] = [],
    stops: { old: number; new: number }[] = [];
  let i = 0,
    j = 0,
    line = -1,
    row = 0;
  for (const c of diffChars(a, b, { timeout: 100 }) ?? [
    { removed: true, added: false, value: a },
    { added: true, removed: false, value: b },
  ]) {
    const len = c.value.length;
    if (c.removed || c.added) {
      if (line !== row) {
        stops.push({ old: i, new: j });
        line = row;
      }
      if (c.removed) left.push({ group: stops.length - 1, a: i, b: i + len });
      else right.push({ group: stops.length - 1, a: j, b: j + len });
    }
    if (!c.added) i += len;
    if (!c.removed) {
      j += len;
      if (!c.added) row += c.value.split("\n").length - 1;
    }
  }
  return { left, right, stops };
}
const paint = StateEffect.define<{ ranges: Point[]; focus: number }>();
const marks = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects)
      if (e.is(paint))
        return Decoration.set(
          e.value.ranges
            .filter((p) => p.b > p.a)
            .map((p) =>
              Decoration.mark({
                class: p.group === e.value.focus ? "revision target-change" : "revision",
                attributes: { "data-change": String(p.group) },
              }).range(p.a, p.b),
            ),
        );
    return value.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});
export function ReviewText({
  text,
  ranges,
  focus,
  edit,
  view,
}: {
  text: string;
  ranges: Point[];
  focus: number;
  edit?: (s: string) => void;
  view?: { current: EditorView | null };
}) {
  const root = useRef<HTMLDivElement>(null),
    ref = useRef<EditorView | null>(null),
    latest = useRef(edit),
    updating = useRef(false);
  latest.current = edit;
  const editable = !!edit;
  const initial = useRef(text);
  useLayoutEffect(() => {
    const v = new EditorView({
      parent: root.current!,
      doc: initial.current,
      extensions: [
        marks,
        EditorView.lineWrapping,
        EditorState.readOnly.of(!editable),
        EditorView.editable.of(editable),
        EditorView.contentAttributes.of({
          "aria-label": editable ? "编辑拟稿" : "阅读稿件",
          spellcheck: "false",
        }),
        history(),
        keymap.of([...historyKeymap, ...defaultKeymap]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !updating.current) latest.current?.(u.state.doc.toString());
        }),
      ],
    });
    ref.current = v;
    if (view) view.current = v;
    return () => {
      v.destroy();
      if (view) view.current = null;
    };
  }, [editable, view]);
  useLayoutEffect(() => {
    const v = ref.current!;
    if (v.state.doc.toString() !== text) {
      updating.current = true;
      v.dispatch({
        changes: { from: 0, to: v.state.doc.length, insert: text },
      });
      updating.current = false;
    }
    v.dispatch({ effects: paint.of({ ranges, focus }) });
  }, [text, ranges, focus, editable]);
  return <div className="proof-text" ref={root} />;
}
