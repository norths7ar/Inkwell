import { useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { z } from "zod";
import { Alert, Button, Dialog, Textarea } from "../../components/ui";
import { errorText, request } from "../../lib/api";
import { modeSchema, promptSchema, settingsSchema } from "../../lib/schema";
import { useSettingsDraft } from "./settingsDrafts";
import "./settings-content.css";

export type Prompt = z.infer<typeof promptSchema>;
type Mode = Prompt["mode"];
const writingDraftsSchema = z.object({
  rules: z.string().optional(),
  prompts: z.partialRecord(modeSchema, z.string().nullable()),
});
type Status = { state: "saving" | "saved" | "failed"; error?: string };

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

type WritingSettings = ReturnType<typeof useWritingSettings>;

const modes = [
  {
    mode: "discuss",
    title: "讨论模式",
    description: "适合头脑风暴与梳理设定：可阅读正文与设定，可提交设定修改建议，不会改写章节正文。",
  },
  {
    mode: "write",
    title: "写作模式",
    description: "适合正文起草与润色：按对话范围读取资料，提交正文或设定的修改建议，由你审阅。",
  },
  {
    mode: "review",
    title: "审阅模式",
    description: "适合校对与伏笔核查：严格只读全部章节与设定，不会提出或写入任何修改。",
  },
] as const;

function PromptEditor({
  item,
  meta,
  writing,
}: {
  item: Prompt;
  meta: (typeof modes)[number];
  writing: WritingSettings;
}) {
  const [confirmation, setConfirmation] = useState<"reset" | "discard" | null>(null);
  const prompt = writing.promptText(item);
  const dirty = writing.promptDirty(item);
  const status = writing.promptStatus[item.mode];
  const busy = status?.state === "saving";
  const headingId = `prompt-${item.mode}`;
  const discarding = confirmation === "discard";

  return (
    <section className="writing-section" aria-labelledby={headingId} data-settings-dirty={dirty}>
      <header className="writing-header">
        <h2 id={headingId}>{meta.title}提示词</h2>
        <div className="writing-actions" data-settings-actions>
          <span className="writing-state" role="status">
            {busy
              ? ""
              : dirty
                ? "未保存"
                : item.markdown !== item.default_markdown
                  ? "已自定义"
                  : ""}
          </span>
          {dirty && (
            <Button variant="link" disabled={busy} onClick={() => setConfirmation("discard")}>
              放弃更改
            </Button>
          )}
          <Button
            variant="link"
            disabled={busy || prompt === item.default_markdown}
            onClick={() => setConfirmation("reset")}
          >
            <RotateCcw size={13} /> 恢复默认
          </Button>
          <Button
            variant="link"
            tone="accent"
            data-settings-save
            disabled={busy || !dirty}
            onClick={() => void writing.savePrompt(item)}
          >
            {busy ? "保存中…" : status?.state === "saved" ? "提示词已保存" : "保存提示词"}
          </Button>
        </div>
      </header>
      <p className="writing-description">{meta.description}</p>
      <Textarea
        aria-labelledby={headingId}
        baseline="prose"
        rows={8}
        disabled={busy}
        value={prompt}
        onChange={(event) => writing.changePrompt(item, event.target.value)}
      />
      <Alert>{status?.error}</Alert>
      <Dialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
        title={discarding ? "放弃提示词更改" : "恢复默认提示词"}
        description={
          discarding
            ? `将「${meta.title}」的提示词恢复到上次保存的内容？未保存的更改将丢失。`
            : `将「${meta.title}」的草稿替换为内置默认提示词。保存提示词后才会生效。`
        }
      >
        <div className="dialog-actions">
          <Button onClick={() => setConfirmation(null)}>取消</Button>
          <Button
            variant="primary"
            tone={discarding ? "danger" : "neutral"}
            onClick={() => {
              writing.changePrompt(item, discarding ? item.markdown : null);
              setConfirmation(null);
            }}
          >
            {discarding ? "确认放弃" : "确认恢复"}
          </Button>
        </div>
      </Dialog>
    </section>
  );
}

export function AiWritingSettings({
  writing,
  onDiscardRules,
}: {
  writing: WritingSettings;
  onDiscardRules: () => void;
}) {
  const [discardRules, setDiscardRules] = useState(false);
  const { rulesStatus } = writing;
  const rulesBusy = rulesStatus?.state === "saving";

  return (
    <div className="writing-settings">
      <section
        className="writing-section"
        aria-labelledby="global-rules"
        data-settings-dirty={writing.rulesDirty}
      >
        <header className="writing-header">
          <h2 id="global-rules">全局写作规则</h2>
          <div className="writing-actions" data-settings-actions>
            <span className="writing-state" role="status">
              {writing.rulesDirty && !rulesBusy ? "未保存" : ""}
            </span>
            {writing.rulesDirty && (
              <Button variant="link" disabled={rulesBusy} onClick={() => setDiscardRules(true)}>
                放弃更改
              </Button>
            )}
            <Button
              variant="link"
              tone="accent"
              data-settings-save
              disabled={rulesBusy || !writing.rulesDirty}
              onClick={() => void writing.saveRules()}
            >
              {rulesBusy ? "保存中…" : rulesStatus?.state === "saved" ? "规则已保存" : "保存规则"}
            </Button>
          </div>
        </header>
        <p className="writing-description">对所有作品生效，作为 AI 对话与创作的基础约束。</p>
        <Textarea
          aria-labelledby="global-rules"
          baseline="prose"
          rows={8}
          disabled={rulesBusy}
          value={writing.currentRules}
          onChange={(event) => writing.changeRules(event.target.value)}
          placeholder="记录个人文风偏好、忌用表达或通用叙事约束…"
        />
        <p className="writing-hint">单部作品可在作品菜单的「作品设置」中编辑专属规则。</p>
        <Alert>{rulesStatus?.error}</Alert>
        <Dialog
          open={discardRules}
          onOpenChange={setDiscardRules}
          title="放弃写作规则更改"
          description="将全局写作规则恢复到上次保存的内容？未保存的更改将丢失。"
        >
          <div className="dialog-actions">
            <Button onClick={() => setDiscardRules(false)}>取消</Button>
            <Button
              variant="primary"
              tone="danger"
              onClick={() => {
                onDiscardRules();
                setDiscardRules(false);
              }}
            >
              确认放弃
            </Button>
          </div>
        </Dialog>
      </section>
      {modes.map((meta) => {
        const item = writing.prompts.find((prompt) => prompt.mode === meta.mode);
        return item ? (
          <PromptEditor key={meta.mode} item={item} meta={meta} writing={writing} />
        ) : null;
      })}
    </div>
  );
}
