import { useEffect, useState } from "react";
import { CheckCircle2, Circle, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Alert, Button, Dialog, EmptyState, Expandable, Select } from "../components/ui";
import { errorText, request } from "../lib/api";
import { catalogStatusSchema, type CatalogStatus, type Model } from "../lib/schema";
import { ModelConfigEditor, modelName, modelParameters } from "./ModelConfigEditor";
import { formatCompactTokens, ModelDiscoveryDialog } from "./ModelDiscoveryDialog";
import type {
  DiscoveryProbe,
  ModelConfiguration,
  ModelForm,
  Preset,
  ProviderForm,
} from "./modelConfiguration";
import { ProviderConfigEditor } from "./ProviderConfigEditor";

type Change = Model["pending_changes"][number];
const usageLabels = {
  default_model_id: "主写作模型",
  background_model_id: "后台轻量模型",
} as const;
const usageKeys = ["default_model_id", "background_model_id"] as const;
const parameterLabels = {
  protocol: "协议",
  context_window: "上下文窗口",
  max_output_tokens: "最大输出",
} as const;

function StatusToggle({
  name,
  enabled,
  disabled,
  onToggle,
}: {
  name: string;
  enabled: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const action = enabled ? "停用" : "启用";
  return (
    <button
      type="button"
      className={`status-circle-btn ${enabled ? "is-enabled" : ""}`}
      aria-label={`${action} ${name}`}
      title={`${enabled ? "已启用" : "已停用"}，点击${action}`}
      disabled={disabled}
      onClick={onToggle}
    >
      {enabled ? <CheckCircle2 size={16} /> : <Circle size={16} />}
    </button>
  );
}

export function ModelSettings({
  configuration,
  presets,
  onReloadModels,
}: {
  configuration: ModelConfiguration;
  presets: Preset[];
  onReloadModels: () => Promise<void>;
}) {
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(null);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [newProviderId, setNewProviderId] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const { providers, models, defaultModels, dirty, saving, saved, error } = configuration;

  useEffect(() => {
    const controller = new AbortController();
    void request("/model-catalog", catalogStatusSchema, { signal: controller.signal })
      .then(setCatalogStatus)
      .catch(() => {
        /* Optional catalog status. */
      });
    return () => controller.abort();
  }, []);

  async function refreshCatalog(): Promise<CatalogStatus | null> {
    setCatalogBusy(true);
    setCatalogError("");
    try {
      const next = await request("/model-catalog/refresh", catalogStatusSchema, { method: "POST" });
      setCatalogStatus(next);
      await onReloadModels();
      return next;
    } catch (failure) {
      setCatalogError(errorText(failure));
      return null;
    } finally {
      setCatalogBusy(false);
    }
  }

  const enabledModels = models.filter(
    (model) =>
      model.enabled &&
      model.model_id.trim() &&
      providers.some((item) => item.id === model.provider_id && item.enabled),
  );
  const options = [
    { value: "none", label: "未设置" },
    ...enabledModels.map((model) => ({
      value: model.id,
      label: configuration.describeModel(model.id),
    })),
  ];
  const missing = (id: string | null) =>
    id !== null && !enabledModels.some((item) => item.id === id);

  function addProvider() {
    const preset =
      presets.find((item) => item.id.toLowerCase().includes("deepseek")) ??
      presets.find((item) => item.id !== "custom") ??
      presets[0];
    setNewProviderId(configuration.addProvider(preset));
  }

  return (
    <div className="settings-measure">
      <div className="settings-model-actions">
        <div className="row spread">
          <span className="flat-row-desc" role="status">
            {saved ? "模型配置已保存" : dirty ? "有未保存的更改" : "模型配置"}
          </span>
          <div className="settings-actions">
            <Button disabled={!dirty || saving} onClick={() => setConfirmDiscard(true)}>
              放弃更改
            </Button>
            <Button
              variant="primary"
              disabled={!dirty || saving || catalogBusy}
              onClick={() => void configuration.save()}
            >
              {saving ? "保存中…" : "保存更改"}
            </Button>
          </div>
        </div>
        <Alert>{error}</Alert>
      </div>
      <section>
        <div className="settings-sec-head">
          <div>
            <h3 className="settings-sec-title">默认模型</h3>
            <p className="settings-sec-sub">
              主写作模型用于对话与创作；后台轻量模型用于生成标题与压缩上下文。
            </p>
          </div>
        </div>
        <div className="settings-grid-2">
          {usageKeys.map((key) => {
            const id = defaultModels[key];
            return (
              <Select
                key={key}
                disabled={saving}
                label={usageLabels[key]}
                value={id ?? "none"}
                onChange={(value) =>
                  configuration.selectDefault(key, value === "none" ? null : value)
                }
                options={
                  id && missing(id)
                    ? [
                        ...options,
                        { value: id, label: `${configuration.describeModel(id)}（不可用）` },
                      ]
                    : options
                }
              />
            );
          })}
        </div>
        {usageKeys.map((key) => {
          const id = defaultModels[key];
          return (
            id &&
            missing(id) && (
              <div className="settings-notice" key={key}>
                <Alert>
                  {usageLabels[key]}「{configuration.describeModel(id)}
                  」已停用或删除，请重新选择或设为「未设置」。
                </Alert>
              </div>
            )
          );
        })}
      </section>
      <div className="settings-sec-head">
        <div className="settings-sec-head-left">
          <h3 className="settings-sec-title">服务商与模型</h3>
          <Button
            variant="link"
            disabled={catalogBusy || saving}
            onClick={() => void refreshCatalog()}
            title="同步云端模型目录以自动识别上下文长度与协议"
          >
            <RefreshCw size={12} className="spin-icon" />
            {catalogBusy ? "同步中…" : catalogStatus?.cached ? "更新目录" : "同步目录"}
          </Button>
        </div>
        <Button disabled={saving} onClick={addProvider}>
          <Plus size={14} /> 添加服务商
        </Button>
      </div>
      <Alert>{catalogError}</Alert>
      {providers.length === 0 && (
        <EmptyState title="尚未接入模型服务">
          点击「添加服务商」接入 DeepSeek、OpenAI 或其他兼容接口，即可开始使用 AI 助手。
        </EmptyState>
      )}
      {providers.map((provider) => (
        <ProviderModels
          key={provider.id}
          provider={provider}
          presets={presets}
          models={models.filter((item) => item.provider_id === provider.id)}
          configuration={configuration}
          initiallyOpen={provider.id === newProviderId}
          catalogStatus={catalogStatus}
          catalogBusy={catalogBusy}
          onRefreshCatalog={refreshCatalog}
        />
      ))}
      <Dialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title="放弃模型配置更改？"
        description="未保存的服务商、模型和默认模型更改将被清除。"
      >
        <div className="dialog-actions">
          <Button onClick={() => setConfirmDiscard(false)}>继续编辑</Button>
          <Button
            tone="danger"
            onClick={() => {
              configuration.discard();
              setConfirmDiscard(false);
            }}
          >
            放弃更改
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

function pendingChanges(model: ModelForm): Change[] {
  const base = model.baseline;
  if (!base) return [];
  const discovery = model.discovery;
  const values = modelParameters(model);
  const previous = base.pending_changes;
  const fields = [
    {
      field: "protocol",
      raw: model.protocol,
      original: base.protocol_mode === "auto" ? "auto" : (base.protocol_override ?? "inherit"),
      current: base.protocol_override,
      source: discovery?.server_protocol,
    },
    {
      field: "context_window",
      raw: model.context_window,
      original: base.context_window?.toString() ?? "",
      current: base.context_window,
      source: discovery?.server_context_window,
    },
    {
      field: "max_output_tokens",
      raw: model.max_output_tokens,
      original: base.max_output_tokens?.toString() ?? "",
      current: base.max_output_tokens,
      source: discovery?.server_max_output_tokens,
    },
  ] as const;
  const pending: Change[] = [];
  for (const { field, raw, original, current, source } of fields) {
    if (raw !== original || current == null) continue;
    const value = values[field];
    const alreadyPending = previous.find((entry) => entry.field === field);
    if (!discovery) {
      if (alreadyPending) pending.push(alreadyPending);
    } else if (value != null && value !== current && value !== base.acknowledged_upstream[field]) {
      pending.push({
        field,
        user_value: current,
        upstream_value: value,
        upstream_source: source != null ? "server" : "catalog",
      });
    }
  }
  return pending;
}

function formatParam(value: string | number) {
  return typeof value === "number" ? value.toLocaleString() : value;
}

function ProviderModels({
  provider,
  presets,
  models,
  configuration,
  initiallyOpen,
  catalogStatus,
  catalogBusy,
  onRefreshCatalog,
}: {
  provider: ProviderForm;
  presets: Preset[];
  models: ModelForm[];
  configuration: ModelConfiguration;
  initiallyOpen: boolean;
  catalogStatus: CatalogStatus | null;
  catalogBusy: boolean;
  onRefreshCatalog: () => Promise<CatalogStatus | null>;
}) {
  const [config, setConfig] = useState(initiallyOpen ? "open" : "unopened");
  const [editing, setEditing] = useState<string | null>(null);
  const [openedModels, setOpenedModels] = useState(new Set<string>());
  const [deleting, setDeleting] = useState<ProviderForm | ModelForm | null>(null);
  const [discovered, setDiscovered] = useState<DiscoveryProbe | null>(null);
  const [discoveryVersion, setDiscoveryVersion] = useState(0);
  const [discovering, setDiscovering] = useState(false);
  const [error, setError] = useState("");
  const { saving } = configuration;
  const busy = saving || discovering;
  const providerName = provider.name.trim() || "未命名服务商";
  const configId = `provider-configuration-${provider.id}`;

  function openModel(id: string) {
    setEditing(id);
    setOpenedModels((items) => (items.has(id) ? items : new Set([...items, id])));
  }

  async function discover() {
    setDiscovering(true);
    setError("");
    try {
      const results = await configuration.discover(provider);
      configuration.updateDiscovered(provider.id, results);
      setDiscovered(results);
      setDiscoveryVersion((version) => version + 1);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setDiscovering(false);
    }
  }

  function confirmDelete() {
    if (!deleting) return;
    if ("model_id" in deleting) configuration.deleteModel(deleting);
    else configuration.deleteProvider(deleting);
    setDeleting(null);
  }

  return (
    <section className={`provider-section ${provider.enabled ? "" : "is-disabled"}`}>
      <div className="provider-head">
        <div className="provider-head-left">
          <StatusToggle
            name={providerName}
            enabled={provider.enabled}
            disabled={busy}
            onToggle={() =>
              configuration.changeProvider(provider.id, { enabled: !provider.enabled })
            }
          />
          <span className="provider-name">{providerName}</span>
          {provider.api_key_configured && (
            <span className="provider-key-mono">{provider.api_key_preview || "已配置密钥"}</span>
          )}
        </div>
        <div className="provider-head-actions">
          <Button variant="link" disabled={busy} onClick={() => void discover()}>
            <RefreshCw size={12} className="spin-icon" /> {discovering ? "发现中…" : "发现模型"}
          </Button>
          <Button
            variant="link"
            disabled={busy}
            onClick={() => openModel(configuration.addModel(provider.id))}
          >
            <Plus size={13} /> 添加
          </Button>
          <Button
            variant="link"
            id={`${configId}-toggle`}
            aria-expanded={config === "open"}
            aria-controls={configId}
            onClick={() => setConfig((value) => (value === "open" ? "closed" : "open"))}
          >
            配置
          </Button>
          <Button
            variant="ghost"
            size="icon"
            tone="danger"
            title="删除服务商"
            aria-label={`删除服务商 ${providerName}`}
            disabled={busy}
            onClick={() => setDeleting(provider)}
          >
            <Trash2 size={14} />
          </Button>
        </div>
      </div>
      <Expandable id={configId} open={config === "open"}>
        {config !== "unopened" && (
          <div className="inline-drawer">
            <ProviderConfigEditor
              provider={provider}
              presets={presets}
              configuration={configuration}
              onCollapse={() => {
                document.getElementById(`${configId}-toggle`)?.focus();
                setConfig("closed");
              }}
            />
          </div>
        )}
      </Expandable>
      <Alert>{error}</Alert>
      <div className="provider-models-list">
        {models.length === 0 && (
          <p className="flat-row-desc settings-model-empty">
            尚无模型，点击「发现模型」或「添加」。
          </p>
        )}
        {models.map((model) => {
          const rowId = model.baseline?.model_id ?? (model.model_id.trim() || "未命名模型");
          const isEditing = editing === model.id;
          const editorId = `model-configuration-${model.id}`;
          const parameters = modelParameters(model);
          const acceptContext = model.resolutions.some(
            (entry) => entry.field === "context_window" && entry.action === "accept",
          );
          const context = acceptContext
            ? parameters.context_window
            : Number(model.context_window) || parameters.context_window;
          const changes = pendingChanges(model);
          return (
            <div key={model.id}>
              <div className={`model-row-a ${model.enabled ? "" : "is-disabled"}`}>
                <StatusToggle
                  name={modelName(model)}
                  enabled={model.enabled}
                  disabled={busy}
                  onToggle={() =>
                    configuration.changeModel(model.id, provider.id, { enabled: !model.enabled })
                  }
                />
                <div className="model-row-a-main">
                  <span className="model-row-a-name">{modelName(model)}</span>
                  <div className="model-row-a-meta">
                    <span>{model.model_id.trim()}</span>
                    {context != null && context > 0 && (
                      <>
                        <span>·</span>
                        <span>上下文 {formatCompactTokens(context)}</span>
                      </>
                    )}
                  </div>
                </div>
                <div className="model-row-a-actions">
                  <Button
                    variant="ghost"
                    size="icon"
                    tone="accent"
                    title="编辑模型"
                    aria-label={`编辑模型 ${rowId}`}
                    id={`${editorId}-toggle`}
                    aria-expanded={isEditing}
                    aria-controls={editorId}
                    onClick={() => {
                      if (isEditing) setEditing(null);
                      else openModel(model.id);
                    }}
                  >
                    <Pencil size={14} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    tone="danger"
                    title="删除模型"
                    aria-label={`删除模型 ${rowId}`}
                    disabled={busy}
                    onClick={() => setDeleting(model)}
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
              </div>
              <Expandable id={editorId} open={isEditing}>
                {openedModels.has(model.id) && (
                  <div className="inline-drawer">
                    <ModelConfigEditor
                      model={model}
                      providerPreset={provider.preset}
                      catalogCached={Boolean(catalogStatus?.cached)}
                      configuration={configuration}
                      onCollapse={() => {
                        document.getElementById(`${editorId}-toggle`)?.focus();
                        setEditing(null);
                      }}
                    />
                  </div>
                )}
              </Expandable>
              {(changes.length > 0 || model.resolutions.length > 0) && (
                <div className="model-upstream-changes">
                  {changes.map((change) => {
                    const applied = model.resolutions.find(
                      (item) =>
                        item.field === change.field &&
                        item.upstream_value === change.upstream_value &&
                        item.upstream_source === change.upstream_source &&
                        item.user_value === change.user_value,
                    );
                    return (
                      <div className="model-upstream-change-row" key={change.field}>
                        <span>
                          {parameterLabels[change.field]}：
                          {change.upstream_source === "server" ? "服务端" : "目录"}已更新为{" "}
                          {formatParam(change.upstream_value)}（当前{" "}
                          {formatParam(change.user_value)}）
                        </span>
                        <div className="settings-actions">
                          {applied ? (
                            <>
                              <span>
                                {applied.action === "accept" ? "将采用最新" : "将保留当前"}
                              </span>
                              <Button
                                variant="link"
                                disabled={busy}
                                onClick={() => configuration.stageResolution(model, change, null)}
                              >
                                撤销
                              </Button>
                            </>
                          ) : (
                            <>
                              <Button
                                variant="link"
                                disabled={busy}
                                onClick={() =>
                                  configuration.stageResolution(model, change, "accept")
                                }
                              >
                                采用最新
                              </Button>
                              <Button
                                variant="link"
                                disabled={busy}
                                onClick={() => configuration.stageResolution(model, change, "keep")}
                              >
                                保留当前
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {model.resolutions
                    .filter((item) => !changes.some((change) => change.field === item.field))
                    .map((item) => (
                      <div className="model-upstream-change-row" key={item.field}>
                        <span>
                          {parameterLabels[item.field]}：上游参数已变化，请撤销先前的选择。
                        </span>
                        <Button
                          variant="link"
                          disabled={busy}
                          onClick={() => configuration.stageResolution(model, item, null)}
                        >
                          撤销
                        </Button>
                      </div>
                    ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {discovered !== null && (
        <ModelDiscoveryDialog
          key={discoveryVersion}
          provider={provider}
          models={models}
          discovered={discovered.models}
          busy={busy}
          catalogStatus={catalogStatus}
          catalogBusy={catalogBusy}
          onRefreshCatalog={onRefreshCatalog}
          onDiscover={discover}
          onClose={() => setDiscovered(null)}
          onImport={(selected) => {
            try {
              configuration.updateDiscovered(provider.id, discovered, selected);
            } catch (failure) {
              setError(errorText(failure));
            }
            setDiscovered(null);
          }}
        />
      )}
      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={deleting && "model_id" in deleting ? "删除模型" : "删除服务商"}
        description={
          deleting && "model_id" in deleting
            ? `从模型配置中移除「${modelName(deleting)}」？保存更改后生效。`
            : `从模型配置中移除「${providerName}」及其模型？保存更改后生效，不影响作品与对话记录。`
        }
      >
        <div className="dialog-actions">
          <Button onClick={() => setDeleting(null)}>取消</Button>
          <Button tone="danger" disabled={busy} onClick={confirmDelete}>
            确认删除
          </Button>
        </div>
      </Dialog>
    </section>
  );
}
