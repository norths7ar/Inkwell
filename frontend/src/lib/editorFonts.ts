import { useEffect, useState } from "react";

export const EDITOR_FONT_IDS = ["wenkai", "noto-serif-sc", "noto-sans-sc", "misans"] as const;
export type EditorFontId = (typeof EDITOR_FONT_IDS)[number];

export const EDITOR_FONTS: Record<
  EditorFontId,
  { label: string; family: string; fallback: string }
> = {
  wenkai: {
    label: "霞鹜文楷（轻便版）",
    family: "LXGW WenKai Lite",
    fallback: '"Noto Serif SC Variable", serif',
  },
  "noto-serif-sc": {
    label: "Noto 宋体（简体中文）",
    family: "Noto Serif SC Variable",
    fallback: '"LXGW WenKai Lite", serif',
  },
  "noto-sans-sc": {
    label: "Noto 黑体（简体中文）",
    family: "Noto Sans SC Variable",
    fallback: '"LXGW WenKai Lite", sans-serif',
  },
  misans: {
    label: "MiSans（小米）",
    family: "MiSans",
    fallback: '"Noto Sans SC Variable", sans-serif',
  },
};

type FontStatus = "loading" | "ready" | "failed";

export function useEditorFontStatus(fontId: EditorFontId): FontStatus {
  const fonts = typeof document === "undefined" ? undefined : document.fonts;
  const [result, setResult] = useState<{ fontId: EditorFontId; status: FontStatus }>();

  useEffect(() => {
    if (!fonts) return;
    const { family } = EDITOR_FONTS[fontId];
    let active = true;

    function report(status: FontStatus) {
      if (active) setResult({ fontId, status });
    }

    const failedSubset = () => {
      // The browser loads only the subsets needed for the current text.
      // A new character can trigger a failed request after the initial font check.
      return [...fonts].some(
        (face) => face.family.replace(/^["']|["']$/g, "") === family && face.status === "error",
      );
    };

    function onLoadingError() {
      if (failedSubset()) report("failed");
    }

    fonts.addEventListener("loadingerror", onLoadingError);
    void fonts.load(`400 16px "${family}"`, "墨匣正文。Aa").then(
      (faces) => report(faces.length > 0 && !failedSubset() ? "ready" : "failed"),
      () => report("failed"),
    );

    return () => {
      active = false;
      fonts.removeEventListener("loadingerror", onLoadingError);
    };
  }, [fonts, fontId]);

  if (!fonts) return "failed";
  return result?.fontId === fontId ? result.status : "loading";
}
