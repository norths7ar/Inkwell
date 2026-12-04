import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChatPanel } from "../features/ChatPanel";
import { chatDraftKey, getChatDraft, setChatDraft } from "../features/chatDrafts";
import { registerCreativeEditor } from "../lib/documentSaving";
import { EventsProvider } from "../lib/events";
import {
  chapterSchema,
  modelSchema,
  runSchema,
  sessionSchema,
  type Message,
  type ServerEvent,
} from "../lib/schema";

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
  acknowledged_upstream: { protocol: null, context_window: null, max_output_tokens: null },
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

function mockChat(
  newSession: boolean,
  handle?: (url: string, options?: RequestInit) => Response | Promise<Response> | undefined,
) {
  let created = !newSession;
  let resolveRun: (value: Response) => void = () => {
    throw new Error("No pending request");
  };
  const fetchMock = vi.fn<typeof fetch>(async (input, options) => {
    const url = String(input);
    const override = handle?.(url, options);
    if (override) return override;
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
    if (url.endsWith("/messages") || url.endsWith("/runs") || url.endsWith("/pending-changes"))
      return Response.json([]);
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, complete: (response: Response) => resolveRun(response) };
}

const excerpt = {
  targetType: "chapter" as const,
  targetId: "chapter-1",
  title: "第一章",
  label: "章节",
  selectedText: "  旧段落\n第二行  ",
  startLine: 4,
  endLine: 5,
};

function sampleChapter(id: string, title: string) {
  return chapterSchema.parse({
    id,
    book_id: session.book_id,
    volume_id: null,
    title,
    content: "正文",
    summary: "",
    word_count: 2,
    sort_order: 0,
  });
}

function textMessage(
  id: string,
  role: Message["role"],
  seq: number,
  text: string,
  references: unknown[] = [],
): Message {
  return {
    id,
    role,
    seq,
    session_id: session.id,
    run_id: run.id,
    blocks_json: JSON.stringify([{ type: "text", text }, ...references]),
  };
}

const reference = {
  target_type: "chapter",
  target_id: excerpt.targetId,
  title: excerpt.title,
  selected_text: excerpt.selectedText,
  start_line: excerpt.startLine,
  end_line: excerpt.endLine,
};

function mockEvents() {
  let source: EventTarget | undefined;
  function register(target: EventTarget) {
    source = target;
  }
  class Source extends EventTarget {
    constructor() {
      super();
      register(this);
    }
    close() {}
  }
  vi.stubGlobal("EventSource", Source);
  return (event: ServerEvent) =>
    source?.dispatchEvent(new MessageEvent(event.type, { data: JSON.stringify(event) }));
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
      await waitFor(() => expect(screen.getByRole("button", { name: "发送" })).toBeEnabled());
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
    const failedStorage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    fireEvent.change(input, { target: { value: "发送内容" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "发送" })).toBeEnabled());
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
    failedStorage.mockRestore();
    act(() => {
      setChatDraft(chatDraftKey("s", session.id), { text: "", references: [] });
    });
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
    expect(getChatDraft(chatDraftKey("s", session.id)).text).toBe("尚未发出的构思");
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

  it("现读文档只影响 @ 排序，中间插入不会删掉后文，也不打开邮件地址", async () => {
    mockChat(true);
    render(
      <ChatPanel
        bookId={session.book_id}
        onPending={() => {}}
        chapters={[
          sampleChapter("chapter-2", "第二章"),
          sampleChapter(excerpt.targetId, excerpt.title),
        ]}
        currentDocument={excerpt}
      />,
    );
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    expect(screen.queryByLabelText("本轮已引用资料")).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "user@example" } });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    fireEvent.change(input, {
      target: { value: "请看@然后继续", selectionStart: 3, selectionEnd: 3 },
    });
    const options = within(await screen.findByRole("listbox")).getAllByRole("option");
    expect(options[0]).toHaveTextContent(excerpt.title);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveValue("请看然后继续");
    expect(screen.getByRole("button", { name: "移除引用 第一章" })).toBeInTheDocument();
    expect(
      getChatDraft(chatDraftKey("b", session.book_id)).references[0]?.selectedText,
    ).toBeUndefined();
  });

  it("只接收本书摘录，确认消费后重新挂载不重复添加且保留原文", async () => {
    mockChat(false);
    const consumed = vi.fn();
    const props = { bookId: session.book_id, onPending: () => {}, onExcerptConsumed: consumed };
    const { rerender, unmount } = render(
      <ChatPanel {...props} pendingExcerpt={{ bookId: "another-book", seq: 1, item: excerpt }} />,
    );
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    expect(consumed).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "请修改这段" } });
    rerender(
      <ChatPanel {...props} pendingExcerpt={{ bookId: session.book_id, seq: 2, item: excerpt }} />,
    );
    expect(consumed).toHaveBeenCalledExactlyOnceWith(2);
    unmount();
    render(<ChatPanel {...props} />);
    expect(await screen.findByRole("textbox", { name: "输入消息" })).toHaveValue("请修改这段");
    expect(await screen.findAllByRole("button", { name: "移除引用 第一章" })).toHaveLength(1);
    expect(getChatDraft(chatDraftKey("s", session.id)).references[0]).toMatchObject(excerpt);
  });

  it("摘录打开聊天时先载入已有对话，再附到该对话的草稿", async () => {
    mockChat(false);
    const consumed = vi.fn();
    render(
      <ChatPanel
        bookId={session.book_id}
        onPending={() => {}}
        onExcerptConsumed={consumed}
        pendingExcerpt={{ bookId: session.book_id, seq: 1, item: excerpt }}
      />,
    );
    expect(await screen.findByRole("button", { name: "移除引用 第一章" })).toBeInTheDocument();
    expect(consumed).toHaveBeenCalledExactlyOnceWith(1);
    expect(getChatDraft(chatDraftKey("b", session.book_id)).references).toHaveLength(0);
    expect(getChatDraft(chatDraftKey("s", session.id)).references).toHaveLength(1);
  });

  it.each([false, true])("离开页面后只清除已提交快照（其他标签页修改：%s）", async (edited) => {
    const { fetchMock, complete } = mockChat(false);
    const { unmount } = render(<ChatPanel bookId={session.book_id} onPending={() => {}} />);
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "提交中的问题" } });
    const send = screen.getByRole("button", { name: "发送" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true),
    );
    unmount();
    const key = chatDraftKey("s", session.id);
    if (edited) localStorage.setItem(key, "另一标签页写的新内容");
    await act(async () => complete(Response.json(run)));
    expect(getChatDraft(key).text).toBe(edited ? "另一标签页写的新内容" : "");
  });

  it("等待回答时仍使用同一输入框发送选项及引用", async () => {
    mockChat(false, (url, init) => {
      if (url === "/api/sessions/session-1/runs" && init?.method !== "POST")
        return Response.json([
          {
            ...run,
            status: "waiting_user",
            pending_question_json: JSON.stringify({ question: "选哪条线？", options: ["人物线"] }),
          },
        ]);
      if (url === "/api/runs/run-1/answer") {
        expect(JSON.parse(String(init?.body))).toMatchObject({
          text: "人物线",
          references: [
            {
              target_type: "chapter",
              target_id: excerpt.targetId,
              selected_text: excerpt.selectedText,
              start_line: 4,
              end_line: 5,
            },
          ],
        });
        return Response.json(run);
      }
    });
    const props = { bookId: session.book_id, onPending: () => {} };
    const { rerender } = render(<ChatPanel {...props} />);
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    fireEvent.click(await screen.findByRole("button", { name: "人物线" }));
    expect(input).toHaveValue("人物线");
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    rerender(
      <ChatPanel {...props} pendingExcerpt={{ bookId: session.book_id, seq: 1, item: excerpt }} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "继续对话" }));
    await waitFor(() => expect(input).toHaveValue(""));
  });

  it("插话提交后立即显示，接入时保留边界两边的输出且不重复", async () => {
    const emit = mockEvents();
    const owner = { run_id: run.id, session_id: session.id, book_id: session.book_id };
    let messageId = "";
    let reply!: (response: Response) => void;
    let deliverHistory!: (response: Response) => void;
    let waitingForHistory = false;
    mockChat(false, (url) => {
      if (url === "/api/sessions/session-1/runs") return Response.json([run]);
      if (url === "/api/sessions/session-1/messages" && waitingForHistory)
        return new Promise((resolve) => {
          deliverHistory = resolve;
        });
    });
    const originals = fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (url, options) => {
        if (url !== "/api/runs/run-1/steer") return originals(url, options);
        messageId = JSON.parse(String(options?.body)).message_id;
        return new Promise((resolve) => {
          reply = resolve;
        });
      }),
    );
    render(
      <EventsProvider>
        <ChatPanel bookId={session.book_id} onPending={() => {}} />
      </EventsProvider>,
    );
    const input = await screen.findByRole("textbox", { name: "中途补充要求" });
    act(() => emit({ ...owner, type: "text_delta", delta: "前半段" }));
    fireEvent.change(input, { target: { value: "换人物视角" } });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    expect(screen.getByText("正在发送插话…")).toBeInTheDocument();
    expect(screen.getByText("前半段")).toBeInTheDocument();
    await waitFor(() => expect(messageId).not.toBe(""));
    await act(async () =>
      reply(Response.json({ run_id: run.id, message_id: messageId, status: "accepted" })),
    );
    expect(screen.getByText("等待接入对话")).toBeInTheDocument();
    waitingForHistory = true;
    act(() => {
      emit({ ...owner, type: "steer_consumed", message_id: messageId, seq: 2 });
      emit({ ...owner, type: "text_delta", delta: "后半段" });
    });
    const assertOrder = () => {
      const prior = screen.getByText("前半段");
      const steer = screen.getByText("换人物视角");
      const next = screen.getByText("后半段");
      expect(prior.compareDocumentPosition(steer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(steer.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    };
    assertOrder();
    await waitFor(() => expect(deliverHistory).toBeTypeOf("function"));
    await act(async () =>
      deliverHistory(
        Response.json([
          textMessage("m1", "assistant", 1, "前半段"),
          textMessage(messageId, "user", 2, "换人物视角"),
        ]),
      ),
    );
    assertOrder();
    expect(screen.queryByText("已接入对话")).not.toBeInTheDocument();
  });

  it("历史引用可查看，回滚只确认一次并恢复文本与引用", async () => {
    let history = [
      textMessage("m1", "user", 1, "此前的提问", [{ type: "reference", ...reference }]),
    ];
    mockChat(false, (url) => {
      if (url.endsWith("/messages")) return Response.json(history);
      if (url.endsWith("/rollback")) {
        history = [];
        return Response.json({
          session_id: session.id,
          message_id: "m1",
          user_text: "此前的提问",
          references: [reference],
          deleted_messages: 1,
          deleted_runs: 0,
        });
      }
    });
    render(<ChatPanel bookId={session.book_id} onPending={() => {}} />);
    const tag = await screen.findByText("章节 · 第一章 L4-5");
    expect(tag.tagName).toBe("SUMMARY");
    expect(tag.parentElement).toHaveTextContent("旧段落 第二行");
    const input = screen.getByRole("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "当前草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "回滚" }));
    const dialog = screen.getByRole("dialog", { name: "回滚提问" });
    expect(dialog).toHaveTextContent("当前还未发送的草稿也会被替换");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认回滚" }));
    await waitFor(() => expect(input).toHaveValue("此前的提问"));
    expect(screen.getByRole("button", { name: "移除引用 第一章" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(getChatDraft(chatDraftKey("s", session.id)).references[0]?.selectedText).toBe(
      excerpt.selectedText,
    );
  });

  it.each([false, true])("刷新后恢复未确认发送（服务端已提交：%s）", async (committed) => {
    let history: Message[] = [];
    const messageIds: string[] = [];
    mockChat(false, (url, init) => {
      if (url.endsWith("/messages")) return Response.json(history);
      if (url.endsWith("/runs") && init?.method === "POST") {
        const { message_id: id } = JSON.parse(String(init.body));
        messageIds.push(id);
        if (committed) history = [textMessage(id, "user", 1, "可能已收到")];
        return messageIds.length === 1 ? Response.error() : Response.json(run);
      }
    });
    const props = { bookId: session.book_id, onPending: () => {} };
    const { unmount } = render(<ChatPanel {...props} />);
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "可能已收到" } });
    const send = screen.getByRole("button", { name: "发送" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    expect(await screen.findByRole("alert")).toHaveTextContent("发送失败");
    unmount();
    render(<ChatPanel {...props} />);
    const afterReload = await screen.findByRole("textbox", { name: "输入消息" });
    if (committed) {
      expect(await screen.findByText("可能已收到")).toBeInTheDocument();
      expect(afterReload).toHaveValue("");
      expect(messageIds).toHaveLength(1);
    } else {
      expect(afterReload).toHaveValue("可能已收到");
      const retry = screen.getByRole("button", { name: "重试发送" });
      await waitFor(() => expect(retry).toBeEnabled());
      fireEvent.click(retry);
      await waitFor(() => expect(afterReload).toHaveValue(""));
      expect(messageIds).toHaveLength(2);
      expect(messageIds[1]).toBe(messageIds[0]);
    }
  });

  it("较旧的发送失败后保留其恢复入口，不影响发送新草稿", async () => {
    const { fetchMock, complete } = mockChat(false);
    render(<ChatPanel bookId={session.book_id} onPending={() => {}} />);
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "旧请求" } });
    const send = screen.getByRole("button", { name: "发送" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    const started = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").length;
    await waitFor(() => expect(started()).toBe(1));
    fireEvent.change(input, { target: { value: "新草稿" } });
    await act(async () => complete(Response.json({ detail: "网络波动" }, { status: 503 })));
    expect(input).toHaveValue("新草稿");
    expect(screen.getByText("旧请求")).toBeInTheDocument();
    expect(screen.getByText("发送失败：网络波动")).toBeInTheDocument();
    fireEvent.click(send);
    await waitFor(() => expect(started()).toBe(2));
    await act(async () => complete(Response.json(run)));
    expect(screen.getByRole("button", { name: "放回草稿" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "放回草稿" }));
    expect(input).toHaveValue("旧请求");
    expect(screen.getByRole("button", { name: "重试发送" })).toBeInTheDocument();
  });

  it("正文同步失败未发出请求，之后按实际运行状态插话", async () => {
    const emit = mockEvents();
    let running = false;
    const sent = vi.fn();
    const { fetchMock } = mockChat(false, (url, init) => {
      if (url.endsWith("/runs") && init?.method !== "POST")
        return Response.json(running ? [run] : []);
      if (url.endsWith("/steer")) {
        const body = JSON.parse(String(init?.body));
        sent(body.text);
        return Response.json({ run_id: run.id, message_id: body.message_id, status: "accepted" });
      }
    });
    const flush = vi.fn(async () => {});
    flush.mockRejectedValueOnce(new Error("同步中断"));
    const registration = registerCreativeEditor(
      "book-1:chapter:chapter-1",
      flush,
      () => false,
      () => {},
    );
    await registration.ready;
    try {
      render(
        <EventsProvider>
          <ChatPanel bookId={session.book_id} onPending={() => {}} />
        </EventsProvider>,
      );
      const input = await screen.findByRole("textbox", { name: "输入消息" });
      fireEvent.change(input, { target: { value: "打开人物线" } });
      const send = screen.getByRole("button", { name: "发送" });
      await waitFor(() => expect(send).toBeEnabled());
      fireEvent.click(send);
      expect(await screen.findByRole("alert")).toHaveTextContent("同步中断");
      running = true;
      act(() =>
        emit({
          type: "run_started",
          run_id: run.id,
          session_id: session.id,
          book_id: session.book_id,
        }),
      );
      fireEvent.click(await screen.findByRole("button", { name: "插话" }));
      await waitFor(() => expect(sent).toHaveBeenCalledWith("打开人物线"));
      expect(
        fetchMock.mock.calls.filter(
          ([url, init]) => String(url).endsWith("/runs") && init?.method === "POST",
        ),
      ).toHaveLength(0);
    } finally {
      registration.release();
    }
  });

  it("回滚途中离开时，保留较新的草稿和待恢复的原引用", async () => {
    let history = [
      textMessage("m1", "user", 1, "要恢复的提问", [{ type: "reference", ...reference }]),
    ];
    let finish!: (response: Response) => void;
    mockChat(false, (url) => {
      if (url.endsWith("/messages")) return Response.json(history);
      if (url.endsWith("/rollback"))
        return new Promise((resolve) => {
          finish = resolve;
        });
    });
    const props = { bookId: session.book_id, onPending: () => {} };
    const { unmount } = render(<ChatPanel {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "回滚" }));
    fireEvent.click(screen.getByRole("button", { name: "确认回滚" }));
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    unmount();
    localStorage.setItem(chatDraftKey("s", session.id), "在另一个标签页修改的草稿");
    history = [];
    await act(async () =>
      finish(
        Response.json({
          session_id: session.id,
          message_id: "m1",
          user_text: "要恢复的提问",
          references: [reference],
          deleted_messages: 1,
          deleted_runs: 0,
        }),
      ),
    );
    render(<ChatPanel {...props} />);
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    expect(input).toHaveValue("在另一个标签页修改的草稿");
    fireEvent.click(screen.getByRole("button", { name: "用回滚内容替换当前草稿" }));
    expect(input).toHaveValue("要恢复的提问");
    expect(getChatDraft(chatDraftKey("s", session.id)).references[0]?.selectedText).toBe(
      excerpt.selectedText,
    );
  });

  it("重开对话也能按运行显示待审与已处理状态", async () => {
    const onPending = vi.fn();
    mockChat(false, (url) => {
      if (url.endsWith("/messages"))
        return Response.json([textMessage("answer", "assistant", 1, "写作建议")]);
      if (url.endsWith("/sessions/session-1/pending-changes"))
        return Response.json([
          { id: "p1", title: "建议甲", run_id: run.id, status: "pending" },
          { id: "p2", title: "建议乙", run_id: run.id, status: "applied" },
          { id: "p3", title: "建议丙", run_id: run.id, status: "rejected" },
        ]);
    });
    render(<ChatPanel bookId={session.book_id} onPending={onPending} />);
    fireEvent.click(await screen.findByRole("button", { name: "建议甲 · 去审阅" }));
    expect(onPending).toHaveBeenCalledWith("p1");
    expect(screen.getByText("建议乙 · 已应用")).toBeInTheDocument();
    expect(screen.getByText("建议丙 · 已拒绝")).toBeInTheDocument();
  });
});
