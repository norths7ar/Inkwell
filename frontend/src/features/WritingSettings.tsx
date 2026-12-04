import { useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { z } from "zod";
import { Alert, Button, Dialog, Textarea } from "../components/ui";
import { errorText, request } from "../lib/api";
import { modeSchema, promptSchema, settingsSchema } from "../lib/schema";
import { useSettingsDraft } from "./settingsDrafts";

export type Prompt = z.infer<typeof promptSchema>;
type Mode = Prompt["mode"];
const writingDraftsSchema = z.object({
  rules: z.string().optional(),
  prompts: z.partialRecord(modeSchema, z.string().nullable()),
});
type Status = { state: "saving" | "saved" | "failed"; error?: string };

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

export function useWritingSettings({
  rules,
  prompts,
  onRulesSaved,
  onPromptSaved,
}: {
  rules: string | undefined;
  prompts: Prompt[];
  onRulesSaved: (markdown: string) => void;
  onPromptSaved: (value: Prompt) => void;
}) {
  const [draft, setDraft, storageFailed] = useSettingsDraft(
    "inkwell:ai-writing-draft:v1",
    writingDraftsSchema,
    { prompts: {} },
  );
  const [mode, setMode] = useState<Mode>("discuss");
  const [rulesStatus, setRulesStatus] = useState<Status | null>(null);
  const [promptStatus, setPromptStatus] = useState<Partial<Record<Mode, Status>>>({});
  const savingRules = useRef(false);
  const savingPrompts = useRef(new Set<Mode>());

  const currentRules = draft.rules ?? rules ?? "";
  const rulesDirty = draft.rules !== undefined && draft.rules !== rules;
  const promptText = (item: Prompt) => {
    const text = draft.prompts[item.mode];
    return text === null ? item.default_markdown : (text ?? item.markdown);
  };
  const promptDirty = (item: Prompt) => promptText(item) !== item.markdown;
  const dirty =
    rulesDirty ||
    (prompts.length ? prompts.some(promptDirty) : Object.keys(draft.prompts).length > 0);

  function changeRules(markdown: string) {
    setDraft((current) => ({ ...current, rules: markdown === rules ? undefined : markdown }));
    setRulesStatus(null);
  }

  function changePrompt(item: Prompt, markdown: string | null) {
    setDraft((current) => ({
      ...current,
      prompts: {
        ...current.prompts,
        [item.mode]: (markdown ?? item.default_markdown) === item.markdown ? undefined : markdown,
      },
    }));
    setPromptStatus((current) => ({ ...current, [item.mode]: undefined }));
  }

  async function saveRules() {
    if (!rulesDirty || savingRules.current) return;
    savingRules.current = true;
    setRulesStatus({ state: "saving" });
    try {
      const result = await request("/settings", settingsSchema, {
        method: "PATCH",
        body: { global_rules_markdown: currentRules },
      });
      onRulesSaved(result.global_rules_markdown);
      setDraft((current) =>
        current.rules === currentRules ? { ...current, rules: undefined } : current,
      );
      setRulesStatus({ state: "saved" });
    } catch (failure) {
      setRulesStatus({ state: "failed", error: errorText(failure) });
    } finally {
      savingRules.current = false;
    }
  }

  async function savePrompt(item: Prompt) {
    const { mode } = item;
    if (!promptDirty(item) || savingPrompts.current.has(mode)) return;
    const submitted = draft.prompts[mode];
    savingPrompts.current.add(mode);
    function report(status: Status) {
      setPromptStatus((current) => ({ ...current, [mode]: status }));
    }
    report({ state: "saving" });
    try {
      const saved = await request(
        `/settings/prompts/${mode}`,
        promptSchema,
        submitted === null
          ? { method: "DELETE" }
          : { method: "PUT", body: { markdown: submitted } },
      );
      onPromptSaved(saved);
      setDraft((current) =>
        current.prompts[mode] === submitted
          ? { ...current, prompts: { ...current.prompts, [mode]: undefined } }
          : current,
      );
      report({ state: "saved" });
    } catch (failure) {
      report({ state: "failed", error: errorText(failure) });
    } finally {
      savingPrompts.current.delete(mode);
    }
  }

  return {
    mode,
    setMode,
    currentRules,
    rulesDirty,
    rulesStatus,
    prompts,
    promptStatus,
    promptDirty,
    promptText,
    changeRules,
    changePrompt,
    saveRules,
    savePrompt,
    dirty,
    atRisk: dirty && storageFailed,
  };
}

export function AiWritingSettings({ writing }: { writing: ReturnType<typeof useWritingSettings> }) {
  const [reset, setReset] = useState(false);
  const { mode, setMode, prompts, rulesStatus } = writing;
  const item = prompts.find((prompt) => prompt.mode === mode);
  const activeMeta = modeMeta.find((entry) => entry.value === mode) ?? modeMeta[0];
  const prompt = item ? writing.promptText(item) : "";
  const presetDefault = item?.default_markdown;
  const status = writing.promptStatus[mode];
  const busy = status?.state === "saving";
  const rulesBusy = rulesStatus?.state === "saving";

  return (
    <div className="settings-measure settings-writing">
      <section>
        <div className="settings-sec-head">
          <div>
            <h3 className="settings-sec-title">全局写作规则</h3>
            <p className="settings-sec-sub">对所有作品生效，作为 AI 对话与创作的基础约束。</p>
          </div>
          <Button
            variant="primary"
            disabled={rulesBusy || !writing.rulesDirty}
            onClick={() => void writing.saveRules()}
          >
            {rulesBusy ? "保存中…" : rulesStatus?.state === "saved" ? "规则已保存" : "保存规则"}
          </Button>
        </div>
        <Textarea
          aria-label="全局写作规则"
          baseline="prose"
          rows={11}
          disabled={rulesBusy}
          value={writing.currentRules}
          onChange={(event) => writing.changeRules(event.target.value)}
          placeholder="记录个人文风偏好、忌用表达或通用叙事约束…"
        />
        <p className="settings-footer-hint">单部作品可在作品菜单的「作品设置」中编辑专属规则。</p>
        <Alert>{rulesStatus?.error}</Alert>
      </section>
      <section>
        <div className="settings-sec-head">
          <h3 className="settings-sec-title">写作模式提示词</h3>
        </div>
        <div className="settings-sec-head settings-prompt-actions">
          <div className="segmented-tabs" role="tablist" aria-label="选择写作模式">
            {modeMeta.map((meta) => {
              const entry = prompts.find((candidate) => candidate.mode === meta.value);
              const draft = entry && writing.promptDirty(entry);
              const customized = entry && entry.markdown !== entry.default_markdown;
              return (
                <button
                  key={meta.value}
                  type="button"
                  role="tab"
                  aria-selected={mode === meta.value}
                  className={`segmented-tab ${mode === meta.value ? "is-active" : ""}`}
                  onClick={() => setMode(meta.value)}
                >
                  <span>{meta.label}</span>
                  {(draft || customized) && (
                    <span
                      className="tab-modified-dot"
                      title={draft ? "未保存" : "已自定义"}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
          <div className="settings-actions">
            <Button
              variant="link"
              disabled={busy || !item || prompt === presetDefault}
              onClick={() => setReset(true)}
            >
              <RotateCcw size={13} className="spin-icon" /> 恢复默认
            </Button>
            <Button
              variant="primary"
              disabled={busy || !item || !writing.promptDirty(item)}
              onClick={() => {
                if (item) void writing.savePrompt(item);
              }}
            >
              {busy ? "保存中…" : status?.state === "saved" ? "提示词已保存" : "保存提示词"}
            </Button>
          </div>
        </div>
        <p className="flat-row-desc settings-description">{activeMeta.toolsHint}</p>
        {item && (
          <Textarea
            disabled={busy}
            aria-label={`${activeMeta.fullLabel}提示词`}
            baseline="prose"
            rows={13}
            value={prompt}
            onChange={(event) => writing.changePrompt(item, event.target.value)}
          />
        )}
        <Alert>{status?.error}</Alert>
      </section>
      <Dialog
        open={reset}
        onOpenChange={setReset}
        title="恢复默认提示词"
        description={`将「${activeMeta.fullLabel}」的草稿替换为内置默认提示词。保存提示词后才会生效。`}
      >
        <div className="dialog-actions">
          <Button onClick={() => setReset(false)}>取消</Button>
          <Button
            variant="primary"
            onClick={() => {
              if (item) writing.changePrompt(item, null);
              setReset(false);
            }}
          >
            确认恢复
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
