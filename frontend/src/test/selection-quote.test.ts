import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { quoteSelection } from "../components/MarkdownInput";

describe("选段引用", () => {
  it("完整保留缩进、段尾空白和超过一万二千字的选文", () => {
    const selectedText = `  ${"文".repeat(12001)}  \n下一行 \n`;
    const state = EditorState.create({
      doc: `前文\n${selectedText}后文`,
      selection: { anchor: 3, head: 3 + selectedText.length },
    });
    expect(quoteSelection(state)).toEqual({ selectedText, startLine: 2, endLine: 3 });
  });

  it("按实际选区保留空白，只有空选区不产生引用", () => {
    const state = EditorState.create({ doc: "  \n", selection: { anchor: 0, head: 3 } });
    expect(quoteSelection(state)).toEqual({ selectedText: "  \n", startLine: 1, endLine: 1 });
    expect(quoteSelection(EditorState.create({ doc: "正文" }))).toBeNull();
  });
});
