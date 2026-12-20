import { history, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import { markdownPreview, toggleMarkdownFormat } from "../lib/markdownPreview";

describe("Markdown 实时预览的原文契约", () => {
  it("表格点击展开整表源码，离开后渲染，模式切换和撤销保留原文坐标", async () => {
    const source = "前文\n\n| 人物 | 目标 |\n| :--- | ---: |\n| **林川** | 查明原因 |\n\n后文";
    const preview = new Compartment();
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: source,
        extensions: [markdown({ extensions: GFM }), history(), preview.of(markdownPreview)],
      }),
    });
    try {
      const cell = view.dom.querySelector("td");
      expect(cell?.querySelector("strong")?.textContent).toBe("林川");
      cell?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
      expect(view.dom.querySelector("table")).toBeNull();
      expect(view.state.selection.main.head).toBe(source.indexOf("**林川**"));
      expect(view.contentDOM.textContent).toContain("**林川**");
      view.dispatch({ effects: preview.reconfigure([]) });
      view.dispatch({ effects: preview.reconfigure(markdownPreview) });
      await Promise.resolve();
      expect(view.dom.querySelector("table")).toBeNull();
      const name = source.indexOf("林川");
      view.dispatch({ changes: { from: name, to: name + 2, insert: "沈月" } });
      view.dispatch({ selection: { anchor: source.length } });
      expect(view.dom.querySelector("td strong")?.textContent).toBe("沈月");
      undo(view);
      expect(view.state.sliceDoc()).toBe(source);
      view.dispatch({ selection: { anchor: 0 } });
      expect(view.dom.querySelector("td strong")?.textContent).toBe("林川");
    } finally {
      view.destroy();
    }
  });

  it("格式操作保留选中的原文字段并可撤销，取消格式不损伤相邻内容", () => {
    const source = "第一行\r\n选中的文字\r\n跨行选区\r\n最后一行";
    const document = source.replaceAll("\r\n", "\n");
    const from = document.indexOf("选中");
    const to = document.indexOf("\n最后");
    const view = new EditorView({
      state: EditorState.create({
        doc: source,
        selection: { anchor: from, head: to },
        extensions: [history(), EditorState.lineSeparator.of("\r\n")],
      }),
    });
    try {
      toggleMarkdownFormat(view, "**");
      expect(view.state.sliceDoc()).toBe("第一行\r\n**选中的文字\r\n跨行选区**\r\n最后一行");
      expect(
        view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to),
      ).toBe("选中的文字\r\n跨行选区");
      undo(view);
      expect(view.state.sliceDoc()).toBe(source);
      toggleMarkdownFormat(view, "<u>", "</u>");
      toggleMarkdownFormat(view, "<u>", "</u>");
      expect(view.state.sliceDoc()).toBe(source);
      expect(view.state.selection.main.from).toBe(from);
      expect(view.state.selection.main.to).toBe(to);
    } finally {
      view.destroy();
    }
  });
});
