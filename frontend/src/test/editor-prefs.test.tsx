import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { EditorReadingSettings } from "../features/settings/EditorReadingSettings";
import { DEFAULT_EDITOR_PREFS, loadEditorPrefs, saveEditorPrefs } from "../lib/editorPrefs";

it("编辑排版时保留数值草稿，仅保存有效值，并可恢复默认后撤销", async () => {
  const user = userEvent.setup();
  render(<EditorReadingSettings />);

  const size = screen.getByRole("textbox", { name: "字号" });
  await user.clear(size);
  await user.type(size, "1");
  expect(size).toHaveValue("1");
  expect(loadEditorPrefs().fontSize).toBe(DEFAULT_EDITOR_PREFS.fontSize);
  await user.type(size, "7{Enter}");
  expect(loadEditorPrefs().fontSize).toBe(17);
  expect(document.documentElement.style.getPropertyValue("--editor-font-size")).toBe("17px");

  const lineHeight = screen.getByRole("textbox", { name: "行高" });
  await user.clear(lineHeight);
  await user.type(lineHeight, "2.");
  expect(lineHeight).toHaveValue("2.");
  await user.type(lineHeight, "25");
  await user.tab();
  expect(loadEditorPrefs().lineHeight).toBe(2.25);
  expect(document.documentElement.style.getPropertyValue("--editor-line-height")).toBe("2.25");

  const paragraphSpacing = screen.getByRole("textbox", { name: "段距" });
  await user.clear(paragraphSpacing);
  await user.type(paragraphSpacing, "12{Enter}");
  expect(document.documentElement.style.getPropertyValue("--editor-paragraph-spacing")).toBe(
    "12px",
  );

  const width = screen.getByRole("textbox", { name: "正文最大宽度" });
  await user.clear(width);
  await user.type(width, "90{Enter}");
  expect(width).toHaveValue("90");
  expect(width).toHaveAttribute("aria-invalid", "true");
  expect(loadEditorPrefs().maxWidth).toBe(DEFAULT_EDITOR_PREFS.maxWidth);
  await user.type(width, "0{Enter}");
  expect(width).not.toHaveAttribute("aria-invalid");
  expect(document.documentElement.style.getPropertyValue("--editor-max-width")).toBe("900px");

  await user.click(screen.getByRole("button", { name: "恢复默认" }));
  expect(loadEditorPrefs()).toEqual(DEFAULT_EDITOR_PREFS);
  await user.click(screen.getByRole("button", { name: "撤销恢复" }));
  expect(loadEditorPrefs()).toMatchObject({
    fontSize: 17,
    lineHeight: 2.25,
    paragraphSpacing: 12,
    maxWidth: 900,
  });
});

it("显示所选内置字体的加载失败，且不会因字体加载失败而更改设置", async () => {
  const original = Object.getOwnPropertyDescriptor(document, "fonts");
  const wenkai = { family: "LXGW WenKai Lite", status: "loaded" };
  const fonts = Object.assign(new EventTarget(), {
    load: vi.fn(async (font: string) => {
      if (font.includes("Noto Serif SC Variable")) throw new Error("Failed to load font asset");
      return [wenkai];
    }),
    [Symbol.iterator]: () => [wenkai].values(),
  });
  Object.defineProperty(document, "fonts", { configurable: true, value: fonts });

  try {
    render(<EditorReadingSettings />);
    await act(async () => {
      saveEditorPrefs({ ...DEFAULT_EDITOR_PREFS, fontId: "noto-serif-sc" });
    });
    expect(await screen.findByRole("status")).toHaveTextContent("内置字体加载失败");
    expect(loadEditorPrefs().fontId).toBe("noto-serif-sc");
    expect(document.documentElement.style.getPropertyValue("--editor-font-family")).toMatch(
      /^"Noto Serif SC Variable"/,
    );

    await act(async () => {
      saveEditorPrefs(DEFAULT_EDITOR_PREFS);
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  } finally {
    if (original) Object.defineProperty(document, "fonts", original);
    else Reflect.deleteProperty(document, "fonts");
  }
});
