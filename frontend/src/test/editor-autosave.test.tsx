import { EditorView } from "@codemirror/view";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Editor, type DocumentValue } from "../features/editor/Editor";
import { readDocumentDraft } from "../lib/documentDrafts";
import { flushCreativeDocuments, type DocumentSaveMode } from "../lib/documentSaving";

const key = "book-1:chapter:chapter-1";
const original = { title: "第一章", content: "旧正文" };
type Save = (value: DocumentValue, base: DocumentValue, mode: DocumentSaveMode) => Promise<void>;

function renderEditor(onSave: Save) {
  return render(<Editor documentKey={key} value={original} kind="章节" onSave={onSave} />);
}

function replaceBody(content: string) {
  const editor = EditorView.findFromDOM(screen.getByRole("textbox", { name: "正文 · Markdown" }));
  if (!editor) throw new Error("Missing manuscript editor");
  act(() =>
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: content } }),
  );
}

function draft() {
  const recovered = readDocumentDraft(key);
  return recovered?.success ? recovered.data : null;
}

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {
    throw new Error("Missing deferred resolver");
  };
  const promise = new Promise<T>((release) => {
    resolve = release;
  });
  return { promise, resolve };
}

it("每分钟自动保存变更，不因连续写作重置计时", async () => {
  vi.useFakeTimers();
  const onSave = vi.fn<Save>().mockResolvedValue(undefined);
  renderEditor(onSave);

  for (let elapsed = 0; elapsed < 60; elapsed += 10) {
    await advance(elapsed === 50 ? 9_999 : 10_000);
    replaceBody(`写到第 ${elapsed + 10} 秒`);
  }
  expect(onSave).not.toHaveBeenCalled();
  await advance(1);

  const first = { ...original, content: "写到第 60 秒" };
  expect(onSave).toHaveBeenNthCalledWith(1, first, original, "auto");
  expect(draft()).toBeNull();
  await advance(60_000);
  expect(onSave).toHaveBeenCalledTimes(1);

  replaceBody("又写了一段");
  await advance(60_000);
  expect(onSave).toHaveBeenNthCalledWith(2, { ...original, content: "又写了一段" }, first, "auto");
});

it("使用 Ctrl+S 保留手动版本，即使当前正文已经自动保存", async () => {
  vi.useFakeTimers();
  const onSave = vi.fn<Save>().mockResolvedValue(undefined);
  renderEditor(onSave);
  replaceBody("这一段待保存");
  await advance(60_000);
  const saved = { ...original, content: "这一段待保存" };

  await act(async () => {
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
  });
  expect(onSave).toHaveBeenNthCalledWith(2, saved, saved, "manual");
});

it("保存过程中继续编辑；强制刷新会等待当前写入，再保存最新正文", async () => {
  vi.useFakeTimers();
  const firstResponse = deferred<void>();
  const onSave = vi
    .fn<Save>()
    .mockReturnValueOnce(firstResponse.promise)
    .mockResolvedValue(undefined);
  renderEditor(onSave);
  replaceBody("已发送的正文");
  await advance(60_000);
  expect(onSave).toHaveBeenCalledTimes(1);

  replaceBody("保存期间继续写，不应丢失");
  fireEvent.change(screen.getByRole("textbox", { name: "标题" }), { target: { value: "新标题" } });
  let flushed = false;
  const flush = flushCreativeDocuments("book-1").then(() => {
    flushed = true;
  });
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(flushed).toBe(false);

  await act(async () => {
    firstResponse.resolve();
    await flush;
  });
  expect(onSave).toHaveBeenNthCalledWith(
    2,
    { title: "新标题", content: "保存期间继续写，不应丢失" },
    { ...original, content: "已发送的正文" },
    "auto",
  );
  expect(draft()).toBeNull();
  expect(screen.getByRole("textbox", { name: "正文 · Markdown" })).toHaveTextContent(
    "保存期间继续写，不应丢失",
  );
});

it("保存响应丢失后，重新打开仍会先确认已发送版本，再重试未发送的文字", async () => {
  vi.useFakeTimers();
  const onSave = vi
    .fn<Save>()
    .mockRejectedValueOnce(new Error("网络已断开"))
    .mockResolvedValue(undefined);
  const first = renderEditor(onSave);
  replaceBody("等待确认的文字");
  await advance(60_000);
  expect(screen.getByText("网络已断开")).toBeInTheDocument();
  replaceBody("等待确认的文字，然后写了更多");

  const unload = new Event("beforeunload", { cancelable: true });
  expect(window.dispatchEvent(unload)).toBe(false);
  first.unmount();
  const sent = { ...original, content: "等待确认的文字" };
  const latest = { ...original, content: "等待确认的文字，然后写了更多" };
  expect(draft()).toEqual({ ...latest, base: original, pending: { mode: "auto", value: sent } });

  renderEditor(onSave);
  await act(() => flushCreativeDocuments("book-1"));
  expect(onSave).toHaveBeenNthCalledWith(2, sent, original, "auto");
  expect(onSave).toHaveBeenNthCalledWith(3, latest, sent, "auto");
  expect(draft()).toBeNull();
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
});
