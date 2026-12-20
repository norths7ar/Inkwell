import { useImperativeHandle, useState, type ReactNode, type Ref } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import App from "../app/App";
import { writeDocumentDraft } from "../lib/documentDrafts";
import type { EditorHandle } from "../features/editor/Editor";
import type { SearchNavigation } from "../lib/searchNavigation";
import { readWorkspaceLocation, workspaceUrl, type EditorViewState } from "../lib/workspaceSession";

vi.mock("../features/chat/ChatPanel", () => ({ ChatPanel: () => null }));
vi.mock("../features/settings/GlobalSettingsPage", () => ({
  useGlobalSettingsPage: () => ({ page: null, allowLeave: () => true }),
}));
vi.mock("../features/home/HomeBackdrop", () => ({ HomeBackdrop: () => null }));
vi.mock("../features/editor/RevisionDialog", () => ({ RevisionDialog: () => null }));
vi.mock("../lib/events", () => ({
  EventsProvider: ({ children }: { children: ReactNode }) => children,
  useEvents: () => undefined,
}));
vi.mock("../features/editor/Editor", () => ({
  Editor: ({
    value,
    viewState,
    ref,
    tabsBar,
    toolbarStart,
    searchNavigation,
  }: {
    value: { title: string };
    viewState: EditorViewState;
    ref: Ref<EditorHandle>;
    tabsBar?: ReactNode;
    toolbarStart?: ReactNode;
    searchNavigation?: SearchNavigation;
  }) => {
    const [initialView] = useState(viewState);
    const [dirty, setDirty] = useState(false);
    useImperativeHandle(ref, () => ({
      dirty,
      stash: () => true,
      save: async () => true,
      flush: async () => {},
    }));
    return (
      <>
        {toolbarStart}
        {tabsBar}
        <output aria-label="搜索定位">{JSON.stringify(searchNavigation ?? null)}</output>
        <output aria-label="编辑器状态">
          {JSON.stringify({ title: value.title, ...initialView })}
        </output>
        <button onClick={() => setDirty(true)}>修改正文</button>
      </>
    );
  },
}));

const first = { kind: "chapter", id: "chapter-1" } satisfies { kind: "chapter"; id: string };
const second = { kind: "chapter", id: "chapter-2" } satisfies { kind: "chapter"; id: string };

const book = {
  id: "book-1",
  title: "作品",
  description: "",
  rules_markdown: "",
  default_visibility: "local",
  updated_at: "v1",
};
const chapters = [first, second].map((document, index) => ({
  id: document.id,
  book_id: book.id,
  title: `第${index + 1}章`,
  content: "窗前月光",
  summary: "",
  word_count: 4,
  sort_order: index,
  volume_id: null,
  updated_at: "v1",
}));

function mockWorkspace(
  override?: (path: string, options?: RequestInit) => Response | Promise<Response> | undefined,
) {
  const fetchMock = vi.fn<typeof fetch>(async (input, options) => {
    const { pathname, searchParams } = new URL(String(input), window.location.href);
    if (pathname.endsWith("/chapters") || pathname.endsWith("/pending-changes")) {
      expect(searchParams.get("view")).toBe("full");
    }
    const result = override?.(pathname, options);
    if (result) return result;
    if (options?.method === "POST") throw new Error(`Unexpected mutation: ${pathname}`);
    if (pathname === "/api/books") return Response.json([book]);
    if (pathname === `/api/books/${book.id}/chapters`) return Response.json(chapters);
    if (pathname.endsWith("/trash")) return Response.json({ chapters: [], entries: [] });
    return Response.json([]);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function requestedPending(mock: ReturnType<typeof mockWorkspace>, bookId: string) {
  return mock.mock.calls.some(([input]) => {
    const url = new URL(String(input), window.location.href);
    return (
      url.pathname === `/api/books/${bookId}/pending-changes` &&
      url.searchParams.get("status") === "pending"
    );
  });
}
function deferredResponse() {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("工作区会话", () => {
  it("搜索跨文档和同文档连续定位，离开后不会重放搜索请求", async () => {
    const user = userEvent.setup();
    const occurrence = {
      from: 2,
      to: 4,
      text: "月光",
      excerpt: "窗前月光",
      excerpt_from: 2,
      excerpt_to: 4,
    };
    mockWorkspace((url) => {
      if (url.endsWith("/search"))
        return Response.json({
          items: [
            {
              target_type: "chapter",
              target_id: second.id,
              book_id: book.id,
              title: "第2章",
              updated_at: "v1",
              snippet: "窗前月光",
              title_matches: [],
              matches: [occurrence],
            },
          ],
          has_more: false,
          next_offset: null,
        });
    });
    window.history.replaceState(
      null,
      "",
      workspaceUrl({ bookId: book.id, route: "chapters", document: first }),
    );
    render(<App />);
    await screen.findByRole("button", { name: "修改正文" });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    await user.type(screen.getByRole("textbox", { name: "搜索全书" }), "月光");
    await user.click(await screen.findByRole("button", { name: "第2章，正文命中：窗前月光" }));
    await waitFor(() => expect(readWorkspaceLocation().document).toEqual(second));
    expect(screen.getByLabelText("搜索定位")).toHaveTextContent('"requestId":1');
    expect(screen.getByLabelText("搜索定位")).toHaveTextContent('"sourceContent":"窗前月光"');
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    await user.click(await screen.findByRole("button", { name: "第2章，正文命中：窗前月光" }));
    await waitFor(() =>
      expect(screen.getByLabelText("搜索定位")).toHaveTextContent('"requestId":2'),
    );
    await user.click(screen.getByRole("tab", { name: "第1章" }));
    await user.click(await screen.findByRole("tab", { name: "第2章" }));
    await waitFor(() => expect(screen.getByLabelText("搜索定位")).toHaveTextContent("null"));
  });

  it("采纳建议前要求打开并恢复目标文档的本地草稿", async () => {
    const change = {
      id: "change-1",
      book_id: book.id,
      session_id: null,
      run_id: null,
      target_type: "chapter",
      target_id: first.id,
      action: "update",
      title: "第1章",
      before_content: "正文",
      after_content: "建议",
      status: "pending",
      revision_token: "proposal-version",
      preview: {
        conflict_fields: [],
        status: "clean",
        document_revision: "saved-version",
        current_content: "正文",
        current_title: "第1章",
        merged_content: "建议",
        merged_title: "第1章",
        message: "",
      },
    };
    const fetchMock = mockWorkspace((url, options) => {
      if (url.endsWith("/chapters"))
        return Response.json([{ ...chapters[0], content: change.before_content }]);
      if (url.endsWith("/pending-changes")) return Response.json([change]);
      if (url.endsWith("/apply") && options?.method === "POST")
        return Response.json({ ...change, status: "applied" });
    });
    writeDocumentDraft("book-1:chapter:chapter-1", {
      title: "第1章",
      content: "本地草稿",
      base: { title: "第1章", content: "正文" },
    });
    window.history.replaceState(
      null,
      "",
      workspaceUrl({
        bookId: book.id,
        route: "pending",
        document: null,
      }),
    );
    render(<App />);
    const apply = await screen.findByRole("button", { name: "采纳" });
    fireEvent.click(apply);
    expect(await screen.findByRole("alert")).toHaveTextContent("请先打开并保存后再操作");
    expect(fetchMock.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "打开当前文档" }));
    const returnToReview = await screen.findByRole("button", { name: "返回审阅" });
    expect(screen.queryByRole("button", { name: "采纳" })).not.toBeInTheDocument();
    fireEvent.click(returnToReview);
    act(() => writeDocumentDraft("book-1:chapter:chapter-1", null));
    fireEvent.click(await screen.findByRole("button", { name: "采纳" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/pending-changes/change-1/apply",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it.each([false, true])(
    "从回收站放回审阅，不自动采纳或污染其他作品（请求期间换书：%s）",
    async (switchBook) => {
      const user = userEvent.setup();
      Object.defineProperty(Element.prototype, "scrollIntoView", {
        configurable: true,
        value: vi.fn(),
      });
      const change = {
        id: "rejected-1",
        book_id: book.id,
        session_id: null,
        run_id: null,
        target_type: "chapter",
        target_id: first.id,
        action: "update",
        title: "第1章",
        before_content: "提出建议时的旧正文",
        after_content: "曾拒绝的建议正文",
        revision_token: "rejected-revision",
        resolved_at: "2026-12-03T00:00:00Z",
        status: "rejected",
      };

      const restored = {
        ...change,
        status: "pending",
        resolved_at: null,
        preview: {
          conflict_fields: [],
          status: "clean",
          document_revision: "saved-version",
          current_content: change.before_content,
          current_title: change.title,
          merged_content: change.after_content,
          merged_title: change.title,
          message: "",
        },
      };
      const reopenedResponse = deferredResponse();
      const otherBook = { ...book, id: "book-2", title: "另一部作品" };
      let reopened = false;
      const fetchMock = mockWorkspace((url, options) => {
        if (url === "/api/books") return Response.json([book, otherBook]);
        if (url.endsWith("/trash")) {
          if (options?.method === "HEAD")
            return new Response(null, {
              headers: { "X-Trash-Count": url.includes(book.id) && !reopened ? "1" : "0" },
            });
          return Response.json({
            chapters: [],
            entries: [],
            rejected_changes: [change],
          });
        }
        if (url.endsWith("/pending-changes"))
          return Response.json(reopened && url.includes(book.id) ? [restored] : []);
        if (url === "/api/books/book-1/trash/restore" && options?.method === "POST") {
          reopened = true;
          return reopenedResponse.promise;
        }
      });
      window.history.replaceState(
        null,
        "",
        workspaceUrl({ bookId: book.id, route: "pending", document: null }),
      );
      render(<App />);
      await screen.findByText("暂无建议");
      await screen.findByRole("button", { name: book.title });
      await waitFor(() => expect(requestedPending(fetchMock, book.id)).toBe(true));
      await user.click(await screen.findByRole("button", { name: "返回写作桌" }));
      await user.click(await screen.findByRole("button", { name: "回收站（1）" }));
      expect(await screen.findByRole("button", { name: "放回审阅" })).toBeEnabled();
      expect(screen.queryByRole("button", { name: "采纳" })).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "放回审阅" }));
      if (switchBook) {
        act(() => {
          window.history.pushState(
            null,
            "",
            workspaceUrl({ bookId: otherBook.id, route: "pending", document: null }),
          );
          window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
        });
        await screen.findByRole("button", { name: otherBook.title });
        await waitFor(() => expect(requestedPending(fetchMock, otherBook.id)).toBe(true));
        await act(async () => reopenedResponse.resolve(Response.json(restored)));
        expect(screen.getByText("暂无建议")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "采纳" })).not.toBeInTheDocument();
        expect(readWorkspaceLocation().bookId).toBe(otherBook.id);
        return;
      }
      await act(async () => reopenedResponse.resolve(Response.json(restored)));
      expect(await screen.findByRole("button", { name: "采纳" })).toBeEnabled();
      expect(readWorkspaceLocation().route).toBe("pending");
      expect(screen.getByRole("heading", { name: /审阅.*1/ })).toBeVisible();
      await user.click(screen.getByRole("button", { name: "打开当前文档" }));
      await waitFor(() => expect(readWorkspaceLocation().document).toEqual(first));
      expect(readWorkspaceLocation().route).toBe("chapters");
      expect(screen.getByLabelText("编辑器状态")).toHaveTextContent('"title":"第1章"');
    },
  );
});
