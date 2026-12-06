import { useEffect, useImperativeHandle, useRef, useState, type CSSProperties } from "react";
import { ArrowLeft, Plus, Settings2, Upload } from "lucide-react";
import { Menu, MenuItem } from "../../components/ui";
import { BookObject } from "./BookObject";
import { HomeBackdrop } from "./HomeBackdrop";
import { ShowcaseContent } from "./ShowcaseContent";
import { getBookPose, type SceneSize } from "./bookLayout";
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
  renderShowcase,
}: HomeSceneProps) {
  const options = { ...DEFAULT_HOME_APPEARANCE, ...appearance };
  const { current, selectBook, enterWorkspace, returnToDesk, cancelPending, onKeyDown } =
    useHomeInteraction(books, onEnterWorkspace);
  useImperativeHandle(ref, () => ({ returnToDesk }));
  const scene = useRef<HTMLElement>(null);
  const [size, setSize] = useState<SceneSize>({ width: 1280, height: 800 });
  useEffect(() => {
    if (!scene.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(scene.current);
    return () => observer.disconnect();
  }, []);

  const classes = [
    "scene",
    `material-${options.material}`,
    current ? "is-showcase" : "is-desk",
    books.length === 0 && "is-empty",
    ((current && options.atmosphere !== "desk") || options.material === "stage") && "is-dark",
    options.depth && "has-depth",
    options.light && "has-light",
    options.hover && "has-lift",
  ]
    .filter((name): name is string => typeof name === "string")
    .map((name) => styles[name])
    .join(" ");
  const style: SceneStyle = {
    "--duration": `${options.pace === "slow" ? 1600 : options.pace === "quick" ? 600 : 1000}ms`,
  };
  function runAction(action: () => void) {
    cancelPending();
    action();
  }
  const showcaseContext = current
    ? { book: current, onEnterWorkspace: () => enterWorkspace(current.id) }
    : null;

  return (
    <main
      ref={scene}
      className={classes}
      style={style}
      tabIndex={-1}
      onKeyDown={onKeyDown}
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
    >
      <HomeBackdrop books={books} selectedId={current?.id ?? null} appearance={options} />
      <header className={styles["brand-area"]}>
        <button
          type="button"
          className={styles.brand}
          onClick={returnToDesk}
          aria-label="墨匣，返回创作桌面"
        >
          <svg className={styles["brand-logo"]} viewBox="0 0 32 32" fill="none" aria-hidden="true">
            <path
              d="M16 4.2L23.4 14.1L19.9 21.8H12.1L8.6 14.1L16 4.2Z"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinejoin="round"
            />
            <path
              d="M16 4.9V14.2M9.4 26.2H22.6"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
            <circle cx="16" cy="15.6" r="1.5" stroke="currentColor" strokeWidth="1.4" />
          </svg>
          墨匣
        </button>
      </header>
      <button
        type="button"
        className={`${styles["settings-icon"]} ${styles["icon-button"]}`}
        aria-label="全局设置"
        onClick={() => runAction(onOpenSettings)}
      >
        <Settings2 size={21} strokeWidth={1.4} />
      </button>
      <div className={styles["book-space"]} aria-label="作品">
        {books.map((book, index) => (
          <BookObject
            key={book.id}
            book={book}
            selected={current?.id === book.id}
            thumbnail={!!current && current.id !== book.id}
            pose={getBookPose(index, books, current?.id ?? null, size, options.arrangement)}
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
      <section
        className={`${styles["book-story"]} ${current ? styles.visible : ""}`}
        aria-hidden={!current}
        inert={!current}
      >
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
            <button
              type="button"
              className={`${styles["text-action"]} ${styles["back-action"]}`}
              onClick={returnToDesk}
            >
              <ArrowLeft size={16} />
              返回创作桌面
            </button>
          ) : (
            <div className={styles["desk-actions"]}>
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
            </div>
          )}
        </footer>
      )}
    </main>
  );
}
