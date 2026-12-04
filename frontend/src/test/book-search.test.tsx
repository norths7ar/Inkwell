import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { BookSearch } from "../features/BookSearch";
import { writeDocumentDraft } from "../lib/documentDrafts";
import type { SearchHit } from "../lib/schema";

const hit: SearchHit = {
  target_type: "chapter",
  target_id: "c1",
  book_id: "b1",
  title: "归来",
  updated_at: "v1",
  snippet: "",
  title_matches: [],
  matches: [
    {
      from: 2,
      to: 4,
      text: "月光",
      context_unique: true,
      before: "窗前",
      after: "<旧信>",
      excerpt: "窗前月光<旧信>",
      excerpt_from: 2,
      excerpt_to: 4,
    },
    {
      from: 15,
      to: 17,
      text: "月光",
      context_unique: true,
      before: "后来",
      after: "又亮了",
      excerpt: "后来月光又亮了",
      excerpt_from: 2,
      excerpt_to: 4,
    },
  ],
};
const page = (items = [hit], next: number | null = null) => ({
  items,
  has_more: next !== null,
  next_offset: next,
});
function props() {
  return {
    bookId: "b1",
    open: true,
    onOpenChange: vi.fn(),
    describe: () => ({ label: "章节", icon: null }),
    onNavigate: vi.fn(async () => {}),
  };
}

describe("全书搜索", () => {
  it("每条摘录独立定位，并保留原文中的尖括号和命中标记", async () => {
    const user = userEvent.setup();
    const callbacks = props();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(page())),
    );
    render(<BookSearch {...callbacks} />);
    await user.type(screen.getByRole("textbox", { name: "搜索全书" }), "月光");
    const second = await screen.findByRole("button", { name: "归来，正文命中：后来月光又亮了" });
    expect(screen.getByRole("button", { name: /窗前月光<旧信>/ })).toHaveTextContent("<旧信>");
    expect(document.querySelectorAll("mark")).toHaveLength(2);
    await user.click(second);
    expect(callbacks.onNavigate).toHaveBeenCalledWith(hit, {
      field: "body",
      query: "月光",
      occurrence: hit.matches[1],
    });
    expect(callbacks.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("新关键词输入后 Enter 不打开旧结果，迟到响应不覆盖新结果", async () => {
    const user = userEvent.setup();
    const callbacks = props();
    let resolveOld: (response: Response) => void = () => {};
    const oldRequest = new Promise<Response>((resolve) => {
      resolveOld = resolve;
    });
    const fetchMock = vi.fn(async (url: string) =>
      url.includes(encodeURIComponent("旧词")) ? oldRequest : Response.json(page()),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<BookSearch {...callbacks} />);
    const input = screen.getByRole("textbox", { name: "搜索全书" });
    await user.type(input, "旧词");
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await user.clear(input);
    await user.type(input, "月光");
    await user.keyboard("{Enter}");
    expect(callbacks.onNavigate).not.toHaveBeenCalled();
    await screen.findByText("归来");
    resolveOld(Response.json(page([{ ...hit, title: "过时结果" }])));
    await waitFor(() => expect(screen.queryByText("过时结果")).not.toBeInTheDocument());
  });

  it("搜索前保存草稿，失败留在搜索窗口并显示原因", async () => {
    const user = userEvent.setup();
    const callbacks = props();
    writeDocumentDraft("b1:chapter:c1", {
      title: "归来",
      content: "新稿",
      base: { title: "归来", content: "旧稿" },
    });
    const fetchMock = vi.fn(async () => Response.json({ detail: "正文保存冲突" }, { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<BookSearch {...callbacks} />);
    await user.type(screen.getByRole("textbox", { name: "搜索全书" }), "月光");
    expect(await screen.findByRole("alert")).toHaveTextContent("正文保存冲突");
    expect(fetchMock.mock.calls).toHaveLength(1);
    expect(callbacks.onOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByText("没有找到相关内容")).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "搜索全书" }), " ");
    expect(screen.getByRole("alert")).toHaveTextContent("正文保存冲突");
    expect(screen.queryByText("正在搜索…")).not.toBeInTheDocument();
  });

  it("跳转失败保留查询和结果，关闭重新打开也保留", async () => {
    const user = userEvent.setup();
    const callbacks = props();
    callbacks.onNavigate.mockRejectedValueOnce(new Error("保存失败，请重试"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(page())),
    );
    const view = render(<BookSearch {...callbacks} />);
    const input = screen.getByRole("textbox", { name: "搜索全书" });
    await user.type(input, "月光");
    await user.click(await screen.findByRole("button", { name: "归来，正文命中：后来月光又亮了" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("保存失败");
    expect(callbacks.onOpenChange).not.toHaveBeenCalled();
    view.rerender(<BookSearch {...callbacks} open={false} />);
    view.rerender(<BookSearch {...callbacks} />);
    expect(screen.getByRole("textbox", { name: "搜索全书" })).toHaveValue("月光");
    expect(await screen.findByText("归来")).toBeInTheDocument();
  });

  it("更多文档追加到现有结果，标题命中通过键盘打开", async () => {
    const user = userEvent.setup();
    const callbacks = props();
    const titleHit: SearchHit = {
      ...hit,
      target_id: "c2",
      title: "月光",
      title_matches: [{ from: 0, to: 2 }],
      matches: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        Response.json(url.includes("offset=20") ? page([titleHit]) : page([hit], 20)),
      ),
    );
    const view = render(<BookSearch {...callbacks} />);
    const input = screen.getByRole("textbox", { name: "搜索全书" });
    await user.type(input, "月光");
    await user.click(await screen.findByRole("button", { name: "加载更多结果" }));
    await screen.findByRole("button", { name: /月光\s*章节 · 标题/ });
    expect(screen.getByText("归来")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "加载更多结果" })).not.toBeInTheDocument();
    view.rerender(<BookSearch {...callbacks} open={false} />);
    view.rerender(<BookSearch {...callbacks} />);
    await act(() => new Promise((resolve) => window.setTimeout(resolve, 300)));
    expect(screen.getByRole("button", { name: /月光\s*章节 · 标题/ })).toBeInTheDocument();
    const reopenedInput = screen.getByRole("textbox", { name: "搜索全书" });
    HTMLElement.prototype.scrollIntoView = vi.fn();
    fireEvent.keyDown(reopenedInput, { key: "ArrowUp" });
    fireEvent.keyDown(reopenedInput, { key: "Enter" });
    await waitFor(() =>
      expect(callbacks.onNavigate).toHaveBeenCalledWith(titleHit, {
        field: "title",
        query: "月光",
      }),
    );
  });
});
