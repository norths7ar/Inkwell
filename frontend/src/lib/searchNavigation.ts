import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, keymap } from "@codemirror/view";

type SearchRange = { from: number; to: number };

export type SearchOccurrence = SearchRange & {
  text: string;
  before: string;
  after: string;
  context_unique: boolean;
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

/** Locate a saved hit in the current LF-normalized document, including a local draft. */
export function locateSearchOccurrence(
  source: string,
  { text, before, after, context_unique, from: originalFrom, to: originalTo }: SearchOccurrence,
  sourceVerified = false,
): SearchRange | null {
  if (!text || originalTo !== originalFrom + text.length) return null;
  if (sourceVerified && source.slice(originalFrom, originalTo) === text) {
    return { from: originalFrom, to: originalTo };
  }
  // If the original anchor was repeated, the only surviving copy might not be
  // the one the author chose. A partial context is similarly not enough.
  if (!context_unique) return null;
  const context = before + text + after;
  const start = source.indexOf(context);
  if (
    start < 0 ||
    (!before && start !== 0) ||
    (!after && start + context.length !== source.length) ||
    source.indexOf(context, start + 1) !== -1
  )
    return null;
  const from = start + before.length;
  return { from, to: from + text.length };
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
