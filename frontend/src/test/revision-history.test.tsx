import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { RevisionDialog } from "../features/editor/RevisionDialog";
import { writeDocumentDraft } from "../lib/documentDrafts";
import { registerCreativeEditor } from "../lib/documentSaving";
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
const revisions: Revision[] = [
  {
    id: "r0",
    book_id: "book",
    target_type: "chapter",
    target_id: "chapter",
    source: "user",
    pending_change_id: null,
    title: "版本0",
    content: "正文0",
    snapshot_json: "{}",
    created_at: "2026-12-04T00:00:00Z",
  },
];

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

it("恢复前保存冲突时保留本地正文，不执行恢复", async () => {
  writeDocumentDraft("book:chapter:chapter", {
    title: chapter.title,
    content: "尚未落库的修改",
    base: { title: chapter.title, content: chapter.content },
  });
  const calls: string[] = [];
  const onRestored = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/revisions?")) return Response.json(revisions);
      if (url.endsWith("/restore")) {
        calls.push("restore");
        return Response.json({ target: chapter, revision: revisions[0] });
      }
      throw new Error(`Unexpected request: ${url}`);
    }),
  );
  onTestFinished(
    registerCreativeEditor("book:chapter:chapter", async () => {
      calls.push("save");
      throw new Error("正文已在别处更新");
    }),
  );
  showHistory(onRestored);
  await screen.findByRole("option", { name: /版本0/ });
  fireEvent.click(screen.getByRole("button", { name: "恢复到此版本" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("正文已在别处更新");
  expect(calls).toEqual(["save"]);
  expect(localStorage.getItem("inkwell:draft:book:chapter:chapter")).toContain("尚未落库的修改");
  expect(onRestored).not.toHaveBeenCalled();
});
