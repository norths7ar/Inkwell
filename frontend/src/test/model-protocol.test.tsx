import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { Settings } from "./SettingsHarness";
import { type Model } from "../lib/schema";

const provider = {
  id: "provider",
  name: "Provider",
  preset: "opencode-zen",
  base_url: "https://mock.invalid",
  discovery_url: "",
  default_protocol: "openai-chat",
  api_key_configured: true,
  headers_configured: false,
  enabled: true,
};
const preset = { ...provider, id: "opencode-zen" };
const settings = { default_model_id: null, background_model_id: null, global_rules_markdown: "" };

function mockApi({
  models = [],
  lookup,
  write,
}: {
  models?: Model[];
  lookup?: () => Promise<Response>;
  write: (url: string, body: unknown) => Response;
}) {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (init?.method !== "GET") return write(url, JSON.parse(String(init?.body)));
      if (url.startsWith("/api/model-catalog/lookup?") && lookup) return lookup();
      if (url === "/api/models") return Response.json(models);
      if (url === "/api/providers") return Response.json([provider]);
      if (url === "/api/provider-presets") return Response.json([preset]);
      if (url === "/api/settings/prompts") return Response.json([]);
      if (url === "/api/settings") return Response.json(settings);
      if (url === "/api/model-catalog")
        return Response.json({
          cached: true,
          fetched_at: null,
          stale: false,
          stale_after_days: 14,
          provider_count: 1,
          model_count: 1,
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
  render(<Settings open onOpenChange={() => {}} />);
  const navigation = screen.getByRole("button", { name: "模型配置" });
  await waitFor(() => expect(navigation).toBeEnabled());
  await user.click(navigation);
}

const catalog = {
  found: true,
  recommended_protocol: "anthropic-messages",
  display_name: "缓存名称",
  context_window: 128000,
  max_output_tokens: 8000,
};
const clientModel = z.object({ id: z.string(), provider_id: z.string(), model_id: z.string() });
const emptyAcknowledgement = { protocol: null, context_window: null, max_output_tokens: null };

it("目录异步返回不会覆盖手填参数、协议或显式继承", async () => {
  const user = userEvent.setup();
  const pending: Array<(response: Response) => void> = [];
  const write = vi.fn((_url: string, body: unknown) => {
    const model = z.object({ models: clientModel.array() }).parse(body).models[0];
    return Response.json({
      providers: [provider],
      models: [
        {
          ...model,
          display_name: "手填名称",
          protocol_mode: "inherit",
          protocol_override: null,
          context_window: 32000,
          max_output_tokens: 2000,
          acknowledged_upstream: emptyAcknowledgement,
          enabled: true,
          capabilities_json: "{}",
        },
      ],
      settings,
    });
  });
  mockApi({ write, lookup: async () => new Promise<Response>((resolve) => pending.push(resolve)) });
  await openModels(user);
  await user.click(screen.getByRole("button", { name: "添加" }));
  await user.type(screen.getByLabelText("模型 ID"), "model");
  const selector = screen.getByRole("combobox", { name: "接口协议" });
  await user.click(screen.getByRole("button", { name: "自动匹配" }));
  await user.type(screen.getByLabelText("显示名称"), "手填名称");
  await user.type(screen.getByLabelText("上下文窗口（可选）"), "32000");
  await user.type(screen.getByLabelText("最大输出 tokens（可选）"), "2000");
  selector.focus();
  await user.keyboard("o");
  expect(selector).toHaveTextContent("openai-chat");
  await act(async () => pending.shift()?.(Response.json(catalog)));
  expect(selector).toHaveTextContent("openai-chat");
  expect(screen.getByLabelText("显示名称")).toHaveValue("手填名称");
  expect(screen.getByLabelText("上下文窗口（可选）")).toHaveValue("32000");
  expect(screen.getByLabelText("最大输出 tokens（可选）")).toHaveValue("2000");
  selector.focus();
  await user.keyboard("{ArrowDown}{Home}{ArrowDown}{Enter}");
  await user.click(screen.getByRole("button", { name: "自动匹配" }));
  await act(async () => pending.shift()?.(Response.json(catalog)));
  expect(selector).toHaveTextContent("继承服务商默认协议");
  expect(write).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "保存更改" }));
  expect(write).toHaveBeenCalledExactlyOnceWith(
    "/api/model-configuration",
    expect.objectContaining({
      models: [
        expect.objectContaining({
          provider_id: provider.id,
          model_id: "model",
          display_name: "手填名称",
          protocol_mode: "inherit",
          protocol_override: null,
          context_window: 32000,
          max_output_tokens: 2000,
          enabled: true,
        }),
      ],
    }),
  );
});

it("可用未保存的连接发现新模型并直接选为默认模型", async () => {
  const user = userEvent.setup();
  const write = vi.fn((url: string, body: unknown) => {
    if (url === "/api/provider-discovery")
      return Response.json([
        {
          model_id: "staged-model",
          display_name: "发现的模型",
          owned_by: "draft",
          recommended_protocol: "anthropic-messages",
          server_protocol: "anthropic-messages",
          server_context_window: 128000,
        },
      ]);
    const rows = z
      .object({
        providers: z.object({ id: z.string(), name: z.string() }).array(),
        models: clientModel.array(),
      })
      .parse(body);
    return Response.json({
      providers: [...[provider], ...rows.providers.map((row) => ({ ...provider, ...row }))],
      models: rows.models.map((row) => ({
        ...row,
        display_name: "发现的模型",
        protocol_override: null,
        context_window: null,
        max_output_tokens: null,
        acknowledged_upstream: emptyAcknowledgement,
        capabilities_json: "{}",
        enabled: true,
      })),
      settings: { ...settings, default_model_id: rows.models[0]?.id },
    });
  });
  mockApi({ write });
  await openModels(user);
  await user.click(screen.getByRole("button", { name: "添加服务商" }));
  await user.clear(screen.getByLabelText("名称"));
  await user.type(screen.getByLabelText("名称"), "新服务商");
  await user.type(screen.getByLabelText("API Key"), "key-in-memory");
  const newProvider = screen.getByRole("button", { name: "停用 新服务商" }).closest("li");
  if (!newProvider) throw new Error("Missing provider section");
  await user.click(within(newProvider).getByRole("button", { name: "发现模型" }));
  expect(write).toHaveBeenCalledExactlyOnceWith(
    "/api/provider-discovery",
    expect.objectContaining({ name: "新服务商", api_key: "key-in-memory" }),
  );
  await user.click(await screen.findByRole("checkbox", { name: /发现的模型/ }));
  await user.click(screen.getByRole("button", { name: "添加选中（1）" }));
  expect(write).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(screen.getByRole("combobox", { name: "主写作模型" }), { key: "ArrowDown" });
  await user.click(await screen.findByRole("option", { name: "发现的模型 · 新服务商" }));
  await user.click(screen.getByRole("button", { name: "保存更改" }));
  const { models } = z.object({ models: clientModel.array() }).parse(write.mock.calls[1]?.[1]);
  expect(write).toHaveBeenNthCalledWith(
    2,
    "/api/model-configuration",
    expect.objectContaining({
      providers: [
        expect.objectContaining({
          id: models[0]?.provider_id,
          name: "新服务商",
          api_key: "key-in-memory",
        }),
      ],
      models: [
        expect.objectContaining({
          model_id: "staged-model",
          discovered_protocol: "anthropic-messages",
          discovered_context_window: 128000,
        }),
      ],
      default_model_id: models[0]?.id,
    }),
  );
});
