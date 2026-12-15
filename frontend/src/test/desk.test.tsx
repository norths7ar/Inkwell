import { act, render, renderHook, fireEvent, screen, within } from "@testing-library/react";
import { it, expect } from "vitest";
import { useRef } from "react";
import { References, useReferences } from "../features/documents/References";
import { DocumentTabs } from "../features/documents/DocumentTabs";
import { useManuscriptDrop } from "../features/documents/documentTransfer";
import { chapterSchema } from "../lib/schema";
import { useWorkspaceLayout } from "../layouts/workspace/WorkspaceLayout";
it("可在纸签、手边和主稿之间拖放资料，预览第四篇替换最早放入的文档", () => {
  const docs = ["甲", "乙", "丙", "丁"].map((title, i) =>
    chapterSchema.parse({
      title,
      id: title,
      book_id: "desk",
      volume_id: null,
      content: "原稿" + title,
      summary: "",
      word_count: 3,
      sort_order: i,
    }),
  );
  const opened: string[] = [];
  const tabDrops: Array<[string, string | null]> = [];
  let textDrops = 0;
  function Desk() {
    const desk = useReferences("desk", docs, []);
    const manuscript = useManuscriptDrop((key) => opened.push(key));
    return (
      <>
        <div {...manuscript}>
          <DocumentTabs
            scrollMemory={useRef(0)}
            activeKey="chapter:甲"
            tabs={docs.map((d) => ({ key: "chapter:" + d.id, title: d.title, dirty: false }))}
            onActivate={() => {}}
            onClose={() => {}}
            onReorder={() => {}}
            onDropFromHand={(key, beforeKey) => tabDrops.push([key, beforeKey])}
          />
          <div aria-label="主稿编辑区" onDrop={() => textDrops++} />
        </div>
        <References desk={desk} selected={null} swap={() => {}} />
      </>
    );
  }
  render(<Desk />);
  const pile = screen.getByRole("group", { name: "手边资料" });
  function drop(source: HTMLElement, target = pile, preview?: () => void) {
    const values = new Map<string, string>();
    const dataTransfer = {
      setData: (kind: string, data: string) => values.set(kind, data),
      getData: (kind: string) => values.get(kind),
      get types() {
        return [...values.keys()];
      },
      setDragImage() {},
    };
    fireEvent.dragStart(source, { dataTransfer });
    function fire(type: string) {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 5,
      });
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
      fireEvent(target, event);
    }
    fire("dragover");
    preview?.();
    fire("drop");
    fireEvent.dragEnd(source, { dataTransfer });
  }
  for (const name of ["甲", "乙", "丙"]) drop(screen.getByRole("tab", { name }));
  drop(within(pile).getByTitle("甲"));
  drop(screen.getByRole("tab", { name: "丁" }), pile, () => {
    expect(within(pile).getByText("移出手边：甲")).toBeVisible();
    expect(within(pile).getByText("丁")).toBeVisible();
  });
  expect(screen.queryByLabelText("移出手边：甲")).toBeNull();
  expect(screen.getAllByLabelText(/^移出手边：/)).toHaveLength(3);
  fireEvent.click(within(pile).getByTitle("丁"));
  expect(screen.getByText("原稿丁")).toBeInTheDocument();

  const editor = screen.getByLabelText("主稿编辑区");
  const hand = within(pile).getByTitle("丁");
  drop(hand, editor);
  drop(screen.getByRole("tab", { name: "乙" }), editor);
  expect(opened).toEqual(["chapter:丁"]);
  expect(textDrops).toBe(0);

  const track = screen.getByRole("tablist").parentElement!;
  const firstTab = screen.getByRole("tab", { name: "甲" }).parentElement!;
  track.getBoundingClientRect = () => new DOMRect(0, 0, 480, 40);
  firstTab.getBoundingClientRect = () => new DOMRect(0, 0, 80, 40);
  drop(hand, track);
  expect(tabDrops).toEqual([["chapter:丁", "chapter:甲"]]);
  expect(hand).toBeInTheDocument();
});
it("专注和完整讨论都不覆盖写作时的索引及讨论偏好", () => {
  const { result, rerender, unmount } = renderHook(
    (discussion: boolean) =>
      useWorkspaceLayout({
        bookId: "layout-test",
        mode: discussion ? "discussion" : "editing",
        companionRequested: false,
      }),
    { initialProps: false },
  );
  act(() => result.current.setSidebarCollapsed(true));
  act(() => result.current.setFocused(true));
  expect(result.current.chatVisible).toBe(false);
  act(() => result.current.setFocused(false));
  expect(result.current.chatVisible).toBe(true);
  act(() => result.current.setCompanionOpen(false));
  rerender(true);
  expect(result.current.sidebarClosed).toBe(true);
  expect(result.current.chatVisible).toBe(true);
  rerender(false);
  expect(result.current.sidebarClosed).toBe(true);
  expect(result.current.chatVisible).toBe(false);
  unmount();
  function reopen(bookId: string) {
    return renderHook(() =>
      useWorkspaceLayout({ bookId, mode: "editing", companionRequested: false }),
    ).result.current;
  }
  expect(reopen("layout-test")).toMatchObject({ sidebarClosed: true, chatVisible: false });
  expect(reopen("another-book")).toMatchObject({ sidebarClosed: false, chatVisible: true });
});
