import { useImperativeHandle, useState, type ReactNode, type Ref } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import App from "../app/App";
import { writeDocumentDraft } from "../lib/documentDrafts";
import type { EditorHandle } from "../features/editor/Editor";
import type { SearchNavigation } from "../lib/searchNavigation";
import {
  DEFAULT_EDITOR_VIEW_STATE,
  loadWorkspaceSession,
  readWorkspaceLocation,
  reconcileWorkspaceSession,
  saveWorkspaceSession,
  workspaceUrl,
  type EditorViewState,
} from "../lib/workspaceSession";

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
    const occurrence = {
      from: 2,
      to: 4,
      text: "月光",
      excerpt: "窗前月光",
      excerpt_from: 2,
      excerpt_to: 4,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url === "/api/books") return Response.json([book]);
        if (url.endsWith("/chapters")) return Response.json(chapters);
        if (url.endsWith("/trash")) return Response.json({ chapters: [], entries: [] });
        if (url.includes("/search?"))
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
        return Response.json([]);
      }),
    );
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

  it("应用待审前要求打开并恢复目标文档的本地草稿", async () => {
    const book = {
      id: "book-1",
      title: "作品",
      description: "",
      rules_markdown: "",
      default_visibility: "local",
      updated_at: "",
    };
    const context = Array.from({ length: 20 }, (_, index) => `原稿第 ${index + 1} 行`).join("\n");
    const change = {
      id: "change-1",
      book_id: book.id,
      session_id: null,
      run_id: null,
      target_type: "chapter",
      target_id: first.id,
      action: "update",
      title: "第1章",
      before_content: `${context}\n正文`,
      after_content: `${context}\n建议`,
      status: "pending",
    };
    const fetchMock = vi.fn<typeof fetch>(async (input, options) => {
      const url = String(input);
      if (url === "/api/books") return Response.json([book]);
      if (url.endsWith("/chapters"))
        return Response.json([
          {
            id: first.id,
            book_id: book.id,
            title: change.title,
            content: change.before_content,
            summary: "",
            volume_id: null,
            sort_order: 0,
            word_count: 100,
          },
        ]);
      if (url.endsWith("/trash")) return Response.json({ chapters: [], entries: [] });
      if (url.includes("pending-changes?")) return Response.json([change]);
      if (url.endsWith("/apply") && options?.method === "POST")
        return Response.json({ ...change, status: "applied" });
      return Response.json([]);
    });
    vi.stubGlobal("fetch", fetchMock);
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
    const apply = await screen.findByRole("button", { name: "应用变更" });
    fireEvent.click(apply);
    expect(await screen.findByRole("alert")).toHaveTextContent("请先打开并保存后再操作");
    expect(fetchMock.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /^提出建议时的内容：展开/ }));
    const before = screen.getByLabelText("提出建议时的内容");
    const after = screen.getByLabelText("待采用版本");
    before.scrollTop = 120;
    after.scrollTop = 230;
    fireEvent.click(screen.getByRole("button", { name: "打开当前文档" }));
    const returnToReview = await screen.findByRole("button", { name: "返回待审变更" });
    expect(screen.queryByRole("button", { name: "应用变更" })).not.toBeInTheDocument();
    fireEvent.click(returnToReview);
    expect(await screen.findByRole("button", { name: /^提出建议时的内容：收起/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByLabelText("提出建议时的内容").scrollTop).toBe(120);
    expect(screen.getByLabelText("待采用版本").scrollTop).toBe(230);

    act(() => writeDocumentDraft("book-1:chapter:chapter-1", null));
    fireEvent.click(apply);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/pending-changes/change-1/apply",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it.each([false, true])(
    "按需读取回收站并放回待审，不自动应用或污染其他作品（请求期间换书：%s）",
    async (switchBook) => {
      const user = userEvent.setup();
      Object.defineProperty(Element.prototype, "scrollIntoView", {
        configurable: true,
        value: vi.fn(),
      });
      const book = {
        id: "book-1",
        title: "作品",
        description: "",
        rules_markdown: "",
        default_visibility: "local",
        updated_at: "",
      };
      const chapter = {
        id: first.id,
        book_id: book.id,
        title: "第1章",
        content: "当前正文",
        summary: "",
        word_count: 4,
        sort_order: 0,
        volume_id: null,
      };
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
      const rejectedResponse = deferredResponse();
      const reopenedResponse = deferredResponse();
      const otherBook = { ...book, id: "book-2", title: "另一部作品" };
      let reopened = false;
      const fetchMock = vi.fn<typeof fetch>(async (input, options) => {
        const url = String(input);
        if (url === "/api/books") return Response.json([book, otherBook]);
        if (url.endsWith("/chapters"))
          return Response.json(url.includes(otherBook.id) ? [] : [chapter]);
        if (url.endsWith("/trash")) {
          if (options?.method === "HEAD")
            return new Response(null, {
              headers: { "X-Trash-Count": url.includes(book.id) && !reopened ? "1" : "0" },
            });
          return rejectedResponse.promise;
        }
        if (url.endsWith("/pending-changes?status=pending"))
          return Response.json(
            reopened && url.includes(book.id) ? [{ ...change, status: "pending" }] : [],
          );
        if (url === "/api/books/book-1/trash/restore" && options?.method === "POST") {
          reopened = true;
          return reopenedResponse.promise;
        }
        if (options?.method === "POST") throw new Error(`Unexpected mutation: ${url}`);
        return Response.json([]);
      });
      vi.stubGlobal("fetch", fetchMock);
      window.history.replaceState(
        null,
        "",
        workspaceUrl({ bookId: book.id, route: "pending", document: null }),
      );
      render(<App />);
      await screen.findByText("0 项待确认");
      await waitFor(() =>
        expect(screen.getByRole("complementary", { name: "作品目录" })).toHaveTextContent(
          book.title,
        ),
      );
      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some(
            ([input]) => String(input) === "/api/books/book-1/pending-changes?status=pending",
          ),
        ).toBe(true),
      );
      expect(
        fetchMock.mock.calls.some(([input]) => String(input).includes("status=rejected")),
      ).toBe(false);

      expect(screen.queryByRole("combobox", { name: "建议状态" })).not.toBeInTheDocument();
      expect(
        fetchMock.mock.calls.some(
          ([input, options]) => String(input).endsWith("/trash") && options?.method === "GET",
        ),
      ).toBe(false);
      await user.click(await screen.findByRole("button", { name: "回收站（1）" }));
      expect(await screen.findByRole("status")).toHaveTextContent("正在读取回收站");
      await act(async () =>
        rejectedResponse.resolve(
          Response.json({
            chapters: [],
            entries: [],
            rejected_changes: [change],
            rejected_retention_days: 30,
          }),
        ),
      );
      expect(await screen.findByText(/拒绝 30 天后自动删除/)).toBeInTheDocument();
      expect(screen.getByLabelText("待采用版本")).toHaveTextContent(change.after_content);
      expect(await screen.findByRole("button", { name: "重新放回待审" })).toBeEnabled();
      expect(screen.queryByRole("button", { name: "应用变更" })).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "重新放回待审" }));
      if (switchBook) {
        act(() => {
          window.history.pushState(
            null,
            "",
            workspaceUrl({ bookId: otherBook.id, route: "pending", document: null }),
          );
          window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
        });
        await waitFor(() =>
          expect(screen.getByRole("complementary", { name: "作品目录" })).toHaveTextContent(
            otherBook.title,
          ),
        );
        await waitFor(() =>
          expect(
            fetchMock.mock.calls.some(
              ([input]) => String(input) === "/api/books/book-2/pending-changes?status=pending",
            ),
          ).toBe(true),
        );
        await act(async () =>
          reopenedResponse.resolve(Response.json({ ...change, status: "pending" })),
        );
        expect(screen.getByText("0 项待确认")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "应用变更" })).not.toBeInTheDocument();
        expect(readWorkspaceLocation().bookId).toBe(otherBook.id);
        return;
      }
      await act(async () =>
        reopenedResponse.resolve(Response.json({ ...change, status: "pending" })),
      );
      expect(await screen.findByRole("button", { name: "应用变更" })).toBeEnabled();
      expect(readWorkspaceLocation().route).toBe("pending");
      expect(screen.getByText("1 项待确认")).toBeInTheDocument();
      expect(fetchMock.mock.calls.filter(([, options]) => options?.method === "POST")).toEqual([
        [
          "/api/books/book-1/trash/restore",
          expect.objectContaining({
            method: "POST",
            body: JSON.stringify({
              target_type: "suggestion",
              target_id: change.id,
              expected_revision: "rejected-revision",
            }),
          }),
        ],
      ]);
      expect(screen.getByLabelText("提出建议时的内容")).toHaveTextContent(change.before_content);
      await user.click(screen.getByRole("button", { name: "打开当前文档" }));
      await waitFor(() => expect(readWorkspaceLocation().document).toEqual(first));
      expect(readWorkspaceLocation().route).toBe("chapters");
      expect(screen.getByLabelText("编辑器状态")).toHaveTextContent('"title":"第1章"');
    },
  );

  it("URL 保留作品和文档定位，书架不携带旧文档", () => {
    const location = { bookId: "书 / 1", route: "chapters", document: first } satisfies ReturnType<
      typeof readWorkspaceLocation
    >;
    const url = new URL(workspaceUrl(location), window.location.href);
    expect(readWorkspaceLocation(url.search)).toEqual(location);
    expect(
      readWorkspaceLocation(new URL(workspaceUrl({ ...location, route: "shelf" }), url).search),
    ).toEqual({ bookId: null, route: "shelf", document: null });
  });

  it("恢复时保留 tab 顺序和显示状态，只清理失效文档", () => {
    const session = reconcileWorkspaceSession(
      {
        route: "chapters",
        tabs: [second, first, { kind: "entry", id: "deleted" }],
        selected: second,
        views: {
          "chapter:chapter-2": { anchor: 3, head: 8, scrollTop: 120 },
          "entry:deleted": DEFAULT_EDITOR_VIEW_STATE,
        },
      },
      (document) => document.kind === "chapter",
    );
    expect(session.tabs).toEqual([second, first]);
    expect(session.selected).toEqual(second);
    expect(session.views).toEqual({
      "chapter:chapter-2": { anchor: 3, head: 8, scrollTop: 120 },
    });
    expect(
      reconcileWorkspaceSession({ ...session, selected: null }, () => true).selected,
    ).toBeNull();
  });

  it("刷新恢复当前文档和编辑位置，历史导航与右键关闭不会复活已关闭 tab", async () => {
    const book = {
      id: "book-1",
      title: "作品",
      description: "",
      rules_markdown: "",
      default_visibility: "local",
      updated_at: "",
      cover_path: "",
      chapter_count: 2,
      word_count: 10,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url === "/api/books") return Response.json([book]);
        if (url.endsWith("/chapters"))
          return Response.json(
            [first, second].map((document, index) => ({
              id: document.id,
              book_id: book.id,
              title: `第${index + 1}章`,
              content: "正文",
              summary: "",
              word_count: 2,
              sort_order: index,
              volume_id: null,
            })),
          );
        if (url.endsWith("/trash")) return Response.json({ chapters: [], entries: [] });
        return Response.json([]);
      }),
    );
    const view: EditorViewState = { anchor: 1, head: 2, scrollTop: 80 };
    saveWorkspaceSession(book.id, {
      route: "chapters",
      tabs: [first, second],
      selected: second,
      views: { "chapter:chapter-2": view },
    });
    window.history.replaceState(
      null,
      "",
      workspaceUrl({ bookId: book.id, route: "chapters", document: second }),
    );
    const mounted = render(<App />);
    await waitFor(() =>
      expect(screen.getByLabelText("编辑器状态")).toHaveTextContent(
        JSON.stringify({ title: "第2章", ...view }),
      ),
    );
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["第1章", "第2章"]);

    act(() =>
      writeDocumentDraft("book-1:chapter:chapter-1", {
        title: "第1章",
        content: "草稿",
        base: { title: "第1章", content: "正文" },
      }),
    );
    expect(
      screen.getByRole("tab", { name: /第1章/ }).querySelector(' [aria-label="未保存"]'),
    ).not.toBeNull();
    act(() => writeDocumentDraft("book-1:chapter:chapter-1", null));
    expect(
      screen.getByRole("tab", { name: /第1章/ }).querySelector(' [aria-label="未保存"]'),
    ).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "第1章" }));
    await waitFor(() => expect(readWorkspaceLocation().document).toEqual(first));
    fireEvent.click(screen.getByRole("button", { name: "修改正文" }));
    act(() => window.history.back());
    await waitFor(() =>
      expect(screen.getByLabelText("编辑器状态")).toHaveTextContent(
        JSON.stringify({ title: "第2章", ...view }),
      ),
    );
    expect(screen.queryByRole("dialog", { name: "还有未保存的改动" })).not.toBeInTheDocument();
    fireEvent.contextMenu(screen.getByRole("tab", { name: "第2章" }), {
      clientX: 100,
      clientY: 40,
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "关闭其他" }));
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    await waitFor(() => expect(loadWorkspaceSession(book.id)?.tabs).toEqual([second]));
    mounted.unmount();
    render(<App />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    expect(screen.getByLabelText("编辑器状态")).toHaveTextContent(
      JSON.stringify({ title: "第2章", ...view }),
    );
  });
});
