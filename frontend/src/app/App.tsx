import { useScopedError } from "../lib/useScopedError";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { z } from "zod";
import { ArrowLeft, Download, Pencil, Trash2 } from "lucide-react";
import { Alert, Button, Dialog, Menu, MenuItem } from "../components/ui";
import { errorText, remove, request, upload } from "../lib/api";
import { createBookSettingsDraftStore } from "../lib/bookSettingsDraft";
import { bookSchema, type Book } from "../lib/schema";
import { EventsProvider, useEvents } from "../lib/events";
import { Workspace, type AppRoute } from "../features/documents/Workspace";
import { HomeScene } from "../features/home";
import { BookShowcase } from "../features/home/BookShowcase";
import { bookCoverUrl } from "../features/book-settings/bookSettingsForm";
import { BookSettings } from "../features/book-settings/BookSettings";
import { downloadBook } from "../features/book-settings/exportBook";
import { BookSettingsPage } from "../features/book-settings/BookSettingsPage";
import { useGlobalSettingsPage } from "../features/settings/GlobalSettingsPage";
import { loadWorkspaceSession, readWorkspaceLocation } from "../lib/workspaceSession";
import "../features/home/home-actions.css";
import { WindowControls } from "./WindowControls";
import { turnPage } from "./turnPage";
import { DeskHeader } from "./DeskHeader";
import { useSceneTransition, type Destination, type ShelfTarget } from "./useSceneTransition";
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
  const lastWorkspaceUrl = useRef<string | null>(null);
  const [shortcut, setShortcut] = useState<ShelfTarget>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const refreshBooks = useCallback(() => setRevision((value) => value + 1), []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { page: globalSettingsPage, allowLeave: allowSettingsLeave } = useGlobalSettingsPage({
    open: settingsOpen,
    onOpenChange: (open) => turnPage(() => setSettingsOpen(open)),
    standalone: route === "shelf",
  });
  const [settingsBookId, setSettingsBookId] = useState<string | null>(null);
  const [creatingBook, setCreatingBook] = useState(false);
  const [bookDraftStore] = useState(createBookSettingsDraftStore);
  const [deletion, setDeletion] = useState<Book | null>(null);
  const [busy, setBusy] = useState(false);
  const [listError, setListError] = useState("");
  const [deletionError, setDeletionError] = useState("");
  const [actionError, setActionError] = useScopedError(
    route === "shelf" && !settingsOpen && !settingsBookId && !creatingBook && !deletion
      ? "shelf"
      : null,
  );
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
      setShortcut(undefined);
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
        (event.resource === "book" ||
          event.resource === "chapter" ||
          event.resource === "trash" ||
          event.resource === "pending_change"))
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
          setListError("");
        })
        .catch((failure: unknown) => {
          if (current) setListError(errorText(failure));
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
    setShortcut(undefined);
    setRoute("shelf");
    refreshBooks();
  }, [refreshBooks]);
  const reportTransitionError = useCallback(
    (failure: unknown) => setActionError(errorText(failure)),
    [setActionError],
  );
  const prepareWorkspace = useCallback(
    (id: string, destination: Destination, signal: AbortSignal) => {
      const book = books.find((item) => item.id === id);
      if (!book) throw new Error("作品已不存在，请返回书架重试。");
      if (signal.aborted) return;
      flushSync(() => {
        const target = typeof destination === "object" ? destination : undefined;
        openBook(book, target?.route);
        setShortcut(target);
      });
    },
    [books, openBook],
  );
  const {
    motion,
    finishOnInput,
    transitionBook,
    cancel: cancelTransition,
  } = useSceneTransition({
    activeBookId,
    showHome: route === "shelf",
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

  const settingsBook = books.find((book) => book.id === settingsBookId);
  const settingsPage =
    globalSettingsPage ??
    (settingsBook ? (
      <BookSettingsPage
        key={settingsBookId}
        book={settingsBook}
        draftStore={bookDraftStore}
        onSaved={(saved, closePage) => {
          setBooks((current) => current.map((item) => (item.id === saved.id ? saved : item)));
          if (closePage)
            turnPage(() => setSettingsBookId((current) => (current === saved.id ? null : current)));
          refreshBooks();
        }}
      />
    ) : undefined);

  const deskActive = phase === "workspace" || phase === "entering";
  const shelfActive = (phase === "home" && !settingsPage) || phase === "leaving";

  function editBook(book: Book) {
    if (!allowSettingsLeave()) return;
    turnPage(() => {
      setSettingsOpen(false);
      setSettingsBookId(book.id);
    });
  }

  function confirmDeleteBook(book: Book) {
    setDeletionError("");
    setDeletion(book);
  }

  async function importBook(file: File) {
    if (importInFlight.current) return;
    importInFlight.current = true;
    setActionError("");
    setImporting(true);
    try {
      const imported = await upload("/books/import", bookSchema, file, "POST", "application/zip");
      refreshBooks();
      openBook(imported);
    } catch (failure: unknown) {
      setActionError(errorText(failure));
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
      <div
        className="app-scenes"
        data-phase={phase}
        onClickCapture={finishOnInput}
        onKeyDownCapture={finishOnInput}
      >
        <div ref={home} className="home-scene" inert={!shelfActive} aria-hidden={!shelfActive}>
          <HomeScene
            renderHeader={({ selectedBook, returnToDesk, onOpenSettings }) => (
              <DeskHeader home onHome={returnToDesk} onSettings={onOpenSettings}>
                {selectedBook && (
                  <button type="button" onClick={returnToDesk}>
                    <ArrowLeft size={15} />
                    所有作品
                  </button>
                )}
              </DeskHeader>
            )}
            ref={homeScene}
            books={books.map((book) => ({
              id: book.id,
              title: book.title,
              description: book.description,
              chapterCount: book.chapter_count,
              wordCount: book.word_count,
              updatedAt: book.updated_at,
              coverUrl: bookCoverUrl(book),
            }))}
            onEnterWorkspace={(id) => {
              const book = books.find((item) => item.id === id);
              if (book) void transitionBook(book.id);
            }}
            onNewBook={() => setCreatingBook(true)}
            onImportBook={() => {
              if (!importInFlight.current) importInput.current?.click();
            }}
            onOpenSettings={() => turnPage(() => setSettingsOpen(true))}
            renderShowcase={(context) => {
              const book = books.find((item) => item.id === context.book.id);
              return (
                <>
                  <BookShowcase
                    key={context.book.id}
                    {...context}
                    launch={(dest) => void transitionBook(context.book.id, false, dest)}
                    menu={
                      book && (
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
                          <MenuItem
                            onSelect={() => {
                              setActionError("");
                              void downloadBook(book.id, "zip").catch((reason) =>
                                setActionError(errorText(reason)),
                              );
                            }}
                          >
                            <Download size={14} />
                            导出作品包
                          </MenuItem>
                          <MenuItem onSelect={() => confirmDeleteBook(book)} danger>
                            <Trash2 size={14} /> 删除作品
                          </MenuItem>
                        </Menu>
                      )
                    }
                  />
                </>
              );
            }}
          />
          <div className="home-scene-notices">
            {importing && <p role="status">正在导入作品…</p>}
            <Alert>{listError}</Alert>
            <Alert>{actionError}</Alert>
          </div>
        </div>
        <div
          ref={workspace}
          className="workspace-scene"
          inert={!deskActive}
          aria-hidden={!deskActive}
        >
          <Workspace
            key={targetBook?.id}
            lastWorkspaceUrl={lastWorkspaceUrl}
            shortcut={shortcut}
            onShortcutHandled={() => setShortcut(undefined)}
            beforeNavigate={allowSettingsLeave}
            settingsPage={showHome ? undefined : settingsPage}
            interactive={deskActive && !settingsPage}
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
              const change = () => {
                setSettingsOpen(false);
                setSettingsBookId(null);
                if (next !== route) setShortcut(undefined);
                setRoute(next);
              };
              if (settingsOpen || settingsBookId) turnPage(change);
              else if ((route === "pending") !== (next === "pending")) turnPage(change, "review");
              else if ((route === "trash") !== (next === "trash")) turnPage(change, "trash");
              else change();
            }}
            onEditBook={editBook}
            onSettings={() => turnPage(() => setSettingsOpen(true))}
          />
        </div>
        {showHome && settingsPage && (
          <div className="home-settings-layout">
            <DeskHeader
              home
              onHome={() => {
                if (!allowSettingsLeave()) return;
                turnPage(() => {
                  homeScene.current?.returnToDesk();
                  setSettingsOpen(false);
                  setSettingsBookId(null);
                });
              }}
              back={
                settingsBook
                  ? { label: "返回作品", run: () => turnPage(() => setSettingsBookId(null)) }
                  : undefined
              }
            />
            {settingsPage}
          </div>
        )}
        <WindowControls />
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
