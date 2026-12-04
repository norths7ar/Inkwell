import { flushCreativeDocuments } from "../lib/documentSaving";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { z } from "zod";
import {
  Cable,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  Copy,
  Download,
  HardDrive,
  MessageSquareCode,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Trash2,
  Type,
  Upload,
  X,
} from "lucide-react";
import {
  Alert,
  Badge,
  Button,
  Dialog,
  EmptyState,
  Field,
  Input,
  Select,
  Switch,
  Textarea,
} from "../components/ui";
import { ApiError, errorText, remove, request, upload } from "../lib/api";
import {
  DEFAULT_EDITOR_PREFS,
  loadEditorPrefs,
  saveEditorPrefs,
  useEditorModeShortcut,
  useEditorPrefs,
  type EditorPrefs,
} from "../lib/editorPrefs";
import {
  backupRecordSchema,
  bookSchema,
  catalogLookupSchema,
  catalogStatusSchema,
  discoveredSchema,
  modelSchema,
  presetSchema,
  promptSchema,
  protocolSchema,
  providerSchema,
  settingsSchema,
  systemStatusSchema,
  type BackupRecord,
  type Book,
  type CatalogLookup,
  type CatalogStatus,
  type Model,
  type Provider,
  type SystemStatus,
} from "../lib/schema";
import { modelLabel } from "../lib/modelLabels";
import "./settings.css";

type Preset = z.infer<typeof presetSchema>;
type Prompt = z.infer<typeof promptSchema>;
type GlobalSettings = z.infer<typeof settingsSchema>;
type Discovered = z.infer<typeof discoveredSchema>;
type SectionId = "editor" | "rules" | "prompts" | "models" | "data";
type SecretMode = "unchanged" | "editing" | "cleared";

const protocols = protocolSchema.options.map((value) => ({ value, label: value }));

const modeMeta = [
  {
    value: "discuss",
    label: "讨论",
    fullLabel: "讨论模式",
    toolsHint: "适合头脑风暴与梳理设定：可阅读正文与设定，可提交设定修改建议，不会改写章节正文。",
  },
  {
    value: "write",
    label: "写作",
    fullLabel: "写作模式",
    toolsHint: "适合正文起草与润色：可阅读全书资料，修改正文或设定均进入待审区由你确认。",
  },
  {
    value: "review",
    label: "审阅",
    fullLabel: "审阅模式",
    toolsHint: "适合校对与伏笔核查：严格只读全部章节与设定，不会提出或写入任何修改。",
  },
] as const;

const sections: readonly {
  value: SectionId;
  label: string;
  group: "writing" | "system";
  icon: typeof Cable;
}[] = [
  { value: "editor", label: "编辑与阅读", group: "writing", icon: Type },
  { value: "rules", label: "写作规则", group: "writing", icon: ScrollText },
  { value: "prompts", label: "写作模式", group: "writing", icon: MessageSquareCode },
  { value: "models", label: "模型配置", group: "system", icon: Cable },
  { value: "data", label: "数据与备份", group: "system", icon: HardDrive },
];

function isDefaultEditorPrefs(prefs: EditorPrefs): boolean {
  return (
    prefs.mode === DEFAULT_EDITOR_PREFS.mode &&
    prefs.fontFamily === DEFAULT_EDITOR_PREFS.fontFamily &&
    prefs.customFont.trim() === DEFAULT_EDITOR_PREFS.customFont &&
    prefs.fontSize === DEFAULT_EDITOR_PREFS.fontSize &&
    prefs.lineHeight === DEFAULT_EDITOR_PREFS.lineHeight &&
    prefs.maxWidth === DEFAULT_EDITOR_PREFS.maxWidth
  );
}

function useDirtyStatus(dirty: boolean, onChange?: (dirty: boolean) => void) {
  const report = useEffectEvent((value: boolean) => onChange?.(value));
  useEffect(() => {
    report(dirty);
    return () => report(false);
  }, [dirty]);
}

export function Settings({
  open,
  onOpenChange,
  onSaved,
  activeBook,
  books,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  activeBook?: Book | null;
  books?: Book[];
}) {
  useEditorModeShortcut(open);
  const [hasUnsaved, setHasUnsaved] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next && hasUnsaved) {
        setConfirmLeave(true);
        return;
      }
      if (!next) {
        setHasUnsaved(false);
        setConfirmLeave(false);
      }
      onOpenChange(next);
    },
    [hasUnsaved, onOpenChange],
  );

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={handleOpenChange}
        title="设置"
        hideHeader
        className="settings-dialog"
        wide
      >
        {open && (
          <SettingsContent
            onSaved={onSaved}
            onRequestClose={() => handleOpenChange(false)}
            onDirtyChange={setHasUnsaved}
            activeBook={activeBook ?? null}
            books={books ?? (activeBook ? [activeBook] : [])}
          />
        )}
      </Dialog>

      <Dialog
        open={confirmLeave}
        onOpenChange={setConfirmLeave}
        title="放弃未保存的修改？"
        description="当前页面有尚未保存的更改，关闭设置后将丢失这些内容。"
      >
        <div className="dialog-actions">
          <Button onClick={() => setConfirmLeave(false)}>继续编辑</Button>
          <Button
            variant="danger"
            onClick={() => {
              setConfirmLeave(false);
              setHasUnsaved(false);
              onOpenChange(false);
            }}
          >
            放弃并关闭
          </Button>
        </div>
      </Dialog>
    </>
  );
}

function SettingsContent({
  onSaved,
  onRequestClose,
  onDirtyChange,
  activeBook,
  books,
}: {
  onSaved: () => void;
  onRequestClose: () => void;
  onDirtyChange: (dirty: boolean) => void;
  activeBook: Book | null;
  books: Book[];
}) {
  const [tab, setTab] = useState<SectionId | null>(null);
  const userPickedTabRef = useRef(false);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [settings, setSettings] = useState<GlobalSettings | null>(null);
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [deletingProvider, setDeletingProvider] = useState<Provider | null>(null);
  const [busy, setBusy] = useState(false);

  const [tabDirty, setTabDirty] = useState(false);
  const [pendingTab, setPendingTab] = useState<SectionId | null>(null);

  const editorPrefs = useEditorPrefs();
  const [undoEditorPrefs, setUndoEditorPrefs] = useState<EditorPrefs | null>(null);
  const editorIsDefault = isDefaultEditorPrefs(editorPrefs);

  const handleDirty = useCallback(
    (dirty: boolean) => {
      setTabDirty(dirty);
      onDirtyChange(dirty);
    },
    [onDirtyChange],
  );

  useEffect(() => {
    return () => {
      onDirtyChange(false);
    };
  }, [onDirtyChange]);

  useEffect(() => {
    let disposed = false;
    Promise.all([
      request("/providers", providerSchema.array()),
      request("/models", modelSchema.array()),
      request("/provider-presets", presetSchema.array()),
      request("/settings", settingsSchema),
      request("/settings/prompts", promptSchema.array()),
    ])
      .then(([nextProviders, nextModels, nextPresets, nextSettings, nextPrompts]) => {
        if (disposed) return;
        setProviders(nextProviders);
        setModels(nextModels);
        setPresets(nextPresets);
        setSettings(nextSettings);
        setPrompts(nextPrompts);
        const hasAnyEnabled = nextModels.some(
          (m) => m.enabled && nextProviders.some((p) => p.id === m.provider_id && p.enabled),
        );
        if (!userPickedTabRef.current) {
          setTab(hasAnyEnabled ? "editor" : "models");
        }
        setLoading(false);
      })
      .catch((failure: unknown) => {
        if (!disposed) {
          setError(errorText(failure));
          setTab("editor");
          setLoading(false);
        }
      });
    return () => {
      disposed = true;
    };
  }, []);

  function switchTab(next: SectionId) {
    if (next === tab) return;
    if (tabDirty) {
      setPendingTab(next);
      return;
    }
    userPickedTabRef.current = true;
    setTab(next);
    setUndoEditorPrefs(null);
  }

  function confirmSwitchTab() {
    if (!pendingTab) return;
    const target = pendingTab;
    setPendingTab(null);
    handleDirty(false);
    userPickedTabRef.current = true;
    setTab(target);
    setUndoEditorPrefs(null);
  }

  function providerSaved(provider: Provider) {
    setProviders((items) => {
      const exists = items.some((item) => item.id === provider.id);
      return exists
        ? items.map((item) => (item.id === provider.id ? provider : item))
        : [...items, provider];
    });
    onSaved();
  }

  function modelSaved(model: Model) {
    setModels((items) => {
      const exists = items.some((item) => item.id === model.id);
      return exists
        ? items.map((item) => (item.id === model.id ? model : item))
        : [...items, model];
    });
    onSaved();
  }

  async function reloadModels() {
    try {
      const next = await request("/models", modelSchema.array());
      setModels(next);
      onSaved();
    } catch {
      /* Ignore transient refresh failures; user actions surface their own errors. */
    }
  }

  async function deleteProvider() {
    if (!deletingProvider) return;
    setBusy(true);
    setError("");
    try {
      await remove(`/providers/${deletingProvider.id}`);
      setProviders((items) => items.filter((item) => item.id !== deletingProvider.id));
      setModels((items) => items.filter((item) => item.provider_id !== deletingProvider.id));
      setDeletingProvider(null);
      onSaved();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const activeSection = sections.find((s) => s.value === tab) ?? sections[0]!;
  const enabledModels = useMemo(
    () =>
      models.filter(
        (model) =>
          model.enabled && providers.some((item) => item.id === model.provider_id && item.enabled),
      ),
    [models, providers],
  );

  return (
    <div className="settings-layout">
      <nav className="settings-navigation" aria-label="设置分类">
        <div className="settings-sidebar-title">设置</div>
        <div className="settings-sidebar-list">
          <div className="settings-nav-group-label">创作</div>
          {sections
            .filter((s) => s.group === "writing")
            .map((section) => {
              const Icon = section.icon;
              return (
                <button
                  key={section.value}
                  type="button"
                  className={`settings-nav-item ${tab === section.value ? "is-active" : ""}`}
                  aria-current={tab === section.value ? "page" : undefined}
                  disabled={loading}
                  onClick={() => switchTab(section.value)}
                >
                  <Icon size={15} />
                  <span>{section.label}</span>
                </button>
              );
            })}
          <div className="settings-nav-group-label">系统</div>
          {sections
            .filter((s) => s.group === "system")
            .map((section) => {
              const Icon = section.icon;
              return (
                <button
                  key={section.value}
                  type="button"
                  className={`settings-nav-item ${tab === section.value ? "is-active" : ""}`}
                  aria-current={tab === section.value ? "page" : undefined}
                  disabled={loading}
                  onClick={() => switchTab(section.value)}
                >
                  <Icon size={15} />
                  <span>{section.label}</span>
                </button>
              );
            })}
        </div>
      </nav>

      <div className="settings-content">
        <header className="settings-pane-header">
          <h2>{tab ? activeSection.label : "设置"}</h2>
          <div className="settings-pane-header-right">
            {tab === "editor" &&
              (undoEditorPrefs ? (
                <Button
                  type="button"
                  variant="link"
                  onClick={() => {
                    saveEditorPrefs(undoEditorPrefs);
                    setUndoEditorPrefs(null);
                  }}
                >
                  已恢复默认 · 撤销
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="link"
                  disabled={editorIsDefault}
                  onClick={() => {
                    setUndoEditorPrefs(loadEditorPrefs());
                    saveEditorPrefs(DEFAULT_EDITOR_PREFS);
                  }}
                >
                  <RotateCcw size={13} className="spin-icon" />
                  恢复默认
                </Button>
              ))}
            <Button type="button" variant="icon" aria-label="关闭设置" onClick={onRequestClose}>
              <X size={16} />
            </Button>
          </div>
        </header>

        <div className="settings-scroll">
          <Alert>{error}</Alert>
          {loading ? (
            <p className="muted" role="status">
              正在读取设置…
            </p>
          ) : (
            <>
              {tab === "models" && (
                <ModelsSection
                  providers={providers}
                  presets={presets}
                  models={models}
                  enabledModels={enabledModels}
                  settings={settings}
                  onSettingsSaved={(value) => {
                    setSettings(value);
                    onSaved();
                  }}
                  onProviderSaved={providerSaved}
                  onDeleteProvider={setDeletingProvider}
                  onModelSaved={modelSaved}
                  onReloadModels={reloadModels}
                  onModelDeleted={(id) => {
                    setModels((items) => items.filter((item) => item.id !== id));
                    onSaved();
                  }}
                  onDirtyChange={handleDirty}
                />
              )}

              {tab === "rules" && settings && (
                <RulesSection
                  settings={settings}
                  onSettingsSaved={(value) => {
                    setSettings(value);
                    onSaved();
                  }}
                  onDirtyChange={handleDirty}
                />
              )}

              {tab === "prompts" && (
                <PromptEditor
                  initial={prompts}
                  onSaved={(nextPrompts) => {
                    setPrompts(nextPrompts);
                    onSaved();
                  }}
                  onDirtyChange={handleDirty}
                />
              )}

              {tab === "editor" && <EditorPrefsSection onEdited={() => setUndoEditorPrefs(null)} />}

              {tab === "data" && (
                <DataServicePanel activeBook={activeBook} books={books} onBookImported={onSaved} />
              )}
            </>
          )}
        </div>
      </div>

      <Dialog
        open={deletingProvider !== null}
        onOpenChange={(value) => {
          if (!value && !busy) setDeletingProvider(null);
        }}
        title="删除服务商"
        description={`确定删除「${deletingProvider?.name ?? ""}」及其下的模型配置吗？不会影响作品与对话记录。`}
      >
        <Alert>{error}</Alert>
        <div className="dialog-actions">
          <Button disabled={busy} onClick={() => setDeletingProvider(null)}>
            取消
          </Button>
          <Button variant="danger" disabled={busy} onClick={() => void deleteProvider()}>
            确认删除
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={pendingTab !== null}
        onOpenChange={(value) => {
          if (!value) setPendingTab(null);
        }}
        title="放弃未保存的修改？"
        description="当前页面有尚未保存的更改，切换分类后将丢失这些内容。"
      >
        <div className="dialog-actions">
          <Button onClick={() => setPendingTab(null)}>继续编辑</Button>
          <Button variant="danger" onClick={confirmSwitchTab}>
            放弃并切换
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

function pickInitialPreset(presets: Preset[]): Preset | undefined {
  return (
    presets.find((p) => p.id.toLowerCase().includes("deepseek")) ??
    presets.find((p) => p.id !== "custom") ??
    presets[0]
  );
}

function ProviderEditor({
  provider,
  presets,
  onSaved,
  onCancel,
  onDirtyChange,
}: {
  provider?: Provider;
  presets: Preset[];
  onSaved: (provider: Provider) => void;
  onCancel?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const initialPreset = useMemo(
    () => (provider ? undefined : pickInitialPreset(presets)),
    [provider, presets],
  );

  const [preset, setPreset] = useState(provider?.preset || initialPreset?.id || "custom");
  const [name, setName] = useState(provider?.name ?? initialPreset?.name ?? "");
  const [nameTouched, setNameTouched] = useState(Boolean(provider));
  const [baseUrl, setBaseUrl] = useState(provider?.base_url ?? initialPreset?.base_url ?? "");
  const [discoveryUrl, setDiscoveryUrl] = useState(
    provider?.discovery_url ?? initialPreset?.discovery_url ?? "",
  );
  const [protocol, setProtocol] = useState(
    provider?.default_protocol ?? initialPreset?.default_protocol ?? "openai-chat",
  );
  const enabled = provider?.enabled ?? true;

  const [advOpen, setAdvOpen] = useState(() => !provider && preset === "custom");

  const [keyMode, setKeyMode] = useState<SecretMode>(
    provider?.api_key_configured ? "unchanged" : "editing",
  );
  const [apiKey, setApiKey] = useState("");
  const [headersMode, setHeadersMode] = useState<SecretMode>(
    provider?.headers_configured ? "unchanged" : "editing",
  );
  const [headers, setHeaders] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState("");

  const isDirty = !provider
    ? Boolean(
        apiKey.trim() ||
        headers.trim() ||
        (nameTouched && name.trim()) ||
        preset !== (initialPreset?.id || "custom") ||
        baseUrl.trim() !== (initialPreset?.base_url ?? "") ||
        discoveryUrl.trim() !== (initialPreset?.discovery_url ?? "") ||
        protocol !== (initialPreset?.default_protocol ?? "openai-chat"),
      )
    : name.trim() !== provider.name ||
      baseUrl.trim() !== provider.base_url ||
      discoveryUrl.trim() !== provider.discovery_url ||
      protocol !== provider.default_protocol ||
      keyMode === "cleared" ||
      (keyMode === "editing" && apiKey.length > 0) ||
      headersMode === "cleared" ||
      (headersMode === "editing" && headers.trim().length > 0);

  const canSubmit = !provider ? Boolean(name.trim() && baseUrl.trim()) : isDirty;

  useDirtyStatus(isDirty, onDirtyChange);

  function choosePreset(value: string) {
    const chosen = presets.find((item) => item.id === value);
    setPreset(value);
    if (chosen) {
      setBaseUrl(chosen.base_url);
      setDiscoveryUrl(chosen.discovery_url);
      setProtocol(chosen.default_protocol);
      if (!nameTouched) {
        setName(value === "custom" ? "" : chosen.name);
      }
    }
    if (value === "custom") {
      setAdvOpen(true);
    }
    setSavedNotice(false);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setSavedNotice(false);
    try {
      let parsedHeaders: Record<string, string> | undefined;
      if (headersMode === "cleared") {
        parsedHeaders = {};
      } else if (headersMode === "editing" && headers.trim()) {
        try {
          const raw: unknown = JSON.parse(headers);
          parsedHeaders = z.record(z.string(), z.string()).parse(raw);
        } catch {
          throw new Error("自定义请求头必须是 JSON 对象，且每个值都是文本。");
        }
      }

      const saved = await request(
        provider ? `/providers/${provider.id}` : "/providers",
        providerSchema,
        {
          method: provider ? "PATCH" : "POST",
          body: {
            name: name.trim(),
            preset,
            base_url: baseUrl.trim(),
            discovery_url: discoveryUrl.trim(),
            default_protocol: protocol,
            enabled,
            ...(keyMode === "cleared"
              ? { api_key: "" }
              : keyMode === "editing" && apiKey
                ? { api_key: apiKey }
                : {}),
            ...(parsedHeaders === undefined ? {} : { headers: parsedHeaders }),
          },
        },
      );
      setApiKey("");
      setHeaders("");
      setKeyMode(saved.api_key_configured ? "unchanged" : "editing");
      setHeadersMode(saved.headers_configured ? "unchanged" : "editing");
      setSavedNotice(true);
      onSaved(saved);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="settings-form" onSubmit={(event) => void save(event)}>
      {!provider && presets.length > 0 && (
        <Select
          disabled={saving}
          label="服务预设"
          value={preset}
          onChange={choosePreset}
          options={presets.map((item) => ({ value: item.id, label: item.name }))}
        />
      )}

      <div className="settings-grid-2">
        <Input
          disabled={saving}
          label="名称"
          id={`provider-name-${provider?.id ?? "new"}`}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setNameTouched(true);
            setSavedNotice(false);
          }}
          required
          placeholder="例如：DeepSeek"
        />

        <Field label="API Key">
          {keyMode === "unchanged" ? (
            <div className="api-key-inline">
              <div className="api-key-inline-preview">
                <span>{provider?.api_key_preview || "已配置密钥"}</span>
              </div>
              <Button
                type="button"
                variant="link"
                disabled={saving}
                onClick={() => {
                  setKeyMode("editing");
                  setApiKey("");
                  setSavedNotice(false);
                }}
              >
                更换
              </Button>
              <Button
                type="button"
                variant="link"
                disabled={saving}
                onClick={() => {
                  setKeyMode("cleared");
                  setApiKey("");
                  setSavedNotice(false);
                }}
              >
                移除
              </Button>
            </div>
          ) : keyMode === "cleared" ? (
            <div className="api-key-inline">
              <div className="api-key-inline-preview">保存后将移除密钥</div>
              <Button
                type="button"
                variant="link"
                disabled={saving}
                onClick={() => {
                  setKeyMode("unchanged");
                  setSavedNotice(false);
                }}
              >
                撤销
              </Button>
            </div>
          ) : (
            <div className="api-key-inline">
              <Input
                disabled={saving}
                type="password"
                autoComplete="new-password"
                aria-label="API Key"
                placeholder={provider?.api_key_configured ? "输入新的 API Key…" : "粘贴 API Key…"}
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setSavedNotice(false);
                }}
              />
              {provider?.api_key_configured && (
                <Button
                  type="button"
                  variant="link"
                  disabled={saving}
                  onClick={() => {
                    setKeyMode("unchanged");
                    setApiKey("");
                  }}
                >
                  取消
                </Button>
              )}
            </div>
          )}
        </Field>
      </div>

      <button
        type="button"
        className="disclosure-toggle"
        aria-expanded={advOpen}
        onClick={() => setAdvOpen((v) => !v)}
      >
        <ChevronRight size={14} className={`disclosure-chevron ${advOpen ? "is-open" : ""}`} />
        <span>高级连接选项</span>
      </button>

      {advOpen && (
        <div className="settings-stack">
          <div className="settings-grid-2">
            <Input
              disabled={saving}
              label="API 地址"
              type="url"
              value={baseUrl}
              onChange={(event) => {
                setBaseUrl(event.target.value);
                setSavedNotice(false);
              }}
              required
              placeholder="https://…/v1"
            />
            <Select
              disabled={saving}
              label="接口协议"
              value={protocol}
              onChange={(value) => {
                setProtocol(protocolSchema.parse(value));
                setSavedNotice(false);
              }}
              options={protocols}
            />
          </div>

          <Input
            disabled={saving}
            label="模型发现地址（可选）"
            type="url"
            value={discoveryUrl}
            onChange={(event) => {
              setDiscoveryUrl(event.target.value);
              setSavedNotice(false);
            }}
            placeholder="留空则默认使用 API 地址 /models"
          />

          <Field label="自定义请求头（可选）">
            {headersMode === "unchanged" ? (
              <div className="api-key-inline">
                <div className="api-key-inline-preview">已配置自定义请求头</div>
                <Button
                  type="button"
                  variant="link"
                  disabled={saving}
                  onClick={() => {
                    setHeadersMode("editing");
                    setHeaders("");
                    setSavedNotice(false);
                  }}
                >
                  更换
                </Button>
                <Button
                  type="button"
                  variant="link"
                  disabled={saving}
                  onClick={() => {
                    setHeadersMode("cleared");
                    setHeaders("");
                    setSavedNotice(false);
                  }}
                >
                  移除
                </Button>
              </div>
            ) : headersMode === "cleared" ? (
              <div className="api-key-inline">
                <div className="api-key-inline-preview">保存后将移除自定义请求头</div>
                <Button
                  type="button"
                  variant="link"
                  disabled={saving}
                  onClick={() => {
                    setHeadersMode("unchanged");
                    setSavedNotice(false);
                  }}
                >
                  撤销
                </Button>
              </div>
            ) : (
              <div className="settings-stack settings-stack-tight">
                <Textarea
                  disabled={saving}
                  aria-label="自定义请求头"
                  value={headers}
                  onChange={(event) => {
                    setHeaders(event.target.value);
                    setSavedNotice(false);
                  }}
                  rows={2}
                  placeholder={'{"X-Custom-Header": "value"}'}
                  spellCheck={false}
                />
                {provider?.headers_configured && (
                  <div className="row end">
                    <Button
                      type="button"
                      variant="link"
                      disabled={saving}
                      onClick={() => {
                        setHeadersMode("unchanged");
                        setHeaders("");
                      }}
                    >
                      取消更换
                    </Button>
                  </div>
                )}
              </div>
            )}
          </Field>
        </div>
      )}

      <Alert>{error}</Alert>
      <div className="dialog-actions">
        {onCancel && (
          <Button disabled={saving} onClick={onCancel}>
            收起
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={saving || !canSubmit}>
          {saving
            ? "保存中…"
            : savedNotice && !isDirty
              ? "已保存"
              : provider
                ? "保存连接"
                : "添加服务商"}
        </Button>
      </div>
    </form>
  );
}

function formatCompactTokens(value: number): string {
  if (value >= 1_000_000) {
    const m = value / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (value >= 1_000) {
    const k = value / 1_000;
    return `${Number.isInteger(k) ? k : k.toFixed(0)}K`;
  }
  return String(value);
}

function formatUpstreamSource(source: "server" | "catalog" | null): string {
  if (source === "server") return "服务端";
  if (source === "catalog") return "目录";
  return "上游";
}

function formatParamField(field: "protocol" | "context_window" | "max_output_tokens"): string {
  if (field === "protocol") return "协议";
  if (field === "context_window") return "上下文窗口";
  return "最大输出";
}

function formatParamValue(
  field: "protocol" | "context_window" | "max_output_tokens",
  value: string | number,
): string {
  return field === "protocol" ? String(value) : Number(value).toLocaleString();
}

function ModelsSection({
  providers,
  presets,
  models,
  enabledModels,
  settings,
  onSettingsSaved,
  onProviderSaved,
  onDeleteProvider,
  onModelSaved,
  onReloadModels,
  onModelDeleted,
  onDirtyChange,
}: {
  providers: Provider[];
  presets: Preset[];
  models: Model[];
  enabledModels: Model[];
  settings: GlobalSettings | null;
  onSettingsSaved: (settings: GlobalSettings) => void;
  onProviderSaved: (provider: Provider) => void;
  onDeleteProvider: (provider: Provider) => void;
  onModelSaved: (model: Model) => void;
  onReloadModels: () => Promise<void>;
  onModelDeleted: (id: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(null);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [addingProvider, setAddingProvider] = useState(false);
  const [dirtyMap, setDirtyMap] = useState<Record<string, boolean>>({});

  const markDirty = useCallback((key: string, dirty: boolean) => {
    setDirtyMap((prev) => {
      if (Boolean(prev[key]) === dirty) return prev;
      const next = { ...prev };
      if (dirty) next[key] = true;
      else delete next[key];
      return next;
    });
  }, []);

  useEffect(() => {
    onDirtyChange(Object.keys(dirtyMap).length > 0);
  }, [dirtyMap, onDirtyChange]);

  useEffect(() => {
    let active = true;
    void request("/model-catalog", catalogStatusSchema)
      .then((status) => {
        if (active) setCatalogStatus(status);
      })
      .catch(() => {
        /* Optional catalog status. */
      });
    return () => {
      active = false;
    };
  }, []);

  async function refreshCatalog(): Promise<CatalogStatus | null> {
    setCatalogBusy(true);
    setCatalogError("");
    try {
      const next = await request("/model-catalog/refresh", catalogStatusSchema, {
        method: "POST",
      });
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

  return (
    <div className="settings-measure">
      {settings && enabledModels.length > 0 && (
        <DefaultModelsBlock
          initial={settings}
          models={enabledModels}
          providers={providers}
          onSaved={onSettingsSaved}
        />
      )}

      <div className="settings-sec-head">
        <div className="settings-sec-head-left">
          <h3 className="settings-sec-title">服务商与模型</h3>
          <Button
            type="button"
            variant="link"
            disabled={catalogBusy}
            onClick={() => void refreshCatalog()}
            title="同步云端模型目录以自动识别上下文长度与协议"
          >
            <RefreshCw size={12} className="spin-icon" />
            {catalogBusy ? "同步中…" : catalogStatus?.cached ? "更新目录" : "同步目录"}
          </Button>
        </div>
        <Button variant="secondary" onClick={() => setAddingProvider((v) => !v)}>
          <Plus size={14} />
          添加服务商
        </Button>
      </div>

      <Alert>{catalogError}</Alert>

      {addingProvider && (
        <div className="inline-drawer is-root">
          <ProviderEditor
            presets={presets}
            onSaved={(saved) => {
              onProviderSaved(saved);
              setAddingProvider(false);
            }}
            onCancel={() => setAddingProvider(false)}
            onDirtyChange={(dirty) => markDirty("new-provider", dirty)}
          />
        </div>
      )}

      {providers.length === 0 && !addingProvider ? (
        <EmptyState title="尚未接入模型服务">
          点击右上角「添加服务商」接入 DeepSeek、OpenAI 或其他兼容接口，即可开始使用 AI 助手。
        </EmptyState>
      ) : (
        providers.map((provider) => (
          <ProviderModelsBlock
            key={provider.id}
            provider={provider}
            presets={presets}
            models={models.filter((item) => item.provider_id === provider.id)}
            catalogStatus={catalogStatus}
            catalogBusy={catalogBusy}
            onRefreshCatalog={refreshCatalog}
            onReloadModels={onReloadModels}
            onProviderSaved={onProviderSaved}
            onDeleteProvider={() => onDeleteProvider(provider)}
            onSaved={onModelSaved}
            onDeleted={onModelDeleted}
            onDirtyChange={(dirty) => markDirty(`provider-${provider.id}`, dirty)}
          />
        ))
      )}
    </div>
  );
}

function DefaultModelsBlock({
  initial,
  models,
  providers,
  onSaved,
}: {
  initial: GlobalSettings;
  models: Model[];
  providers: Provider[];
  onSaved: (settings: GlobalSettings) => void;
}) {
  const [primary, setPrimary] = useState(initial.default_model_id ?? "none");
  const [background, setBackground] = useState(initial.background_model_id ?? "none");
  const [savedToast, setSavedToast] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setPrimary(initial.default_model_id ?? "none");
    setBackground(initial.background_model_id ?? "none");
  }, [initial.default_model_id, initial.background_model_id]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const options = useMemo(
    () => [
      { value: "none", label: "未设置" },
      ...models.map((model) => ({ value: model.id, label: modelLabel(model, providers) })),
    ],
    [models, providers],
  );

  async function persist(nextPrimary: string, nextBackground: string) {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSavedToast(false);
    setPrimary(nextPrimary);
    setBackground(nextBackground);
    setError("");
    try {
      const result = await request("/settings", settingsSchema, {
        method: "PATCH",
        body: {
          default_model_id: nextPrimary === "none" ? null : nextPrimary,
          background_model_id: nextBackground === "none" ? null : nextBackground,
        },
      });
      onSaved(result);
      setSavedToast(true);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(() => setSavedToast(false), 1800);
    } catch (failure) {
      setPrimary(initial.default_model_id ?? "none");
      setBackground(initial.background_model_id ?? "none");
      setError(errorText(failure));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <section>
      <div className="settings-sec-head">
        <div>
          <h3 className="settings-sec-title">默认模型</h3>
          <p className="settings-sec-sub">
            主写作模型用于对话与创作；后台轻量模型用于生成标题与压缩上下文，选择即自动生效。
          </p>
        </div>
        {savedToast && (
          <span className="settings-toast" role="status">
            <Check size={13} />
            已保存
          </span>
        )}
      </div>
      <div className="settings-grid-2">
        <Select
          label="主写作模型"
          value={primary}
          onChange={(v) => void persist(v, background)}
          disabled={saving}
          options={options}
        />
        <Select
          label="后台轻量模型"
          value={background}
          onChange={(v) => void persist(primary, v)}
          disabled={saving}
          options={options}
        />
      </div>
      {((primary !== "none" && !models.some((model) => model.id === primary)) ||
        (background !== "none" && !models.some((model) => model.id === background))) && (
        <div className="settings-notice">
          <Alert>所选默认模型已停用或删除，请重新选择。</Alert>
        </div>
      )}
      <Alert>{error}</Alert>
    </section>
  );
}

function ProviderModelsBlock({
  provider,
  presets,
  models,
  catalogStatus,
  catalogBusy,
  onRefreshCatalog,
  onReloadModels,
  onProviderSaved,
  onDeleteProvider,
  onSaved,
  onDeleted,
  onDirtyChange,
}: {
  provider: Provider;
  presets: Preset[];
  models: Model[];
  catalogStatus: CatalogStatus | null;
  catalogBusy: boolean;
  onRefreshCatalog: () => Promise<CatalogStatus | null>;
  onReloadModels: () => Promise<void>;
  onProviderSaved: (provider: Provider) => void;
  onDeleteProvider: () => void;
  onSaved: (model: Model) => void;
  onDeleted: (id: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [configOpen, setConfigOpen] = useState(false);
  const [editing, setEditing] = useState<Model | "new" | null>(null);
  const [deleting, setDeleting] = useState<Model | null>(null);
  const [discovered, setDiscovered] = useState<Discovered[] | null>(null);
  const [discoverFilter, setDiscoverFilter] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [configDirty, setConfigDirty] = useState(false);
  const [modelDirty, setModelDirty] = useState(false);

  useDirtyStatus(configDirty || modelDirty, onDirtyChange);

  async function toggleProviderEnabled() {
    setBusy(true);
    setError("");
    try {
      const updated = await request(`/providers/${provider.id}`, providerSchema, {
        method: "PATCH",
        body: { enabled: !provider.enabled },
      });
      onProviderSaved(updated);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function discover() {
    setBusy(true);
    setError("");
    try {
      const list = await request(`/providers/${provider.id}/discover`, discoveredSchema.array(), {
        method: "POST",
      });
      setDiscovered(list);
      setDiscoverFilter("");
      setSelected([]);
      await onReloadModels();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function importModels() {
    setBusy(true);
    setError("");
    try {
      for (const model of discovered ?? []) {
        if (
          !model.supported ||
          !selected.includes(model.model_id) ||
          models.some((item) => item.model_id === model.model_id)
        ) {
          continue;
        }
        const saved = await request(`/providers/${provider.id}/models`, modelSchema, {
          method: "POST",
          body: {
            model_id: model.model_id,
            display_name: model.display_name,
            protocol_override: null,
            protocol_mode: "auto",
            context_window: null,
            max_output_tokens: null,
            discovered_protocol: model.server_protocol,
            discovered_context_window: model.server_context_window,
            discovered_max_output_tokens: model.server_max_output_tokens,
          },
        });
        onSaved(saved);
      }
      setDiscovered(null);
      setSelected([]);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function resolveChange(
    model: Model,
    change: Model["pending_changes"][number],
    action: "accept" | "keep",
  ) {
    setBusy(true);
    setError("");
    try {
      const saved = await request(`/models/${model.id}/resolve-change`, modelSchema, {
        method: "POST",
        body: {
          field: change.field,
          action,
          expected_upstream_value: change.upstream_value,
          expected_upstream_source: change.upstream_source,
          expected_user_value: change.user_value,
        },
      });
      onSaved(saved);
    } catch (failure) {
      setError(errorText(failure));
      if (failure instanceof ApiError && failure.status === 409) await onReloadModels();
    } finally {
      setBusy(false);
    }
  }

  async function toggleModelEnabled(model: Model, nextEnabled: boolean) {
    setBusy(true);
    setError("");
    try {
      const saved = await request(`/models/${model.id}`, modelSchema, {
        method: "PATCH",
        body: { enabled: nextEnabled },
      });
      onSaved(saved);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function deleteModel() {
    if (!deleting) return;
    setBusy(true);
    setError("");
    try {
      await remove(`/models/${deleting.id}`);
      onDeleted(deleting.id);
      setDeleting(null);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const filteredDiscovered = useMemo(() => {
    if (!discovered) return [];
    const q = discoverFilter.trim().toLowerCase();
    return q
      ? discovered.filter(
          (m) => m.model_id.toLowerCase().includes(q) || m.display_name.toLowerCase().includes(q),
        )
      : discovered;
  }, [discovered, discoverFilter]);

  return (
    <section className={`provider-section ${provider.enabled ? "" : "is-disabled"}`}>
      <div className="provider-head">
        <div className="provider-head-left">
          <button
            type="button"
            className={`status-circle-btn ${provider.enabled ? "is-enabled" : ""}`}
            disabled={busy}
            title={provider.enabled ? "已启用，点击停用服务商" : "已停用，点击启用服务商"}
            aria-label={`${provider.enabled ? "停用" : "启用"} ${provider.name}`}
            onClick={() => void toggleProviderEnabled()}
          >
            {provider.enabled ? <CheckCircle2 size={16} /> : <Circle size={16} />}
          </button>
          <span className="provider-name">{provider.name}</span>
          {provider.api_key_configured && (
            <span className="provider-key-mono">{provider.api_key_preview || "已配置密钥"}</span>
          )}
        </div>
        <div className="provider-head-actions">
          <Button type="button" variant="link" disabled={busy} onClick={() => void discover()}>
            <RefreshCw size={12} className="spin-icon" />
            发现模型
          </Button>
          <Button
            type="button"
            variant="link"
            className={`${editing === "new" ? "is-active" : ""}`}
            onClick={() => setEditing((cur) => (cur === "new" ? null : "new"))}
          >
            <Plus size={13} />
            添加
          </Button>
          <Button
            type="button"
            variant="link"
            className={`${configOpen ? "is-active" : ""}`}
            onClick={() => setConfigOpen((v) => !v)}
          >
            配置
          </Button>
          <Button
            type="button"
            variant="icon"
            tone="danger"
            title="删除服务商"
            aria-label={`删除服务商 ${provider.name}`}
            disabled={busy}
            onClick={onDeleteProvider}
          >
            <Trash2 size={14} />
          </Button>
        </div>
      </div>

      {configOpen && (
        <div className="inline-drawer">
          <ProviderEditor
            key={provider.id}
            provider={provider}
            presets={presets}
            onSaved={(saved) => {
              onProviderSaved(saved);
              setConfigOpen(false);
            }}
            onCancel={() => setConfigOpen(false)}
            onDirtyChange={setConfigDirty}
          />
        </div>
      )}

      {error && <Alert>{error}</Alert>}

      <div className="provider-models-list">
        {editing === "new" && (
          <div className="inline-drawer">
            <ModelEditor
              onDirtyChange={setModelDirty}
              providerId={provider.id}
              providerPreset={provider.preset}
              catalogCached={Boolean(catalogStatus?.cached)}
              onSaved={(model) => {
                onSaved(model);
                setEditing(null);
              }}
              onCancel={() => setEditing(null)}
            />
          </div>
        )}

        {models.length === 0 && editing !== "new" ? (
          <p className="flat-row-desc settings-model-empty">
            尚未导入模型，点击右侧「发现模型」或「添加」。
          </p>
        ) : (
          models.map((model) => {
            const shownContext = model.effective_context_window ?? model.context_window;
            const isEditingThis = editing !== null && editing !== "new" && editing.id === model.id;
            return (
              <div key={model.id}>
                <div className={`model-row-a ${model.enabled ? "" : "is-disabled"}`}>
                  <button
                    type="button"
                    className={`status-circle-btn ${model.enabled ? "is-enabled" : ""}`}
                    disabled={busy}
                    title={model.enabled ? "已启用，点击停用" : "已停用，点击启用"}
                    aria-label={`${model.enabled ? "停用" : "启用"} ${model.display_name || model.model_id}`}
                    onClick={() => void toggleModelEnabled(model, !model.enabled)}
                  >
                    {model.enabled ? <CheckCircle2 size={15} /> : <Circle size={15} />}
                  </button>
                  <div className="model-row-a-main">
                    <span className="model-row-a-name">{model.display_name || model.model_id}</span>
                    <div className="model-row-a-meta">
                      <span>{model.model_id}</span>
                      {shownContext && (
                        <>
                          <span>·</span>
                          <span>上下文 {formatCompactTokens(shownContext)}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="model-row-a-actions">
                    <Button
                      type="button"
                      variant="icon"
                      tone="accent"
                      title="编辑模型"
                      aria-label={`编辑模型 ${model.model_id}`}
                      onClick={() => setEditing(isEditingThis ? null : model)}
                    >
                      <Pencil size={14} />
                    </Button>
                    <Button
                      type="button"
                      variant="icon"
                      tone="danger"
                      title="删除模型"
                      aria-label={`删除模型 ${model.model_id}`}
                      onClick={() => setDeleting(model)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                </div>
                {isEditingThis && (
                  <div className="inline-drawer">
                    <ModelEditor
                      onDirtyChange={setModelDirty}
                      providerId={provider.id}
                      providerPreset={provider.preset}
                      catalogCached={Boolean(catalogStatus?.cached)}
                      initial={model}
                      onSaved={(saved) => {
                        onSaved(saved);
                        setEditing(null);
                      }}
                      onCancel={() => setEditing(null)}
                    />
                  </div>
                )}
                {model.pending_changes.length > 0 && (
                  <div className="model-upstream-changes">
                    {model.pending_changes.map((change) => (
                      <div className="model-upstream-change-row" key={change.field}>
                        <span>
                          {formatParamField(change.field)}：
                          {formatUpstreamSource(change.upstream_source)}
                          已更新为 {formatParamValue(change.field, change.upstream_value)}
                          （当前 {formatParamValue(change.field, change.user_value)}）
                        </span>
                        <div className="settings-actions">
                          <Button
                            type="button"
                            variant="link"
                            disabled={busy}
                            onClick={() => void resolveChange(model, change, "accept")}
                          >
                            采用最新
                          </Button>
                          <Button
                            type="button"
                            variant="link"
                            disabled={busy}
                            onClick={() => void resolveChange(model, change, "keep")}
                          >
                            保留当前
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <Dialog
        open={discovered !== null}
        onOpenChange={(value) => {
          if (!value && !busy) setDiscovered(null);
        }}
        title={`发现模型 · ${provider.name}`}
        className="discover-dialog"
      >
        <div className="settings-stack">
          {catalogStatus && (!catalogStatus.cached || catalogStatus.stale) && (
            <div className="row spread">
              <span className="flat-row-desc">
                {!catalogStatus.cached
                  ? "同步模型目录后，可自动预填上下文长度与协议。"
                  : "本地模型目录已过期，建议更新后再导入。"}
              </span>
              <Button
                type="button"
                variant="link"
                disabled={busy || catalogBusy}
                onClick={() => {
                  void onRefreshCatalog().then((next) => {
                    if (next) void discover();
                  });
                }}
              >
                <RefreshCw size={12} className="spin-icon" />
                {catalogBusy ? "更新中…" : catalogStatus.cached ? "更新并刷新" : "立即同步"}
              </Button>
            </div>
          )}
          <Input
            placeholder="筛选模型 ID 或名称…"
            aria-label="筛选发现的模型"
            value={discoverFilter}
            onChange={(event) => setDiscoverFilter(event.target.value)}
          />
          <div className="row spread">
            <span className="flat-row-desc">共发现 {discovered?.length ?? 0} 个模型</span>
            <div className="settings-actions">
              <Button
                type="button"
                variant="link"
                disabled={busy || !discovered}
                onClick={() =>
                  setSelected(
                    (discovered ?? [])
                      .filter(
                        (model) =>
                          model.supported &&
                          !models.some((item) => item.model_id === model.model_id),
                      )
                      .map((model) => model.model_id),
                  )
                }
              >
                全选新模型
              </Button>
              <Button
                type="button"
                variant="link"
                disabled={busy || selected.length === 0}
                onClick={() => setSelected([])}
              >
                清空
              </Button>
            </div>
          </div>
          <div className="discover-list">
            {filteredDiscovered.map((model) => {
              const exists = models.some((item) => item.model_id === model.model_id);
              const checked = selected.includes(model.model_id);
              const metaParts = [model.model_id];
              if (model.context_window) {
                metaParts.push(`${formatCompactTokens(model.context_window)} 上下文`);
              }
              if (model.max_output_tokens) {
                metaParts.push(`${formatCompactTokens(model.max_output_tokens)} 输出`);
              }
              return (
                <label
                  key={model.model_id}
                  className={`discover-row ${exists || !model.supported ? "is-disabled" : ""}`}
                  title={!model.supported ? model.unsupported_reason || "不支持接入" : undefined}
                >
                  <input
                    type="checkbox"
                    checked={exists || checked}
                    disabled={exists || !model.supported || busy}
                    onChange={() =>
                      setSelected((items) =>
                        items.includes(model.model_id)
                          ? items.filter((item) => item !== model.model_id)
                          : [...items, model.model_id],
                      )
                    }
                  />
                  <div className="discover-row-main">
                    <span>{model.display_name || model.model_id}</span>
                    <span className="discover-row-meta">{metaParts.join(" · ")}</span>
                  </div>
                  {!model.supported && <Badge tone="warning">不支持</Badge>}
                  {exists && <Badge>已导入</Badge>}
                </label>
              );
            })}
            {filteredDiscovered.length === 0 && (
              <p className="flat-row-desc settings-empty">没有匹配的模型</p>
            )}
          </div>
          <div className="dialog-actions">
            <Button disabled={busy} onClick={() => setDiscovered(null)}>
              关闭
            </Button>
            <Button
              variant="primary"
              disabled={busy || selected.length === 0}
              onClick={() => void importModels()}
            >
              导入选中（{selected.length}）
            </Button>
          </div>
        </div>
      </Dialog>

      <Dialog
        open={deleting !== null}
        onOpenChange={(value) => {
          if (!value && !busy) setDeleting(null);
        }}
        title="删除模型"
      >
        <p>确定删除「{deleting?.display_name || deleting?.model_id}」？</p>
        <Alert>{error}</Alert>
        <div className="dialog-actions">
          <Button disabled={busy} onClick={() => setDeleting(null)}>
            取消
          </Button>
          <Button disabled={busy} variant="danger" onClick={() => void deleteModel()}>
            确认删除
          </Button>
        </div>
      </Dialog>
    </section>
  );
}

function optionalPositive(value: string): number | null {
  if (!value.trim()) return null;
  return z.number().int().positive().parse(Number(value));
}

function ModelEditor({
  providerId,
  providerPreset,
  catalogCached,
  initial,
  onSaved,
  onCancel,
  onDirtyChange,
}: {
  providerId: string;
  providerPreset: string;
  catalogCached: boolean;
  initial?: Model;
  onSaved: (model: Model) => void;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [modelId, setModelId] = useState(initial?.model_id ?? "");
  const [displayName, setDisplayName] = useState(initial?.display_name ?? "");
  const initialProtocol =
    initial?.protocol_mode === "auto"
      ? "auto"
      : (initial?.protocol_override ?? (initial ? "inherit" : "auto"));
  const [protocol, setProtocol] = useState(initialProtocol);
  const modelIdRef = useRef(initial?.model_id ?? "");
  const [context, setContext] = useState(initial?.context_window?.toString() ?? "");
  const [output, setOutput] = useState(initial?.max_output_tokens?.toString() ?? "");
  const [catalogSuggestion, setCatalogSuggestion] = useState<CatalogLookup | null>(null);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupNote, setLookupNote] = useState("");
  const [error, setError] = useState("");

  const dirty =
    modelId !== (initial?.model_id ?? "") ||
    displayName !== (initial?.display_name ?? "") ||
    protocol !== initialProtocol ||
    context !== (initial?.context_window?.toString() ?? "") ||
    output !== (initial?.max_output_tokens?.toString() ?? "") ||
    enabled !== (initial?.enabled ?? true);
  useDirtyStatus(dirty, onDirtyChange);

  async function fillFromCatalog() {
    const trimmed = modelId.trim();
    if (!trimmed || lookupBusy) return;
    setLookupBusy(true);
    setLookupNote("");
    try {
      const params = new URLSearchParams({
        model_id: trimmed,
        preset: providerPreset,
      });
      const result = await request(
        `/model-catalog/lookup?${params.toString()}`,
        catalogLookupSchema,
      );
      if (modelIdRef.current.trim() !== trimmed) return;
      if (!result.found) {
        setLookupNote("目录未收录此型号，可手动填写参数。");
        return;
      }
      if (result.display_name)
        setDisplayName((current) => (current.trim() ? current : result.display_name));
      setCatalogSuggestion(result);
      setLookupNote("已匹配目录参数，留空字段将自动采用推荐值。");
    } catch (failure) {
      setLookupNote(errorText(failure));
    } finally {
      setLookupBusy(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const saved = await request(
        initial ? `/models/${initial.id}` : `/providers/${providerId}/models`,
        modelSchema,
        {
          method: initial ? "PATCH" : "POST",
          body: {
            ...(initial ? {} : { model_id: modelId.trim() }),
            display_name: displayName.trim() || modelId.trim(),
            ...(!initial || protocol !== initialProtocol
              ? {
                  protocol_mode:
                    protocol === "auto" || protocol === "inherit" ? protocol : "override",
                  protocol_override:
                    protocol === "auto" || protocol === "inherit"
                      ? null
                      : protocolSchema.parse(protocol),
                }
              : {}),
            ...(!initial || optionalPositive(context) !== initial.context_window
              ? { context_window: optionalPositive(context) }
              : {}),
            ...(!initial || optionalPositive(output) !== initial.max_output_tokens
              ? { max_output_tokens: optionalPositive(output) }
              : {}),
            enabled,
          },
        },
      );
      onSaved(saved);
    } catch (failure) {
      setError(
        failure instanceof z.ZodError
          ? "上下文与输出上限应为正整数，或留空自动采用推荐值。"
          : errorText(failure),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="settings-stack" onSubmit={(event) => void save(event)}>
      <div className="settings-grid-2">
        <Field label="模型 ID" htmlFor={`model-id-${initial?.id ?? "new"}`}>
          <div className="model-id-row">
            <Input
              id={`model-id-${initial?.id ?? "new"}`}
              value={modelId}
              disabled={busy || Boolean(initial)}
              onChange={(event) => {
                modelIdRef.current = event.target.value;
                setCatalogSuggestion(null);
                setModelId(event.target.value);
                setLookupNote("");
              }}
              required
              placeholder="例如：deepseek-chat"
            />
            {catalogCached && !initial && (
              <Button
                type="button"
                variant="link"
                disabled={busy || lookupBusy || !modelId.trim()}
                onClick={() => void fillFromCatalog()}
              >
                {lookupBusy ? "匹配中…" : "自动匹配"}
              </Button>
            )}
          </div>
        </Field>
        <Input
          disabled={busy}
          label="显示名称"
          id={`model-name-${initial?.id ?? "new"}`}
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          placeholder="留空则显示模型 ID"
        />
      </div>

      {lookupNote && <p className="flat-row-desc">{lookupNote}</p>}

      <div className="settings-grid-2">
        <Input
          disabled={busy}
          label="上下文窗口（可选）"
          type="number"
          min={1}
          step={1}
          placeholder={
            initial?.upstream_context_window || catalogSuggestion?.context_window
              ? `自动：${initial?.upstream_context_window ?? catalogSuggestion?.context_window}`
              : "自动"
          }
          value={context}
          onChange={(event) => setContext(event.target.value)}
        />
        <Input
          disabled={busy}
          label="最大输出 tokens（可选）"
          type="number"
          min={1}
          step={1}
          placeholder={
            initial?.upstream_max_output_tokens || catalogSuggestion?.max_output_tokens
              ? `自动：${initial?.upstream_max_output_tokens ?? catalogSuggestion?.max_output_tokens}`
              : "自动"
          }
          value={output}
          onChange={(event) => setOutput(event.target.value)}
        />
      </div>

      <Select
        disabled={busy}
        label="接口协议"
        value={protocol}
        onChange={setProtocol}
        options={[
          {
            value: "auto",
            label:
              initial?.upstream_protocol || catalogSuggestion?.recommended_protocol
                ? `自动（${initial?.upstream_protocol ?? catalogSuggestion?.recommended_protocol}）`
                : "自动识别",
          },
          { value: "inherit", label: "继承服务商默认协议" },
          ...protocols,
        ]}
      />

      <div className="switch-row">
        <span>启用此模型</span>
        <Switch disabled={busy} checked={enabled} label="启用此模型" onCheckedChange={setEnabled} />
      </div>

      <Alert>{error}</Alert>
      <div className="dialog-actions">
        <Button disabled={busy} onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" variant="primary" disabled={busy || lookupBusy}>
          {busy ? "保存中…" : "保存模型"}
        </Button>
      </div>
    </form>
  );
}

function RulesSection({
  settings,
  onSettingsSaved,
  onDirtyChange,
}: {
  settings: GlobalSettings;
  onSettingsSaved: (settings: GlobalSettings) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [globalRules, setGlobalRules] = useState(settings.global_rules_markdown);
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [savedGlobal, setSavedGlobal] = useState(false);
  const [globalError, setGlobalError] = useState("");

  const globalDirty = globalRules !== settings.global_rules_markdown;

  useDirtyStatus(globalDirty, onDirtyChange);

  async function saveGlobalRules(event: FormEvent) {
    event.preventDefault();
    setSavingGlobal(true);
    setGlobalError("");
    setSavedGlobal(false);
    try {
      const result = await request("/settings", settingsSchema, {
        method: "PATCH",
        body: {
          global_rules_markdown: globalRules,
        },
      });
      setSavedGlobal(true);
      onSettingsSaved(result);
    } catch (failure) {
      setGlobalError(errorText(failure));
    } finally {
      setSavingGlobal(false);
    }
  }

  return (
    <form className="settings-measure" onSubmit={(event) => void saveGlobalRules(event)}>
      <div className="settings-sec-head">
        <div>
          <h3 className="settings-sec-title">全局写作规则</h3>
          <p className="settings-sec-sub">对所有作品生效，作为 AI 对话与创作的基础约束。</p>
        </div>
        <Button type="submit" variant="primary" disabled={savingGlobal || !globalDirty}>
          {savingGlobal ? "保存中…" : savedGlobal && !globalDirty ? "已保存" : "保存"}
        </Button>
      </div>
      <Textarea
        aria-label="全局写作规则"
        baseline="prose"
        rows={11}
        value={globalRules}
        onChange={(event) => {
          setGlobalRules(event.target.value);
          setSavedGlobal(false);
        }}
        placeholder="记录个人文风偏好、忌用表达或通用叙事约束…"
      />
      <p className="settings-footer-hint">
        单部作品的专属规则可在作品左上角「书名 ▾ → 本书写作规则」中编辑。
      </p>
      <Alert>{globalError}</Alert>
    </form>
  );
}

function PromptEditor({
  initial,
  onSaved,
  onDirtyChange,
}: {
  initial: Prompt[];
  onSaved: (next: Prompt[]) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [mode, setMode] = useState<"discuss" | "write" | "review">("discuss");
  const [prompts, setPrompts] = useState(initial);
  const [savedSnapshot, setSavedSnapshot] = useState<Record<string, string>>(() =>
    Object.fromEntries(initial.map((item) => [item.mode, item.markdown])),
  );
  const [busy, setBusy] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState("");
  const [reset, setReset] = useState(false);

  const current = prompts.find((item) => item.mode === mode);
  const activeMeta = modeMeta.find((item) => item.value === mode) ?? modeMeta[0];
  const dirtyModes = prompts.filter((item) => item.markdown !== (savedSnapshot[item.mode] ?? ""));
  const anyDirty = dirtyModes.length > 0;
  const currentIsDefault = Boolean(current && current.markdown === current.default_markdown);

  useDirtyStatus(anyDirty, onDirtyChange);

  async function saveAllDirty() {
    if (dirtyModes.length === 0) return;
    setBusy(true);
    setError("");
    setSavedNotice(false);
    try {
      let nextPrompts = [...prompts];
      const nextSnapshot = { ...savedSnapshot };
      for (const item of dirtyModes) {
        const saved = await request(`/settings/prompts/${item.mode}`, promptSchema, {
          method: "PUT",
          body: { markdown: item.markdown },
        });
        nextPrompts = nextPrompts.map((p) => (p.mode === saved.mode ? saved : p));
        nextSnapshot[saved.mode] = saved.markdown;
        setPrompts([...nextPrompts]);
        setSavedSnapshot({ ...nextSnapshot });
        onSaved([...nextPrompts]);
      }
      setPrompts(nextPrompts);
      setSavedSnapshot(nextSnapshot);
      setSavedNotice(true);
      onSaved(nextPrompts);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function restoreCurrent() {
    if (!current) return;
    setBusy(true);
    setError("");
    setSavedNotice(false);
    try {
      const saved = await request(`/settings/prompts/${current.mode}`, promptSchema, {
        method: "DELETE",
      });
      const nextPrompts = prompts.map((item) => (item.mode === saved.mode ? saved : item));
      setPrompts(nextPrompts);
      setSavedSnapshot((prev) => ({ ...prev, [saved.mode]: saved.markdown }));
      setReset(false);
      setSavedNotice(true);
      onSaved(nextPrompts);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="settings-measure"
      onSubmit={(event) => {
        event.preventDefault();
        void saveAllDirty();
      }}
    >
      <div className="settings-sec-head">
        <div className="segmented-tabs" role="tablist" aria-label="选择写作模式">
          {modeMeta.map((item) => {
            const promptItem = prompts.find((p) => p.mode === item.value);
            const isCustomized = Boolean(
              promptItem &&
              (promptItem.markdown !== promptItem.default_markdown ||
                promptItem.markdown !== (savedSnapshot[item.value] ?? "")),
            );
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={mode === item.value}
                className={`segmented-tab ${mode === item.value ? "is-active" : ""}`}
                onClick={() => {
                  setMode(item.value);
                  setError("");
                  setSavedNotice(false);
                }}
              >
                <span>{item.label}</span>
                {isCustomized && (
                  <span className="tab-modified-dot" title="已自定义" aria-label="已自定义" />
                )}
              </button>
            );
          })}
        </div>
        <div className="settings-actions">
          <Button
            type="button"
            variant="link"
            disabled={busy || !current || currentIsDefault}
            onClick={() => setReset(true)}
          >
            <RotateCcw size={13} className="spin-icon" />
            恢复默认
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !anyDirty}>
            {busy ? "保存中…" : savedNotice && !anyDirty ? "已保存" : "保存"}
          </Button>
        </div>
      </div>

      <p className="flat-row-desc settings-description">{activeMeta.toolsHint}</p>

      {current && (
        <Textarea
          disabled={busy}
          aria-label={`${activeMeta.fullLabel}提示词`}
          baseline="prose"
          rows={13}
          value={current.markdown}
          onChange={(event) => {
            setPrompts((items) =>
              items.map((item) =>
                item.mode === mode ? { ...item, markdown: event.target.value } : item,
              ),
            );
            setSavedNotice(false);
          }}
        />
      )}
      <Alert>{error}</Alert>

      <Dialog
        open={reset}
        onOpenChange={(value) => {
          if (!busy) setReset(value);
        }}
        title="恢复默认提示词"
        description={`确定将「${activeMeta.fullLabel}」恢复为内置默认提示词吗？`}
      >
        <Alert>{error}</Alert>
        <div className="dialog-actions">
          <Button disabled={busy} onClick={() => setReset(false)}>
            取消
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void restoreCurrent()}>
            确认恢复
          </Button>
        </div>
      </Dialog>
    </form>
  );
}

const PREVIEW_WIDTH_MAP: Record<EditorPrefs["maxWidth"], string> = {
  narrow: "480px",
  medium: "580px",
  wide: "100%",
};

function EditorPrefsSection({ onEdited }: { onEdited: () => void }) {
  const prefs = useEditorPrefs();
  const [customSelected, setCustomSelected] = useState(() => Boolean(prefs.customFont.trim()));

  useEffect(() => {
    if (prefs.customFont.trim()) {
      setCustomSelected(true);
    }
  }, [prefs.customFont]);

  function update(patch: Partial<EditorPrefs>) {
    onEdited();
    const next = { ...loadEditorPrefs(), ...patch };
    saveEditorPrefs(next);
  }

  const fontValue = customSelected ? "custom" : prefs.fontFamily;

  return (
    <div className="settings-measure">
      <div className="flat-row">
        <div className="flat-row-label">
          <span className="flat-row-title">编辑模式</span>
        </div>
        <div className="segmented-tabs" role="group" aria-label="编辑模式">
          <button
            type="button"
            className={`segmented-tab ${prefs.mode === "live" ? "is-active" : ""}`}
            aria-pressed={prefs.mode === "live"}
            onClick={() => update({ mode: "live" })}
          >
            实时预览
          </button>
          <button
            type="button"
            className={`segmented-tab ${prefs.mode === "source" ? "is-active" : ""}`}
            aria-pressed={prefs.mode === "source"}
            onClick={() => update({ mode: "source" })}
          >
            源码
          </button>
        </div>
      </div>

      <div className="flat-row">
        <div className="flat-row-label">
          <span className="flat-row-title">正文字体</span>
        </div>
        <div className="font-control-group">
          <div className="font-select-wrap">
            <Select
              label="正文字体"
              compact
              value={fontValue}
              onChange={(value) => {
                if (value === "custom") {
                  setCustomSelected(true);
                  onEdited();
                } else {
                  setCustomSelected(false);
                  update({ fontFamily: value === "sans" ? "sans" : "serif", customFont: "" });
                }
              }}
              options={[
                { value: "serif", label: "霞鹜文楷（内置）" },
                { value: "sans", label: "系统无衬线" },
                { value: "custom", label: "本机自定义字体…" },
              ]}
            />
          </div>
          {customSelected && (
            <Input
              baseline="compact"
              type="text"
              className="font-custom-field"
              aria-label="自定义本机字体名"
              placeholder="输入字体名，如 思源宋体"
              value={prefs.customFont}
              onChange={(event) => update({ customFont: event.target.value })}
              autoFocus
            />
          )}
        </div>
      </div>

      <div className="flat-row">
        <div className="flat-row-label">
          <span className="flat-row-title">正文字号</span>
        </div>
        <div className="segmented-tabs" role="group" aria-label="正文字号">
          {[14, 15, 16, 18, 20].map((size) => (
            <button
              key={size}
              type="button"
              className={`segmented-tab ${prefs.fontSize === size ? "is-active" : ""}`}
              aria-pressed={prefs.fontSize === size}
              onClick={() => update({ fontSize: size })}
            >
              {size}
            </button>
          ))}
        </div>
      </div>

      <div className="flat-row">
        <div className="flat-row-label">
          <span className="flat-row-title">正文行高</span>
        </div>
        <div className="segmented-tabs" role="group" aria-label="正文行高">
          {[1.75, 2.1, 2.4].map((lh) => (
            <button
              key={lh}
              type="button"
              className={`segmented-tab ${prefs.lineHeight === lh ? "is-active" : ""}`}
              aria-pressed={prefs.lineHeight === lh}
              onClick={() => update({ lineHeight: lh })}
            >
              {lh}
            </button>
          ))}
        </div>
      </div>

      <div className="flat-row">
        <div className="flat-row-label">
          <span className="flat-row-title">正文栏宽</span>
        </div>
        <div className="segmented-tabs" role="group" aria-label="正文栏宽">
          {[
            { value: "narrow" as const, label: "窄" },
            { value: "medium" as const, label: "标准" },
            { value: "wide" as const, label: "宽" },
          ].map((option) => (
            <button
              key={option.value}
              type="button"
              className={`segmented-tab ${prefs.maxWidth === option.value ? "is-active" : ""}`}
              aria-pressed={prefs.maxWidth === option.value}
              onClick={() => update({ maxWidth: option.value })}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="editor-live-preview" aria-label="排版实时预览">
        <div
          className="editor-live-preview-sample"
          style={{ maxWidth: PREVIEW_WIDTH_MAP[prefs.maxWidth] }}
        >
          <p>
            暮色漫过青石檐角时，灯笼才一盏盏亮起来。她推开半扇木窗，街巷里浮着微凉的雨意，远处传来更夫敲梆的余响。
          </p>
          <p>案头摊开的旧笺墨迹未干——有些故事一旦落笔，便再也收不回匣中。</p>
        </div>
      </div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function DataServicePanel({
  activeBook,
  books,
  onBookImported,
}: {
  activeBook: Book | null;
  books: Book[];
  onBookImported: () => void;
}) {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [copiedPath, setCopiedPath] = useState(false);
  const [exportBookId, setExportBookId] = useState(activeBook?.id ?? books[0]?.id ?? "");
  const [deletingBackup, setDeletingBackup] = useState<BackupRecord | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);

  const selectedExportBook =
    books.find((item) => item.id === exportBookId) ?? activeBook ?? books[0] ?? null;

  async function reload() {
    setLoading(true);
    setError("");
    try {
      setStatus(await request("/system/status", systemStatusSchema));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void reload();
  }, []);

  async function createBackup() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await flushCreativeDocuments();
      const record = await request("/backups", backupRecordSchema, { method: "POST" });
      setMessage(`已创建备份：${record.name}`);
      await reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteBackup() {
    if (!deletingBackup) return;
    setBusy(true);
    setError("");
    try {
      await remove(`/backups/${encodeURIComponent(deletingBackup.name)}`);
      setDeletingBackup(null);
      await reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function importZip(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const imported = await upload("/books/import", bookSchema, file, "POST", "application/zip");
      setMessage(`已导入作品「${imported.title}」`);
      setExportBookId(imported.id);
      onBookImported();
      await reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  function downloadBook(bookId: string, format: "zip" | "md" | "txt") {
    void flushCreativeDocuments(bookId)
      .then(() => {
        const link = document.createElement("a");
        link.href = `/api/books/${bookId}/export?format=${format}`;
        link.download = "";
        link.click();
      })
      .catch((failure: unknown) => setError(errorText(failure)));
  }

  function downloadBackup(name: string) {
    const link = document.createElement("a");
    link.href = `/api/backups/${encodeURIComponent(name)}`;
    link.download = name;
    link.click();
  }

  async function copyDataDir(dir: string) {
    try {
      await navigator.clipboard.writeText(dir);
      setCopiedPath(true);
      window.setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      /* Clipboard unavailable. */
    }
  }

  return (
    <div className="settings-measure">
      <Alert>{error}</Alert>
      {message && (
        <div className="settings-toast" role="status">
          <Check size={13} />
          {message}
        </div>
      )}

      <div className="settings-sec-head">
        <h3 className="settings-sec-title">作品导入与导出</h3>
      </div>

      <div className="flat-row">
        <div className="flat-row-label">
          <span className="flat-row-title">导入作品</span>
          <span className="flat-row-desc">从单书 ZIP 完整归档恢复一部作品。</span>
        </div>
        <div>
          <input
            ref={importRef}
            type="file"
            accept=".zip,application/zip"
            hidden
            onChange={(event) => {
              void importZip(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <Button variant="secondary" disabled={busy} onClick={() => importRef.current?.click()}>
            <Upload size={14} />
            导入 ZIP
          </Button>
        </div>
      </div>

      <div className="flat-row flat-row-start">
        <div className="flat-row-label flat-row-grow">
          <span className="flat-row-title">导出作品</span>
          <span className="flat-row-desc">
            ZIP 含全部章节、设定与封面（可重新导入）；Markdown / TXT 仅导出纯正文。
          </span>
          {books.length > 0 && selectedExportBook && (
            <div className="settings-book-select">
              <Select
                label="选择要导出的作品"
                compact
                value={selectedExportBook.id}
                onChange={setExportBookId}
                options={books.map((item) => ({ value: item.id, label: item.title }))}
              />
            </div>
          )}
        </div>
        {books.length > 0 && selectedExportBook ? (
          <div className="settings-actions">
            <Button variant="secondary" onClick={() => downloadBook(selectedExportBook.id, "zip")}>
              ZIP
            </Button>
            <Button variant="secondary" onClick={() => downloadBook(selectedExportBook.id, "md")}>
              Markdown
            </Button>
            <Button variant="secondary" onClick={() => downloadBook(selectedExportBook.id, "txt")}>
              TXT
            </Button>
          </div>
        ) : (
          <span className="flat-row-desc">暂无作品</span>
        )}
      </div>

      <div className="settings-sec-head">
        <div>
          <h3 className="settings-sec-title">整库本地备份</h3>
          <p className="settings-sec-sub">
            打包全部作品、对话与封面为底层快照。如需恢复，请先停止墨匣服务，解压备份覆盖下方数据目录后重启。
          </p>
        </div>
        <Button variant="primary" disabled={busy} onClick={() => void createBackup()}>
          <HardDrive size={14} />
          {busy ? "备份中…" : "立即备份"}
        </Button>
      </div>

      {status && status.backups.length > 0 ? (
        <div>
          {status.backups.map((item) => (
            <div className="backup-row" key={item.name}>
              <div className="flat-row-label">
                <span className="flat-row-title">{item.name}</span>
                <span className="flat-row-desc">
                  {formatBytes(item.size_bytes)} ·{" "}
                  {new Date(item.created_at).toLocaleString("zh-CN")}
                </span>
              </div>
              <div className="settings-actions settings-actions-tight">
                <Button
                  type="button"
                  variant="icon"
                  tone="accent"
                  title="下载备份"
                  aria-label={`下载备份 ${item.name}`}
                  onClick={() => downloadBackup(item.name)}
                >
                  <Download size={14} />
                </Button>
                <Button
                  type="button"
                  variant="icon"
                  tone="danger"
                  title="删除备份"
                  aria-label={`删除备份 ${item.name}`}
                  onClick={() => setDeletingBackup(item)}
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="flat-row-desc">暂无本地备份。</p>
      )}

      <div className="settings-sec-head">
        <h3 className="settings-sec-title">本机服务与存储</h3>
        <Button type="button" variant="link" disabled={loading} onClick={() => void reload()}>
          <RefreshCw size={12} className="spin-icon" />
          刷新
        </Button>
      </div>

      {loading && !status ? (
        <p className="flat-row-desc">正在读取本机服务状态…</p>
      ) : status ? (
        <div>
          <div className="kv-row">
            <span className="kv-key">服务地址</span>
            <span className="kv-val">
              <span className="kv-code">{`http://${status.host}:${status.port}`}</span>
            </span>
          </div>
          <div className="kv-row">
            <span className="kv-key">内容规模</span>
            <span className="kv-val">
              {status.books} 部作品 · {status.sessions} 段对话
            </span>
          </div>
          <div className="kv-row">
            <span className="kv-key">数据占用</span>
            <span className="kv-val">
              {formatBytes(status.database_bytes + status.wal_bytes + status.attachments_bytes)}
            </span>
          </div>
          <div className="kv-row">
            <span className="kv-key">数据目录</span>
            <span className="kv-val">
              <span className="kv-code" title={status.data_dir}>
                {status.data_dir}
              </span>
              <Button
                type="button"
                variant="link"
                onClick={() => void copyDataDir(status.data_dir)}
              >
                {copiedPath ? (
                  <>
                    <Check size={12} />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy size={12} />
                    复制
                  </>
                )}
              </Button>
            </span>
          </div>
        </div>
      ) : null}

      <Dialog
        open={deletingBackup !== null}
        onOpenChange={(value) => {
          if (!value && !busy) setDeletingBackup(null);
        }}
        title="删除备份"
        description={`确定删除本地备份「${deletingBackup?.name ?? ""}」吗？删除后无法恢复。`}
      >
        <Alert>{error}</Alert>
        <div className="dialog-actions">
          <Button disabled={busy} onClick={() => setDeletingBackup(null)}>
            取消
          </Button>
          <Button variant="danger" disabled={busy} onClick={() => void confirmDeleteBackup()}>
            确认删除
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
