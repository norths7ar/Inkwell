import { useCallback, useRef, useState } from "react";
import type { BookSettingsDraft, BookSettingsDraftStore } from "../../lib/bookSettingsDraft";
import { request } from "../../lib/api";
import { bookSchema, type Book } from "../../lib/schema";
import "./book-cover.css";

export const COVER_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_COVER_BYTES = 5 * 1024 * 1024;

function readCoverData(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result.slice(reader.result.indexOf(",") + 1));
      } else {
        reject(new Error("无法读取封面图片，请重新选择。"));
      }
    };
    reader.onerror = () => reject(new Error("无法读取封面图片，请重新选择。"));
    reader.readAsDataURL(file);
  });
}

export function bookCoverUrl(book: Book | null) {
  return book?.cover_path
    ? `/api/books/${book.id}/cover?v=${encodeURIComponent(book.updated_at)}`
    : undefined;
}

export function useBookSettingsDraft(book: Book | null, draftStore: BookSettingsDraftStore) {
  const [coverError, setError] = useState("");
  const draftKey = book?.id ?? "new";
  const [draft, setDraft] = useState(() => draftStore.read(draftKey));
  const coverInput = useRef<HTMLInputElement>(null);
  const savedTitle = book?.title ?? "";
  const savedRules = book?.rules_markdown ?? "";
  const title = draft.title ?? savedTitle;
  const rules = draft.rules ?? savedRules;
  const changedTitle = title !== savedTitle;
  const changedRules = rules !== savedRules;
  const changedCover = draft.cover !== undefined && (draft.cover !== null || !!book?.cover_path);
  const dirty = changedTitle || changedRules || changedCover;
  const invalidTitle = (!book || changedTitle) && !title.trim();
  const savedCoverUrl = bookCoverUrl(book);
  const hasCover = draft.cover === undefined ? !!savedCoverUrl : draft.cover !== null;
  const setPreviewImage = useCallback(
    (image: HTMLImageElement | null) => {
      if (!image || !draft.cover) return;
      const url = URL.createObjectURL(draft.cover);
      image.src = url;
      return () => URL.revokeObjectURL(url);
    },
    [draft.cover],
  );

  function updateDraft(next: BookSettingsDraft) {
    if (next.cover !== draft.cover || !Object.keys(next).length) setError("");
    setDraft(next);
    draftStore.write(draftKey, next);
  }

  function pickCover(file: File | undefined) {
    if (!file) return;
    if (!COVER_TYPES.includes(file.type)) {
      setError("封面仅支持 JPG、PNG 或 WebP 图片。");
      return;
    }
    if (file.size > MAX_COVER_BYTES) {
      setError("封面图片大小不能超过 5 MB。");
      return;
    }
    if (file.size === 0) {
      setError("封面图片为空，请重新选择。");
      return;
    }
    setError("");
    updateDraft({ ...draft, cover: file });
  }

  async function saveDraft() {
    const cover = draft.cover
      ? { media_type: draft.cover.type, data: await readCoverData(draft.cover) }
      : draft.cover;
    const saved = await request(book ? `/books/${book.id}` : "/books", bookSchema, {
      method: book ? "PATCH" : "POST",
      body: {
        title: !book || changedTitle ? title : undefined,
        rules_markdown: changedRules ? rules : undefined,
        cover: changedCover ? cover : undefined,
      },
    });
    const latestDraft = draftStore.read(draftKey);
    if (
      latestDraft.title === draft.title &&
      latestDraft.rules === draft.rules &&
      latestDraft.cover === draft.cover
    ) {
      updateDraft({});
    }
    return saved;
  }

  return {
    draft,
    coverInput,
    savedTitle,
    savedRules,
    title,
    rules,
    dirty,
    invalidTitle,
    savedCoverUrl,
    hasCover,
    setPreviewImage,
    updateDraft,
    pickCover,
    coverError,
    clearCoverError: () => setError(""),
    saveDraft,
  };
}
