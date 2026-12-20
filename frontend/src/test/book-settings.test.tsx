import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import App from "../app/App";

vi.mock("../features/chat/ChatPanel", () => ({ ChatPanel: () => null }));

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

async function openBookSettings(user: ReturnType<typeof userEvent.setup>, title: string) {
  await user.click(await screen.findByRole("button", { name: `选择作品 ${title}` }));
  await user.click(await screen.findByRole("button", { name: `管理作品 ${title}` }));
  await user.click(screen.getByRole("menuitem", { name: "作品设置" }));
  await screen.findByRole("region", { name: "作品设置" });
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
    await openBookSettings(user, first.title);
    const page = () => within(screen.getByRole("region", { name: "作品设置" }));
    const title = () => page().getByRole("textbox", { name: "作品名称" });
    const rules = () => page().getByRole("textbox", { name: "写作规则" });
    expect(page().queryByRole("textbox", { name: "简介" })).not.toBeInTheDocument();
    expect(rules()).toHaveValue(first.rules_markdown);
    fireEvent.change(title(), { target: { value: "改后的作品名" } });
    fireEvent.change(rules(), { target: { value: "写作规则草稿" } });

    await user.click(await screen.findByRole("button", { name: "返回作品" }));
    expect(await screen.findByRole("button", { name: `进入作品 ${first.title}` })).toBeVisible();
    await openBookSettings(user, second.title);
    expect(title()).toHaveValue(second.title);
    expect(rules()).toHaveValue("");
    app.unmount();

    render(<App />);
    await openBookSettings(user, first.title);
    expect(title()).toHaveValue("改后的作品名");
    expect(rules()).toHaveValue("写作规则草稿");

    await user.click(page().getByRole("button", { name: "清除草稿" }));
    expect(title()).toHaveValue(first.title);
    expect(rules()).toHaveValue(first.rules_markdown);
    expect(page().getByRole("button", { name: "保存作品" })).toBeDisabled();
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
    const open = async () => {
      await user.click(await screen.findByRole("button", { name: "添加第一本书" }));
      await user.click(screen.getByRole("menuitem", { name: "新建作品" }));
    };
    const dialog = () => within(screen.getByRole("dialog", { name: "新建作品" }));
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
});
