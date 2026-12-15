import { useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  PenTool,
  Plus,
  Settings2,
  Upload,
} from "lucide-react";
import { Menu, MenuItem } from "../../components/ui";
import { BookObject } from "./BookObject";
import { HomeBackdrop } from "./HomeBackdrop";
import { ShowcaseContent } from "./ShowcaseContent";
import { getBookPose, getShelfGrid, type SceneSize } from "./bookLayout";
import { useHomeInteraction } from "./useHomeInteraction";
import { DEFAULT_HOME_APPEARANCE, type HomeSceneProps } from "./types";
import styles from "./HomeScene.module.css";

type SceneStyle = CSSProperties & { "--duration": string };

export function HomeScene({
  ref,
  books,
  onEnterWorkspace,
  onNewBook,
  onImportBook,
  onOpenSettings,
  appearance,
  renderHeader,
  renderShowcase,
}: HomeSceneProps) {
  const options = { ...DEFAULT_HOME_APPEARANCE, ...appearance };
  const scene = useRef<HTMLElement>(null);
  const [size, setSize] = useState<SceneSize>(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const [shelfAnchor, setShelfAnchor] = useState<string | null>(null);
  const { pageSize } = getShelfGrid(size);
  const { current, selectBook, stepBook, enterWorkspace, returnToDesk, cancelPending, onKeyDown } =
    useHomeInteraction(
      books,
      (id) => {
        setShelfAnchor(id);
        onEnterWorkspace(id);
      },
      (id) => {
        setShelfAnchor(id);
        const focused = document.activeElement;
        if (!focused?.closest(`.${styles["book-steps"]}`)) {
          scene.current?.focus({ preventScroll: true });
        }
      },
    );
  useImperativeHandle(ref, () => ({ returnToDesk }));
  useLayoutEffect(() => {
    const root = scene.current;
    if (!root) return;
    const measure = () => {
      if (document.hidden) return;
      const { clientWidth: width, clientHeight: height } = root;
      if (!width || !height) return;
      setSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    document.addEventListener("visibilitychange", measure);
    return () => {
      document.removeEventListener("visibilitychange", measure);
      observer.disconnect();
    };
  }, []);

  // Window geometry is already animated by the OS. Only book interactions should glide.
  useLayoutEffect(() => {
    const root = scene.current;
    if (!root) return;
    root.dataset.resizing = "";
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => delete root.dataset.resizing);
    });
    return () => cancelAnimationFrame(frame);
  }, [size]);

  const anchorIndex = books.findIndex((book) => book.id === (current?.id ?? shelfAnchor));
  const pageCount = Math.max(1, Math.ceil(books.length / pageSize));
  const activePage = Math.max(0, Math.floor(anchorIndex / pageSize));
  const visibleBooks = books.slice(activePage * pageSize, (activePage + 1) * pageSize);
  const classes = [
    "scene",
    `material-${options.material}`,
    current && "is-showcase",
    ((current && options.atmosphere !== "desk") || options.material === "stage") && "is-dark",
    options.depth && "has-depth",
    options.light && "has-light",
    options.hover && "has-lift",
  ]
    .filter((name): name is string => typeof name === "string")
    .map((name) => styles[name])
    .join(" ");
  const style: SceneStyle = {
    "--duration": `${options.pace === "slow" ? 780 : options.pace === "quick" ? 340 : 520}ms`,
  };
  function runAction(action: () => void) {
    cancelPending();
    action();
  }
  const showcaseContext = current
    ? { book: current, onEnterWorkspace: () => enterWorkspace(current.id) }
    : null;
  function changePage(page: number) {
    setShelfAnchor(books[page * pageSize]?.id ?? null);
  }
  function openSettings() {
    runAction(onOpenSettings);
  }

  return (
    <main
      ref={scene}
      className={classes}
      style={style}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.target instanceof Node && event.currentTarget.contains(event.target)) {
          onKeyDown(event);
        }
      }}
      onPointerDown={(event) => {
        // Keep scene shortcuts available after clicking the desktop, without
        // taking focus from controls or a replaceable Showcase's inputs.
        const control =
          event.target instanceof Element
            ? event.target.closest(
                "button, a, input, textarea, select, [contenteditable], [tabindex]",
              )
            : null;
        if (!control || control === event.currentTarget)
          event.currentTarget.focus({ preventScroll: true });
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) returnToDesk();
      }}
    >
      <HomeBackdrop books={visibleBooks} selectedId={current?.id ?? null} appearance={options} />
      <header className={styles["brand-area"]}>
        {renderHeader ? (
          renderHeader({ selectedBook: current, returnToDesk, onOpenSettings: openSettings })
        ) : (
          <div className={styles["fallback-header"]}>
            <button
              type="button"
              className={styles.brand}
              onClick={returnToDesk}
              aria-label="墨匣，返回创作桌面"
            >
              <PenTool size={26} aria-hidden="true" />
              墨匣
            </button>
            {current && (
              <button type="button" className={styles["back-action"]} onClick={returnToDesk}>
                <ArrowLeft size={16} aria-hidden="true" />
                所有作品
              </button>
            )}
            <button
              type="button"
              className={styles["settings-icon"]}
              aria-label="全局设置"
              onClick={openSettings}
            >
              <Settings2 size={19} aria-hidden="true" />
            </button>
          </div>
        )}
      </header>
      <div className={styles["book-space"]} aria-label="作品">
        {visibleBooks.map((book, index) => (
          <BookObject
            key={book.id}
            book={book}
            selected={current?.id === book.id}
            muted={!!current && current.id !== book.id}
            pose={getBookPose(
              index,
              visibleBooks.length,
              current?.id === book.id,
              size,
              options.arrangement,
            )}
            onSelect={selectBook}
            onEnterWorkspace={enterWorkspace}
          />
        ))}
      </div>
      {books.length === 0 && (
        <div className={styles["empty-state"]}>
          <Menu
            label="添加第一本书"
            icon={<Plus size={18} />}
            triggerClassName={styles["first-book-action"]}
            align="center"
          >
            <MenuItem onSelect={() => runAction(onNewBook)}>新建作品</MenuItem>
            <MenuItem onSelect={() => runAction(onImportBook)}>导入已有作品</MenuItem>
          </Menu>
        </div>
      )}
      <section className={styles["book-story"]} aria-hidden={!current} inert={!current}>
        {showcaseContext && (
          <div key={showcaseContext.book.id} className={styles["story-content"]}>
            {renderShowcase ? (
              renderShowcase(showcaseContext)
            ) : (
              <ShowcaseContent {...showcaseContext} />
            )}
          </div>
        )}
      </section>
      {books.length > 0 && (
        <footer className={styles["desk-footer"]}>
          {current ? (
            books.length > 1 && (
              <nav className={styles["book-steps"]} aria-label="切换作品">
                <button type="button" title="上一本" onClick={() => stepBook(-1)}>
                  <ChevronLeft size={18} aria-hidden="true" />
                </button>
                {visibleBooks.map((book) => (
                  <button
                    type="button"
                    key={book.id}
                    title={book.title}
                    aria-pressed={book.id === current.id}
                    onClick={() => {
                      if (book.id !== current.id) selectBook(book.id, 0);
                    }}
                  >
                    <span />
                  </button>
                ))}
                <button type="button" title="下一本" onClick={() => stepBook(1)}>
                  <ChevronRight size={18} aria-hidden="true" />
                </button>
              </nav>
            )
          ) : (
            <div className={styles["desk-actions"]}>
              {pageCount > 1 && (
                <button
                  type="button"
                  className={styles["page-action"]}
                  title="上一页"
                  disabled={activePage === 0}
                  onClick={() => changePage(activePage - 1)}
                >
                  <ChevronLeft size={18} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                className={styles["text-action"]}
                onClick={() => runAction(onNewBook)}
              >
                <Plus size={18} />
                新建作品
              </button>
              <button
                type="button"
                className={`${styles["text-action"]} ${styles.muted}`}
                onClick={() => runAction(onImportBook)}
              >
                <Upload size={16} />
                导入作品
              </button>
              {pageCount > 1 && (
                <button
                  type="button"
                  className={styles["page-action"]}
                  title="下一页"
                  disabled={activePage === pageCount - 1}
                  onClick={() => changePage(activePage + 1)}
                >
                  <ChevronRight size={18} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </footer>
      )}
    </main>
  );
}
