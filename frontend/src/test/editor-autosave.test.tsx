import { EditorView } from "@codemirror/view";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Editor, type DocumentValue } from "../features/Editor";
import { readDocumentDraft, writeDocumentDraft } from "../lib/documentDrafts";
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

function chapterResponse(id: string, value: DocumentValue) {
  return Response.json({
    ...value,
    id,
    book_id: "book-1",
    volume_id: null,
    word_count: value.content.length,
    sort_order: 0,
    summary: "",
  });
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

it("保存成功不会清除另一个标签页更新的草稿", async () => {
  vi.useFakeTimers();
  const response = deferred<void>();
  const onSave = vi.fn<Save>().mockReturnValue(response.promise);
  renderEditor(onSave);
  replaceBody("当前页写入的正文");
  await advance(60_000);

  const externalDraft = { ...original, content: "其他标签页最新正文", base: original };
  act(() => writeDocumentDraft(key, externalDraft));
  await act(async () => {
    response.resolve();
  });
  expect(draft()).toEqual(externalDraft);
});

it("按作品刷新已卸载的恢复草稿，不接触其他作品和旧格式键", async () => {
  const current = { ...original, content: "离开前写的文字" };
  const recovery = { ...current, base: original };
  const otherBook = "book-2:chapter:chapter-2";
  writeDocumentDraft(key, recovery);
  writeDocumentDraft(otherBook, recovery);
  writeDocumentDraft("legacy", recovery);
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(chapterResponse("chapter-1", current));
  vi.stubGlobal("fetch", fetchMock);

  await flushCreativeDocuments("book-1");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/chapters/chapter-1/document",
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ ...current, base: original, mode: "auto" }),
    }),
  );
  expect(draft()).toBeNull();
  expect(readDocumentDraft(otherBook)?.success).toBe(true);
  expect(readDocumentDraft("legacy")?.success).toBe(true);
});

it("等待非当前草稿时继续写作，完成前再次保存当前正文", async () => {
  const otherKey = "book-1:chapter:chapter-2";
  const other = { title: "第二章", content: "暂存的文字" };
  writeDocumentDraft(otherKey, { ...other, base: { ...other, content: "" } });
  const response = deferred<Response>();
  const fetchMock = vi.fn<typeof fetch>().mockReturnValue(response.promise);
  vi.stubGlobal("fetch", fetchMock);
  const onSave = vi.fn<Save>().mockResolvedValue(undefined);
  renderEditor(onSave);
  replaceBody("当前写作内容");
  const flush = flushCreativeDocuments("book-1");
  await act(async () => {});
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const first = { ...original, content: "当前写作内容" };
  expect(onSave).toHaveBeenNthCalledWith(1, first, original, "auto");

  replaceBody("等待其他文档的时候又写了一段");
  await act(async () => {
    response.resolve(chapterResponse("chapter-2", other));
    await flush;
  });
  expect(onSave).toHaveBeenNthCalledWith(
    2,
    { ...original, content: "等待其他文档的时候又写了一段" },
    first,
    "auto",
  );
});

it("不接管另一标签页仍在编辑的草稿", async () => {
  vi.useFakeTimers();
  const onSave = vi.fn<Save>().mockResolvedValue(undefined);
  renderEditor(onSave);
  const recovered = { ...original, content: "另一标签页暂存的文字" };
  replaceBody(recovered.content);
  await advance(500);

  // A different page has its own editor registry but shares origin storage and locks.
  vi.resetModules();
  const otherTab = await import("../lib/documentSaving");
  await expect(otherTab.flushCreativeDocuments("book-1")).rejects.toThrow("正在另一标签页编辑");
  expect(fetch).not.toHaveBeenCalled();
  expect(draft()).toEqual({ ...recovered, base: original });

  const latest = { ...original, content: "另一标签页继续写的文字" };
  replaceBody(latest.content);
  await advance(500);
  expect(draft()).toEqual({ ...latest, base: original });
  await act(() => flushCreativeDocuments("book-1"));
  expect(onSave).toHaveBeenCalledWith(latest, original, "auto");
});

it("另一标签页正在后台恢复时，等待确认最新版本后再启用编辑和强制刷新", async () => {
  const recovered = { ...original, content: "正在恢复的正文" };
  const latest = { ...original, content: "恢复后继续写的正文" };
  writeDocumentDraft(key, { ...recovered, base: original });
  vi.resetModules();
  const otherTab = await import("../lib/documentSaving");
  const response = deferred<Response>();
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(response.promise)
    .mockResolvedValueOnce(chapterResponse("chapter-1", recovered));
  vi.stubGlobal("fetch", fetchMock);
  const background = otherTab.flushCreativeDocuments("book-1");
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

  const onSave = vi.fn<Save>().mockResolvedValue(undefined);
  renderEditor(onSave);
  expect(screen.getByRole("textbox", { name: "标题" })).toBeDisabled();
  const completion = vi.fn();
  const foreground = flushCreativeDocuments("book-1").then(completion);
  expect(completion).not.toHaveBeenCalled();
  await act(async () => {
    response.resolve(chapterResponse("chapter-1", recovered));
    await Promise.all([background, foreground]);
  });
  expect(fetchMock).toHaveBeenLastCalledWith(
    "/api/chapters/chapter-1",
    expect.objectContaining({ method: "GET" }),
  );
  expect(screen.getByRole("textbox", { name: "标题" })).toBeEnabled();

  replaceBody(latest.content);
  await act(() => flushCreativeDocuments("book-1"));
  expect(onSave).toHaveBeenCalledOnce();
  expect(onSave).toHaveBeenCalledWith(latest, recovered, "auto");
});

it("无法协调标签页的浏览器要求打开草稿，不修改已暂存文字", async () => {
  Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
  const recovered = { ...original, content: "等待手动打开的正文", base: original };
  writeDocumentDraft(key, recovered);

  await expect(flushCreativeDocuments("book-1")).rejects.toThrow("请先打开并保存");
  expect(fetch).not.toHaveBeenCalled();
  expect(draft()).toEqual(recovered);
  const onSave = vi.fn<Save>().mockResolvedValue(undefined);
  renderEditor(onSave);
  await act(() => flushCreativeDocuments("book-1"));
  expect(onSave).toHaveBeenCalledOnce();
  expect(draft()).toBeNull();
});
