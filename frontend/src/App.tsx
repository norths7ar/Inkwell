import { useCallback, useEffect, useState } from "react";
import { z } from "zod";
import { Alert, Button, Dialog } from "./components/ui";
import { errorText, remove, request } from "./lib/api";
import { createBookSettingsDraftStore } from "./lib/bookSettingsDraft";
import { bookSchema, type Book } from "./lib/schema";
import { EventsProvider, useEvents } from "./lib/events";
import { Workspace, type AppRoute } from "./features/Workspace";
import { BookSettings } from "./features/BookSettings";
import { Settings } from "./features/Settings";
import { loadWorkspaceSession, readWorkspaceLocation } from "./lib/workspaceSession";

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
  const [bookSettings, setBookSettings] = useState<{ open: boolean; book: Book | null } | null>(
    null,
  );
  const [bookDraftStore] = useState(createBookSettingsDraftStore);
  const [deletion, setDeletion] = useState<Book | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);

  const openBook = useCallback(
    (book: Book, nextRoute?: Exclude<AppRoute, "shelf">, openSearch = false) => {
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
    if (loaded && activeBookId && !books.some((book) => book.id === activeBookId)) {
      setActiveBookId(null);
      setRoute("shelf");
    }
  }, [loaded, activeBookId, books]);

  useEffect(() => {
    function protectBookDrafts(event: BeforeUnloadEvent) {
      if (!bookDraftStore.hasVolatileDrafts()) return;
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", protectBookDrafts);
    return () => window.removeEventListener("beforeunload", protectBookDrafts);
  }, [bookDraftStore]);

  const activeBook = books.find((item) => item.id === activeBookId) ?? null;
  const fallbackBook = books.find((item) => item.id === lastBookId) ?? books[0] ?? null;
  const targetBook = activeBook ?? (route !== "shelf" && activeBookId ? null : fallbackBook);

  return (
    <>
      <Workspace
        books={books}
        booksLoaded={loaded}
        booksError={error}
        activeBook={activeBook}
        targetBook={targetBook}
        route={route}
        searchOpen={searchOpen}
        onSearchOpenChange={setSearchOpen}
        onOpenBook={openBook}
        onRouteChange={(next) => {
          if (next !== "shelf" && targetBook) {
            openBook(targetBook, next);
          } else {
            setRoute(next);
            if (next === "shelf") refreshBooks();
          }
        }}
        onRefreshBooks={refreshBooks}
        onNewBook={() => setBookSettings({ open: true, book: null })}
        onEditBook={(book) => setBookSettings({ open: true, book })}
        onDeleteBook={setDeletion}
        onSettings={() => setSettingsOpen(true)}
      />
      <Settings open={settingsOpen} onOpenChange={setSettingsOpen} onSaved={refreshBooks} />
      {bookSettings && (
        <BookSettings
          key={bookSettings.book?.id ?? "new"}
          open={bookSettings.open}
          book={books.find((item) => item.id === bookSettings.book?.id) ?? bookSettings.book}
          draftStore={bookDraftStore}
          onClose={() => setBookSettings({ ...bookSettings, open: false })}
          onSaved={(saved) => {
            setBookSettings({ ...bookSettings, open: false });
            if (bookSettings.book) {
              setBooks((current) => current.map((item) => (item.id === saved.id ? saved : item)));
            } else {
              openBook(saved);
            }
            refreshBooks();
          }}
        />
      )}
      <Dialog
        open={deletion !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setDeletion(null);
        }}
        title="删除作品"
        description={`「${deletion?.title ?? ""}」的章节、设定与会话也会删除，此操作无法撤销。`}
      >
        <Alert>{error}</Alert>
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
              setBusy(true);
              void remove(`/books/${removedId}`)
                .then(() => {
                  setDeletion(null);
                  bookDraftStore.write(removedId, {});
                  setBookSettings((current) => (current?.book?.id === removedId ? null : current));
                  if (activeBookId === removedId) {
                    setActiveBookId(null);
                    setRoute("shelf");
                  }
                  refreshBooks();
                })
                .catch((failure: unknown) => setError(errorText(failure)))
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
