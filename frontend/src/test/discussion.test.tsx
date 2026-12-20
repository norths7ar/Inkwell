import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { ChatPanel } from "../features/chat/ChatPanel";
import { request } from "../lib/api";
import { registerCreativeEditor, saveCreativeDocument } from "../lib/documentSaving";
import { chapterSchema } from "../lib/schema";
import { liveWorkspace } from "./liveWorkspace";

async function discussionWorkspace() {
  const workspace = await liveWorkspace();
  const { api, post } = workspace;
  const provider = await post("/providers", {
    name: "Offline",
    base_url: "https://mock.invalid/v1",
    api_key: "test-only",
  });
  const model = await post(`/providers/${provider.id}/models`, {
    model_id: "mock-model",
    protocol_override: "openai-chat",
  });
  const setDefault = (id: string | null) =>
    api("/model-configuration", {
      method: "POST",
      body: JSON.stringify({ default_model_id: id }),
    });
  await setDefault(model.id);
  return { ...workspace, model, setDefault };
}

it("发送失败保留问题和范围选择，重试受理后仅升级这段对话", async () => {
  const { bookId, api, model, setDefault } = await discussionWorkspace();
  const user = userEvent.setup();
  render(<ChatPanel bookId={bookId} chapters={[]} onPending={() => {}} />);
  await user.click(await screen.findByRole("button", { name: "仅公开" }));
  await user.click(await screen.findByRole("menuitem", { name: "升级到全局" }));
  const question = "这场雪与结局的伏笔矛盾吗？";
  fireEvent.change(screen.getByRole("textbox", { name: "输入消息" }), {
    target: { value: question },
  });
  const send = () => screen.getByRole("button", { name: "发送" });
  await waitFor(() => expect(send()).toBeEnabled());

  // 配置在写好问题之后、服务器受理之前失效。
  await setDefault(null);
  await user.click(send());
  expect(await screen.findByRole("alert")).toHaveTextContent("发送失败");
  expect(screen.getByRole("textbox", { name: "输入消息" })).toHaveValue(question);
  const sessions = () =>
    api<{ id: string; visibility_scope: string }[]>(`/books/${bookId}/sessions`);
  const rejected = await sessions();
  expect(rejected).toMatchObject([{ visibility_scope: "local" }]);

  await setDefault(model.id);
  await user.click(send());
  expect(await screen.findByText("已收到摘录")).toBeInTheDocument();
  expect(await sessions()).toMatchObject([{ id: rejected[0]!.id, visibility_scope: "global" }]);
  expect(screen.getByRole("button", { name: "全局资料" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "切换对话" }));
  await user.click(await screen.findByRole("menuitem", { name: "新对话" }));
  expect(await screen.findByRole("button", { name: "仅公开" })).toBeEnabled();
});

it("正文保存冲突时保留提问，重试后改写原文仍可从历史查看当时的摘录", async () => {
  const { bookId, api } = await discussionWorkspace();
  const title = "初见";
  const content = "  旧段落\n第二行  ";
  const chapter = await request(`/books/${bookId}/chapters`, chapterSchema, {
    method: "POST",
    body: { title, content: "  旧段落" },
  });
  const props = { bookId, chapters: [chapter], onPending: () => {} };
  const item = {
    targetType: "chapter" as const,
    targetId: chapter.id,
    title,
    label: "章节",
    selectedText: content,
    startLine: 1,
    endLine: 2,
  };
  const panel = render(<ChatPanel {...props} pendingExcerpt={{ bookId, seq: 1, item }} />);
  const input = await screen.findByRole("textbox", { name: "输入消息" });
  const question = "这段节奏如何？";
  fireEvent.change(input, { target: { value: question } });
  const send = screen.getByRole("button", { name: "发送" });
  await waitFor(() => expect(send).toBeEnabled());

  let base = { title, content: "过期稿" };
  const unregister = registerCreativeEditor(`${bookId}:chapter:${chapter.id}`, async () => {
    await saveCreativeDocument(bookId, "chapter", chapter.id, { title, content }, base, "auto");
  });
  try {
    fireEvent.click(send);
    expect(await screen.findByRole("alert")).toHaveTextContent("文档已更新");
    expect(input).toHaveValue(question);
    expect(await api(`/books/${bookId}/sessions`)).toEqual([]);
    base = { title, content: chapter.content };
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "输入消息" })).toHaveValue(""));
  } finally {
    unregister();
  }
  panel.unmount();
  const edited = await saveCreativeDocument(
    bookId,
    "chapter",
    chapter.id,
    { title, content: "新稿" },
    { title, content },
    "manual",
  );
  render(<ChatPanel {...props} chapters={[edited]} />);
  expect((await screen.findByText("旧段落 第二行")).textContent).toBe(content);
  expect(screen.getByText(question)).toBeInTheDocument();
  const history = within(screen.getByLabelText("对话历史"));
  expect(await history.findByText("已收到摘录")).toBeInTheDocument();
});
