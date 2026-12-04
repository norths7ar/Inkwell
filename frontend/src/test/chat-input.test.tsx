import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChatPanel } from "../features/ChatPanel";
import { registerCreativeEditor } from "../lib/documentSaving";
import { chapterSchema, modelSchema, runSchema, sessionSchema } from "../lib/schema";

const session = sessionSchema.parse({
  id: "session-1",
  book_id: "book-1",
  title: "讨论",
  mode: "write",
  visibility_scope: "local",
});
const model = modelSchema.parse({
  id: "model-1",
  provider_id: "provider-1",
  model_id: "model",
  display_name: "模型",
  protocol_override: null,
  context_window: null,
  max_output_tokens: null,
  capabilities_json: "{}",
  enabled: true,
});
const run = runSchema.parse({
  id: "run-1",
  session_id: session.id,
  book_id: session.book_id,
  status: "running",
  model_id: model.id,
  pending_question_json: null,
  error_message: null,
  error: null,
  started_at: "",
});

function mockChat(newSession: boolean) {
  let created = !newSession;
  let resolveRun: (value: Response) => void = () => {
    throw new Error("No pending request");
  };
  const fetchMock = vi.fn<typeof fetch>(async (input, options) => {
    const url = String(input);
    if (url === "/api/models") return Response.json([model]);
    if (url === "/api/providers") return Response.json([]);
    if (url === "/api/settings")
      return Response.json({
        default_model_id: model.id,
        background_model_id: null,
        global_rules_markdown: "",
      });
    if (url === "/api/books/book-1/sessions") {
      if (options?.method === "POST") {
        created = true;
        return Response.json(session);
      }
      return Response.json(created ? [session] : []);
    }
    if (url === "/api/sessions/session-1/runs" && options?.method === "POST") {
      return new Promise<Response>((resolve) => {
        resolveRun = resolve;
      });
    }
    if (url.endsWith("/messages") || url.endsWith("/runs")) return Response.json([]);
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, complete: (response: Response) => resolveRun(response) };
}

describe("聊天输入保留", () => {
  it("正文保存完成后才发起 AI 请求，保存失败则保留输入", async () => {
    const { fetchMock } = mockChat(false);
    const flush = vi.fn(async () => {
      throw new Error("正文保存冲突");
    });
    const registration = registerCreativeEditor(
      "book-1:chapter:chapter-1",
      flush,
      () => false,
      () => {},
    );
    await registration.ready;
    try {
      render(<ChatPanel bookId="book-1" onPending={() => {}} />);
      const input = await screen.findByRole("textbox", { name: "输入消息" });
      fireEvent.change(input, { target: { value: "看看刚写的内容" } });
      fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
      expect(await screen.findByRole("alert")).toHaveTextContent("正文保存冲突");
      expect(flush).toHaveBeenCalledOnce();
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => String(url).endsWith("/runs") && init?.method === "POST",
        ),
      ).toBe(false);
      expect(input).toHaveValue("看看刚写的内容");
    } finally {
      registration.release();
    }
  });

  it("创建新对话前等待正文同步", async () => {
    const { fetchMock, complete } = mockChat(true);
    let finishSave!: () => void;
    const saving = new Promise<void>((resolve) => {
      finishSave = resolve;
    });
    const flush = vi.fn(() => saving);
    const registration = registerCreativeEditor(
      "book-1:chapter:chapter-1",
      flush,
      () => false,
      () => {},
    );
    await registration.ready;
    try {
      render(<ChatPanel bookId="book-1" onPending={() => {}} />);
      const input = await screen.findByRole("textbox", { name: "输入消息" });
      fireEvent.change(input, { target: { value: "看看刚写的内容" } });
      fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
      await waitFor(() => expect(flush).toHaveBeenCalledOnce());
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
      await act(async () => {
        finishSave();
      });
      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some(
            ([url, init]) => String(url).endsWith("/runs") && init?.method === "POST",
          ),
        ).toBe(true),
      );
      await act(async () => complete(Response.json(run)));
    } finally {
      registration.release();
    }
  });

  it.each([false, true])("发送等待期间新输入不会丢失（新会话：%s）", async (newSession) => {
    const { fetchMock, complete } = mockChat(newSession);
    render(<ChatPanel bookId="book-1" onPending={() => {}} />);
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    // Persistence failure must not become the source of truth for live input.
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    fireEvent.change(input, { target: { value: "发送内容" } });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => String(url).endsWith("/runs") && init?.method === "POST",
        ),
      ).toBe(true),
    );
    fireEvent.change(input, { target: { value: "下一条还没发" } });
    await act(async () => complete(Response.json(run)));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: /输入消息|中途补充要求/ })).toHaveValue(
        "下一条还没发",
      ),
    );
  });

  it("新会话创建成功但发送失败，保留输入供原地重试", async () => {
    const { fetchMock, complete } = mockChat(true);
    render(<ChatPanel bookId="book-1" onPending={() => {}} />);
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "尚未发出的构思" } });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => String(url).endsWith("/runs") && init?.method === "POST",
        ),
      ).toBe(true),
    );
    await act(async () => complete(Response.json({ detail: "暂时不可用" }, { status: 503 })));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "输入消息" })).toHaveValue("尚未发出的构思"),
    );
    expect(localStorage.getItem("inkwell:chat-draft:s:session-1")).toBe("尚未发出的构思");
  });

  it("中文输入法确认不会选中引用或发送消息", async () => {
    const { fetchMock } = mockChat(true);
    const chapter = chapterSchema.parse({
      id: "chapter-1",
      book_id: "book-1",
      volume_id: null,
      title: "第一章",
      content: "正文",
      summary: "",
      word_count: 2,
      sort_order: 0,
    });
    render(<ChatPanel bookId="book-1" chapters={[chapter]} onPending={() => {}} />);
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "@" } });
    await screen.findByRole("listbox", { name: "引用章节或设定" });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true, isComposing: true });
    expect(input).toHaveValue("@");
    expect(screen.getByRole("listbox", { name: "引用章节或设定" })).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("button", { name: "移除引用 第一章" })).toBeInTheDocument();
  });
});
