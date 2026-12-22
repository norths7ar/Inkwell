import { EditorView } from "@codemirror/view";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, onTestFinished, vi } from "vitest";
import App from "../app/App";
import { workspaceUrl } from "../lib/workspaceSession";
import { liveWorkspace } from "./liveWorkspace";

async function openChapter() {
  const { bookId, api, post } = await liveWorkspace();
  const { id } = await post(`/books/${bookId}/chapters`, { title: "初稿", content: "初见\n告别" });
  const read = () => api<{ content: string; revision_token: string }>(`/chapters/${id}`);
  // jsdom has no EventSource or page layout. Reloads below fetch current state from SQLite.
  vi.stubGlobal(
    "EventSource",
    class extends EventTarget {
      close() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  });
  window.history.replaceState(
    null,
    "",
    workspaceUrl({ bookId, route: "chapters", document: { kind: "chapter", id } }),
  );
  const app = render(<App />);
  const editor = await screen.findByRole("textbox", { name: "正文 · Markdown" });
  const view = EditorView.findFromDOM(editor);
  if (!view) throw new Error("未打开章节");
  const write = (content: string) => {
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: content } }));
  };
  return { bookId, id, api, post, read, write, app };
}

it("手动保存后重开作品，恢复初稿并保留改写版", async () => {
  const { bookId, id, api, read, write, app } = await openChapter();
  write("改写后的段落");
  fireEvent.change(screen.getByRole("textbox", { name: "标题" }), { target: { value: "改写版" } });
  fireEvent.keyDown(window, { key: "s", ctrlKey: true });
  await waitFor(async () => expect((await read()).content).toBe("改写后的段落"));
  app.unmount();
  render(<App />);
  expect(await screen.findByRole("textbox", { name: "正文 · Markdown" })).toHaveTextContent(
    "改写后的段落",
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "修订历史" }));
  await user.click(await screen.findByRole("option", { name: /初稿/ }));
  await user.click(screen.getByRole("button", { name: "恢复到此版本" }));
  await waitFor(async () => expect((await read()).content).toBe("初见\n告别"));
  expect(await api(`/books/${bookId}/revisions?target_id=${id}&view=full`)).toContainEqual(
    expect.objectContaining({ title: "改写版", content: "改写后的段落", source: "user" }),
  );
});

it("标题留空仍可保存、换章，移入回收站再还原能读到最后写下的文字", async () => {
  const { bookId, id, write, read, post } = await openChapter();
  const user = userEvent.setup();
  const title = screen.getByRole("textbox", { name: "标题" });
  await user.clear(title);
  write("改写的开头");
  fireEvent.keyDown(window, { key: "s", ctrlKey: true });
  await waitFor(async () =>
    expect(await read()).toMatchObject({ title: "初稿", content: "改写的开头" }),
  );
  expect(title).toHaveValue("初稿");

  fireEvent.change(title, { target: { value: "　 " } });
  write("换章前刚补的最后一句");
  await user.click(screen.getByRole("button", { name: "新建章节或分卷" }));
  await user.click(await screen.findByRole("menuitem", { name: "新建章节" }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "标题" })).toHaveValue("新章节"));
  await user.click(screen.getByRole("button", { name: "初稿的操作" }));
  await user.click(await screen.findByRole("menuitem", { name: "删除" }));
  await user.click(await screen.findByRole("button", { name: "移入回收站" }));
  await waitFor(async () => expect((await fetch("/api/chapters/" + id)).status).toBe(404));
  await post(`/books/${bookId}/trash/restore`, { target_type: "chapter", target_id: id });
  expect(await read()).toMatchObject({ title: "初稿", content: "换章前刚补的最后一句" });
  expect(screen.queryByRole("alert")).toBeNull();
});

async function reviewAfterWriting() {
  const { bookId, id, read, write, post, app, api } = await openChapter();
  const inbox = `/books/${bookId}/pending-changes`;
  const proposal = await post(inbox, {
    target_type: "chapter",
    action: "update",
    target_id: id,
    source: "Codex",
    expected_revision: (await read()).revision_token,
    content: "偶遇\n告别",
  });
  write("初见\n明天见");
  fireEvent.keyDown(window, { key: "s", ctrlKey: true });
  await waitFor(async () => expect((await read()).content).toBe("初见\n明天见"));
  app.unmount();
  window.history.replaceState(null, "", workspaceUrl({ bookId, route: "pending", document: null }));
  render(<App />);
  const apply = await screen.findByRole("button", { name: "采纳" });
  const draft = EditorView.findFromDOM(screen.getByLabelText("编辑拟稿"));
  if (!draft) throw new Error("没有打开拟稿");
  expect(draft.state.doc.toString()).toBe("偶遇\n明天见");
  return { apply, api, id, bookId, inbox, read, post, proposal, draft };
}

it("外部建议和作者续写合并，审阅确认后两处修改都生效", async () => {
  const { apply, read, api, inbox, draft } = await reviewAfterWriting();
  act(() => draft.dispatch({ changes: { from: 0, to: 2, insert: "重逢" } }));
  await userEvent.click(apply);
  await waitFor(async () => expect((await read()).content).toBe("重逢\n明天见"));
  expect(await api(inbox + "?status=pending")).toEqual([]);
});

it("审阅时另一个窗口改了同一段，旧预览不能覆盖，刷新后可拒绝", async () => {
  const { apply, api, id, inbox, read } = await reviewAfterWriting();
  const content = "新开场\n明天见";
  await api(`/chapters/${id}`, { method: "PATCH", body: JSON.stringify({ content }) });
  await userEvent.click(apply);
  await screen.findByRole("button", { name: "采纳右稿" });
  expect((await read()).content).toBe(content);
  await userEvent.click(screen.getByRole("button", { name: "拒绝" }));
  await waitFor(async () => expect(await api(inbox + "?status=pending")).toEqual([]));
  await userEvent.click(await screen.findByRole("button", { name: "返回写作桌" }));
  await userEvent.click(await screen.findByRole("button", { name: /回收站/ }));
  await userEvent.click(await screen.findByRole("button", { name: "放回审阅" }));
  await screen.findByRole("button", { name: "采纳右稿" });
  expect(await api(inbox + "?status=pending")).toHaveLength(1);
  expect((await read()).content).toBe(content);
});

it("改稿建议转为删除后，旧确认不能删除；重新审阅并删除后可还原作者原稿", async () => {
  const { apply, api, id, bookId, inbox, read, post, proposal } = await reviewAfterWriting();
  const path = `/pending-changes/${proposal.id}`;
  const { revision_token } = await api<{ revision_token: string }>(path);
  await api(path, {
    method: "PATCH",
    body: JSON.stringify({
      action: "delete",
      expected_revision: revision_token,
      expected_document_revision: (await read()).revision_token,
    }),
  });
  await userEvent.click(apply);
  const confirm = await screen.findByRole("button", { name: "确认删除" });
  expect((await read()).content).toBe("初见\n明天见");
  await userEvent.click(confirm);
  await waitFor(async () => expect(await api(inbox + "?status=pending")).toEqual([]));
  expect((await fetch(`/api/chapters/${id}`)).status).toBe(404);
  await post(`/books/${bookId}/trash/restore`, { target_type: "chapter", target_id: id });
  expect((await read()).content).toBe("初见\n明天见");
});

it("刚写完就导出，重新导入作品仍包含最后一段", async () => {
  const { write, api } = await openChapter();
  write("刚写完，还没按保存");
  const download = new Promise<Response>((resolve) => {
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      resolve(fetch(this.pathname + this.search));
    });
  });
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "四季" }));
  await user.click(screen.getByRole("menuitem", { name: "导出作品包" }));
  const archive = await download;
  expect(archive.ok).toBe(true);
  const copy = await api<{ id: string }>("/books/import", {
    method: "POST",
    headers: { "Content-Type": "application/zip" },
    body: await archive.arrayBuffer(),
  });
  expect(await api(`/books/${copy.id}/chapters?view=full`)).toContainEqual(
    expect.objectContaining({ content: "刚写完，还没按保存" }),
  );
});
