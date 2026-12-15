import { useState, type CSSProperties } from "react";
import type { HomeBook } from "./types";
import type { BookPose } from "./bookLayout";
import { useCoverPalette } from "./coverPalette";
import styles from "./HomeScene.module.css";

type BookObjectProps = {
  book: HomeBook;
  pose: BookPose;
  selected: boolean;
  muted: boolean;
  onSelect: (id: string, clickCount: number) => void;
  onEnterWorkspace: (id: string) => void;
};
type BookStyle = CSSProperties & { "--book-color": string; "--book-light": string };

export function BookObject({
  book,
  pose,
  selected,
  muted,
  onSelect,
  onEnterWorkspace,
}: BookObjectProps) {
  const [failedCover, setFailedCover] = useState<string>();
  const coverUrl = failedCover === book.coverUrl ? undefined : book.coverUrl;
  const palette = useCoverPalette(coverUrl, book.palette);
  const style: BookStyle = {
    ...pose,
    "--book-color": palette.color,
    "--book-light": palette.light,
  };
  return (
    <button
      type="button"
      data-book-id={book.id}
      className={[
        styles["book-object"],
        selected && styles["is-selected"],
        muted && styles["is-muted"],
      ]
        .filter(Boolean)
        .join(" ")}
      style={style}
      aria-label={`${selected ? "进入作品" : "选择作品"} ${book.title}`}
      aria-pressed={selected}
      inert={muted}
      onClick={(event) => onSelect(book.id, event.detail)}
      onDoubleClick={() => onEnterWorkspace(book.id)}
    >
      <span className={styles["book-physical"]}>
        <span className={styles["book-shadow"]} aria-hidden="true" />
        <span className={styles["book-contact-shadow"]} aria-hidden="true" />
        <span className={styles["book-back"]} aria-hidden="true" />
        <span
          className={`${styles["page-edge"]} ${styles["page-edge-right"]}`}
          aria-hidden="true"
        />
        <span
          className={`${styles["page-edge"]} ${styles["page-edge-bottom"]}`}
          aria-hidden="true"
        />
        <span className={styles["book-jacket"]}>
          {coverUrl ? (
            <img src={coverUrl} alt="" draggable={false} onError={() => setFailedCover(coverUrl)} />
          ) : (
            <span className={styles["sample-cover"]}>
              <span className={styles["sample-cover-title"]}>{book.title}</span>
              {book.annotation && (
                <span className={styles["sample-caption"]}>{book.annotation}</span>
              )}
            </span>
          )}
          <span className={styles["book-binding"]} />
          <span className={styles["cover-light"]} />
        </span>
      </span>
      <span className={styles["desk-book-title"]}>{book.title}</span>
    </button>
  );
}
