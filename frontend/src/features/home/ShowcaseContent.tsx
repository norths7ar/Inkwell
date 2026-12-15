import { ArrowRight, BookOpen } from "lucide-react";
import type { ReactNode } from "react";
import type { ShowcaseContext } from "./types";
import styles from "./HomeScene.module.css";

type ShowcaseContentProps = ShowcaseContext & {
  recentActions?: ReactNode;
  menu?: ReactNode;
};

export function ShowcaseContent({
  book,
  onEnterWorkspace,
  recentActions,
  menu,
}: ShowcaseContentProps) {
  const metadata = [
    book.wordCount === undefined ? "" : `${book.wordCount.toLocaleString("zh-CN")} 字`,
    book.chapterCount === undefined ? "" : `${book.chapterCount} 章`,
  ].filter(Boolean);
  const hasHistory = !!book.resumeTitle || !!recentActions;
  return (
    <>
      <h1>{book.title}</h1>
      {book.description && (
        <p className={styles["book-description"]} title={book.description}>
          {book.description}
        </p>
      )}
      {metadata.length > 0 && (
        <p className={styles["book-metadata"]}>
          {metadata.map((text, index) => (
            <span key={index}>{text}</span>
          ))}
        </p>
      )}
      {hasHistory && (
        <div className={styles["book-resume"]}>
          <p>
            {book.updatedAt ? "上次编辑" : "上次停在"}
            {book.updatedAt && (
              <time dateTime={book.updatedAt}>
                {new Date(book.updatedAt).toLocaleString("zh-CN", {
                  month: "long",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </time>
            )}
          </p>
          {recentActions ??
            (book.resumeTitle && (
              <button type="button" onClick={onEnterWorkspace}>
                <BookOpen size={17} aria-hidden="true" />
                <span>{book.resumeTitle}</span>
              </button>
            ))}
        </div>
      )}
      <div className={styles["continue-line"]}>
        <button type="button" className={styles["write-action"]} onClick={onEnterWorkspace}>
          {hasHistory ? "继续创作" : "开始创作"}
          <ArrowRight size={18} strokeWidth={1.65} aria-hidden="true" />
        </button>
        {menu}
      </div>
    </>
  );
}
