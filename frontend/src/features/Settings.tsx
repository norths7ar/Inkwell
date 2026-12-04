import { useCallback, useEffect, useRef, useState } from "react";
import { Cable, HardDrive, MessageSquareCode, Type, X } from "lucide-react";
import { Alert, Button, Dialog } from "../components/ui";
import { errorText, request } from "../lib/api";
import { useEditorModeShortcut } from "../lib/editorPrefs";
import { useEvents } from "../lib/events";
import {
  modelSchema,
  presetSchema,
  promptSchema,
  providerSchema,
  settingsSchema,
} from "../lib/schema";
import { EditorPrefsSection } from "./EditorPrefsSection";
import { ModelSettings } from "./ModelSettings";
import { DataServicePanel } from "./SettingsData";
import { useModelConfiguration, type GlobalSettings, type Preset } from "./modelConfiguration";
import { useSettingsUnloadWarning } from "./settingsDrafts";
import { AiWritingSettings, useWritingSettings, type Prompt } from "./WritingSettings";
import type { Model, Provider } from "../lib/schema";
import "./settings.css";

type SectionId = "editor" | "writing" | "models" | "data";
const sections: readonly {
  value: SectionId;
  label: string;
  group: "writing" | "system";
  icon: typeof Cable;
}[] = [
  { value: "editor", label: "编辑与阅读", group: "writing", icon: Type },
  { value: "writing", label: "AI 写作", group: "writing", icon: MessageSquareCode },
  { value: "models", label: "模型配置", group: "system", icon: Cable },
  { value: "data", label: "数据与备份", group: "system", icon: HardDrive },
];
const navGroups = [
  { id: "writing", label: "创作" },
  { id: "system", label: "系统" },
] as const;
const configResources = new Set(["provider", "model", "settings", "prompt", "model_catalog"]);

type LoadedSettings = {
  providers: Provider[];
  models: Model[];
  settings: GlobalSettings;
  presets: Preset[];
  prompts: Prompt[];
};

export function Settings({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  useEditorModeShortcut(open);
  const [tab, setTab] = useState<SectionId | null>(null);
  const [data, setData] = useState<LoadedSettings | null>(null);
  const [loadError, setLoadError] = useState("");
  const currentLoad = useRef<AbortController | null>(null);

  const reload = useCallback(async () => {
    currentLoad.current?.abort();
    const controller = new AbortController();
    currentLoad.current = controller;
    setLoadError("");
    const { signal } = controller;
    try {
      const [providers, models, presets, settings, prompts] = await Promise.all([
        request("/providers", providerSchema.array(), { signal }),
        request("/models", modelSchema.array(), { signal }),
        request("/provider-presets", presetSchema.array(), { signal }),
        request("/settings", settingsSchema, { signal }),
        request("/settings/prompts", promptSchema.array(), { signal }),
      ]);
      if (signal.aborted) return;
      setData({ providers, models, presets, settings, prompts });
      const anyEnabled = models.some(
        (model) =>
          model.enabled &&
          providers.some((provider) => provider.id === model.provider_id && provider.enabled),
      );
      setTab((current) => current ?? (anyEnabled ? "editor" : "models"));
    } catch (failure) {
      if (!signal.aborted) {
        setLoadError(errorText(failure));
        setTab((current) => current ?? "editor");
      }
    } finally {
      if (currentLoad.current === controller) currentLoad.current = null;
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void reload();
    return () => currentLoad.current?.abort();
  }, [open, reload]);

  useEvents((event) => {
    if (!open) return;
    if (
      event.type === "resync_required" ||
      (event.type === "content_changed" && event.resource && configResources.has(event.resource))
    )
      void reload();
  });

  function saved() {
    // A GET started before this commit cannot replace its newer baseline.
    if (currentLoad.current && !currentLoad.current.signal.aborted) void reload();
    onSaved();
  }

  const configuration = useModelConfiguration({
    baseline: data,
    onSaved: ({ providers, models, settings }) => {
      setData(
        (current) =>
          current && {
            ...current,
            providers,
            models,
            settings: {
              ...settings,
              global_rules_markdown: current.settings.global_rules_markdown,
            },
          },
      );
      saved();
    },
    onReloadModels: reload,
  });

  const writing = useWritingSettings({
    rules: data?.settings.global_rules_markdown,
    prompts: data?.prompts ?? [],
    onRulesSaved: (markdown) => {
      setData(
        (current) =>
          current && {
            ...current,
            settings: { ...current.settings, global_rules_markdown: markdown },
          },
      );
      saved();
    },
    onPromptSaved: (prompt) => {
      setData(
        (current) =>
          current && {
            ...current,
            prompts: current.prompts.map((item) => (item.mode === prompt.mode ? prompt : item)),
          },
      );
      saved();
    },
  });

  useSettingsUnloadWarning(configuration.atRisk || writing.atRisk);

  const loading = !data && !loadError;
  const activeSection = sections.find((section) => section.value === tab);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      protectOutside={configuration.dirty || writing.dirty}
      title="设置"
      hideHeader
      className="settings-dialog"
      wide
    >
      <div className="settings-layout">
        <nav className="settings-navigation" aria-label="设置分类">
          <div className="settings-sidebar-title">设置</div>
          <div className="settings-sidebar-list">
            {navGroups.map(({ id, label }) => (
              <div className="settings-nav-group" key={id}>
                <div className="settings-nav-group-label">{label}</div>
                {sections
                  .filter((section) => section.group === id)
                  .map((section) => {
                    const Icon = section.icon;
                    return (
                      <button
                        key={section.value}
                        type="button"
                        className={`settings-nav-item ${tab === section.value ? "is-active" : ""}`}
                        aria-current={tab === section.value ? "page" : undefined}
                        disabled={loading}
                        onClick={() => setTab(section.value)}
                      >
                        <Icon size={15} />
                        <span>{section.label}</span>
                        {((section.value === "writing" && writing.dirty) ||
                          (section.value === "models" && configuration.dirty)) && (
                          <span className="tab-modified-dot" title="未保存" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
              </div>
            ))}
          </div>
        </nav>
        <div className="settings-content">
          <header className="settings-pane-header">
            <h2>{activeSection?.label ?? "设置"}</h2>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="关闭设置"
              onClick={() => onOpenChange(false)}
            >
              <X size={16} />
            </Button>
          </header>
          <div className="settings-scroll" key={tab}>
            <Alert>{loadError}</Alert>
            {loading && (
              <p className="muted" role="status">
                正在读取设置…
              </p>
            )}
            {tab === "editor" && <EditorPrefsSection />}
            {tab === "writing" && data && <AiWritingSettings writing={writing} />}
            {tab === "models" && data && (
              <ModelSettings
                configuration={configuration}
                presets={data.presets}
                onReloadModels={reload}
              />
            )}
            {tab === "data" && <DataServicePanel />}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
