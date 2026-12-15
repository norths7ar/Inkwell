import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Database, NotebookPen, Settings2, SlidersHorizontal } from "lucide-react";
import { Alert, Button, Dialog } from "../../components/ui";
import { errorText, request } from "../../lib/api";
import { useEditorModeShortcut } from "../../lib/editorPrefs";
import { useEvents } from "../../lib/events";
import {
  modelSchema,
  presetSchema,
  promptSchema,
  providerSchema,
  settingsSchema,
  type Model,
  type Provider,
} from "../../lib/schema";
import { EditorReadingSettings } from "./EditorReadingSettings";
import { ModelSettings } from "./ModelSettings";
import { DataAbout } from "./DataAbout";

import { useModelConfiguration, type GlobalSettings, type Preset } from "./modelConfiguration";
import { useSettingsUnloadWarning } from "./settingsDrafts";
import { AiWritingSettings, useWritingSettings, type Prompt } from "./WritingSettings";

import "./settings.css";
import "./global-settings-page.css";

type SectionId = "editor" | "writing" | "models" | "data";
const sections = [
  {
    value: "editor",
    label: "编辑与阅读",
    icon: SlidersHorizontal,
    description: "设置编辑方式与正文排版，查看实时样张。",
  },
  {
    value: "writing",
    label: "AI 写作",
    icon: NotebookPen,
    description: "管理各作品共用的写作规则和提示词。",
  },
  {
    value: "models",
    label: "模型配置",
    icon: Settings2,
    description: "管理服务商、可用模型与默认模型。",
  },
  {
    value: "data",
    label: "数据与关于",
    icon: Database,
    description: "管理备份与恢复，查看应用版本及字体信息。",
  },
] as const;
const configResources = new Set(["provider", "model", "settings", "prompt", "model_catalog"]);

type LoadedSettings = {
  providers: Provider[];
  models: Model[];
  settings: GlobalSettings;
  presets: Preset[];
  prompts: Prompt[];
};

export function useGlobalSettingsPage({
  open,
  onOpenChange,
  standalone = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  standalone?: boolean;
}) {
  useEditorModeShortcut(open);
  const [tab, setTab] = useState<SectionId | null>(null);
  const [data, setData] = useState<LoadedSettings | null>(null);
  const [loadError, setLoadError] = useState("");
  const currentLoad = useRef<AbortController | null>(null);
  const pageRef = useRef<HTMLElement>(null);
  const [leaveAttempt, setLeaveAttempt] = useState(0);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [catalogBusy, setCatalogBusy] = useState(false);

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

  const dirty = configuration.dirty || writing.dirty;
  useSettingsUnloadWarning(configuration.atRisk || writing.atRisk);

  const allowLeave = useCallback(() => {
    if (!open || !dirty) return true;
    setTab(configuration.dirty ? "models" : "writing");
    setLeaveAttempt((attempt) => attempt + 1);
    return false;
  }, [open, dirty, configuration.dirty]);

  useEffect(() => {
    if (!open || !leaveAttempt) return;
    const actions = pageRef.current?.querySelector<HTMLElement>(
      tab === "models"
        ? ".global-settings-save-actions"
        : '[data-settings-dirty="true"] [data-settings-actions]',
    );
    if (!actions) return;
    if (tab === "writing") actions.scrollIntoView?.({ block: "nearest" });
    actions
      .querySelector<HTMLButtonElement>(
        "[data-settings-save]:not(:disabled), .settings-save-action:not(:disabled)",
      )
      ?.focus({ preventScroll: true });
    if (actions.animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const animation = actions.animate(
        [
          { transform: "translateX(0)" },
          { transform: "translateX(-3px)" },
          { transform: "translateX(3px)" },
          { transform: "translateX(-1px)" },
          { transform: "translateX(0)" },
        ],
        { duration: 240, easing: "ease-out" },
      );
      return () => animation.cancel();
    }
  }, [leaveAttempt, open, tab]);

  const loading = !data && !loadError;
  const activeSection = sections.find((section) => section.value === tab);

  const page = !open ? null : (
    <section ref={pageRef} className="global-settings-page" aria-label="全局设置">
      <header className="global-settings-page-header settings-page-header">
        {standalone && (
          <Button
            variant="link"
            className="settings-home-return"
            aria-label="返回书架"
            title="返回书架"
            onClick={() => {
              if (allowLeave()) onOpenChange(false);
            }}
          >
            <ArrowLeft size={18} />
          </Button>
        )}
        <div className="global-settings-title">
          <span aria-hidden="true">PREFERENCES</span>
          <h1>全局设置</h1>
        </div>
        <nav className="global-settings-tabs" aria-label="设置分类">
          {sections.map((section) => {
            const dirty =
              (section.value === "writing" && writing.dirty) ||
              (section.value === "models" && configuration.dirty);
            return (
              <button
                key={section.value}
                type="button"
                aria-current={tab === section.value ? "page" : undefined}
                aria-controls="global-settings-content"
                onClick={() => {
                  setTab(section.value);
                  setLeaveAttempt(0);
                }}
              >
                <section.icon size={18} aria-hidden="true" />
                {section.label}
                {dirty && <span className="tab-modified-dot" role="img" aria-label="未保存" />}
              </button>
            );
          })}
        </nav>
      </header>
      <div className="global-settings-folio">
        <div className="global-settings-heading">
          {activeSection && (
            <div>
              <h2>{activeSection.label}</h2>
              <p>{activeSection.description}</p>
            </div>
          )}
          <div className="global-settings-header-actions">
            {leaveAttempt > 0 && dirty && (
              <span className="settings-leave-hint" role="status">
                有未保存更改
              </span>
            )}
            {tab === "models" && (
              <div className="global-settings-save-actions">
                <Button
                  variant="link"
                  disabled={!configuration.dirty || configuration.saving || catalogBusy}
                  onClick={() => setConfirmDiscard(true)}
                >
                  放弃更改
                </Button>
                <Button
                  variant="primary"
                  className="settings-save-action"
                  disabled={!configuration.dirty || configuration.saving || catalogBusy}
                  onClick={() => void configuration.save()}
                >
                  {configuration.saving ? "保存中…" : "保存更改"}
                </Button>
              </div>
            )}
          </div>
        </div>
        <div
          id="global-settings-content"
          className={`global-settings-content global-settings-${tab ?? "editor"}`}
          key={tab}
        >
          <Alert>{loadError}</Alert>
          {loadError && (
            <Button variant="link" onClick={() => void reload()}>
              重新读取设置
            </Button>
          )}
          {loading && (
            <p className="muted" role="status">
              正在读取设置…
            </p>
          )}
          {tab === "editor" && <EditorReadingSettings />}
          {tab === "writing" && data && (
            <AiWritingSettings
              writing={writing}
              onDiscardRules={() => writing.changeRules(data.settings.global_rules_markdown)}
            />
          )}
          {tab === "models" && data && (
            <>
              <Alert>{configuration.error}</Alert>
              <ModelSettings
                configuration={configuration}
                presets={data.presets}
                onReloadModels={reload}
                onCatalogBusyChange={setCatalogBusy}
              />
            </>
          )}
          {tab === "data" && <DataAbout />}
        </div>
      </div>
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
    </section>
  );
  return { page, allowLeave };
}
