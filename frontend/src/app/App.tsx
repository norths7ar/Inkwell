import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { z } from "zod";
import { Pencil, Trash2 } from "lucide-react";
import { Alert, Button, Dialog, Menu, MenuItem } from "../components/ui";
import { errorText, remove, request, upload } from "../lib/api";
import { createBookSettingsDraftStore } from "../lib/bookSettingsDraft";
import { bookSchema, type Book } from "../lib/schema";
import { EventsProvider, useEvents } from "../lib/events";
import { Workspace, type AppRoute } from "../features/documents/Workspace";
import { HomeScene } from "../features/home";
import { BookShowcase } from "../features/home/BookShowcase";
import { BookSettings } from "../features/book-settings/BookSettings";
import { BookSettingsPage } from "../features/book-settings/BookSettingsPage";
import { useGlobalSettingsPage } from "../features/settings/GlobalSettingsPage";
import { loadWorkspaceSession, readWorkspaceLocation } from "../lib/workspaceSession";
import "../features/home/home-actions.css";
import { useSceneTransition } from "./useSceneTransition";
import type { HomeSceneHandle } from "../features/home/types";
import "./scene-transition.css";

const LAST_BOOK_KEY = "inkwell:last-book-id";

function InkwellApp() {
  const [initialLocation] = useState(readWorkspaceLocation);
  const [books, setBooks] = useState<Book[]>([]);
  const [route, setRoute] = useState<AppRoute>(initialLocation.route);
  const [activeBookId, setActiveBookId] = useState<string | null>(initialLocation.bookId);
  const [lastBookId, setLastBookId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(LAST_BOOK_KEY);
    } catch {
      return null;
    }
  });
  const [searchOpen, setSearchOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const refreshBooks = useCallback(() => setRevision((value) => value + 1), []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { page: globalSettingsPage, allowLeave: allowSettingsLeave } = useGlobalSettingsPage({
    open: settingsOpen,
    onOpenChange: setSettingsOpen,
    standalone: route === "shelf",
  });
  const [settingsBookId, setSettingsBookId] = useState<string | null>(null);
  const [creatingBook, setCreatingBook] = useState(false);
  const [bookDraftStore] = useState(createBookSettingsDraftStore);
  const [deletion, setDeletion] = useState<Book | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deletionError, setDeletionError] = useState("");
  const [importError, setImportError] = useState("");
  const [importing, setImporting] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  const importInFlight = useRef(false);
  const home = useRef<HTMLDivElement>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const homeScene = useRef<HomeSceneHandle>(null);

  const openBook = useCallback(
    (book: Book, nextRoute?: Exclude<AppRoute, "shelf">, openSearch = false) => {
      setSettingsOpen(false);
      setSettingsBookId(null);
      try {
        localStorage.setItem(LAST_BOOK_KEY, book.id);
      } catch {
        /* Optional preference. */
      }
      setBooks((current) =>
        current.some((item) => item.id === book.id) ? current : [...current, book],
      );
      setLastBookId(book.id);
      setActiveBookId(book.id);
      const savedRoute = loadWorkspaceSession(book.id)?.route;
      setRoute(nextRoute ?? (savedRoute && savedRoute !== "shelf" ? savedRoute : "chapters"));
      setSearchOpen(openSearch);
    },
    [],
  );

  useEvents((event) => {
    if (
      event.type === "resync_required" ||
      (event.type === "content_changed" &&
        (event.resource === "book" || event.resource === "chapter"))
    )
      refreshBooks();
  });

  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      void request("/books", z.array(bookSchema))
        .then((items) => {
          if (!current) return;
          setBooks(items);
          setLoaded(true);
          setError("");
        })
        .catch((failure: unknown) => {
          if (current) setError(errorText(failure));
        });
    }, 60);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [revision]);

  useEffect(() => {
    function protectBookDrafts(event: BeforeUnloadEvent) {
      if (!bookDraftStore.hasVolatileDrafts()) return;
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", protectBookDrafts);
    return () => window.removeEventListener("beforeunload", protectBookDrafts);
  }, [bookDraftStore]);

  const returnToShelf = useCallback(() => {
    setSettingsOpen(false);
    setSettingsBookId(null);
    setRoute("shelf");
    refreshBooks();
  }, [refreshBooks]);
  const reportTransitionError = useCallback((failure: unknown) => setError(errorText(failure)), []);
  const prepareWorkspace = useCallback(
    async (id: string, destination: "workspace" | "settings", signal: AbortSignal) => {
      const book = books.find((item) => item.id === id);
      if (!book) throw new Error("作品已不存在，请返回书架重试。");
      let resumeRoute: Exclude<AppRoute, "shelf"> = "chapters";
      const selected = loadWorkspaceSession(id)?.selected;
      if (destination === "workspace" && selected?.kind === "entry") {
        try {
          const entry = await request(
            `/entries/${selected.id}`,
            z.object({ kind: z.enum(["character", "world", "outline", "note"]) }),
            { signal },
          );
          resumeRoute =
            entry.kind === "character"
              ? "characters"
              : entry.kind === "note"
                ? "notes"
                : entry.kind;
        } catch {
          // Deleted recent documents fall back to the chapter browser.
        }
      }
      if (signal.aborted) return;
      flushSync(() => {
        openBook(book, resumeRoute);
        if (destination === "settings") setSettingsOpen(true);
      });
    },
    [books, openBook],
  );
  const {
    motion,
    transitionBook,
    cancel: cancelTransition,
  } = useSceneTransition({
    home,
    homeScene,
    workspace,
    onPrepare: prepareWorkspace,
    onReturn: returnToShelf,
    onError: reportTransitionError,
  });
  useEffect(() => {
    if (loaded && activeBookId && !books.some((book) => book.id === activeBookId)) {
      cancelTransition();
      setActiveBookId(null);
      returnToShelf();
    }
  }, [loaded, activeBookId, books, cancelTransition, returnToShelf]);

  const activeBook = books.find((item) => item.id === activeBookId) ?? null;
  const fallbackBook = books.find((item) => item.id === lastBookId) ?? books[0] ?? null;
  // A fresh shelf load has no active workspace. Keep a previously opened book
  // mounted on return to the shelf, but wait for an explicit selection otherwise.
  const targetBook = activeBook ?? (route === "shelf" || activeBookId ? null : fallbackBook);
  const showHome = route === "shelf";
  const phase = motion ?? (showHome ? "home" : "workspace");

  function editBook(book: Book) {
    if (!allowSettingsLeave()) return;
    setSettingsOpen(false);
    if (route === "shelf") {
      void transitionBook(book.id).then((entered) => {
        if (entered) setSettingsBookId(book.id);
      });
    } else {
      setSettingsBookId(book.id);
    }
  }

  function confirmDeleteBook(book: Book) {
    setDeletionError("");
    setDeletion(book);
  }

  async function importBook(file: File) {
    if (importInFlight.current) return;
    importInFlight.current = true;
    setImportError("");
    setImporting(true);
    try {
      const imported = await upload("/books/import", bookSchema, file, "POST", "application/zip");
      refreshBooks();
      openBook(imported);
    } catch (failure: unknown) {
      setImportError(errorText(failure));
    } finally {
      importInFlight.current = false;
      setImporting(false);
    }
  }

  return (
    <>
      <input
        ref={importInput}
        type="file"
        accept=".zip,application/zip"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void importBook(file);
        }}
      />
      <div className="app-scenes" data-phase={phase}>
        <div
          ref={home}
          className="home-scene"
          inert={phase !== "home" || settingsOpen}
          aria-hidden={phase !== "home" || settingsOpen}
        >
          <HomeScene
            ref={homeScene}
            books={books.map((book) => ({
              id: book.id,
              title: book.title,
              chapterCount: book.chapter_count,
              wordCount: book.word_count,
              updatedAt: book.updated_at,
              coverUrl: book.cover_path ? `/api/books/${book.id}/cover` : undefined,
            }))}
            onEnterWorkspace={(id) => {
              const book = books.find((item) => item.id === id);
              if (book) void transitionBook(book.id);
            }}
            onNewBook={() => setCreatingBook(true)}
            onImportBook={() => {
              if (!importInFlight.current) importInput.current?.click();
            }}
            onOpenSettings={() => {
              const firstBook = books[0];
              if (firstBook) void transitionBook(firstBook.id, false, "settings");
              else setSettingsOpen(true);
            }}
            renderShowcase={(context) => {
              const book = books.find((item) => item.id === context.book.id);
              return (
                <>
                  <BookShowcase key={context.book.id} {...context} />
                  {book && (
                    <Menu
                      label={`管理作品 ${book.title}`}
                      iconOnly
                      size="compact"
                      align="start"
                      triggerClassName="home-scene-book-menu"
                    >
                      <MenuItem onSelect={() => editBook(book)}>
                        <Pencil size={14} /> 作品设置
                      </MenuItem>
                      <MenuItem onSelect={() => confirmDeleteBook(book)} danger>
                        <Trash2 size={14} /> 删除作品
                      </MenuItem>
                    </Menu>
                  )}
                </>
              );
            }}
          />
          <div className="home-scene-notices">
            {importing && <p role="status">正在导入作品…</p>}
            <Alert>{importError || error}</Alert>
          </div>
        </div>
        <div
          ref={workspace}
          className="workspace-scene"
          inert={phase !== "workspace"}
          aria-hidden={phase !== "workspace"}
        >
          <Workspace
            beforeNavigate={allowSettingsLeave}
            globalSettingsActive={settingsOpen}
            settingsPage={
              !showHome && globalSettingsPage ? (
                globalSettingsPage
              ) : settingsBookId && activeBook?.id === settingsBookId ? (
                <BookSettingsPage
                  key={settingsBookId}
                  book={activeBook}
                  draftStore={bookDraftStore}
                  onSaved={(saved, closePage) => {
                    setBooks((current) =>
                      current.map((item) => (item.id === saved.id ? saved : item)),
                    );
                    if (closePage)
                      setSettingsBookId((current) => (current === saved.id ? null : current));
                    refreshBooks();
                  }}
                />
              ) : undefined
            }
            interactive={phase === "workspace" && !settingsOpen}
            books={books}
            activeBook={activeBook}
            targetBook={targetBook}
            route={route}
            searchOpen={searchOpen}
            onSearchOpenChange={(open) => {
              if (open && !allowSettingsLeave()) return;
              if (open) setSettingsOpen(false);
              setSearchOpen(open);
            }}
            onOpenBook={openBook}
            onRouteChange={(next) => {
              if (!allowSettingsLeave()) return;
              if (next === "shelf" && activeBook) {
                void transitionBook(activeBook.id, true);
                return;
              }
              setSettingsOpen(false);
              setSettingsBookId(null);
              if (next !== "shelf" && targetBook) {
                openBook(targetBook, next);
              } else {
                setRoute(next);
              }
            }}
            onEditBook={editBook}
            onSettings={() => setSettingsOpen(true)}
          />
        </div>
        {showHome && globalSettingsPage && (
          <div className="home-settings-layout">{globalSettingsPage}</div>
        )}
      </div>
      <BookSettings
        open={creatingBook}
        book={null}
        draftStore={bookDraftStore}
        onClose={() => setCreatingBook(false)}
        onSaved={(saved) => {
          setCreatingBook(false);
          openBook(saved);
          refreshBooks();
        }}
      />
      <Dialog
        open={deletion !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setDeletion(null);
        }}
        title="删除作品"
        description={`「${deletion?.title ?? ""}」的章节、设定与会话也会删除，此操作无法撤销。`}
      >
        <Alert>{deletionError}</Alert>
        <div className="row end">
          <Button disabled={busy} onClick={() => setDeletion(null)}>
            取消
          </Button>
          <Button
            tone="danger"
            disabled={busy}
            onClick={() => {
              if (!deletion) return;
              const removedId = deletion.id;
              setDeletionError("");
              setBusy(true);
              void remove(`/books/${removedId}`)
                .then(() => {
                  setDeletion(null);
                  bookDraftStore.write(removedId, {});
                  if (activeBookId === removedId) {
                    setActiveBookId(null);
                    setRoute("shelf");
                  }
                  refreshBooks();
                })
                .catch((failure: unknown) => setDeletionError(errorText(failure)))
                .finally(() => setBusy(false));
            }}
          >
            确认删除
          </Button>
        </div>
      </Dialog>
    </>
  );
}

export default function App() {
  return (
    <EventsProvider>
      <InkwellApp />
    </EventsProvider>
  );
}
