import type { ReactNode } from "react";
import { ArrowLeft, PenTool, Settings2 } from "lucide-react";
import { TitleSpace } from "./WindowControls";
import "./desk-header.css";

export function DeskHeader({
  home,
  onHome,
  onSettings,
  back,
  children,
  tools,
}: {
  home?: boolean;
  onHome: () => void;
  onSettings?: () => void;
  back?: { label: string; run: () => void };
  children?: ReactNode;
  tools?: ReactNode;
}) {
  return (
    <div className="desk-header">
      <button
        type="button"
        className="desk-brand"
        aria-label={home ? "墨匣，返回创作桌面" : "返回书架"}
        onClick={onHome}
      >
        <PenTool />
        墨匣
      </button>
      {children}
      <TitleSpace />
      {tools}
      {back && (
        <button type="button" onClick={back.run}>
          <ArrowLeft size={15} />
          {back.label}
        </button>
      )}
      {onSettings && (
        <button type="button" aria-label="全局设置" title="全局设置" onClick={onSettings}>
          <Settings2 size={18} />
        </button>
      )}
    </div>
  );
}
