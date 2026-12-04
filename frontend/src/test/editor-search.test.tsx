import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Editor } from "../features/Editor";
import { DEFAULT_EDITOR_PREFS, saveEditorPrefs } from "../lib/editorPrefs";
import { markdownPreview } from "../lib/markdownPreview";
import {
  locateSearchOccurrence,
  searchMatchHighlight,
  setSearchMatch,
  type SearchNavigation,
  type SearchOccurrence,
} from "../lib/searchNavigation";

function occurrence(source: string, from: number, text: string): SearchOccurrence {
  const to = from + text.length;
  const before = source.slice(Math.max(0, from - 24), from);
  const after = source.slice(to, to + 24);
  const excerpt = before + text + after;
  return {
    from,
    to,
    text,
    before,
    after,
    context_unique: source.indexOf(excerpt) === source.lastIndexOf(excerpt),
    excerpt,
    excerpt_from: before.length,
    excerpt_to: before.length + text.length,
  };
}

const documentKey = "book-1:chapter:chapter-1";
const save = async () => {};

function manuscript() {
  const view = EditorView.findFromDOM(screen.getByRole("textbox", { name: "正文 · Markdown" }));
  if (!view) throw new Error("Missing manuscript editor");
  return view;
}

it("用保存的语境重定位重复匹配，无法区分时不跳旧位置", () => {
  const source = "前文的月亮\n" + "窗外晚风".repeat(20) + "\n后文的月亮";
  const from = source.lastIndexOf("月亮");
  const match = occurrence(source, from, "月亮");
  const inserted = "🌕新增\n";
  expect(locateSearchOccurrence(inserted + source, match)).toEqual({
    from: from + inserted.length,
    to: from + inserted.length + 2,
  });
  expect(locateSearchOccurrence("前文的月亮\n目标已删除", match)).toBeNull();

  const block = "晚".repeat(24) + "月亮" + "风".repeat(24);
  const identical = block + "\n" + block;
  const repeated = occurrence(identical, identical.lastIndexOf("月亮"), "月亮");
  expect(locateSearchOccurrence(identical, repeated)).toBeNull();
  // The second passage is gone; the first must not absorb its saved hit.
  expect(locateSearchOccurrence(block, repeated)).toBeNull();
  expect(locateSearchOccurrence(identical, repeated, true)).toEqual({
    from: repeated.from,
    to: repeated.to,
  });
});

it("选中的匹配已删除时，不跳到只保留了一侧相同语境的段落", () => {
  const before = "晚".repeat(24);
  const first = before + "月亮" + "风".repeat(24);
  const second = before + "月亮" + "雨".repeat(24);
  const source = first + "\n" + second;
  const selected = occurrence(source, source.lastIndexOf("月亮"), "月亮");
  expect(selected.context_unique).toBe(true);
  expect(locateSearchOccurrence(first, selected)).toBeNull();
});

it("等待载入并在旧滚动位置恢复后定位 CRLF 正文，同文档可再次跳转", async () => {
  saveEditorPrefs({ ...DEFAULT_EDITOR_PREFS, mode: "source" });
  let unlock = () => {};
  const lock = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  const lease = navigator.locks.request(`inkwell:creative-document:${documentKey}`, {}, () => lock);
  const source = "🌙开场\n找到第一处\n找到第二处";
  const shifted = "更早的🌕章节\n" + source;
  const value = { title: "标题命中", content: source.replaceAll("\n", "\r\n") };
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json({
        ...value,
        content: shifted.replaceAll("\n", "\r\n"),
        id: "chapter-1",
        book_id: "book-1",
        volume_id: null,
        word_count: shifted.length,
        sort_order: 0,
        summary: "",
      }),
    ),
  );
  const renderEditor = (navigation: SearchNavigation, active = true) => (
    <Editor
      documentKey={documentKey}
      value={value}
      kind="章节"
      onSave={save}
      active={active}
      viewState={{ anchor: 0, head: 1, scrollTop: 180 }}
      searchNavigation={navigation}
    />
  );
  const first: SearchNavigation = {
    field: "body",
    query: "找到",
    requestId: 1,
    occurrence: occurrence(source, source.indexOf("找到"), "找到"),
  };
  const { rerender } = render(renderEditor(first));
  const view = manuscript();
  expect(view.state.readOnly).toBe(true);
  expect(view.dom.querySelector(".cm-search-hit")).toBeNull();
  await act(async () => {
    unlock();
    await lease;
  });
  await waitFor(() => expect(view.state.selection.main.from).toBe(shifted.indexOf("找到")));
  expect(view.state.selection.main.empty).toBe(true);
  expect(view.dom.querySelector(".cm-search-hit")).toHaveTextContent("找到");
  expect(view.state.sliceDoc()).toBe(shifted.replaceAll("\n", "\r\n"));
  fireEvent.keyDown(view.contentDOM, { key: "Escape" });
  expect(view.dom.querySelector(".cm-search-hit")).toBeNull();

  const second: SearchNavigation = {
    ...first,
    requestId: 2,
    occurrence: occurrence(source, source.lastIndexOf("找到"), "找到"),
  };
  rerender(renderEditor(second, false));
  expect(view.state.selection.main.from).toBe(shifted.indexOf("找到"));
  rerender(renderEditor(second));
  await waitFor(() => expect(view.state.selection.main.from).toBe(shifted.lastIndexOf("找到")));
  expect(view.state.selection.main.empty).toBe(true);
  act(() => view.dispatch(view.state.replaceSelection("新字")));
  expect(view.state.doc.toString()).toContain("新字找到第二处");
  expect(view.dom.querySelector(".cm-search-hit")).toBeNull();

  rerender(renderEditor({ field: "title", query: "标题", requestId: 3 }));
  const title = screen.getByRole<HTMLInputElement>("textbox", { name: "标题" });
  await waitFor(() => expect(title).toHaveFocus());
  expect(title.selectionStart).toBe(title.selectionEnd);
});

it("已找不到保存的匹配时提示重新搜索", async () => {
  const saved = "保存时的关键词";
  render(
    <Editor
      documentKey={documentKey}
      value={{ title: "标题", content: "正文已经更新" }}
      kind="章节"
      onSave={save}
      searchNavigation={{
        field: "body",
        query: "关键词",
        requestId: 1,
        occurrence: occurrence(saved, saved.indexOf("关键词"), "关键词"),
      }}
    />,
  );
  expect(await screen.findByText(/无法定位这处正文匹配/)).toHaveAttribute("role", "alert");
  expect(manuscript().dom.querySelector(".cm-search-hit")).toBeNull();
});

it("载入的正文与搜索来源一致时定位语境完全相同的指定一处", async () => {
  const block = "晚".repeat(24) + "月亮" + "风".repeat(24) + "🌕";
  const source = block + "\n" + block;
  const from = source.lastIndexOf("月亮");
  const content = source.replaceAll("\n", "\r\n");
  render(
    <Editor
      documentKey={documentKey}
      value={{ title: "标题", content }}
      kind="章节"
      onSave={save}
      searchNavigation={{
        field: "body",
        query: "月亮",
        requestId: 1,
        occurrence: occurrence(source, from, "月亮"),
        sourceContent: content,
      }}
    />,
  );
  const view = manuscript();
  await waitFor(() => expect(view.state.selection.main.from).toBe(from));
  expect(view.dom.querySelector(".cm-search-hit")).toHaveTextContent("月亮");
});

it("实时预览保留原选区，仅为匹配临时显示 Markdown 符号和表格源码", () => {
  const source = [
    "前文 **加粗**",
    "```text\n代码\n```",
    "| 人物 | 地点 |\n| --- | --- |\n| 林川 | 桥上 |",
    "| 状态 |\n| --- |\n| 正常 |",
  ].join("\n\n");
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: source,
      extensions: [markdown({ extensions: GFM }), searchMatchHighlight, markdownPreview],
    }),
  });
  try {
    expect(view.dom.querySelectorAll("table")).toHaveLength(2);
    const fence = source.indexOf("```");
    view.dispatch({ effects: setSearchMatch.of({ from: fence, to: fence + 3 }) });
    expect(view.dom.querySelector(".cm-search-hit")).toHaveTextContent("```");
    expect(view.contentDOM).not.toHaveTextContent("**");
    const delimiter = source.indexOf("---");
    view.dispatch({ effects: setSearchMatch.of({ from: delimiter, to: delimiter + 3 }) });
    expect(view.dom.querySelector(".cm-search-hit")).toHaveTextContent("---");
    expect(view.dom.querySelectorAll("table")).toHaveLength(1);
    expect(view.state.selection.main.head).toBe(0);
    expect(view.state.sliceDoc()).toBe(source);

    view.dispatch({ effects: setSearchMatch.of(null) });
    expect(view.dom.querySelectorAll("table")).toHaveLength(2);
    expect(view.dom.querySelector(".cm-search-hit")).toBeNull();
  } finally {
    view.destroy();
  }
});
