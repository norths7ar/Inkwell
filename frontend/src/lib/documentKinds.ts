import { BookOpen, Globe, ListTree, NotebookPen, Users } from "lucide-react";
import type { EntryKind, EntryVisibility } from "./schema";
import type { AppRoute } from "./workspaceSession";

function category<K extends "chapter" | EntryKind, R extends AppRoute>(
  kind: K,
  route: R,
  label: string,
  icon: typeof BookOpen,
  itemLabel = label,
) {
  return {
    kind,
    route,
    label,
    icon,
    itemLabel,
    searchLabel: "筛选" + label,
    searchPlaceholder: "筛选" + label + "…",
    emptyTitle: "暂无" + label,
  };
}
export const documents = {
  chapter: category("chapter", "chapters", "章节", BookOpen),
  character: category("character", "characters", "人物", Users),
  world: category("world", "world", "世界观", Globe, "条目"),
  outline: category("outline", "outline", "提纲", ListTree),
  note: category("note", "notes", "笔记", NotebookPen),
};
export const entryKinds = Object.values(documents).filter((item) => item.kind !== "chapter");
export const entryVisibilityLabels: Record<EntryVisibility, string> = {
  local: "公开",
  global: "仅全局",
  private: "仅自己",
};
export type DocumentRoute = (typeof documents)[keyof typeof documents]["route"];
export type EntryRoute = (typeof entryKinds)[number]["route"];
export function isEntryRoute(route: AppRoute): route is EntryRoute {
  return entryKinds.some((item) => item.route === route);
}
export function entryForRoute(route: EntryRoute) {
  const category = entryKinds.find((item) => item.route === route);
  if (!category) throw new Error("未知条目类型");
  return category;
}
export function routeForEntryKind(kind: EntryKind) {
  return documents[kind].route;
}
