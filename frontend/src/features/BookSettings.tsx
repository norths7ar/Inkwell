import { useCallback, useId, useRef, useState } from "react";
import { BookOpen, Download, Trash2, Upload } from "lucide-react";
import { Alert, Button, Dialog, Input, Select, Textarea } from "../components/ui";
import { errorText, request } from "../lib/api";
import { type BookSettingsDraft, type BookSettingsDraftStore } from "../lib/bookSettingsDraft";
import { flushCreativeDocuments } from "../lib/documentSaving";
import { bookSchema, type Book } from "../lib/schema";
import "./bookSettings.css";

const COVER_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_COVER_BYTES = 5 * 1024 * 1024;
const EXPORT_FORMATS = [
  { value: "zip", label: "ZIP 完整包" },
  { value: "md", label: "Markdown 正文" },
  { value: "txt", label: "TXT 正文" },
];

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

export function BookSettings({
  open,
  book,
  draftStore,
  onClose,
  onSaved,
}: {
  open: boolean;
  book: Book | null;
  draftStore: BookSettingsDraftStore;
  onClose: () => void;
  onSaved: (book: Book) => void;
}) {
  const draftKey = book?.id ?? "new";
  const [draft, setDraft] = useState(() => draftStore.read(draftKey));
  const [busy, setBusy] = useState<"save" | "export" | null>(null);
  const [error, setError] = useState("");
  const [format, setFormat] = useState("zip");
  const coverInput = useRef<HTMLInputElement>(null);
  const rulesHeading = useId();
  const rulesHelp = useId();
  const savedTitle = book?.title ?? "";
  const savedRules = book?.rules_markdown ?? "";
  const title = draft.title ?? savedTitle;
  const rules = draft.rules ?? savedRules;
  const changedTitle = title !== savedTitle;
  const changedRules = rules !== savedRules;
  const changedCover = draft.cover !== undefined && (draft.cover !== null || !!book?.cover_path);
  const dirty = changedTitle || changedRules || changedCover;
  const invalidTitle = (!book || changedTitle) && !title.trim();
  const savedCoverUrl = book?.cover_path
    ? `/api/books/${book.id}/cover?v=${encodeURIComponent(book.updated_at)}`
    : undefined;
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

  async function save() {
    if (busy || invalidTitle || (book && !dirty)) return;
    setBusy("save");
    setError("");
    try {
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
      updateDraft({});
      onSaved(saved);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  async function exportBook() {
    if (!book || busy) return;
    setBusy("export");
    setError("");
    try {
      await flushCreativeDocuments(book.id);
      const link = document.createElement("a");
      link.href = `/api/books/${book.id}/export?format=${encodeURIComponent(format)}`;
      link.download = "";
      link.click();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  function close() {
    if (busy) return;
    setError("");
    onClose();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      protectOutside={dirty || busy !== null}
      title={book ? "作品设置" : "新建作品"}
      className="book-settings-dialog"
    >
      <form
        className="book-settings-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <section className="book-settings-section">
          <h3>基本信息</h3>
          <Input
            label="作品名称"
            value={title}
            disabled={busy !== null}
            autoFocus
            onChange={(event) => {
              const value = event.target.value;
              updateDraft({ ...draft, title: value === savedTitle ? undefined : value });
            }}
          />
          <div className="book-cover-editor">
            <div className="book-cover-thumb">
              {hasCover ? (
                <img
                  className="book-cover-image"
                  src={draft.cover ? undefined : savedCoverUrl}
                  ref={setPreviewImage}
                  alt="封面预览"
                />
              ) : (
                <div className="book-cover-thumb-empty" aria-hidden="true">
                  <BookOpen size={22} />
                </div>
              )}
            </div>
            <div className="book-cover-controls">
              <input
                ref={coverInput}
                type="file"
                accept={COVER_TYPES.join(",")}
                aria-label="选择封面图片"
                hidden
                onChange={(event) => {
                  pickCover(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
              <div className="row book-settings-cover-actions">
                <Button disabled={busy !== null} onClick={() => coverInput.current?.click()}>
                  <Upload size={14} />
                  {hasCover ? "更换封面" : "上传封面"}
                </Button>
                {hasCover && (
                  <Button
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => {
                      setError("");
                      updateDraft({ ...draft, cover: book?.cover_path ? null : undefined });
                    }}
                  >
                    <Trash2 size={14} />
                    移除封面
                  </Button>
                )}
              </div>
              <span className="muted">支持 JPG、PNG、WebP，建议 2:3 比例，不超过 5 MB</span>
            </div>
          </div>
        </section>

        <section className="book-settings-section">
          <div>
            <h3 id={rulesHeading}>写作规则</h3>
            <p className="muted" id={rulesHelp}>
              仅对当前作品生效，可约定叙述视角、语言风格或需要避免的内容。
            </p>
          </div>
          <Textarea
            baseline="prose"
            rows={6}
            aria-labelledby={rulesHeading}
            aria-describedby={rulesHelp}
            placeholder="例如：使用第一人称；避免现代网络用语。"
            value={rules}
            disabled={busy !== null}
            onChange={(event) => {
              const value = event.target.value;
              updateDraft({ ...draft, rules: value === savedRules ? undefined : value });
            }}
          />
        </section>

        {book && (
          <section className="book-settings-section">
            <h3>导出作品</h3>
            <div className="row book-settings-export">
              <Select
                label="导出格式"
                value={format}
                onChange={setFormat}
                options={EXPORT_FORMATS}
                disabled={busy !== null}
                baseline="compact"
                hideLabel
              />
              <Button disabled={busy !== null} onClick={() => void exportBook()}>
                <Download size={14} />
                {busy === "export" ? "正在导出…" : "导出"}
              </Button>
            </div>
            {dirty && <p className="muted">导出使用已保存的作品设置，不包含当前设置草稿。</p>}
          </section>
        )}

        <Alert>{error}</Alert>
        <div className="dialog-actions book-settings-actions">
          {dirty && (
            <Button
              className="book-settings-discard"
              variant="link"
              tone="danger"
              disabled={busy !== null}
              onClick={() => {
                updateDraft({});
                setError("");
              }}
            >
              清除草稿
            </Button>
          )}
          <Button aria-label="关闭作品设置" disabled={busy !== null} onClick={close}>
            关闭
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy !== null || invalidTitle || (!!book && !dirty)}
          >
            {busy === "save" ? "保存中…" : "保存作品"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
