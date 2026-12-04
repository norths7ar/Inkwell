import { useEffect, useState } from "react";
import { z } from "zod";
import { EDITOR_FONT_IDS, EDITOR_FONTS, type EditorFontId } from "./editorFonts";

const EDITOR_PREFS_KEY = "inkwell:editor-prefs";

export const EDITOR_PREF_LIMITS = {
  fontSize: { min: 13, max: 24 },
  lineHeight: { min: 1.5, max: 2.6 },
  paragraphSpacing: { min: 0, max: 48 },
  maxWidth: { min: 480, max: 1400 },
};

export type EditorMode = "live" | "source";
export type EditorPrefs = {
  mode: EditorMode;
  fontId: EditorFontId;
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  maxWidth: number;
};

export const DEFAULT_EDITOR_PREFS: EditorPrefs = {
  mode: "live",
  fontId: "wenkai",
  fontSize: 16,
  lineHeight: 2.1,
  paragraphSpacing: 0,
  maxWidth: 760,
};

const legacyWidths = { narrow: 640, medium: 760, wide: 920 };

const editorPrefsSchema = z
  .object({
    mode: z.enum(["live", "source"]).catch(DEFAULT_EDITOR_PREFS.mode),
    fontId: z.enum(EDITOR_FONT_IDS).optional().catch(undefined),
    fontFamily: z.enum(["serif", "sans"]).optional().catch(undefined),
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
    maxWidth: z
      .union([
        z.number().min(EDITOR_PREF_LIMITS.maxWidth.min).max(EDITOR_PREF_LIMITS.maxWidth.max),
        z.enum(["narrow", "medium", "wide"]).transform((width) => legacyWidths[width]),
      ])
      .catch(DEFAULT_EDITOR_PREFS.maxWidth),
  })
  .transform(({ fontId, fontFamily, ...prefs }): EditorPrefs => ({
    ...prefs,
    fontId: fontId ?? (fontFamily === "sans" ? "noto-sans-sc" : DEFAULT_EDITOR_PREFS.fontId),
  }));

export function isDefaultEditorPrefs(prefs: EditorPrefs): boolean {
  return (
    prefs.mode === DEFAULT_EDITOR_PREFS.mode &&
    prefs.fontId === DEFAULT_EDITOR_PREFS.fontId &&
    prefs.fontSize === DEFAULT_EDITOR_PREFS.fontSize &&
    prefs.lineHeight === DEFAULT_EDITOR_PREFS.lineHeight &&
    prefs.paragraphSpacing === DEFAULT_EDITOR_PREFS.paragraphSpacing &&
    prefs.maxWidth === DEFAULT_EDITOR_PREFS.maxWidth
  );
}

const listeners = new Set<(prefs: EditorPrefs) => void>();

function publishEditorPrefs(prefs: EditorPrefs) {
  applyEditorPrefs(prefs);
  for (const listener of listeners) listener(prefs);
}

function syncStoredPrefs(event: StorageEvent) {
  if (event.storageArea !== localStorage || (event.key !== EDITOR_PREFS_KEY && event.key !== null))
    return;
  publishEditorPrefs(loadEditorPrefs());
}

export function useEditorPrefs(): EditorPrefs {
  const [prefs, setPrefs] = useState(loadEditorPrefs);
  useEffect(() => {
    if (listeners.size === 0) window.addEventListener("storage", syncStoredPrefs);
    listeners.add(setPrefs);
    setPrefs(loadEditorPrefs());
    return () => {
      listeners.delete(setPrefs);
      if (listeners.size === 0) window.removeEventListener("storage", syncStoredPrefs);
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
    if (
      stored &&
      typeof stored === "object" &&
      ("fontFamily" in stored ||
        "customFont" in stored ||
        ("maxWidth" in stored && typeof stored.maxWidth === "string"))
    ) {
      persistEditorPrefs(parsed.data);
    }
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
  root.setProperty("--editor-max-width", `${prefs.maxWidth}px`);
}
