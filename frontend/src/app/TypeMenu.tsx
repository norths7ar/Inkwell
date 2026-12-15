import { useEffect, useRef, useState } from "react";
import { Check, Minus, Plus } from "lucide-react";
import { EDITOR_FONT_IDS, EDITOR_FONTS } from "../lib/editorFonts";
import { useEditorPrefs, saveEditorPrefs, EDITOR_PREF_LIMITS } from "../lib/editorPrefs";
import "./type-menu.css";

export function TypeMenu() {
  const prefs = useEditorPrefs();
  const { min, max } = EDITOR_PREF_LIMITS.fontSize;
  const [show, toggle] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!show) return;
    function close(e: PointerEvent) {
      if (e.target instanceof Node && !root.current?.contains(e.target)) toggle(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") toggle(false);
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [show]);
  return (
    <div className="quick-type" ref={root}>
      <button title="排版" aria-expanded={show} onClick={() => toggle(!show)}>
        Aa
      </button>
      {show && (
        <div className="type-options">
          {EDITOR_FONT_IDS.map((fontId) => (
            <button
              key={fontId}
              style={{ fontFamily: EDITOR_FONTS[fontId].family }}
              onClick={() => saveEditorPrefs({ ...prefs, fontId })}
            >
              {EDITOR_FONTS[fontId].label}
              {prefs.fontId === fontId && <Check size={15} />}
            </button>
          ))}
          <div>
            <button
              title="减小字号"
              disabled={prefs.fontSize <= min}
              onClick={() => saveEditorPrefs({ ...prefs, fontSize: prefs.fontSize - 1 })}
            >
              <Minus size={16} />
            </button>
            {prefs.fontSize} px
            <button
              title="增大字号"
              disabled={prefs.fontSize >= max}
              onClick={() => saveEditorPrefs({ ...prefs, fontSize: prefs.fontSize + 1 })}
            >
              <Plus size={16} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
