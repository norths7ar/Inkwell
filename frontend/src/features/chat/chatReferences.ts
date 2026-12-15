import { documents } from "../../lib/documentKinds";
import type { Chapter, Entry, Session } from "../../lib/schema";
import type { DraftReference as EntityReferenceItem } from "./chatDrafts";

export type ChatDocument = {
  targetType: "chapter" | "entry";
  targetId: string;
  title: string;
  label: string;
  visibility?: Entry["visibility"];
};

export type ExcerptReferenceInput = {
  targetType: "chapter" | "entry";
  targetId: string;
  title: string;
  label: string;
  selectedText: string;
  startLine?: number;
  endLine?: number;
};

export function referenceRange(ref: EntityReferenceItem) {
  if (ref.startLine !== undefined) {
    return ref.endLine !== undefined && ref.endLine !== ref.startLine
      ? " L" + ref.startLine + "-" + ref.endLine
      : " L" + ref.startLine;
  }
  return ref.selectedText !== undefined ? "（片段）" : "";
}

export function allowsReference(
  visibility: Entry["visibility"] | undefined,
  scope: Session["visibility_scope"],
) {
  return visibility !== "private" && (visibility !== "global" || scope === "global");
}

export function buildReferenceCandidates(
  chapters: Chapter[],
  entries: Entry[],
  visibilityScope: Session["visibility_scope"],
  currentDocument?: ChatDocument | null,
): EntityReferenceItem[] {
  const chapterRefs: EntityReferenceItem[] = chapters.map((chapter) => ({
    key: `chapter:${chapter.id}`,
    targetType: "chapter",
    targetId: chapter.id,
    title: chapter.title,
    label: documents.chapter.label,
  }));
  const entryRefs: EntityReferenceItem[] = entries
    .filter((entry) => allowsReference(entry.visibility, visibilityScope))
    .map((entry) => ({
      key: `entry:${entry.id}`,
      targetType: "entry",
      targetId: entry.id,
      title: entry.title,
      label: documents[entry.kind].label,
    }));
  const all = [...chapterRefs, ...entryRefs];
  if (!currentDocument) return all;
  if (currentDocument.targetType === "entry") {
    const visibility =
      entries.find((entry) => entry.id === currentDocument.targetId)?.visibility ??
      currentDocument.visibility;
    if (!allowsReference(visibility, visibilityScope)) return all;
  }
  const { targetType, targetId, title, label } = currentDocument;
  const key = targetType + ":" + targetId;
  return [{ key, targetType, targetId, title, label }, ...all.filter((ref) => ref.key !== key)];
}
