import { z } from "zod";

const routeSchema = z.enum([
  "shelf",
  "chapters",
  "characters",
  "world",
  "outline",
  "notes",
  "discussion",
  "pending",
  "trash",
]);
const documentSchema = z.object({ kind: z.enum(["chapter", "entry"]), id: z.string().min(1) });
const editorViewSchema = z.object({
  anchor: z.number().int().nonnegative(),
  head: z.number().int().nonnegative(),
  scrollTop: z.number().nonnegative(),
});
const sessionSchema = z.object({
  route: routeSchema.default("chapters"),
  tabs: z.array(documentSchema),
  selected: documentSchema.nullable(),
  views: z.record(z.string(), editorViewSchema),
});

export type AppRoute = z.infer<typeof routeSchema>;
export type DocumentSelection = z.infer<typeof documentSchema>;
export type EditorViewState = z.infer<typeof editorViewSchema>;
export type WorkspaceSession = z.infer<typeof sessionSchema>;
export interface WorkspaceLocation {
  bookId: string | null;
  route: AppRoute;
  document: DocumentSelection | null;
}

export const DEFAULT_EDITOR_VIEW_STATE: EditorViewState = {
  anchor: 0,
  head: 0,
  scrollTop: 0,
};

export function documentKey(document: DocumentSelection): string {
  return `${document.kind}:${document.id}`;
}

export function sameDocument(a: DocumentSelection | null, b: DocumentSelection | null): boolean {
  return a === b || (a !== null && b !== null && a.kind === b.kind && a.id === b.id);
}

export function readWorkspaceLocation(search = window.location.search): WorkspaceLocation {
  const params = new URLSearchParams(search);
  const bookId = params.get("book");
  const route = routeSchema.safeParse(params.get("view"));
  if (!bookId || !route.success || route.data === "shelf") {
    return { bookId: null, route: "shelf", document: null };
  }
  const rawDocument = params.get("doc") ?? "";
  const colon = rawDocument.indexOf(":");
  const document = documentSchema.safeParse({
    kind: rawDocument.slice(0, colon),
    id: rawDocument.slice(colon + 1),
  });
  return { bookId, route: route.data, document: document.success ? document.data : null };
}

export function workspaceUrl(location: WorkspaceLocation, href = window.location.href): string {
  const url = new URL(href);
  for (const key of ["book", "view", "doc"]) url.searchParams.delete(key);
  if (location.bookId && location.route !== "shelf") {
    url.searchParams.set("book", location.bookId);
    url.searchParams.set("view", location.route);
    if (location.document) url.searchParams.set("doc", documentKey(location.document));
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

export function workspaceHistoryIndex(state: unknown): number | null {
  const parsed = z.object({ inkwellWorkspaceIndex: z.number().int() }).safeParse(state);
  return parsed.success ? parsed.data.inkwellWorkspaceIndex : null;
}

export function loadWorkspaceSession(bookId: string): WorkspaceSession | null {
  try {
    const raw = sessionStorage.getItem(`inkwell:workspace:${bookId}`);
    if (!raw) return null;
    const parsed = sessionSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function saveWorkspaceSession(bookId: string, session: WorkspaceSession): void {
  try {
    sessionStorage.setItem(`inkwell:workspace:${bookId}`, JSON.stringify(session));
  } catch {
    // Workspace restoration is optional; manuscript drafts have their own storage.
  }
}

export function reconcileWorkspaceSession(
  session: WorkspaceSession,
  exists: (document: DocumentSelection) => boolean,
): WorkspaceSession {
  const seen = new Set<string>();
  const tabs = session.tabs.filter((tab) => {
    const key = documentKey(tab);
    if (seen.has(key) || !exists(tab)) return false;
    seen.add(key);
    return true;
  });
  return {
    route: session.route,
    tabs,
    selected:
      session.selected === null
        ? null
        : (tabs.find((tab) => sameDocument(tab, session.selected)) ?? tabs[0] ?? null),
    views: Object.fromEntries(Object.entries(session.views).filter(([key]) => seen.has(key))),
  };
}
