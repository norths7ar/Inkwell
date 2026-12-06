import type { CSSProperties } from "react";
import type { HomeAppearance, HomeBook } from "./types";

export type SceneSize = { width: number; height: number };
export type BookPose = CSSProperties & { "--label-size": string };

export function getBookPose(
  index: number,
  books: readonly HomeBook[],
  selectedId: string | null,
  { width: w, height: h }: SceneSize,
  arrangement: HomeAppearance["arrangement"],
): BookPose {
  const mobile = w < 700;
  let width: number, x: number, y: number;
  let angle = 0;
  if (!selectedId) {
    const columns = mobile && books.length > 2 ? 2 : books.length;
    const spread = arrangement === "free" ? 1.58 : 1.35;
    width = Math.min(
      240,
      (w - (mobile ? 80 : 180)) / (1 + (columns - 1) * spread),
      h * (mobile && books.length > 2 ? 0.21 : 0.41),
    );
    const col = index % columns;
    const row = Math.floor(index / columns);
    x = w / 2 + (col - (columns - 1) / 2) * width * spread;
    y = mobile && books.length > 2 ? h * 0.32 + row * h * 0.33 : h * 0.49;
    angle = arrangement === "free" ? ([-6, 5, -3, 7][index % 4] ?? 0) : 0;
    if (!mobile && arrangement === "free") y += index % 2 ? 12 : -10;
  } else if (books[index]?.id === selectedId) {
    width = Math.min(mobile ? w * 0.34 : w * 0.25, h * (mobile ? 0.24 : 0.53), 340);
    x = mobile ? w * 0.69 : w * 0.73;
    y = mobile ? h * 0.28 : h * 0.46;
  } else {
    const otherIndex = books
      .filter((book) => book.id !== selectedId)
      .findIndex((book) => book.id === books[index]?.id);
    width = mobile ? 43 : 49;
    x = (mobile ? 46 : 64) + otherIndex * (mobile ? 64 : 76) + width / 2;
    y = h - (mobile ? 155 : 115);
  }
  const scale = width / 240;
  return {
    transform: `translate3d(${x - 120}px, ${y - 180}px, 0) rotate(${angle}deg) scale(${scale})`,
    zIndex: books[index]?.id === selectedId ? 20 : index + 2,
    "--label-size": `${Math.max(17, 13 / scale)}px`,
  };
}
