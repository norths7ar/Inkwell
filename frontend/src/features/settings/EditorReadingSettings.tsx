import { useId, useState } from "react";
import { BookOpen } from "lucide-react";
import { Button, Select } from "../../components/ui";
import { EDITOR_FONT_IDS, EDITOR_FONTS, useEditorFontStatus } from "../../lib/editorFonts";
import {
  DEFAULT_EDITOR_PREFS,
  EDITOR_PREF_LIMITS,
  isDefaultEditorPrefs,
  saveEditorPrefs,
  useEditorPrefs,
  type EditorPrefs,
} from "../../lib/editorPrefs";
import "./editor-reading-settings.css";

const FONT_OPTIONS = EDITOR_FONT_IDS.map((value) => ({
  value,
  label: EDITOR_FONTS[value].label,
}));
const MODE_OPTIONS = [
  { value: "live", label: "实时预览" },
  { value: "source", label: "源码" },
] as const;
const NUMERIC_SETTINGS = [
  { field: "fontSize", label: "字号", unit: "px" },
  { field: "lineHeight", label: "行高" },
  { field: "paragraphSpacing", label: "段距", unit: "px" },
] as const;

const SAMPLE_TITLE = "渡口的灯";
const SAMPLE_PARAGRAPHS = [
  "天刚擦黑，河对岸就亮起了一盏灯。船还没来，沈遥便在石阶上坐下，把沾了雨水的包袱挪到膝头。渡口的木牌被风吹得轻轻作响，她用手扶住它，认出了底下那道刻痕。十年前离家时，她曾把钥匙藏在这里。",
  "等到第三盏灯亮起来，水面上才有了桨声。撑船的人披着旧蓑衣，靠岸时没有往她这边看，只弯腰把绳子绕了两圈。她从怀里摸出那封信，想着若是这回仍不交出去，便再也找不到寄信的人了。",
  "「还去北岸吗？」他问。她站起来，拍掉裙边的沙，说去。船顺着水势离岸，原先听得见的犬吠，慢慢只剩下桨叶拨开的水声。",
];

function NumericPreference({
  field,
  label,
  unit,
  value,
  onCommit,
}: {
  field: keyof typeof EDITOR_PREF_LIMITS;
  label: string;
  unit?: string;
  value: number;
  onCommit: (value: number) => void;
}) {
  const messageId = useId();
  const [draft, setDraft] = useState<{
    text: string;
    originalValue: number;
    invalid: boolean;
  }>();
  const currentDraft = draft?.originalValue === value ? draft : undefined;
  const { min, max } = EDITOR_PREF_LIMITS[field];
  const range = `${min}–${max}${unit ? ` ${unit}` : ""}`;

  function commit(text: string) {
    const number = Number(text);
    if (!/^\d+(?:\.\d+)?$/.test(text) || number < min || number > max) {
      setDraft({ text, originalValue: value, invalid: true });
      return;
    }
    setDraft(undefined);
    onCommit(number);
  }

  return (
    <div className="editor-reading-number">
      <label>
        <span className="editor-reading-label">{label}</span>
        <span className="editor-reading-input">
          <input
            type="text"
            inputMode="decimal"
            aria-describedby={messageId}
            aria-invalid={currentDraft?.invalid || undefined}
            value={currentDraft?.text ?? String(value)}
            onChange={(event) =>
              setDraft({
                text: event.target.value,
                originalValue: value,
                invalid: false,
              })
            }
            onBlur={(event) => {
              if (currentDraft) commit(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.key !== "Enter") return;
              event.preventDefault();
              commit(event.currentTarget.value);
            }}
          />
          {unit && <span aria-hidden="true">{unit}</span>}
        </span>
      </label>
      <span
        id={messageId}
        className={currentDraft?.invalid ? "editor-reading-invalid" : "sr-only"}
        role={currentDraft?.invalid ? "alert" : undefined}
      >
        {currentDraft?.invalid ? "请输入 " : "范围："}
        {range}
      </span>
    </div>
  );
}

export function EditorReadingSettings() {
  const prefs = useEditorPrefs();
  const [undoPrefs, setUndoPrefs] = useState<EditorPrefs | null>(null);
  const [draftReset, setDraftReset] = useState(0);
  const fontStatus = useEditorFontStatus(prefs.fontId);
  const isDefault = isDefaultEditorPrefs(prefs);
  const canUndo = isDefault && undoPrefs !== null;
  const { family, fallback } = EDITOR_FONTS[prefs.fontId];

  function update<K extends keyof EditorPrefs>(field: K, value: EditorPrefs[K]) {
    if (prefs[field] === value) return;
    setUndoPrefs(null);
    saveEditorPrefs({ ...prefs, [field]: value });
  }

  return (
    <div className="editor-reading-settings">
      <div className="editor-reading-controls">
        <div className="editor-reading-control-row">
          <div className="editor-reading-font">
            <Select
              baseline="compact"
              label="正文字体"
              value={prefs.fontId}
              options={FONT_OPTIONS}
              onChange={(value) => {
                const font = EDITOR_FONT_IDS.find((item) => item === value);
                if (font) update("fontId", font);
              }}
            />
          </div>
          <div>
            <span className="editor-reading-label editor-reading-mode-label">
              编辑模式 <kbd>Ctrl + E</kbd>
            </span>
            <div className="editor-reading-mode" role="group" aria-label="编辑模式">
              {MODE_OPTIONS.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={prefs.mode === value}
                  onClick={() => update("mode", value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="editor-reading-control-row">
          {NUMERIC_SETTINGS.map((setting) => (
            <NumericPreference
              key={`${draftReset}:${setting.field}`}
              {...setting}
              value={prefs[setting.field]}
              onCommit={(value) => update(setting.field, value)}
            />
          ))}
          <label className="editor-reading-margin">
            <span className="editor-reading-label">
              正文页边距 <span aria-hidden="true">{prefs.pageMargin}%</span>
            </span>
            <input
              type="range"
              min={EDITOR_PREF_LIMITS.pageMargin.min}
              max={EDITOR_PREF_LIMITS.pageMargin.max}
              value={prefs.pageMargin}
              aria-valuetext={`${prefs.pageMargin}%`}
              onChange={(event) => update("pageMargin", event.target.valueAsNumber)}
            />
          </label>
          <Button
            variant="ghost"
            size="compact"
            disabled={isDefault && !canUndo}
            onClick={() => {
              saveEditorPrefs(canUndo ? undoPrefs : DEFAULT_EDITOR_PREFS);
              setUndoPrefs(canUndo ? null : prefs);
              setDraftReset((count) => count + 1);
            }}
          >
            {canUndo ? "撤销恢复" : "恢复默认"}
          </Button>
        </div>
      </div>
      <section className="editor-reading-proof" aria-label="正文排版预览">
        <div className="editor-reading-proof-caption">
          <BookOpen size={15} aria-hidden="true" />
          正文样张
        </div>
        <div className="editor-reading-preview" tabIndex={0} aria-label="样张正文">
          {fontStatus === "failed" && (
            <p className="editor-reading-font-warning" role="status">
              内置字体加载失败，暂用备用字体。
            </p>
          )}
          <article
            className="editor-reading-sample"
            style={{
              fontFamily: `"${family}", ${fallback}`,
              fontSize: prefs.fontSize,
              lineHeight: prefs.lineHeight,
              paddingInline: `${prefs.pageMargin}%`,
            }}
          >
            {prefs.mode === "live" ? <h2>{SAMPLE_TITLE}</h2> : <p>## {SAMPLE_TITLE}</p>}
            {SAMPLE_PARAGRAPHS.map((paragraph) => (
              <p key={paragraph} style={{ marginBlockStart: prefs.paragraphSpacing }}>
                {paragraph}
              </p>
            ))}
          </article>
        </div>
      </section>
    </div>
  );
}
