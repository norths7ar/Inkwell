import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, keymap } from "@codemirror/view";

type SearchRange = { from: number; to: number };

export type SearchOccurrence = SearchRange & {
  text: string;
  excerpt: string;
  excerpt_from: number;
  excerpt_to: number;
};

export type SearchNavigation = {
  requestId: number;
  field: "title" | "body";
  query: string;
  occurrence?: SearchOccurrence;
  sourceContent?: string;
};

/** Validate the saved range against the same LF-normalized document. */
export function locateSearchOccurrence(
  source: string,
  { text, from, to }: SearchOccurrence,
  sourceVerified: boolean,
): SearchRange | null {
  if (!sourceVerified || !text || from < 0 || to !== from + text.length) return null;
  return source.slice(from, to) === text ? { from, to } : null;
}

export const setSearchMatch = StateEffect.define<SearchRange | null>();
const searchMark = Decoration.mark({ class: "cm-search-hit" });
const searchMatch = StateField.define<SearchRange | null>({
  create: () => null,
  update(previous, transaction) {
    if (transaction.docChanged) return null;
    for (const effect of transaction.effects) {
      if (effect.is(setSearchMatch)) return effect.value;
    }
    return previous;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (range) =>
      range ? Decoration.set([searchMark.range(range.from, range.to)]) : Decoration.none,
    ),
});

export function getSearchMatch(state: EditorState) {
  return state.field(searchMatch, false) ?? null;
}

export function clearSearchMatch(view: EditorView): boolean {
  if (!getSearchMatch(view.state)) return false;
  view.dispatch({ effects: setSearchMatch.of(null) });
  return true;
}

export const searchMatchHighlight = [
  searchMatch,
  keymap.of([{ key: "Escape", run: clearSearchMatch }]),
];
