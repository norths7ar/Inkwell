import { useId, useState, type ReactNode } from "react";
import { Button, Input, SegmentedChoice, Select } from "../components/ui";
import { EDITOR_FONT_IDS, EDITOR_FONTS, useEditorFontStatus } from "../lib/editorFonts";
import {
  DEFAULT_EDITOR_PREFS,
  EDITOR_PREF_LIMITS,
  isDefaultEditorPrefs,
  saveEditorPrefs,
  useEditorPrefs,
  type EditorMode,
  type EditorPrefs,
} from "../lib/editorPrefs";
import "./editorPrefsSection.css";

type NumericField = keyof typeof EDITOR_PREF_LIMITS;
type NumericSetting = {
  field: NumericField;
  label: string;
  description?: string;
  unit?: string;
  presets: readonly { value: number; label: string }[];
};

const FONT_OPTIONS = EDITOR_FONT_IDS.map((value) => ({ value, label: EDITOR_FONTS[value].label }));
const MODE_OPTIONS = [
  { value: "live", label: "实时预览" },
  { value: "source", label: "源码" },
] as const;
const NUMERIC_SETTINGS: readonly NumericSetting[] = [
  {
    field: "fontSize",
    label: "正文字号",
    unit: "px",
    presets: [14, 15, 16, 18, 20].map((value) => ({ value, label: String(value) })),
  },
  {
    field: "lineHeight",
    label: "正文行高",
    presets: [1.75, 2.1, 2.4].map((value) => ({ value, label: String(value) })),
  },
  {
    field: "paragraphSpacing",
    label: "正文段距",
    unit: "px",
    presets: [0, 8, 12, 16].map((value) => ({ value, label: String(value) })),
  },
  {
    field: "maxWidth",
    label: "正文栏宽",
    description: "仅调整正文编辑区的最大宽度",
    unit: "px",
    presets: [
      { value: 640, label: "窄" },
      { value: 760, label: "标准" },
      { value: 920, label: "宽" },
    ],
  },
];

function PreferenceRow({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="flat-row editor-pref-row">
      <div className="flat-row-label">
        <span className="flat-row-title">{label}</span>
        {description && <span className="flat-row-desc">{description}</span>}
      </div>
      {children}
    </div>
  );
}

function NumericPref({
  field,
  label,
  description,
  unit,
  presets,
  value,
  onChange,
}: NumericSetting & { value: number; onChange: (value: number) => void }) {
  const messageId = useId();
  const [draft, setDraft] = useState<{ text: string; originalValue: number; invalid: boolean }>();
  const currentDraft = draft?.originalValue === value ? draft : undefined;
  const { min, max } = EDITOR_PREF_LIMITS[field];

  function commit(text: string) {
    const number = Number(text);
    if (!/^\d+(?:\.\d+)?$/.test(text) || number < min || number > max) {
      setDraft({ text, originalValue: value, invalid: true });
      return;
    }
    setDraft(undefined);
    onChange(number);
  }

  return (
    <PreferenceRow label={label} description={description}>
      <div className="editor-pref-numeric">
        <div className="editor-pref-numeric-controls">
          <SegmentedChoice
            label={label}
            value={value}
            options={presets}
            onChange={(next) => {
              setDraft(undefined);
              onChange(next);
            }}
          />
          <div className="editor-pref-custom">
            <Input
              baseline="compact"
              type="text"
              inputMode="decimal"
              aria-label={`自定义${label}`}
              aria-describedby={messageId}
              aria-invalid={currentDraft?.invalid || undefined}
              value={currentDraft?.text ?? String(value)}
              onChange={(event) =>
                setDraft({ text: event.target.value, originalValue: value, invalid: false })
              }
              onBlur={(event) => {
                if (currentDraft) commit(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  commit(event.currentTarget.value);
                }
              }}
            />
            {unit && <span aria-hidden="true">{unit}</span>}
          </div>
        </div>
        <span
          id={messageId}
          className={currentDraft?.invalid ? "editor-pref-invalid" : "sr-only"}
          role={currentDraft?.invalid ? "alert" : undefined}
        >
          {currentDraft?.invalid ? "请输入 " : "范围："}
          {min}–{max}
          {unit ? ` ${unit}` : ""}
        </span>
      </div>
    </PreferenceRow>
  );
}

export function EditorPrefsSection() {
  const prefs = useEditorPrefs();
  const [undoPrefs, setUndoPrefs] = useState<EditorPrefs | null>(null);
  const [draftReset, setDraftReset] = useState(0);
  const fontStatus = useEditorFontStatus(prefs.fontId);
  const isDefault = isDefaultEditorPrefs(prefs);

  function update<K extends keyof EditorPrefs>(field: K, value: EditorPrefs[K]) {
    if (prefs[field] === value) return;
    setUndoPrefs(null);
    saveEditorPrefs({ ...prefs, [field]: value });
  }

  return (
    <div className="settings-measure">
      <PreferenceRow label="编辑模式">
        <SegmentedChoice<EditorMode>
          label="编辑模式"
          value={prefs.mode}
          options={MODE_OPTIONS}
          onChange={(value) => update("mode", value)}
        />
      </PreferenceRow>
      <PreferenceRow label="正文字体">
        <div className="editor-pref-font">
          <Select
            baseline="compact"
            hideLabel
            label="正文字体"
            value={prefs.fontId}
            options={FONT_OPTIONS}
            onChange={(value) => {
              const font = EDITOR_FONT_IDS.find((item) => item === value);
              if (font) update("fontId", font);
            }}
          />
        </div>
      </PreferenceRow>
      {NUMERIC_SETTINGS.map((setting) => (
        <NumericPref
          key={`${draftReset}:${setting.field}`}
          {...setting}
          value={prefs[setting.field]}
          onChange={(value) => update(setting.field, value)}
        />
      ))}
      <div className="editor-prefs-preview" aria-label="排版实时预览">
        {fontStatus === "failed" && (
          <p className="editor-prefs-font-warning" role="status">
            内置字体加载失败，暂用备用字体。
          </p>
        )}
        <div className="editor-prefs-preview-sample">
          <p>
            暮色漫过青石檐角时，灯笼才一盏盏亮起来。她推开半扇木窗，街巷里浮着微凉的雨意，远处传来更夫敲梆的余响。
          </p>
          <p>案头摊开的旧笺墨迹未干——有些故事一旦落笔，便再也收不回匣中。</p>
        </div>
      </div>
      <div className="editor-prefs-actions">
        {isDefault && undoPrefs ? (
          <Button
            variant="ghost"
            size="compact"
            onClick={() => {
              saveEditorPrefs(undoPrefs);
              setUndoPrefs(null);
              setDraftReset((count) => count + 1);
            }}
          >
            撤销恢复
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="compact"
            disabled={isDefault}
            onClick={() => {
              setUndoPrefs(prefs);
              saveEditorPrefs(DEFAULT_EDITOR_PREFS);
              setDraftReset((count) => count + 1);
            }}
          >
            恢复默认
          </Button>
        )}
      </div>
    </div>
  );
}
