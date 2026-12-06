import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from "lucide-react";
import { Button } from "../../components/ui";
import "./workspace-layout.css";

const SIDEBAR_WIDTH_KEY = "inkwell:sidebar-width";
const DEFAULT_SIDEBAR_WIDTH = 232;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 420;
const COMPANION_WIDTH_KEY = "inkwell:companion-width";
const DEFAULT_COMPANION_WIDTH = 360;
const MIN_COMPANION_WIDTH = 300;
const MAX_COMPANION_WIDTH = 560;

function clampSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(value)));
}

function clampCompanionWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_COMPANION_WIDTH;
  return Math.min(MAX_COMPANION_WIDTH, Math.max(MIN_COMPANION_WIDTH, Math.round(value)));
}

export function useWorkspaceLayout({
  mode,
  companionRequested,
}: {
  mode: "hidden" | "editing" | "discussion" | "review" | "settings" | "main";
  companionRequested: boolean;
}) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(SIDEBAR_WIDTH_KEY);
      return saved ? clampSidebarWidth(Number(saved)) : DEFAULT_SIDEBAR_WIDTH;
    } catch {
      return DEFAULT_SIDEBAR_WIDTH;
    }
  });
  const [resizing, setResizing] = useState(false);
  const [companionOpen, setCompanionOpen] = useState(true);
  const [companionWidth, setCompanionWidth] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(COMPANION_WIDTH_KEY);
      return saved ? clampCompanionWidth(Number(saved)) : DEFAULT_COMPANION_WIDTH;
    } catch {
      return DEFAULT_COMPANION_WIDTH;
    }
  });
  const [resizingCompanion, setResizingCompanion] = useState(false);

  const companionVisible = (mode === "editing" && companionOpen) || companionRequested;
  const chatVisible = mode === "discussion" || companionVisible;
  const workspaceBodyStyle: CSSProperties & { "--workspace-companion-width": string } = {
    gridTemplateColumns:
      mode === "discussion"
        ? "minmax(0, 1fr) 100%"
        : companionVisible
          ? `minmax(0, 1fr) ${companionWidth}px`
          : "minmax(0, 1fr) 0px",
    "--workspace-companion-width": `${companionWidth}px`,
  };
  const sidebarClosed = mode === "hidden" || sidebarCollapsed || mode === "settings";

  const sidebarToggle = (
    <Button
      variant="ghost"
      size="toolbar-icon"
      title={sidebarCollapsed ? "展开目录" : "收起目录"}
      aria-label={sidebarCollapsed ? "展开目录" : "收起目录"}
      onClick={() => setSidebarCollapsed((value) => !value)}
    >
      {sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
    </Button>
  );

  const companionToggle = (
    <Button
      variant="ghost"
      size="toolbar-icon"
      title={companionOpen ? "收起 AI 面板" : "展开 AI 面板"}
      aria-label={companionOpen ? "收起 AI 面板" : "展开 AI 面板"}
      onClick={() => setCompanionOpen((value) => !value)}
    >
      {companionOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
    </Button>
  );

  const updateSidebarWidth = useCallback((nextWidth: number) => {
    const clamped = clampSidebarWidth(nextWidth);
    setSidebarWidth(clamped);
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clamped));
    } catch {
      /* Optional preference. */
    }
    return clamped;
  }, []);

  const startSidebarResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (sidebarClosed) return;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = sidebarWidth;
      let latestWidth = startWidth;
      setResizing(true);

      const onMove = (moveEvent: PointerEvent) => {
        latestWidth = clampSidebarWidth(startWidth + (moveEvent.clientX - startX));
        setSidebarWidth(latestWidth);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setResizing(false);
        updateSidebarWidth(latestWidth);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [sidebarClosed, sidebarWidth, updateSidebarWidth],
  );

  const updateCompanionWidth = useCallback((nextWidth: number) => {
    const clamped = clampCompanionWidth(nextWidth);
    setCompanionWidth(clamped);
    try {
      localStorage.setItem(COMPANION_WIDTH_KEY, String(clamped));
    } catch {
      /* Optional preference. */
    }
    return clamped;
  }, []);

  const startCompanionResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!companionVisible) return;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = companionWidth;
      let latestWidth = startWidth;
      setResizingCompanion(true);

      const onMove = (moveEvent: PointerEvent) => {
        latestWidth = clampCompanionWidth(startWidth + (startX - moveEvent.clientX));
        setCompanionWidth(latestWidth);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setResizingCompanion(false);
        updateCompanionWidth(latestWidth);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [companionVisible, companionWidth, updateCompanionWidth],
  );

  useEffect(() => {
    function checkViewport() {
      if (mode === "hidden" || mode === "settings") return;
      if (window.innerWidth < 820 || (companionVisible && window.innerWidth < 1140)) {
        setSidebarCollapsed(true);
      }
    }
    checkViewport();
    window.addEventListener("resize", checkViewport);
    return () => window.removeEventListener("resize", checkViewport);
  }, [mode, companionVisible]);

  return {
    sidebarClosed,
    sidebarWidth,
    resizing,
    resizingCompanion,
    companionVisible,
    chatVisible,
    workspaceBodyStyle,
    sidebarToggle,
    companionToggle,
    setSidebarCollapsed,
    setCompanionOpen,
    startSidebarResize,
    updateSidebarWidth,
    startCompanionResize,
    updateCompanionWidth,
    mode,
  };
}

export function WorkspaceLayout({
  layout,
  ready,
  rail,
  directory,
  main,
  chat,
  children,
}: {
  layout: ReturnType<typeof useWorkspaceLayout>;
  ready: boolean;
  rail: ReactNode;
  directory: ReactNode;
  main: ReactNode;
  chat: ReactNode;
  children: ReactNode;
}) {
  const {
    mode,
    sidebarClosed,
    sidebarWidth,
    resizing,
    resizingCompanion,
    workspaceBodyStyle,
    chatVisible,
    companionVisible,
    startSidebarResize,
    updateSidebarWidth,
    startCompanionResize,
    updateCompanionWidth,
  } = layout;
  const discussion = mode === "discussion";
  const bodyClass = mode === "settings" ? "settings-view" : mode === "review" ? "review-view" : "";
  return (
    <div
      className={`app-shell workspace-shell ${sidebarClosed ? "sidebar-collapsed" : ""} ${resizing || resizingCompanion ? "is-resizing" : ""}`}
      data-content-ready={ready}
      style={{
        gridTemplateColumns: `${mode === "hidden" ? 0 : 52}px ${sidebarClosed ? 0 : sidebarWidth}px minmax(0, 1fr)`,
      }}
    >
      <div className="workspace-rail">{rail}</div>
      <aside
        className="directory-sidebar"
        aria-hidden={sidebarClosed}
        inert={sidebarClosed}
        aria-label="作品目录"
      >
        {directory}
        <div
          className="sidebar-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整侧边栏宽度"
          title="拖动调整宽度（双击恢复默认）"
          onPointerDown={startSidebarResize}
          onDoubleClick={() => updateSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
        />
      </aside>
      <div className={`workspace-body ${bodyClass}`} style={workspaceBodyStyle}>
        <main
          className={`workspace-document ${discussion ? "is-collapsed" : ""}`}
          aria-hidden={discussion}
          inert={discussion}
        >
          {main}
        </main>
        <div
          id="workspace-chat"
          className={`workspace-chat ${!chatVisible ? "is-collapsed" : ""}`}
          aria-hidden={!chatVisible}
          inert={!chatVisible}
        >
          {companionVisible && (
            <div
              className="companion-resize-handle"
              role="separator"
              aria-orientation="vertical"
              aria-label="调整 AI 面板宽度"
              title="拖动调整宽度（双击恢复默认）"
              onPointerDown={startCompanionResize}
              onDoubleClick={() => updateCompanionWidth(DEFAULT_COMPANION_WIDTH)}
            />
          )}
          {chat}
        </div>
      </div>
      {children}
    </div>
  );
}
