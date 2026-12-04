import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RevisionDialog } from "../features/RevisionDialog";
import { writeDocumentDraft } from "../lib/documentDrafts";
import { chapterSchema, type Revision } from "../lib/schema";

const chapter = chapterSchema.parse({
  id: "chapter",
  book_id: "book",
  volume_id: null,
  title: "章节",
  content: "当前正文",
  summary: "",
  word_count: 4,
  sort_order: 0,
  updated_at: "",
});
const sources: Revision["source"][] = [
  "autosave",
  "checkpoint",
  "user",
  "autosave",
  "pending_apply",
  "restore",
];
const revisions: Revision[] = sources.map((source, index) => ({
  id: `r${index}`,
  book_id: "book",
  target_type: "chapter",
  target_id: "chapter",
  source,
  pending_change_id: null,
  title: `版本${index}`,
  content: `正文${index}`,
  snapshot_json: "{}",
  created_at: `2026-12-04T00:0${5 - index}:00Z`,
}));

function showHistory(onRestored = vi.fn()) {
  render(
    <RevisionDialog
      open
      onOpenChange={() => {}}
      bookId="book"
      targetType="chapter"
      targetId="chapter"
      currentTitle="章节"
      currentContent="当前正文"
      onRestored={onRestored}
    />,
  );
}

it("默认保留手动与重要操作版本，只展示最近自动版本，可展开全部自动保存", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(revisions)),
  );
  showHistory();
  await screen.findByRole("option", { name: /版本0/ });
  expect(screen.getAllByRole("option")).toHaveLength(5);
  expect(screen.queryByRole("option", { name: /版本3/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("显示所有自动保存"));
  expect(screen.getAllByRole("option")).toHaveLength(6);
  fireEvent.click(screen.getByRole("option", { name: /版本3/ }));
  fireEvent.click(screen.getByLabelText("显示所有自动保存"));
  expect(screen.getByRole("option", { name: /版本0/ })).toHaveAttribute("aria-selected", "true");
});

it("展示将恢复的标题与正文差异，并说明恢复范围和当前稿件留存", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(revisions)),
  );
  showHistory();
  await screen.findByRole("option", { name: /版本0/ });
  expect(screen.getByLabelText("当前标题")).toHaveTextContent("章节");
  expect(screen.getByLabelText("历史标题")).toHaveTextContent("版本0");
  const diff = screen.getByLabelText("正文差异");
  expect(diff.querySelector(".diff-removed")).toHaveTextContent("正文0");
  expect(diff.querySelector(".diff-added")).toHaveTextContent("当前正文");
  expect(screen.getByText(/仅恢复标题和正文/)).toHaveTextContent("分卷、分类与排序等保持不变");
  expect(screen.getByText(/仅恢复标题和正文/)).toHaveTextContent("恢复前的稿件会保留在历史中");
});

it.each([false, true])("恢复前先保存本地正文，保存冲突则保留现场（冲突：%s）", async (conflict) => {
  writeDocumentDraft("book:chapter:unrelated", {
    title: "另一个文档",
    content: "不应阻塞本次恢复的草稿",
    base: { title: "另一个文档", content: "旧正文" },
  });
  writeDocumentDraft("book:chapter:chapter", {
    title: chapter.title,
    content: "尚未落库的修改",
    base: { title: chapter.title, content: chapter.content },
  });
  const calls: string[] = [];
  const onRestored = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/revisions?")) return Response.json(revisions);
      if (url.endsWith("/document") && init?.method === "PUT") {
        expect(url).toBe("/api/chapters/chapter/document");
        calls.push("save");
        return conflict
          ? Response.json({ detail: "正文已在别处更新" }, { status: 409 })
          : Response.json({ ...chapter, content: "尚未落库的修改" });
      }
      if (url.endsWith("/restore")) {
        calls.push("restore");
        return Response.json({ target: chapter, revision: revisions[0] });
      }
      throw new Error(`Unexpected request: ${url}`);
    }),
  );
  showHistory(onRestored);
  await screen.findByRole("option", { name: /版本0/ });
  fireEvent.click(screen.getByRole("button", { name: "恢复到此版本" }));
  if (conflict) {
    expect(await screen.findByRole("alert")).toHaveTextContent("正文已在别处更新");
    expect(calls).toEqual(["save"]);
    expect(localStorage.getItem("inkwell:draft:book:chapter:chapter")).toContain("尚未落库的修改");
    expect(onRestored).not.toHaveBeenCalled();
  } else {
    await waitFor(() => expect(onRestored).toHaveBeenCalledOnce());
    expect(onRestored).toHaveBeenCalledWith(chapter);
    expect(calls).toEqual(["save", "restore"]);
  }
});
