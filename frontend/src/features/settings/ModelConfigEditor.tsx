import { useEffect, useEffectEvent, useState } from "react";
import { z } from "zod";
import { Button, Field, Input, Select, Switch } from "../../components/ui";
import { errorText, request } from "../../lib/api";
import { catalogLookupSchema, protocolSchema, type CatalogLookup } from "../../lib/schema";
import type { ModelConfiguration, ModelForm } from "./modelConfiguration";
import { protocols } from "./ProviderConfigEditor";

export function modelName(model: ModelForm) {
  return model.display_name.trim() || model.model_id.trim() || "未命名模型";
}

export function modelParameters(model: ModelForm) {
  const { discovery, baseline } = model;
  return {
    context_window: discovery
      ? (discovery.server_context_window ?? discovery.context_window)
      : baseline?.upstream_context_window,
    max_output_tokens: discovery
      ? (discovery.server_max_output_tokens ?? discovery.max_output_tokens)
      : baseline?.upstream_max_output_tokens,
    protocol: discovery
      ? (discovery.server_protocol ?? discovery.recommended_protocol)
      : baseline?.upstream_protocol,
  };
}

export function ModelConfigEditor({
  model,
  providerPreset,
  catalogCached,
  configuration,
  onCollapse,
}: {
  model: ModelForm;
  providerPreset: string;
  catalogCached: boolean;
  configuration: ModelConfiguration;
  onCollapse: () => void;
}) {
  const [catalogSuggestion, setCatalogSuggestion] = useState<{
    id: string;
    preset: string;
    value: CatalogLookup;
  } | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupNote, setLookupNote] = useState("");
  const [lookup, setLookup] = useState<{ id: string; preset: string } | null>(null);
  const { changeModel, saving } = configuration;
  const modelId = model.model_id.trim();
  const suggestion =
    catalogSuggestion?.id === modelId && catalogSuggestion.preset === providerPreset
      ? catalogSuggestion.value
      : null;
  const parameters = modelParameters(model);
  const usingLatest = (field: keyof typeof parameters) =>
    model.resolutions.some((entry) => entry.field === field && entry.action === "accept");

  const applyLookup = useEffectEvent(
    (source: NonNullable<typeof lookup>, result: CatalogLookup) => {
      if (source.id !== modelId || source.preset !== providerPreset) return;
      if (!result.found) {
        setLookupNote("目录未收录此型号，可手动填写参数。");
        return;
      }
      if (result.display_name) {
        changeModel(model.id, model.provider_id, (previous) =>
          !previous.display_name.trim() ? { display_name: result.display_name } : {},
        );
      }
      setCatalogSuggestion({ ...source, value: result });
      setLookupNote("已匹配目录参数，留空字段将自动采用推荐值。");
    },
  );

  useEffect(() => {
    if (!lookup) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ model_id: lookup.id, preset: lookup.preset });
    void request(`/model-catalog/lookup?${params.toString()}`, catalogLookupSchema, {
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) applyLookup(lookup, result);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setLookupNote(errorText(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLookupBusy(false);
      });
    return () => controller.abort();
  }, [lookup]);

  const context = parameters.context_window ?? suggestion?.context_window;
  const output = parameters.max_output_tokens ?? suggestion?.max_output_tokens;
  const protocol = parameters.protocol ?? suggestion?.recommended_protocol;
  const change = (fields: Parameters<ModelConfiguration["changeModel"]>[2]) =>
    changeModel(model.id, model.provider_id, fields);

  return (
    <div className="settings-stack">
      <div className="settings-grid-2">
        <Field label="模型 ID" htmlFor={`model-id-${model.id}`}>
          <div className="model-id-row">
            <Input
              id={`model-id-${model.id}`}
              value={model.model_id}
              disabled={saving || !model.isNew}
              onChange={(event) => {
                change({ model_id: event.target.value });
                setLookup(null);
                setLookupBusy(false);
                setLookupNote("");
                setCatalogSuggestion(null);
              }}
              placeholder="例如：deepseek-chat"
            />
            {catalogCached && model.isNew && (
              <Button
                variant="link"
                disabled={saving || lookupBusy || !modelId}
                onClick={() => {
                  setLookupNote("");
                  setLookupBusy(true);
                  setLookup({ id: modelId, preset: providerPreset });
                }}
              >
                {lookupBusy ? "匹配中…" : "自动匹配"}
              </Button>
            )}
          </div>
        </Field>
        <Input
          disabled={saving}
          label="显示名称"
          id={`model-name-${model.id}`}
          value={model.display_name}
          onChange={(event) => change({ display_name: event.target.value })}
          placeholder="留空则显示模型 ID"
        />
      </div>
      {lookupNote && <p className="flat-row-desc">{lookupNote}</p>}
      <div className="settings-grid-2">
        <Input
          disabled={saving}
          label="上下文窗口（可选）"
          inputMode="numeric"
          placeholder={context ? `自动：${context}` : "自动"}
          value={usingLatest("context_window") ? "" : model.context_window}
          onChange={(event) => change({ context_window: event.target.value })}
        />
        <Input
          disabled={saving}
          label="最大输出 tokens（可选）"
          inputMode="numeric"
          placeholder={output ? `自动：${output}` : "自动"}
          value={usingLatest("max_output_tokens") ? "" : model.max_output_tokens}
          onChange={(event) => change({ max_output_tokens: event.target.value })}
        />
      </div>
      <Select
        disabled={saving}
        label="接口协议"
        value={usingLatest("protocol") ? "auto" : model.protocol}
        onChange={(value) =>
          change({
            protocol: z
              .union([z.literal("auto"), z.literal("inherit"), protocolSchema])
              .parse(value),
          })
        }
        options={[
          { value: "auto", label: protocol ? `自动（${protocol}）` : "自动识别" },
          { value: "inherit", label: "继承服务商默认协议" },
          ...protocols,
        ]}
      />
      <div className="switch-row">
        <span>启用此模型</span>
        <Switch
          disabled={saving}
          checked={model.enabled}
          label="启用此模型"
          onCheckedChange={(value) => change({ enabled: value })}
        />
      </div>
      <div className="dialog-actions">
        <Button onClick={onCollapse}>收起</Button>
      </div>
    </div>
  );
}
