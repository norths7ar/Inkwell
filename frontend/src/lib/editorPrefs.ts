import { useEffect, useState } from "react";
import { z } from "zod";
import { EDITOR_FONT_IDS, EDITOR_FONTS, type EditorFontId } from "./editorFonts";

const EDITOR_PREFS_KEY = "inkwell:editor-prefs";

export const EDITOR_PREF_LIMITS = {
  fontSize: { min: 13, max: 24 },
  lineHeight: { min: 1.5, max: 2.6 },
  paragraphSpacing: { min: 0, max: 48 },
  pageMargin: { min: 4, max: 18 },
};

export type EditorMode = "live" | "source";
export type EditorPrefs = {
  mode: EditorMode;
  fontId: EditorFontId;
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  pageMargin: number;
};

export const DEFAULT_EDITOR_PREFS: EditorPrefs = {
  mode: "live",
  fontId: "noto-serif-sc",
  fontSize: 20,
  lineHeight: 1.95,
  paragraphSpacing: 0,
  pageMargin: 9,
};

const editorPrefsSchema = z.object({
  mode: z.enum(["live", "source"]).catch(DEFAULT_EDITOR_PREFS.mode),
  fontId: z.enum(EDITOR_FONT_IDS).catch(DEFAULT_EDITOR_PREFS.fontId),
  fontSize: z
    .number()
    .min(EDITOR_PREF_LIMITS.fontSize.min)
    .max(EDITOR_PREF_LIMITS.fontSize.max)
    .catch(DEFAULT_EDITOR_PREFS.fontSize),
  lineHeight: z
    .number()
    .min(EDITOR_PREF_LIMITS.lineHeight.min)
    .max(EDITOR_PREF_LIMITS.lineHeight.max)
    .catch(DEFAULT_EDITOR_PREFS.lineHeight),
  paragraphSpacing: z
    .number()
    .min(EDITOR_PREF_LIMITS.paragraphSpacing.min)
    .max(EDITOR_PREF_LIMITS.paragraphSpacing.max)
    .catch(DEFAULT_EDITOR_PREFS.paragraphSpacing),
  pageMargin: z
    .number()
    .min(EDITOR_PREF_LIMITS.pageMargin.min)
    .max(EDITOR_PREF_LIMITS.pageMargin.max)
    .catch(DEFAULT_EDITOR_PREFS.pageMargin),
});

export function isDefaultEditorPrefs(prefs: EditorPrefs): boolean {
  return (
    prefs.mode === DEFAULT_EDITOR_PREFS.mode &&
    prefs.fontId === DEFAULT_EDITOR_PREFS.fontId &&
    prefs.fontSize === DEFAULT_EDITOR_PREFS.fontSize &&
    prefs.lineHeight === DEFAULT_EDITOR_PREFS.lineHeight &&
    prefs.paragraphSpacing === DEFAULT_EDITOR_PREFS.paragraphSpacing &&
    prefs.pageMargin === DEFAULT_EDITOR_PREFS.pageMargin
  );
}

const listeners = new Set<(prefs: EditorPrefs) => void>();

function publishEditorPrefs(prefs: EditorPrefs) {
  applyEditorPrefs(prefs);
  for (const listener of listeners) listener(prefs);
}

export function useEditorPrefs(): EditorPrefs {
  const [prefs, setPrefs] = useState(loadEditorPrefs);
  useEffect(() => {
    listeners.add(setPrefs);
    setPrefs(loadEditorPrefs());
    return () => {
      listeners.delete(setPrefs);
    };
  }, []);
  return prefs;
}

export function useEditorModeShortcut(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "e") return;
      event.preventDefault();
      const prefs = loadEditorPrefs();
      saveEditorPrefs({ ...prefs, mode: prefs.mode === "live" ? "source" : "live" });
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [enabled]);
}

export function loadEditorPrefs(): EditorPrefs {
  try {
    const raw = localStorage.getItem(EDITOR_PREFS_KEY);
    if (!raw) return DEFAULT_EDITOR_PREFS;
    const stored: unknown = JSON.parse(raw);
    const parsed = editorPrefsSchema.safeParse(stored);
    if (!parsed.success) return DEFAULT_EDITOR_PREFS;
    return parsed.data;
  } catch {
    return DEFAULT_EDITOR_PREFS;
  }
}

function persistEditorPrefs(prefs: EditorPrefs): void {
  try {
    localStorage.setItem(EDITOR_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* Optional preference. */
  }
}

export function saveEditorPrefs(prefs: EditorPrefs): void {
  persistEditorPrefs(prefs);
  publishEditorPrefs(prefs);
}

export function applyEditorPrefs(prefs: EditorPrefs): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement.style;
  const { family, fallback } = EDITOR_FONTS[prefs.fontId];
  root.setProperty("--editor-font-family", `"${family}", ${fallback}`);
  root.setProperty("--editor-font-size", `${prefs.fontSize}px`);
  root.setProperty("--editor-line-height", String(prefs.lineHeight));
  root.setProperty("--editor-paragraph-spacing", `${prefs.paragraphSpacing}px`);
  root.setProperty("--editor-page-margin", `${prefs.pageMargin}%`);
}
