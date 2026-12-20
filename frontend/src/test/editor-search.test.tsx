import { EditorView } from "@codemirror/view";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { Editor } from "../features/editor/Editor";
import { DEFAULT_EDITOR_PREFS, saveEditorPrefs } from "../lib/editorPrefs";
import type { SearchNavigation, SearchOccurrence } from "../lib/searchNavigation";

function occurrence(source: string, from: number, text: string): SearchOccurrence {
  const to = from + text.length;
  const excerptStart = Math.max(0, from - 24);
  return {
    from,
    to,
    text,
    excerpt: source.slice(excerptStart, to + 24),
    excerpt_from: from - excerptStart,
    excerpt_to: to - excerptStart,
  };
}

const documentKey = "book-1:chapter:chapter-1";
const save = async () => {};

function manuscript() {
  const view = EditorView.findFromDOM(screen.getByRole("textbox", { name: "正文 · Markdown" }));
  if (!view) throw new Error("Missing manuscript editor");
  return view;
}

it("旧视图恢复后定位 CRLF 正文，同文档可再次跳转", async () => {
  saveEditorPrefs({ ...DEFAULT_EDITOR_PREFS, mode: "source" });
  const block = "🌙开场" + "晚".repeat(24) + "找到" + "风".repeat(24);
  const source = block + "\n" + block;
  const value = { title: "标题命中", content: source.replaceAll("\n", "\r\n") };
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
    sourceContent: value.content,
  };
  const { rerender } = render(renderEditor(first));
  const view = manuscript();
  await waitFor(() => expect(view.state.selection.main.from).toBe(source.indexOf("找到")));
  expect(view.state.selection.main.empty).toBe(true);
  expect(view.dom.querySelector(".cm-search-hit")).toHaveTextContent("找到");
  expect(view.state.sliceDoc()).toBe(value.content);
  fireEvent.keyDown(view.contentDOM, { key: "Escape" });
  expect(view.dom.querySelector(".cm-search-hit")).toBeNull();

  const second: SearchNavigation = {
    ...first,
    requestId: 2,
    occurrence: occurrence(source, source.lastIndexOf("找到"), "找到"),
  };
  rerender(renderEditor(second, false));
  expect(view.state.selection.main.from).toBe(source.indexOf("找到"));
  rerender(renderEditor(second));
  await waitFor(() => expect(view.state.selection.main.from).toBe(source.lastIndexOf("找到")));
  expect(view.state.selection.main.empty).toBe(true);
  act(() => view.dispatch(view.state.replaceSelection("新字")));
  expect(view.state.doc.toString()).toBe(block + "\n" + block.replace("找到", "新字找到"));
  expect(view.dom.querySelector(".cm-search-hit")).toBeNull();
});

it("正文已变化时即使匹配仍在原位置也提示重新搜索", async () => {
  const saved = "保存时的关键词";
  render(
    <Editor
      documentKey={documentKey}
      value={{ title: "标题", content: `${saved}，正文已有新增内容` }}
      kind="章节"
      onSave={save}
      searchNavigation={{
        field: "body",
        query: "关键词",
        requestId: 1,
        occurrence: occurrence(saved, saved.indexOf("关键词"), "关键词"),
        sourceContent: saved,
      }}
    />,
  );
  expect(await screen.findByText(/无法定位这处正文匹配/)).toHaveAttribute("role", "alert");
  expect(manuscript().dom.querySelector(".cm-search-hit")).toBeNull();
});
