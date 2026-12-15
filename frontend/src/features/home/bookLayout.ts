import type { CSSProperties } from "react";
import type { HomeAppearance } from "./types";

export type SceneSize = { width: number; height: number };
export type BookPose = CSSProperties & { "--tilt": string };

export function getShelfGrid({ width, height }: SceneSize) {
  const columns = width < 700 ? 2 : 4;
  const rows = height < 500 ? 1 : 2;
  return { columns, pageSize: columns * rows };
}

export function getShowcaseCoverWidth({ width, height }: SceneSize) {
  if (width < 700 && height >= 575) return Math.min(width * 0.32, height * 0.2, 170);
  return Math.min(width * 0.24, height * 0.43, 490);
}

export function getBookPose(
  index: number,
  count: number,
  selected: boolean,
  size: SceneSize,
  arrangement: HomeAppearance["arrangement"],
): BookPose {
  const { width: w, height: h } = size;
  const centerY = h * 0.51;
  if (selected) {
    const width = getShowcaseCoverWidth(size);
    const stacked = w < 700 && h >= 575;
    return {
      width,
      height: width * 1.5,
      transform: `translate3d(${w / 2 - width * (stacked ? 0.5 : 1.18)}px, ${(stacked ? h * 0.295 : centerY) - width * 0.75}px, 0)`,
      zIndex: 20,
      "--tilt": "0deg",
    };
  }

  const columns = Math.min(getShelfGrid(size).columns, count);
  const rows = Math.ceil(count / columns);
  const spread = arrangement === "free" ? 1.52 : 1.38;
  const width = Math.min(
    w * (w < 700 ? 0.29 : 0.144),
    (h * (h < 500 ? 0.26 : 0.34)) / rows,
    370,
    (w * 0.8) / (1 + (columns - 1) * spread),
  );
  const row = Math.floor(index / columns);
  const rowColumns = Math.min(columns, count - row * columns);
  const column = (index % columns) - (rowColumns - 1) / 2;
  const free = arrangement === "free";
  const drift = free && count > 1 && w >= 700 ? (index % 2 ? 10 : -10) : 0;
  const x = w / 2 + column * width * spread - width / 2;
  const y = centerY + (row - (rows - 1) / 2) * width * 2 + drift - width * 0.75;
  return {
    width,
    height: width * 1.5,
    transform: `translate3d(${x}px, ${y}px, 0)`,
    zIndex: index + 2,
    "--tilt": `${free ? [-5.8, 4.6, -3.5, 5][index % 4] : 0}deg`,
  };
}
