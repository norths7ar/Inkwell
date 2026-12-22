import { useId, useState } from "react";
import { BookOpen, Trash2, Upload } from "lucide-react";
import { Alert, Button, Dialog, Input, Textarea } from "../../components/ui";
import { errorText } from "../../lib/api";
import type { BookSettingsDraftStore } from "../../lib/bookSettingsDraft";
import type { Book } from "../../lib/schema";
import { COVER_TYPES, useBookSettingsDraft } from "./bookSettingsForm";
import "./bookSettings.css";

export function BookSettings({
  open,
  book,
  draftStore,
  onClose,
  onSaved,
}: {
  open: boolean;
  book: null;
  draftStore: BookSettingsDraftStore;
  onClose: () => void;
  onSaved: (book: Book) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rulesHeading = useId();
  const rulesHelp = useId();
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
    if (busy || invalidTitle) return;
    setBusy(true);
    setError("");
    try {
      const saved = await saveDraft();
      onSaved(saved);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  function close() {
    if (busy) return;
    setError("");
    clearCoverError();
    onClose();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      protectOutside={dirty || busy}
      title="新建作品"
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
            disabled={busy}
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
                <Button disabled={busy} onClick={() => coverInput.current?.click()}>
                  <Upload size={14} />
                  {hasCover ? "更换封面" : "上传封面"}
                </Button>
                {hasCover && (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      clearCoverError();
                      updateDraft({ ...draft, cover: undefined });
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
            disabled={busy}
            onChange={(event) => {
              const value = event.target.value;
              updateDraft({ ...draft, rules: value === savedRules ? undefined : value });
            }}
          />
        </section>

        <Alert>{coverError}</Alert>
        <Alert>{error}</Alert>
        <div className="dialog-actions book-settings-actions">
          {dirty && (
            <Button
              className="book-settings-discard"
              variant="link"
              tone="danger"
              disabled={busy}
              onClick={() => {
                updateDraft({});
                setError("");
              }}
            >
              清除草稿
            </Button>
          )}
          <Button aria-label="关闭作品设置" disabled={busy} onClick={close}>
            关闭
          </Button>
          <Button type="submit" variant="primary" disabled={busy || invalidTitle}>
            {busy ? "保存中…" : "保存作品"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
