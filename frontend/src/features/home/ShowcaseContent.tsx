import { ArrowRight } from "lucide-react";
import type { ShowcaseContext } from "./types";
import styles from "./HomeScene.module.css";

export function ShowcaseContent({ book, onEnterWorkspace }: ShowcaseContext) {
  const metadata = [
    book.wordCount === undefined ? "" : `${book.wordCount.toLocaleString("zh-CN")} 字`,
    book.chapterCount === undefined ? "" : `${book.chapterCount} 章`,
  ].filter(Boolean);
  const hasHistory = book.resumeTitle !== undefined;
  return (
    <>
      <h1>{book.title}</h1>
      {metadata.length > 0 && (
        <p className={styles["book-metadata"]}>
          {metadata.map((text, index) => (
            <span key={index}>{text}</span>
          ))}
        </p>
      )}
      {hasHistory && (book.resumeTitle || book.updatedAt) && (
        <div className={styles["book-resume"]}>
          {book.resumeTitle && <p>{book.resumeTitle}</p>}
          {book.updatedAt && (
            <time dateTime={book.updatedAt}>
              上次编辑 ·{" "}
              {new Date(book.updatedAt).toLocaleString("zh-CN", {
                month: "long",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </time>
          )}
        </div>
      )}
      <button type="button" className={styles["write-action"]} onClick={onEnterWorkspace}>
        {hasHistory ? "继续写作" : "开始写作"}
        <ArrowRight size={20} strokeWidth={1.5} />
      </button>
    </>
  );
}
