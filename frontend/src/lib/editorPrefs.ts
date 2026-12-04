import { useEffect, useState } from "react";
import { z } from "zod";

const EDITOR_PREFS_KEY = "inkwell:editor-prefs";

const editorPrefsSchema = z.object({
  mode: z.enum(["live", "source"]).default("live"),
  fontFamily: z.enum(["serif", "sans"]).default("serif"),
  customFont: z.string().default(""),
  fontSize: z.number().min(13).max(24).default(16),
  lineHeight: z.number().min(1.5).max(2.6).default(2.1),
  maxWidth: z.enum(["narrow", "medium", "wide"]).default("medium"),
});

export type EditorPrefs = z.infer<typeof editorPrefsSchema>;
export type EditorMode = EditorPrefs["mode"];

export const DEFAULT_EDITOR_PREFS: EditorPrefs = {
  mode: "live",
  fontFamily: "serif",
  customFont: "",
  fontSize: 16,
  lineHeight: 2.1,
  maxWidth: "medium",
};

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

const WIDTH_MAP: Record<EditorPrefs["maxWidth"], string> = {
  narrow: "640px",
  medium: "760px",
  wide: "920px",
};

export function loadEditorPrefs(): EditorPrefs {
  try {
    const raw = localStorage.getItem(EDITOR_PREFS_KEY);
    if (!raw) return DEFAULT_EDITOR_PREFS;
    const parsed = editorPrefsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULT_EDITOR_PREFS;
  } catch {
    return DEFAULT_EDITOR_PREFS;
  }
}

export function saveEditorPrefs(prefs: EditorPrefs): void {
  try {
    localStorage.setItem(EDITOR_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* Optional preference. */
  }
  publishEditorPrefs(prefs);
}

export function applyEditorPrefs(prefs: EditorPrefs): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement.style;
  const baseFont =
    prefs.fontFamily === "serif"
      ? '"LXGW WenKai Lite", "LXGW WenKai", "Noto Serif SC", Georgia, "Microsoft YaHei", serif'
      : 'var(--font-sans, "Inter", "Segoe UI", "Microsoft YaHei", sans-serif)';
  const custom = prefs.customFont.trim().replace(/["'\\;]/g, "");
  root.setProperty("--editor-font-family", custom ? `"${custom}", ${baseFont}` : baseFont);
  root.setProperty("--editor-font-size", `${prefs.fontSize}px`);
  root.setProperty("--editor-line-height", String(prefs.lineHeight));
  root.setProperty("--editor-max-width", WIDTH_MAP[prefs.maxWidth]);
}
