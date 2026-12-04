import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
    enabled: true,
    capabilities_json: "{}",
  }),
);
const prompts = ["discuss", "write", "review"].map((mode) => ({
  mode,
  markdown: mode,
  default_markdown: mode,
}));
const settings = {
  default_model_id: "first",
  background_model_id: null,
  global_rules_markdown: "规则",
};

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function mockApi(write: (url: string, init: RequestInit) => Promise<Response>) {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (init?.method && init.method !== "GET") return write(url, init);
      if (url === "/api/providers") return Response.json([provider]);
      if (url === "/api/models") return Response.json(models);
      if (url === "/api/settings") return Response.json(settings);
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

it("默认模型自动保存期间阻止并发选择，失败后恢复已保存值", async () => {
  const user = userEvent.setup();
  const pending = deferredResponse();
  const write = vi.fn(() => pending.promise);
  mockApi(write);
  render(<Settings open onOpenChange={() => {}} onSaved={() => {}} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "模型配置" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "模型配置" }));
  const primary = screen.getByRole("combobox", { name: "主写作模型" });
  fireEvent.keyDown(primary, { key: "ArrowDown" });
  await user.click(await screen.findByRole("option", { name: "second · 服务商" }));
  expect(primary).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "后台轻量模型" })).toBeDisabled();
  expect(write).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledWith(
    "/api/settings",
    expect.objectContaining({
      body: JSON.stringify({ default_model_id: "second", background_model_id: null }),
    }),
  );
  await act(async () => pending.resolve(Response.json({ detail: "保存失败" }, { status: 500 })));
  expect(primary).toBeEnabled();
  expect(primary).toHaveTextContent("first · 服务商");
  expect(screen.getByRole("alert")).toHaveTextContent("保存失败");
});

it("仅打开模型编辑不产生未保存状态，保存期间不允许继续修改被提交的表单", async () => {
  const user = userEvent.setup();
  const close = vi.fn();
  const pending = deferredResponse();
  mockApi(() => pending.promise);
  render(<Settings open onOpenChange={close} onSaved={() => {}} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "模型配置" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "模型配置" }));
  await user.click(screen.getByRole("button", { name: "编辑模型 first" }));
  await user.click(screen.getByRole("button", { name: "关闭设置" }));
  expect(close).toHaveBeenCalledWith(false);
  expect(screen.queryByText("放弃未保存的修改？")).not.toBeInTheDocument();
  const name = screen.getByLabelText("显示名称");
  await user.clear(name);
  await user.type(name, "修改后的名称");
  await user.click(screen.getByRole("button", { name: "保存模型" }));
  expect(name).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "接口协议" })).toBeDisabled();
  await act(async () => pending.resolve(Response.json({ detail: "保存失败" }, { status: 500 })));
  expect(name).toBeEnabled();
  expect(name).toHaveValue("修改后的名称");
  await user.click(screen.getByRole("button", { name: "关闭设置" }));
  expect(screen.getByRole("dialog", { name: "放弃未保存的修改？" })).toBeInTheDocument();
});

it("多模式保存部分失败时保留成功基线，重试只提交失败项", async () => {
  const user = userEvent.setup();
  const pending = deferredResponse();
  const requests: string[] = [];
  mockApi(async (url) => {
    requests.push(url);
    if (url.endsWith("/discuss")) return pending.promise;
    return Response.json({ detail: "保存失败" }, { status: 500 });
  });
  render(<Settings open onOpenChange={() => {}} onSaved={() => {}} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "写作模式" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "写作模式" }));
  await user.type(screen.getByLabelText("讨论模式提示词"), " updated");
  await user.click(screen.getByRole("tab", { name: "写作" }));
  await user.type(screen.getByLabelText("写作模式提示词"), " updated");
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(screen.getByLabelText("写作模式提示词")).toBeDisabled();
  await act(async () =>
    pending.resolve(
      Response.json({ mode: "discuss", markdown: "discuss updated", default_markdown: "discuss" }),
    ),
  );
  await waitFor(() => expect(screen.getByLabelText("写作模式提示词")).toBeEnabled());
  expect(screen.getByLabelText("写作模式提示词")).toHaveValue("write updated");
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(requests).toEqual([
    "/api/settings/prompts/discuss",
    "/api/settings/prompts/write",
    "/api/settings/prompts/write",
  ]);
});
