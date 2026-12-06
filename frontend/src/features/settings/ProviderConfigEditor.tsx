import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { Button, Expandable, Field, Input, Select, Textarea } from "../../components/ui";
import { protocolSchema } from "../../lib/schema";
import type {
  ModelConfiguration,
  Preset,
  ProviderForm,
  ProviderSecrets,
} from "./modelConfiguration";

export const protocols = protocolSchema.options.map((value) => ({ value, label: value }));

function CredentialField({
  kind,
  provider,
  configuration,
}: {
  kind: keyof ProviderSecrets;
  provider: ProviderForm;
  configuration: ModelConfiguration;
}) {
  const isKey = kind === "apiKey";
  const configured = isKey ? provider.api_key_configured : provider.headers_configured;
  const secret = configuration.getSecrets(provider)[kind];
  const label = isKey ? "API Key" : "自定义请求头";
  const masked = isKey ? provider.api_key_preview || "已配置密钥" : "已配置自定义请求头";
  const removed = isKey ? "保存后将移除密钥" : "保存后将移除自定义请求头";
  const { saving } = configuration;
  const update = (mode: typeof secret.mode, value = "") =>
    configuration.changeSecret(provider.id, kind, { mode, value });

  return (
    <Field label={isKey ? label : `${label}（可选）`}>
      {secret.mode !== "editing" ? (
        <div className="api-key-inline">
          <div className="api-key-inline-preview">
            {secret.mode === "unchanged" ? masked : removed}
          </div>
          {secret.mode === "unchanged" ? (
            <>
              <Button variant="link" disabled={saving} onClick={() => update("editing")}>
                更换
              </Button>
              <Button variant="link" disabled={saving} onClick={() => update("cleared")}>
                移除
              </Button>
            </>
          ) : (
            <Button variant="link" disabled={saving} onClick={() => update("unchanged")}>
              撤销
            </Button>
          )}
        </div>
      ) : (
        <div className={isKey ? "api-key-inline" : "settings-stack settings-stack-tight"}>
          {isKey ? (
            <Input
              disabled={saving}
              type="password"
              autoComplete="new-password"
              aria-label={label}
              placeholder={configured ? "输入新的 API Key…" : "粘贴 API Key…"}
              value={secret.value}
              onChange={(event) => update("editing", event.target.value)}
            />
          ) : (
            <Textarea
              disabled={saving}
              aria-label={label}
              value={secret.value}
              onChange={(event) => update("editing", event.target.value)}
              rows={2}
              placeholder={'{"X-Custom-Header": "value"}'}
              spellCheck={false}
              autoComplete="off"
            />
          )}
          {configured && (
            <div className="row end">
              <Button variant="link" disabled={saving} onClick={() => update("unchanged")}>
                取消更换
              </Button>
            </div>
          )}
        </div>
      )}
    </Field>
  );
}

export function ProviderConfigEditor({
  provider,
  presets,
  configuration,
  onCollapse,
}: {
  provider: ProviderForm;
  presets: Preset[];
  configuration: ModelConfiguration;
  onCollapse: () => void;
}) {
  const [advanced, setAdvanced] = useState(provider.isNew && provider.preset === "custom");
  const advancedId = `provider-advanced-${provider.id}`;
  const { saving, changeProvider } = configuration;

  function choosePreset(value: string) {
    const chosen = presets.find((item) => item.id === value);
    if (!chosen) return;
    changeProvider(provider.id, {
      preset: value,
      base_url: chosen.base_url,
      discovery_url: chosen.discovery_url,
      default_protocol: chosen.default_protocol,
      ...(!provider.nameTouched ? { name: value === "custom" ? "" : chosen.name } : {}),
    });
    if (value === "custom") setAdvanced(true);
  }

  return (
    <div className="settings-form">
      {provider.isNew && presets.length > 0 && (
        <Select
          disabled={saving}
          label="服务预设"
          value={provider.preset}
          onChange={choosePreset}
          options={presets.map((item) => ({ value: item.id, label: item.name }))}
        />
      )}
      <div className="settings-grid-2">
        <Input
          disabled={saving}
          label="名称"
          id={`provider-name-${provider.id}`}
          value={provider.name}
          onChange={(event) =>
            changeProvider(provider.id, {
              name: event.target.value,
              ...(provider.isNew ? { nameTouched: true } : {}),
            })
          }
          placeholder="例如：DeepSeek"
        />
        <CredentialField kind="apiKey" provider={provider} configuration={configuration} />
      </div>
      <div className="settings-stack settings-stack-tight">
        <button
          type="button"
          className="disclosure-toggle"
          aria-expanded={advanced}
          aria-controls={advancedId}
          onClick={() => setAdvanced((value) => !value)}
        >
          <ChevronRight size={14} className={`disclosure-chevron ${advanced ? "is-open" : ""}`} />
          <span>高级连接选项</span>
        </button>
        <Expandable id={advancedId} open={advanced}>
          <div className="settings-stack">
            <div className="settings-grid-2">
              <Input
                disabled={saving}
                label="API 地址"
                type="url"
                value={provider.base_url}
                onChange={(event) => changeProvider(provider.id, { base_url: event.target.value })}
                placeholder="https://…/v1"
              />
              <Select
                disabled={saving}
                label="接口协议"
                value={provider.default_protocol}
                onChange={(value) =>
                  changeProvider(provider.id, { default_protocol: protocolSchema.parse(value) })
                }
                options={protocols}
              />
            </div>
            <Input
              disabled={saving}
              label="模型发现地址（可选）"
              type="url"
              value={provider.discovery_url}
              onChange={(event) =>
                changeProvider(provider.id, { discovery_url: event.target.value })
              }
              placeholder="留空则默认使用 API 地址 /models"
            />
            <CredentialField kind="headers" provider={provider} configuration={configuration} />
          </div>
        </Expandable>
      </div>
      <div className="dialog-actions">
        <Button onClick={onCollapse}>收起</Button>
      </div>
    </div>
  );
}
