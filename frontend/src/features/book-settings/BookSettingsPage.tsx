import { useEffect, useId, useRef, useState } from "react";
import { BookOpen, Download, Trash2, Upload } from "lucide-react";
import { Alert, Button, Input, Textarea } from "../../components/ui";
import { errorText } from "../../lib/api";
import type { BookSettingsDraftStore } from "../../lib/bookSettingsDraft";
import { downloadBook } from "./exportBook";
import type { Book } from "../../lib/schema";
import { COVER_TYPES, useBookSettingsDraft } from "./bookSettingsForm";
import "./book-settings-page.css";

const EXPORT_FORMATS = [
  { value: "zip", label: "作品包（ZIP）" },
  { value: "md", label: "Markdown 正文" },
  { value: "txt", label: "TXT 正文" },
] as const;
type ExportFormat = (typeof EXPORT_FORMATS)[number]["value"];

export function BookSettingsPage({
  book,
  draftStore,
  onSaved,
}: {
  book: Book;
  draftStore: BookSettingsDraftStore;
  onSaved: (book: Book, closePage: boolean) => void;
}) {
  const [busy, setBusy] = useState<"save" | ExportFormat | null>(null);
  const [error, setError] = useState("");
  const [exportError, setExportError] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const pageHeading = useId();
  const {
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
    clearCoverError,
    saveDraft,
  } = useBookSettingsDraft(book, draftStore);
  async function save() {
    if (busy || invalidTitle || !dirty) return;
    setBusy("save");
    setError("");
    try {
      const saved = await saveDraft();
      onSaved(saved, mounted.current);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  async function exportBook(format: ExportFormat) {
    if (busy) return;
    setBusy(format);
    setExportError("");
    try {
      await downloadBook(book.id, format);
    } catch (failure) {
      setExportError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="book-settings-page" aria-labelledby={pageHeading}>
      <form
        className="book-settings-page-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="book-settings-page-scroll">
          <div className="book-settings-page-content">
            <div className="book-settings-page-details">
              <div className="book-settings-page-cover">
                <figure className="book-settings-page-cover-preview">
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
                        <BookOpen size={32} />
                      </div>
                    )}
                  </div>
                  <figcaption>{title.trim() || savedTitle}</figcaption>
                </figure>
                <div className="book-settings-page-cover-controls">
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
                  <div className="book-settings-page-cover-actions">
                    <Button
                      variant="ghost"
                      disabled={busy !== null}
                      onClick={() => coverInput.current?.click()}
                    >
                      <Upload size={14} />
                      {hasCover ? "更换封面" : "上传封面"}
                    </Button>
                    {hasCover && (
                      <Button
                        variant="ghost"
                        disabled={busy !== null}
                        onClick={() => {
                          clearCoverError();
                          updateDraft({
                            ...draft,
                            cover: book.cover_path ? null : undefined,
                          });
                        }}
                      >
                        <Trash2 size={14} />
                        移除封面
                      </Button>
                    )}
                  </div>
                  <span className="muted">JPG、PNG、WebP，最大 5&nbsp;MB</span>
                </div>
              </div>
              <div className="book-settings-page-fields">
                <header className="book-settings-page-header">
                  <h1 id={pageHeading}>作品设置</h1>
                </header>
                <Alert>{coverError}</Alert>
                <Alert>{error}</Alert>
                <Input
                  label="作品名称"
                  value={title}
                  disabled={busy !== null}
                  onChange={(event) => {
                    const value = event.target.value;
                    updateDraft({
                      ...draft,
                      title: value === savedTitle ? undefined : value,
                    });
                  }}
                />
                <Textarea
                  label="写作规则"
                  baseline="prose"
                  rows={8}
                  placeholder="例如：使用第一人称；避免现代网络用语。"
                  value={rules}
                  disabled={busy !== null}
                  onChange={(event) => {
                    const value = event.target.value;
                    updateDraft({
                      ...draft,
                      rules: value === savedRules ? undefined : value,
                    });
                  }}
                />
                <div className="book-settings-page-actions">
                  {dirty && (
                    <Button
                      className="book-settings-page-discard"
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
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={busy !== null || invalidTitle || !dirty}
                  >
                    {busy === "save" ? "保存中…" : "保存作品"}
                  </Button>
                </div>
              </div>
            </div>

            <section className="book-settings-page-exports">
              <h2>导出作品</h2>
              <p className="muted">
                作品包包含正式正文、设定、封面和作品设置，可导入墨匣。不含讨论、建议、历史版本和回收站。
              </p>
              <Alert>{exportError}</Alert>
              <div className="book-settings-page-export-actions">
                {EXPORT_FORMATS.map(({ value, label }) => (
                  <Button
                    key={value}
                    variant="link"
                    aria-label={busy === value ? `正在导出 ${label}` : `导出 ${label}`}
                    disabled={busy !== null}
                    onClick={() => void exportBook(value)}
                  >
                    <Download size={14} aria-hidden="true" />
                    {busy === value ? "正在导出…" : label}
                  </Button>
                ))}
              </div>
            </section>
          </div>
        </div>
      </form>
    </section>
  );
}
