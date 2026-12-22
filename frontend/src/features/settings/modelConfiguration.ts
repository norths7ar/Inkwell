import { useRef, useState } from "react";
import { z } from "zod";
import { ApiError, errorText, request } from "../../lib/api";
import { clientId } from "../../lib/clientId";
import {
  discoveredSchema,
  modelSchema,
  presetSchema,
  protocolSchema,
  providerSchema,
  settingsSchema,
  upstreamChangeSchema,
  type Model,
  type Provider,
} from "../../lib/schema";
import { useSettingsDraft } from "./settingsDrafts";

export type Preset = z.infer<typeof presetSchema>;
export type Discovered = z.infer<typeof discoveredSchema>;
export type DiscoveryProbe = { generation: number; models: Discovered[] };
export type GlobalSettings = z.infer<typeof settingsSchema>;
type Change = Model["pending_changes"][number];

const providerFieldsSchema = providerSchema.pick({
  name: true,
  preset: true,
  base_url: true,
  discovery_url: true,
  default_protocol: true,
  enabled: true,
});
const providerPatchSchema = providerFieldsSchema.partial();
const connectionFields = ["preset", "base_url", "discovery_url", "default_protocol"] as const;
const modelFieldsSchema = z.object({
  model_id: z.string(),
  display_name: z.string(),
  protocol: z.union([z.literal("auto"), z.literal("inherit"), protocolSchema]),
  context_window: z.string(),
  max_output_tokens: z.string(),
  enabled: z.boolean(),
});
const resolutionSchema = upstreamChangeSchema.extend({ action: z.enum(["accept", "keep"]) });
const providerDraftSchema = providerFieldsSchema
  .partial()
  .extend({ created: z.literal(true).optional(), nameTouched: z.boolean().optional() });
const modelDraftSchema = modelFieldsSchema.partial().extend({
  created: z.literal(true).optional(),
  discovery: discoveredSchema.optional(),
  resolutions: resolutionSchema.array().optional(),
});
const defaultsSchema = settingsSchema.pick({ default_model_id: true, background_model_id: true });
const modelDraftsSchema = z.object({
  providers: z.record(z.string(), providerDraftSchema),
  models: z.record(z.string(), modelDraftSchema.extend({ provider_id: z.string() })),
  deletedProviders: z.array(z.string()),
  deletedModels: z.array(z.string()),
  defaults: defaultsSchema.partial(),
});
const emptyDrafts: z.infer<typeof modelDraftsSchema> = {
  providers: {},
  models: {},
  deletedProviders: [],
  deletedModels: [],
  defaults: {},
};

type ProviderFields = z.infer<typeof providerFieldsSchema>;
type ModelFields = z.infer<typeof modelFieldsSchema>;
type Defaults = z.infer<typeof defaultsSchema>;
type ModelDraft = z.infer<typeof modelDraftSchema>;
type Resolution = z.infer<typeof resolutionSchema>;
export type ProviderForm = Provider & { isNew: boolean; nameTouched: boolean };
export type ModelForm = ModelFields & {
  id: string;
  provider_id: string;
  isNew: boolean;
  baseline: Model | undefined;
  discovery: Discovered | undefined;
  resolutions: Resolution[];
};

type SecretField = { mode: "unchanged" | "editing" | "cleared"; value: string };
export type ProviderSecrets = { apiKey: SecretField; headers: SecretField };
type Secrets = Record<string, Partial<ProviderSecrets>>;

export const configurationSchema = z.object({
  providers: providerSchema.array(),
  models: modelSchema.array(),
  settings: settingsSchema,
});
type Configuration = z.infer<typeof configurationSchema>;

function fieldsForModel(model?: Model): ModelFields {
  return {
    model_id: model?.model_id ?? "",
    display_name: model?.display_name ?? "",
    protocol:
      model?.protocol_mode === "auto"
        ? "auto"
        : (model?.protocol_override ?? (model ? "inherit" : "auto")),
    context_window: model?.context_window?.toString() ?? "",
    max_output_tokens: model?.max_output_tokens?.toString() ?? "",
    enabled: model?.enabled ?? true,
  };
}

function emptyProvider(id: string, preset?: Preset): Provider {
  return {
    id,
    name: preset && preset.id !== "custom" ? preset.name : "",
    preset: preset?.id ?? "custom",
    base_url: preset?.base_url ?? "",
    discovery_url: preset?.discovery_url ?? "",
    default_protocol: preset?.default_protocol ?? "openai-chat",
    enabled: true,
    api_key_configured: false,
    headers_configured: false,
  };
}

function delta<T extends object>(fields: Partial<T>, baseline: T): Partial<T> {
  const result = { ...fields };
  for (const key in result) if (result[key] === baseline[key]) delete result[key];
  return result;
}

function without<T>(map: Record<string, T>, id: string) {
  const next = { ...map };
  delete next[id];
  return next;
}

function providerSecrets(provider: Provider, changes?: Partial<ProviderSecrets>): ProviderSecrets {
  return {
    apiKey: changes?.apiKey ?? {
      mode: provider.api_key_configured ? "unchanged" : "editing",
      value: "",
    },
    headers: changes?.headers ?? {
      mode: provider.headers_configured ? "unchanged" : "editing",
      value: "",
    },
  };
}

function secretsChanged(changes?: Partial<ProviderSecrets>) {
  const { apiKey, headers } = changes ?? {};
  return (
    apiKey?.mode === "cleared" ||
    (apiKey?.mode === "editing" && Boolean(apiKey.value)) ||
    headers?.mode === "cleared" ||
    (headers?.mode === "editing" && Boolean(headers.value.trim()))
  );
}

function providerInput(
  provider: Provider,
  secrets: ProviderSecrets,
  patch: Partial<ProviderFields> = provider,
) {
  const fields = providerPatchSchema.parse(patch);
  const name = fields.name?.trim();
  const base_url = fields.base_url?.trim();
  const discovery_url = fields.discovery_url?.trim();
  const label = provider.name.trim() || "未命名服务商";
  if (name === "") throw new Error("请填写服务商名称。");
  if (base_url === "") throw new Error(`请填写「${label}」的 API 地址。`);
  const validHttpUrl = (value: string) => /^https?:\/\//i.test(value) && URL.canParse(value);
  if (base_url !== undefined && !validHttpUrl(base_url))
    throw new Error(`「${label}」的 API 地址应为有效的 HTTP 或 HTTPS 地址。`);
  if (discovery_url && !validHttpUrl(discovery_url)) {
    throw new Error(`「${label}」的模型发现地址应为有效的 HTTP 或 HTTPS 地址。`);
  }

  const { apiKey, headers } = secrets;
  let headersValue: Record<string, string> | undefined;
  if (headers.mode === "cleared") {
    headersValue = {};
  } else if (headers.mode === "editing" && headers.value.trim()) {
    try {
      headersValue = z.record(z.string(), z.string()).parse(JSON.parse(headers.value));
    } catch {
      throw new Error(`「${label}」的自定义请求头必须是 JSON 对象，且每个值都是文本。`);
    }
  }

  return {
    ...fields,
    name,
    base_url,
    discovery_url,
    ...(apiKey.mode === "cleared"
      ? { api_key: "" }
      : apiKey.mode === "editing" && apiKey.value
        ? { api_key: apiKey.value }
        : {}),
    ...(headersValue === undefined ? {} : { headers: headersValue }),
  };
}

function discoveryFields(item?: Discovered) {
  return item
    ? {
        discovered_protocol: item.server_protocol,
        discovered_context_window: item.server_context_window,
        discovered_max_output_tokens: item.server_max_output_tokens,
      }
    : {};
}

function modelInput(model: ModelForm, draft: ModelDraft) {
  const model_id = model.baseline?.model_id ?? model.model_id.trim();
  if (!model_id) throw new Error("请填写新模型的模型 ID，或删除未完成的模型。");
  const label = model.display_name.trim() || model_id;

  function positive(value: string) {
    if (!value.trim()) return null;
    const parsed = z.number().int().positive().safeParse(Number(value));
    if (!parsed.success)
      throw new Error(`「${label}」的上下文窗口与最大输出应为正整数，或留空自动采用推荐值。`);
    return parsed.data;
  }

  const { protocol } = model;
  const protocolFields =
    protocol === "auto" || protocol === "inherit"
      ? { protocol_mode: protocol, protocol_override: null }
      : { protocol_mode: "override", protocol_override: protocol };
  return {
    id: model.id,
    provider_id: model.provider_id,
    model_id,
    ...(model.isNew || draft.display_name !== undefined ? { display_name: label } : {}),
    ...(model.isNew || draft.protocol !== undefined ? protocolFields : {}),
    ...(model.isNew || draft.context_window !== undefined
      ? { context_window: positive(model.context_window) }
      : {}),
    ...(model.isNew || draft.max_output_tokens !== undefined
      ? { max_output_tokens: positive(model.max_output_tokens) }
      : {}),
    ...(model.isNew || draft.enabled !== undefined ? { enabled: model.enabled } : {}),
    ...discoveryFields(draft.discovery),
    ...(model.resolutions.length > 0
      ? {
          resolutions: model.resolutions.map(
            ({ field, action, upstream_value, upstream_source, user_value }) => ({
              field,
              action,
              expected_upstream_value: upstream_value,
              expected_upstream_source: upstream_source,
              expected_user_value: user_value,
            }),
          ),
        }
      : {}),
  };
}

export function useModelConfiguration({
  baseline,
  onSaved,
  onReloadModels,
}: {
  baseline: Configuration | null;
  onSaved: (value: Configuration) => void;
  onReloadModels: () => Promise<void>;
}) {
  const [drafts, setDrafts, storageFailed] = useSettingsDraft(
    "inkwell:model-configuration-draft:v1",
    modelDraftsSchema,
    emptyDrafts,
  );
  const [secrets, setSecrets] = useState<Secrets>({});
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const connectionGeneration = useRef(0);
  const changedConnection = useRef(new Map<string, number>());
  const [error, setError] = useState("");
  const [showValidation, setShowValidation] = useState(false);
  const [saved, setSaved] = useState(false);
  const savedProviders = baseline?.providers ?? [];
  const savedModels = baseline?.models ?? [];

  const providers: ProviderForm[] = [
    ...savedProviders
      .filter(({ id }) => !drafts.deletedProviders.includes(id))
      .map((item) => ({
        ...item,
        ...providerPatchSchema.parse(drafts.providers[item.id] ?? {}),
        isNew: false,
        nameTouched: true,
      })),
    ...Object.entries(drafts.providers)
      .filter(([id, entry]) => entry.created && !savedProviders.some((item) => item.id === id))
      .map(([id, entry]) => ({
        ...emptyProvider(id),
        ...providerPatchSchema.parse(entry),
        isNew: true,
        nameTouched: entry.nameTouched ?? false,
      })),
  ];
  const providerIds = new Set(providers.map(({ id }) => id));
  const models: ModelForm[] = [];
  for (const item of savedModels) {
    if (!providerIds.has(item.provider_id) || drafts.deletedModels.includes(item.id)) continue;
    const draft = drafts.models[item.id];
    models.push({
      ...fieldsForModel(item),
      ...modelFieldsSchema.partial().parse(draft ?? {}),
      id: item.id,
      provider_id: item.provider_id,
      isNew: false,
      baseline: item,
      discovery: draft?.discovery,
      resolutions: draft?.resolutions ?? [],
    });
  }
  for (const [id, draft] of Object.entries(drafts.models)) {
    if (
      !draft.created ||
      !providerIds.has(draft.provider_id) ||
      savedModels.some((item) => item.id === id)
    )
      continue;
    models.push({
      ...fieldsForModel(),
      ...modelFieldsSchema.partial().parse(draft),
      id,
      provider_id: draft.provider_id,
      isNew: true,
      baseline: undefined,
      discovery: draft.discovery,
      resolutions: draft.resolutions ?? [],
    });
  }

  const defaultModels: Defaults = {
    default_model_id: baseline?.settings.default_model_id ?? null,
    background_model_id: baseline?.settings.background_model_id ?? null,
    ...drafts.defaults,
  };
  const ordinaryDirty =
    Object.keys(drafts.providers).length > 0 ||
    Object.keys(drafts.models).length > 0 ||
    drafts.deletedProviders.length > 0 ||
    drafts.deletedModels.length > 0 ||
    Object.keys(drafts.defaults).length > 0;
  const secretDirty = Object.values(secrets).some(secretsChanged);
  const dirty = ordinaryDirty || secretDirty;
  if (!dirty && (showValidation || error)) {
    setShowValidation(false);
    setError("");
  }

  function getSecrets(provider: Provider) {
    return providerSecrets(provider, secrets[provider.id]);
  }

  function describeModel(id: string) {
    const draft = models.find((item) => item.id === id);
    const model = draft ?? savedModels.find((item) => item.id === id);
    if (!model) return "未知模型";
    const provider =
      providers.find((item) => item.id === model.provider_id) ??
      savedProviders.find((item) => item.id === model.provider_id);
    return `${model.display_name.trim() || model.model_id.trim() || "未命名模型"} · ${provider?.name.trim() || "未知服务商"}`;
  }

  function invalidateDiscovery(providerId: string) {
    changedConnection.current.set(providerId, ++connectionGeneration.current);
    setDrafts((current) => {
      let models = current.models;
      for (const [id, item] of Object.entries(current.models)) {
        if (item.provider_id !== providerId || !item.discovery) continue;
        const { provider_id, ...fields } = item;
        delete fields.discovery;
        delete fields.resolutions;
        models = Object.keys(fields).length
          ? { ...models, [id]: { ...fields, provider_id } }
          : without(models, id);
      }
      return models === current.models ? current : { ...current, models };
    });
  }

  function changeSecret(id: string, key: keyof ProviderSecrets, value: SecretField) {
    if (savingRef.current) return;
    const previous = secrets[id]?.[key];
    if (previous?.value || previous?.mode === "cleared" || value.value || value.mode === "cleared")
      invalidateDiscovery(id);
    setSaved(false);
    setSecrets((current) => ({ ...current, [id]: { ...current[id], [key]: value } }));
  }

  function changeProvider(id: string, fields: Partial<ProviderFields> & { nameTouched?: boolean }) {
    if (savingRef.current) return;
    if (connectionFields.some((field) => fields[field] !== undefined)) invalidateDiscovery(id);
    setSaved(false);
    const original = savedProviders.find((item) => item.id === id);
    setDrafts((current) => {
      const previous = current.providers[id];
      const next = { ...previous, ...fields };
      const changed = original ? delta(next, original) : next;
      return {
        ...current,
        providers: Object.keys(changed).length
          ? { ...current.providers, [id]: changed }
          : without(current.providers, id),
      };
    });
  }

  function addProvider(preset?: Preset) {
    const id = clientId();
    const provider = emptyProvider(id, preset);
    setSaved(false);
    setDrafts((current) => ({
      ...current,
      providers: {
        ...current.providers,
        [id]: { ...providerFieldsSchema.parse(provider), created: true },
      },
    }));
    return id;
  }

  function deleteProvider(provider: ProviderForm) {
    invalidateDiscovery(provider.id);
    setSaved(false);
    setSecrets((current) => without(current, provider.id));
    setDrafts((current) => ({
      ...current,
      providers: without(current.providers, provider.id),
      models: Object.fromEntries(
        Object.entries(current.models).filter(([, model]) => model.provider_id !== provider.id),
      ),
      deletedProviders: provider.isNew
        ? current.deletedProviders
        : [...current.deletedProviders, provider.id],
      deletedModels: current.deletedModels.filter(
        (id) => savedModels.find((item) => item.id === id)?.provider_id !== provider.id,
      ),
      defaults: Object.fromEntries(
        Object.entries(current.defaults).filter(
          ([, id]) => !models.some((item) => item.id === id && item.provider_id === provider.id),
        ),
      ),
    }));
  }

  function changeModel(
    id: string,
    providerId: string,
    fields: Partial<ModelFields> | ((previous: ModelFields) => Partial<ModelFields>),
  ) {
    if (savingRef.current) return;
    setSaved(false);
    const original = fieldsForModel(savedModels.find((item) => item.id === id));
    setDrafts((current) => {
      if (current.deletedModels.includes(id) || current.deletedProviders.includes(providerId))
        return current;
      const previous = current.models[id];
      if (!previous?.created && !savedModels.some((item) => item.id === id)) return current;
      const priorFields = { ...original, ...modelFieldsSchema.partial().parse(previous ?? {}) };
      const patch = typeof fields === "function" ? fields(priorFields) : fields;
      const changedId =
        patch.model_id !== undefined && patch.model_id.trim() !== priorFields.model_id.trim();
      const changed = delta(
        { ...modelFieldsSchema.partial().parse(previous ?? {}), ...patch },
        original,
      );
      const resolutions = previous?.resolutions?.filter(({ field }) => !(field in patch));
      const next = {
        ...changed,
        ...(previous?.created ? { created: previous.created } : {}),
        ...(!changedId && previous?.discovery ? { discovery: previous.discovery } : {}),
        ...(!changedId && resolutions?.length ? { resolutions } : {}),
      };
      return {
        ...current,
        models:
          Object.keys(next).length > 0
            ? { ...current.models, [id]: { ...next, provider_id: providerId } }
            : without(current.models, id),
      };
    });
  }

  function addModel(providerId: string) {
    const id = clientId();
    setSaved(false);
    setDrafts((current) => ({
      ...current,
      models: { ...current.models, [id]: { provider_id: providerId, created: true } },
    }));
    return id;
  }

  function deleteModel(model: ModelForm) {
    setSaved(false);
    setDrafts((current) => ({
      ...current,
      models: without(current.models, model.id),
      deletedModels: model.isNew ? current.deletedModels : [...current.deletedModels, model.id],
      defaults: Object.fromEntries(
        Object.entries(current.defaults).filter(([, id]) => id !== model.id),
      ),
    }));
  }

  function selectDefault(key: keyof Defaults, id: string | null) {
    setSaved(false);
    setDrafts((current) => ({
      ...current,
      defaults: delta({ ...current.defaults, [key]: id }, defaultsSchema.parse(baseline?.settings)),
    }));
  }

  function stageResolution(model: ModelForm, change: Change, action: Resolution["action"] | null) {
    setSaved(false);
    setDrafts((current) => {
      const previous = current.models[model.id];
      const { provider_id = model.provider_id, resolutions = [], ...fields } = previous ?? {};
      const next = resolutions.filter((item) => item.field !== change.field);
      if (action) next.push({ ...change, action });
      return {
        ...current,
        models:
          next.length || Object.keys(fields).length
            ? {
                ...current.models,
                [model.id]: {
                  ...fields,
                  provider_id,
                  ...(next.length ? { resolutions: next } : {}),
                },
              }
            : without(current.models, model.id),
      };
    });
  }

  async function discover(provider: ProviderForm) {
    const generation = changedConnection.current.get(provider.id) ?? 0;
    const models = await request("/provider-discovery", discoveredSchema.array(), {
      method: "POST",
      body: {
        ...providerInput(
          { ...provider, name: provider.name.trim() || "未命名服务商" },
          getSecrets(provider),
        ),
        ...(!provider.isNew ? { id: provider.id } : {}),
      },
    });
    return { generation, models };
  }

  function updateDiscovered(
    providerId: string,
    probe: DiscoveryProbe,
    selected: readonly string[] = [],
  ) {
    if (probe.generation !== (changedConnection.current.get(providerId) ?? 0)) {
      throw new Error("连接配置已更改，请重新发现模型。");
    }
    if (savingRef.current) throw new Error("模型配置正在保存，请完成后重新发现模型。");
    const available = new Map(
      probe.models.filter((item) => item.supported).map((item) => [item.model_id, item]),
    );
    const existing = models.filter((item) => item.provider_id === providerId);
    const changes = new Map<string, Discovered>();
    const added = new Set<string>();
    for (const model of existing) {
      const modelId = model.baseline?.model_id ?? model.model_id.trim();
      const discovery = available.get(modelId);
      if (!discovery) continue;
      available.delete(modelId);
      const stored = model.baseline;
      const protocol =
        stored?.upstream_protocol_source === "server" ? stored.upstream_protocol : null;
      const context =
        stored?.upstream_context_window_source === "server" ? stored.upstream_context_window : null;
      const output =
        stored?.upstream_max_output_tokens_source === "server"
          ? stored.upstream_max_output_tokens
          : null;
      if (
        discovery.server_protocol !== protocol ||
        discovery.server_context_window !== context ||
        discovery.server_max_output_tokens !== output ||
        model.discovery
      ) {
        changes.set(model.id, discovery);
      }
    }
    for (const id of selected) {
      const discovery = available.get(id);
      if (!discovery) continue;
      const draftId = clientId();
      changes.set(draftId, discovery);
      added.add(draftId);
    }
    if (changes.size > 0) {
      setSaved(false);
      setDrafts((current) => {
        if (
          current.deletedProviders.includes(providerId) ||
          (!savedProviders.some((item) => item.id === providerId) &&
            !current.providers[providerId]?.created)
        )
          return current;
        const next = { ...current.models };
        for (const [id, discovery] of changes) {
          if (current.deletedModels.includes(id)) continue;
          if (added.has(id)) {
            next[id] = {
              provider_id: providerId,
              created: true,
              model_id: discovery.model_id,
              display_name: discovery.display_name,
              discovery,
            };
          } else if (
            (savedModels.find((item) => item.id === id)?.model_id ??
              current.models[id]?.model_id?.trim()) === discovery.model_id
          ) {
            next[id] = { ...next[id], provider_id: providerId, discovery };
          }
        }
        return { ...current, models: next };
      });
    }
  }

  function discard() {
    if (savingRef.current) return;
    for (const provider of providers)
      changedConnection.current.set(provider.id, ++connectionGeneration.current);
    setDrafts(emptyDrafts);
    setSecrets({});
    setSaved(false);
    setError("");
    setShowValidation(false);
  }

  function prepareChanges() {
    try {
      const enabled = new Set(
        models
          .filter(
            (model) =>
              model.enabled &&
              model.model_id.trim() &&
              providers.some((provider) => provider.id === model.provider_id && provider.enabled),
          )
          .map(({ id }) => id),
      );
      for (const [key, label] of [
        ["default_model_id", "主写作模型"],
        ["background_model_id", "后台轻量模型"],
      ] as const) {
        const id = defaultModels[key];
        if (id !== null && !enabled.has(id))
          throw new Error(
            `${label}「${describeModel(id)}」已停用或删除，请重新选择或设为「未设置」。`,
          );
      }
      if (
        [
          ...Object.keys(drafts.providers),
          ...Object.keys(secrets).filter((id) => secretsChanged(secrets[id])),
        ].some((id) => !providerIds.has(id)) ||
        Object.keys(drafts.models).some((id) => !models.some((model) => model.id === id))
      ) {
        throw new Error("有服务商或模型已在其他地方删除。请放弃本次模型更改后重试。");
      }
      return {
        body: {
          providers: providers
            .filter(
              (provider) => drafts.providers[provider.id] || secretsChanged(secrets[provider.id]),
            )
            .map((provider) => ({
              id: provider.id,
              ...providerInput(
                provider,
                getSecrets(provider),
                provider.isNew ? provider : (drafts.providers[provider.id] ?? {}),
              ),
            })),
          models: models.flatMap((model) => {
            const draft = drafts.models[model.id];
            return draft ? [modelInput(model, draft)] : [];
          }),
          deleted_provider_ids: drafts.deletedProviders,
          deleted_model_ids: drafts.deletedModels,
          ...drafts.defaults,
        },
        error: "",
      };
    } catch (failure) {
      return { body: null, error: errorText(failure) };
    }
  }

  async function save() {
    if (!dirty || !baseline || savingRef.current) return;
    setError("");
    setSaved(false);
    const { body } = prepareChanges();
    setShowValidation(!body);
    if (!body) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const next = await request("/model-configuration", configurationSchema, {
        method: "POST",
        body,
      });
      onSaved(next);
      setDrafts(emptyDrafts);
      setSecrets({});
      setSaved(true);
    } catch (failure) {
      setError(errorText(failure));
      if (failure instanceof ApiError && failure.status === 409) await onReloadModels();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return {
    providers,
    models,
    defaultModels,
    dirty,
    saving,
    error: showValidation ? prepareChanges().error : error,
    saved,
    atRisk: secretDirty || (storageFailed && ordinaryDirty),
    getSecrets,
    describeModel,
    changeSecret,
    changeProvider,
    addProvider,
    deleteProvider,
    changeModel,
    addModel,
    deleteModel,
    selectDefault,
    stageResolution,
    discover,
    updateDiscovered,
    discard,
    save,
  };
}

export type ModelConfiguration = ReturnType<typeof useModelConfiguration>;
