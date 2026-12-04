import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import App from "../App";
import { writeDocumentDraft } from "../lib/documentDrafts";

vi.mock("../features/ChatPanel", () => ({ ChatPanel: () => null }));
vi.mock("../features/Settings", () => ({ Settings: () => null }));
vi.mock("../lib/events", () => ({
  EventsProvider: ({ children }: { children: ReactNode }) => children,
  useEvents: () => undefined,
}));

const first = {
  id: "book-1",
  title: "第一部作品",
  description: "旧简介不出现在作品设置中。",
  rules_markdown: "旧写作规则",
  default_visibility: "local",
  updated_at: "",
};
const second = { ...first, id: "book-2", title: "第二部作品", rules_markdown: "" };

function workspaceLists(url: string) {
  return Response.json(url.endsWith("/trash") ? { chapters: [], entries: [] } : []);
}

describe("作品设置", () => {
  it("关闭或换作品不会清除草稿，刷新后从作品菜单恢复", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        return url === "/api/books" ? Response.json([first, second]) : workspaceLists(url);
      }),
    );

    const app = render(<App />);
    await user.click(await screen.findByRole("button", { name: `编辑 ${first.title}` }));
    const dialog = () => within(screen.getByRole("dialog", { name: "作品设置" }));
    const title = () => dialog().getByRole("textbox", { name: "作品名称" });
    const rules = () => dialog().getByRole("textbox", { name: "写作规则" });
    expect(dialog().queryByRole("textbox", { name: "简介" })).not.toBeInTheDocument();
    expect(rules()).toHaveValue(first.rules_markdown);
    fireEvent.change(title(), { target: { value: "改后的作品名" } });
    fireEvent.change(rules(), { target: { value: "写作规则草稿" } });

    const overlay = document.querySelector(".dialog-overlay");
    expect(overlay).not.toBeNull();
    if (overlay) fireEvent.pointerDown(overlay, { pointerType: "mouse", button: 0 });
    expect(rules()).toHaveValue("写作规则草稿");
    await user.click(dialog().getByRole("button", { name: "关闭作品设置" }));

    await user.click(screen.getByRole("button", { name: `编辑 ${second.title}` }));
    expect(title()).toHaveValue(second.title);
    expect(rules()).toHaveValue("");
    await user.keyboard("{Escape}");
    app.unmount();

    render(<App />);
    await user.click(await screen.findByRole("button", { name: `打开作品 ${first.title}` }));
    await user.click(await screen.findByRole("button", { name: "展开目录" }));
    await user.click(screen.getByRole("button", { name: "切换分区或返回书架" }));
    await user.click(screen.getByRole("menuitem", { name: "作品设置" }));
    expect(title()).toHaveValue("改后的作品名");
    expect(rules()).toHaveValue("写作规则草稿");

    await user.click(dialog().getByRole("button", { name: "清除草稿" }));
    expect(title()).toHaveValue(first.title);
    expect(rules()).toHaveValue(first.rules_markdown);
    expect(dialog().getByRole("button", { name: "保存作品" })).toBeDisabled();
  });

  it("新建作品一次提交名称、规则和封面，保存失败后可以关闭并重试", async () => {
    const user = userEvent.setup();
    let saved = false;
    let attempts = 0;
    const created = { ...first, title: "新作品", rules_markdown: "使用第一人称" };
    const fetchMock = vi.fn<typeof fetch>(async (input, options) => {
      const url = String(input);
      if (url === "/api/books" && options?.method === "POST") {
        if (++attempts === 1) return Response.json({ detail: "保存失败" }, { status: 409 });
        saved = true;
        return Response.json(created, { status: 201 });
      }
      return url === "/api/books" ? Response.json(saved ? [created] : []) : workspaceLists(url);
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = () => "blob:test-cover";
        static revokeObjectURL = () => undefined;
      },
    );

    render(<App />);
    const open = () => user.click(screen.getByRole("button", { name: "新建作品" }));
    const dialog = () => within(screen.getByRole("dialog", { name: "新建作品" }));
    await screen.findByRole("button", { name: "新建作品" });
    await open();
    fireEvent.change(dialog().getByRole("textbox", { name: "作品名称" }), {
      target: { value: created.title },
    });
    fireEvent.change(dialog().getByRole("textbox", { name: "写作规则" }), {
      target: { value: created.rules_markdown },
    });
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
    await user.upload(
      dialog().getByLabelText("选择封面图片"),
      new File(["cover"], "book.png", { type: "image/png" }),
    );
    await user.click(dialog().getByRole("button", { name: "保存作品" }));
    expect(await dialog().findByRole("alert")).toHaveTextContent("保存失败");
    await user.click(dialog().getByRole("button", { name: "关闭作品设置" }));
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
    await open();
    expect(dialog().getByRole("img", { name: "封面预览" })).toBeInTheDocument();
    expect(dialog().getByRole("textbox", { name: "写作规则" })).toHaveValue(created.rules_markdown);
    await user.click(dialog().getByRole("button", { name: "保存作品" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
    const writes = fetchMock.mock.calls
      .filter(([, options]) => options?.method === "POST")
      .map(([url, options]) => [url, JSON.parse(String(options?.body))]);
    const payload = {
      title: created.title,
      rules_markdown: created.rules_markdown,
      cover: { media_type: "image/png", data: "Y292ZXI=" },
    };
    expect(writes).toEqual([
      ["/api/books", payload],
      ["/api/books", payload],
    ]);
  });

  it("导出所选格式前保存正文，但不提交作品设置草稿", async () => {
    const user = userEvent.setup();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    });
    const events: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      events.push(this.getAttribute("href") ?? "");
    });
    const fetchMock = vi.fn<typeof fetch>(async (input, options) => {
      const url = String(input);
      if (url === "/api/books") return Response.json([first]);
      if (options?.method === "PUT") {
        events.push(url);
        return Response.json({
          id: "chapter-1",
          book_id: first.id,
          volume_id: null,
          title: "第一章",
          content: "新正文",
          summary: "",
          word_count: 3,
          sort_order: 0,
        });
      }
      return workspaceLists(url);
    });
    vi.stubGlobal("fetch", fetchMock);
    writeDocumentDraft(`${first.id}:chapter:chapter-1`, {
      title: "第一章",
      content: "新正文",
      base: { title: "第一章", content: "旧正文" },
    });

    render(<App />);
    await user.click(await screen.findByRole("button", { name: `编辑 ${first.title}` }));
    fireEvent.change(screen.getByRole("textbox", { name: "写作规则" }), {
      target: { value: "未保存的规则" },
    });
    expect(screen.getByText("导出使用已保存的作品设置，不包含当前设置草稿。")).toBeVisible();
    screen.getByRole("combobox", { name: "导出格式" }).focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("option", { name: "TXT 正文" });
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await user.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() =>
      expect(events).toEqual([
        "/api/chapters/chapter-1/document",
        `/api/books/${first.id}/export?format=txt`,
      ]),
    );
    expect(fetchMock.mock.calls.some(([, options]) => options?.method === "PATCH")).toBe(false);
    expect(screen.getByRole("textbox", { name: "写作规则" })).toHaveValue("未保存的规则");
  });
});
