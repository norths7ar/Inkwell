import { useImperativeHandle, useState, type ReactNode, type Ref } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import App from "../App";
import type { EditorHandle } from "../features/Editor";
import {
  DEFAULT_EDITOR_VIEW_STATE,
  loadWorkspaceSession,
  readWorkspaceLocation,
  reconcileWorkspaceSession,
  saveWorkspaceSession,
  workspaceUrl,
  type EditorViewState,
} from "../lib/workspaceSession";

vi.mock("../features/ChatPanel", () => ({ ChatPanel: () => null }));
vi.mock("../features/Settings", () => ({ Settings: () => null }));
vi.mock("../features/RevisionDialog", () => ({ RevisionDialog: () => null }));
vi.mock("../lib/events", () => ({
  EventsProvider: ({ children }: { children: ReactNode }) => children,
  useEvents: () => undefined,
}));
vi.mock("../features/Editor", () => ({
  Editor: ({
    value,
    viewState,
    ref,
  }: {
    value: { title: string };
    viewState: EditorViewState;
    ref: Ref<EditorHandle>;
  }) => {
    const [initialView] = useState(viewState);
    const [dirty, setDirty] = useState(false);
    useImperativeHandle(ref, () => ({ dirty, stash: () => true, save: async () => true }));
    return (
      <>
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

describe("工作区会话", () => {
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

    fireEvent.click(screen.getByRole("tab", { name: "第1章" }));
    await waitFor(() => expect(readWorkspaceLocation().document).toEqual(first));
    fireEvent.click(screen.getByRole("button", { name: "修改正文" }));
    act(() => window.history.back());
    await screen.findByRole("dialog", { name: "还有未保存的改动" });
    await waitFor(() => expect(readWorkspaceLocation().document).toEqual(first));
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    act(() => window.history.back());
    await screen.findByRole("dialog", { name: "还有未保存的改动" });
    await waitFor(() => expect(readWorkspaceLocation().document).toEqual(first));
    fireEvent.click(screen.getByRole("button", { name: "暂存本地并切换" }));
    await waitFor(() =>
      expect(screen.getByLabelText("编辑器状态")).toHaveTextContent(
        JSON.stringify({ title: "第2章", ...view }),
      ),
    );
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
