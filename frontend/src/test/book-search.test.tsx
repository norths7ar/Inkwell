import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { BookSearch } from "../features/search/BookSearch";
import { registerCreativeEditor } from "../lib/documentSaving";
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
      excerpt: "窗前月光<旧信>",
      excerpt_from: 2,
      excerpt_to: 4,
    },
    {
      from: 15,
      to: 17,
      text: "月光",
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
    onTestFinished(
      registerCreativeEditor("b1:chapter:c1", async () => {
        throw new Error("正文保存冲突");
      }),
    );
    const fetchMock = vi.fn(async () => Response.json({ detail: "正文保存冲突" }, { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<BookSearch {...callbacks} />);
    await user.type(screen.getByRole("textbox", { name: "搜索全书" }), "月光");
    expect(await screen.findByRole("alert")).toHaveTextContent("正文保存冲突");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(callbacks.onOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByText("没有找到相关内容")).not.toBeInTheDocument();
  });
});
