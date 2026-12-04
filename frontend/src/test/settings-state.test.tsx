import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { Settings } from "../features/Settings";
import { modelSchema } from "../lib/schema";

const provider = {
  id: "provider",
  name: "服务商",
  preset: "custom",
  base_url: "https://mock.invalid",
  discovery_url: "",
  default_protocol: "openai-chat",
  api_key_configured: true,
  api_key_preview: "saved…1234",
  headers_configured: false,
  enabled: true,
};
const models = ["first", "second"].map((id) =>
  modelSchema.parse({
    id,
    provider_id: provider.id,
    model_id: id,
    display_name: id,
    protocol_override: null,
    context_window: null,
    max_output_tokens: null,
    acknowledged_upstream: { protocol: null, context_window: null, max_output_tokens: null },
    enabled: true,
    capabilities_json: "{}",
  }),
);
const prompts = ["discuss", "write", "review"].map((mode) => ({
  mode,
  markdown: `${mode} custom`,
  default_markdown: mode,
}));
const settings = {
  default_model_id: "first",
  background_model_id: null,
  global_rules_markdown: "规则",
};

function deferredResponse() {
  let complete: (response: Response) => void = () => {};
  const promise = new Promise<Response>((resolve) => {
    complete = resolve;
  });
  return { promise, complete };
}

function mockApi(
  write: (url: string, init: RequestInit) => Promise<Response>,
  readers: {
    provider?: () => typeof provider;
    settings?: () => typeof settings;
  } = {},
) {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (init?.method && init.method !== "GET") return write(url, init);
      if (url === "/api/providers") return Response.json([readers.provider?.() ?? provider]);
      if (url === "/api/models") return Response.json(models);
      if (url === "/api/settings") return Response.json(readers.settings?.() ?? settings);
      if (url === "/api/settings/prompts") return Response.json(prompts);
      if (url === "/api/provider-presets") return Response.json([]);
      if (url === "/api/model-catalog")
        return Response.json({
          cached: false,
          fetched_at: null,
          stale: false,
          stale_after_days: 14,
          provider_count: 0,
          model_count: 0,
        });
      if (url === "/api/system/status")
        return Response.json({
          host: "127.0.0.1",
          port: 8000,
          books: 1,
          sessions: 1,
          database_bytes: 256,
          wal_bytes: 0,
          attachments_bytes: 0,
          data_dir: "/mock",
          backups: [],
        });
      throw new Error(`Unexpected request: ${url}`);
    }),
  );
}

beforeEach(() => {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

async function openModels(user: ReturnType<typeof userEvent.setup>) {
  const section = screen.getByRole("button", { name: "模型配置" });
  await waitFor(() => expect(section).toBeEnabled());
  await user.click(section);
}

async function chooseModel(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  option: string,
) {
  fireEvent.keyDown(screen.getByRole("combobox", { name: label }), { key: "ArrowDown" });
  await user.click(await screen.findByRole("option", { name: option }));
}

it("默认模型、调参和开关统一暂存，保存失败保留同一份改动", async () => {
  const user = userEvent.setup();
  const pending = deferredResponse();
  const write = vi.fn(() => pending.promise);
  mockApi(write);
  render(<Settings open onOpenChange={() => {}} onSaved={() => {}} />);
  await openModels(user);
  await chooseModel(user, "主写作模型", "second · 服务商");
  await user.click(screen.getByRole("button", { name: "停用 first" }));
  await user.click(screen.getByRole("button", { name: "编辑模型 second" }));
  const name = screen.getByLabelText("显示名称");
  await user.clear(name);
  await user.type(name, "修改后的名称");
  expect(write).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "保存更改" }));
  expect(name).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "主写作模型" })).toBeDisabled();
  expect(write).toHaveBeenCalledExactlyOnceWith(
    "/api/model-configuration",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        providers: [],
        models: [
          { id: "first", provider_id: "provider", model_id: "first", enabled: false },
          {
            id: "second",
            provider_id: "provider",
            model_id: "second",
            display_name: "修改后的名称",
          },
        ],
        deleted_provider_ids: [],
        deleted_model_ids: [],
        default_model_id: "second",
      }),
    }),
  );
  await act(async () => pending.complete(Response.json({ detail: "保存失败" }, { status: 500 })));
  expect(name).toHaveValue("修改后的名称");
  expect(name).toBeEnabled();
  expect(screen.getByRole("combobox", { name: "主写作模型" })).toHaveTextContent(
    "修改后的名称 · 服务商",
  );
  expect(screen.getByRole("alert")).toHaveTextContent("保存失败");
  await user.click(screen.getByRole("button", { name: "放弃更改" }));
  const confirm = screen.getByRole("dialog", { name: "放弃模型配置更改？" });
  await user.click(within(confirm).getByRole("button", { name: "放弃更改" }));
  expect(name).toHaveValue("second");
  expect(screen.getByRole("combobox", { name: "主写作模型" })).toHaveTextContent("first · 服务商");
});

it("收起、切换和关闭会保留原样草稿；凭据不写入任何浏览器存储", async () => {
  const user = userEvent.setup();
  const write = vi.fn(async () => Response.json({}));
  mockApi(write);
  function Harness() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button onClick={() => setOpen(true)}>打开设置</button>
        <Settings open={open} onOpenChange={setOpen} onSaved={() => {}} />
      </>
    );
  }
  const mounted = render(<Harness />);
  await openModels(user);
  await user.click(screen.getByRole("button", { name: "编辑模型 first" }));
  await user.type(screen.getByRole("textbox", { name: "上下文窗口（可选）" }), "not-a-number");
  await user.click(screen.getByRole("button", { name: "编辑模型 second" }));
  await user.click(screen.getByRole("button", { name: "编辑模型 first" }));
  expect(screen.getByRole("textbox", { name: "上下文窗口（可选）" })).toHaveValue("not-a-number");
  await user.click(screen.getByRole("button", { name: "收起" }));

  await user.click(screen.getByRole("button", { name: "配置" }));
  await user.click(screen.getByRole("button", { name: "更换" }));
  await user.type(screen.getByLabelText("API Key"), "secret-key-must-stay-in-memory");
  await user.click(screen.getByRole("button", { name: "高级连接选项" }));
  fireEvent.change(screen.getByLabelText("自定义请求头"), {
    target: { value: '{"X-Token":"secret-header"}' },
  });
  await user.click(screen.getByRole("button", { name: "收起" }));
  await user.click(screen.getByRole("button", { name: "AI 写作" }));
  await user.click(screen.getByRole("button", { name: "关闭设置" }));
  expect(screen.queryByRole("dialog", { name: "设置" })).not.toBeInTheDocument();
  const unload = new Event("beforeunload", { cancelable: true });
  expect(window.dispatchEvent(unload)).toBe(false);
  expect(JSON.stringify(localStorage)).not.toMatch(/secret-key|secret-header/);
  expect(JSON.stringify(sessionStorage)).not.toMatch(/secret-key|secret-header/);
  expect(JSON.stringify(localStorage)).toContain("not-a-number");
  await user.click(screen.getByRole("button", { name: "打开设置" }));
  await openModels(user);
  await user.click(screen.getByRole("button", { name: "配置" }));
  expect(screen.getByLabelText("API Key")).toHaveValue("secret-key-must-stay-in-memory");

  mounted.unmount();
  render(<Harness />);
  await openModels(user);
  await user.click(screen.getByRole("button", { name: "配置" }));
  expect(
    screen.getByText("saved…1234", { selector: ".api-key-inline-preview" }),
  ).toBeInTheDocument();
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  await user.click(screen.getByRole("button", { name: "编辑模型 first" }));
  expect(screen.getByLabelText("上下文窗口（可选）")).toHaveValue("not-a-number");
  await user.click(screen.getByRole("button", { name: "保存更改" }));
  expect(screen.getByRole("alert")).toHaveTextContent("上下文窗口与最大输出应为正整数");
  expect(write).not.toHaveBeenCalled();
});

it("规则与各模式分别保存，切换模式及刷新保留其它草稿，恢复默认仅修改草稿", async () => {
  const user = userEvent.setup();
  const write = vi.fn(async (url: string) =>
    url === "/api/settings"
      ? Response.json({ ...settings, global_rules_markdown: "规则新的" })
      : url.endsWith("/discuss")
        ? Response.json({ mode: "discuss", markdown: "discuss", default_markdown: "discuss" })
        : Response.json({ mode: "write", markdown: "write updated", default_markdown: "write" }),
  );
  mockApi(write);
  const mounted = render(<Settings open onOpenChange={() => {}} onSaved={() => {}} />);
  const nav = screen.getByRole("button", { name: "AI 写作" });
  await waitFor(() => expect(nav).toBeEnabled());
  await user.click(nav);
  await user.type(screen.getByLabelText("全局写作规则"), "新的");
  await user.type(screen.getByLabelText("讨论模式提示词"), " 讨论修改");
  await user.click(screen.getByRole("tab", { name: "写作" }));
  await user.clear(screen.getByLabelText("写作模式提示词"));
  await user.type(screen.getByLabelText("写作模式提示词"), "write updated");
  expect(write).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "保存提示词" }));
  expect(write).toHaveBeenCalledExactlyOnceWith(
    "/api/settings/prompts/write",
    expect.objectContaining({ method: "PUT", body: JSON.stringify({ markdown: "write updated" }) }),
  );
  await user.click(screen.getByRole("tab", { name: "讨论" }));
  expect(screen.getByLabelText("讨论模式提示词")).toHaveValue("discuss custom 讨论修改");
  await user.click(screen.getByRole("button", { name: "保存规则" }));
  expect(write).toHaveBeenLastCalledWith(
    "/api/settings",
    expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ global_rules_markdown: "规则新的" }),
    }),
  );
  await user.click(screen.getByRole("button", { name: "恢复默认" }));
  await user.click(screen.getByRole("button", { name: "确认恢复" }));
  expect(screen.getByLabelText("讨论模式提示词")).toHaveValue("discuss");
  expect(write).toHaveBeenCalledTimes(2);
  mounted.unmount();
  render(<Settings open onOpenChange={() => {}} onSaved={() => {}} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "AI 写作" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "AI 写作" }));
  expect(screen.getByLabelText("讨论模式提示词")).toHaveValue("discuss");
  expect(screen.getByRole("button", { name: "保存提示词" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "保存提示词" }));
  expect(write).toHaveBeenLastCalledWith(
    "/api/settings/prompts/discuss",
    expect.objectContaining({ method: "DELETE" }),
  );
});

it("停用默认服务商会指出受影响的用法，零个可用模型仍可清除默认值", async () => {
  const user = userEvent.setup();
  const write = vi.fn(async () =>
    Response.json({
      providers: [{ ...provider, enabled: false }],
      models,
      settings: { ...settings, default_model_id: null },
    }),
  );
  mockApi(write);
  render(<Settings open onOpenChange={() => {}} onSaved={() => {}} />);
  await openModels(user);
  await user.click(screen.getByRole("button", { name: "停用 服务商" }));
  expect(screen.getByRole("alert")).toHaveTextContent("主写作模型「first · 服务商」已停用或删除");
  await chooseModel(user, "主写作模型", "未设置");
  await user.click(screen.getByRole("button", { name: "保存更改" }));
  expect(write).toHaveBeenCalledExactlyOnceWith(
    "/api/model-configuration",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        providers: [{ id: provider.id, enabled: false }],
        models: [],
        deleted_provider_ids: [],
        deleted_model_ids: [],
        default_model_id: null,
      }),
    }),
  );
});

it("重开设置读取其他窗口保存的值，提交草稿不会覆盖其余配置", async () => {
  const user = userEvent.setup();
  let serverProvider = provider;
  let serverSettings = settings;
  const discovery_url = "https://draft.invalid/models";
  const write = vi.fn(async () =>
    Response.json({
      providers: [{ ...serverProvider, discovery_url }],
      models,
      settings: serverSettings,
    }),
  );
  mockApi(write, { provider: () => serverProvider, settings: () => serverSettings });
  const onOpenChange = () => {};
  const onSaved = () => {};
  const mounted = render(<Settings open onOpenChange={onOpenChange} onSaved={onSaved} />);
  await openModels(user);
  await user.click(screen.getByRole("button", { name: "配置" }));
  await user.click(screen.getByRole("button", { name: "高级连接选项" }));
  await user.type(screen.getByRole("textbox", { name: "模型发现地址（可选）" }), discovery_url);

  mounted.rerender(<Settings open={false} onOpenChange={onOpenChange} onSaved={onSaved} />);
  serverProvider = { ...provider, name: "外部改名", base_url: "https://remote.invalid/v1" };
  serverSettings = { ...settings, default_model_id: "second" };
  mounted.rerender(<Settings open onOpenChange={onOpenChange} onSaved={onSaved} />);

  expect(await screen.findByRole("button", { name: "停用 外部改名" })).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "主写作模型" })).toHaveTextContent(
    "second · 外部改名",
  );
  await user.click(screen.getByRole("button", { name: "配置" }));
  await user.click(screen.getByRole("button", { name: "高级连接选项" }));
  expect(screen.getByRole("textbox", { name: "API 地址" })).toHaveValue(
    "https://remote.invalid/v1",
  );
  expect(screen.getByRole("textbox", { name: "模型发现地址（可选）" })).toHaveValue(discovery_url);
  await user.click(screen.getByRole("button", { name: "保存更改" }));
  expect(write).toHaveBeenCalledExactlyOnceWith(
    "/api/model-configuration",
    expect.objectContaining({
      body: JSON.stringify({
        providers: [{ id: provider.id, discovery_url }],
        models: [],
        deleted_provider_ids: [],
        deleted_model_ids: [],
      }),
    }),
  );
});
