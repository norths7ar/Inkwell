import { useEffect, useState, type ReactNode } from "react";
import { Bookmark, ChevronRight, MessageCircle, PanelLeft, Scan } from "lucide-react";
import "./workspace-layout.css";
type Mode = "hidden" | "editing" | "discussion" | "review" | "settings" | "main";
const defaults = { sidebarCollapsed: false, companionOpen: true, focused: false };
function readLayout(key: string | null) {
  try {
    const saved = key && JSON.parse(localStorage.getItem(key) ?? "null");
    return {
      sidebarCollapsed: saved?.sidebarCollapsed === true,
      companionOpen: saved?.companionOpen !== false,
      focused: saved?.focused === true,
    };
  } catch {
    return defaults;
  }
}
export function useWorkspaceLayout({ bookId, mode }: { bookId: string | null; mode: Mode }) {
  const key = bookId && "inkwell:layout:" + bookId;
  const [preferences, setPreferences] = useState(() => readLayout(key));
  useEffect(() => {
    if (!key) return;
    try {
      localStorage.setItem(key, JSON.stringify(preferences));
    } catch {
      /* Layout remains available in memory. */
    }
  }, [key, preferences]);
  const { focused, sidebarCollapsed, companionOpen } = preferences;
  const solo = focused && (mode === "editing" || mode === "discussion");
  const sidebarClosed =
    mode === "hidden" ||
    mode === "review" ||
    mode === "settings" ||
    solo ||
    ((mode === "editing" || mode === "discussion") && sidebarCollapsed);
  const chatVisible = !solo && (mode === "discussion" || (mode === "editing" && companionOpen));
  return {
    mode: solo ? ("editing" as const) : mode,
    sidebarClosed,
    chatVisible,
    solo,
    setCompanionOpen: (companionOpen: boolean) => setPreferences((p) => ({ ...p, companionOpen })),
    setFocused: (focused: boolean) => setPreferences((p) => ({ ...p, focused })),
    setSidebarCollapsed: (sidebarCollapsed: boolean) =>
      setPreferences((p) => ({ ...p, sidebarCollapsed })),
  };
}
type Layout = ReturnType<typeof useWorkspaceLayout>;
export function DeskSwitches({
  layout,
  reference,
  toggle,
}: {
  layout: Layout;
  reference: boolean;
  toggle: () => void;
}) {
  const { solo, sidebarClosed, chatVisible, setSidebarCollapsed, setCompanionOpen, setFocused } =
    layout;
  return (
    <div className="desk-switches">
      {!solo && (
        <>
          <button
            aria-pressed={!sidebarClosed}
            title="作品索引"
            onClick={() => setSidebarCollapsed(!sidebarClosed)}
          >
            <PanelLeft size={16} />
            索引
          </button>
          <button aria-pressed={reference} title="参考页" onClick={toggle}>
            <Bookmark size={16} />
            参考
          </button>
          {layout.mode === "editing" && (
            <button
              aria-pressed={chatVisible}
              title="页边讨论"
              onClick={() => setCompanionOpen(!chatVisible)}
            >
              <MessageCircle size={16} />
              讨论
            </button>
          )}
        </>
      )}
      <button aria-pressed={solo} onClick={() => setFocused(!solo)}>
        <Scan size={16} />
        {solo ? "退出专注" : "专注"}
      </button>
    </div>
  );
}
export function WorkspaceLayout({
  layout,
  ready,
  rail,
  directory,
  main,
  chat,
  children,
  references,
}: {
  layout: Layout;
  ready: boolean;
  rail: ReactNode;
  directory: ReactNode;
  main: ReactNode;
  chat: ReactNode;
  children: ReactNode;
  references: ReactNode;
}) {
  const { mode, sidebarClosed, chatVisible, solo } = layout;
  const hideDocument = mode === "discussion" || mode === "review";
  return (
    <div
      className="app-shell workspace-shell"
      data-mode={mode}
      data-solo={solo}
      data-content-ready={ready}
      data-index={!sidebarClosed}
      data-chat={chatVisible}
    >
      <div className="workspace-rail" inert={sidebarClosed}>
        {rail}
      </div>
      <aside
        className="directory-sidebar"
        aria-hidden={sidebarClosed}
        inert={sidebarClosed}
        aria-label="作品目录"
      >
        {directory}
      </aside>
      {references}
      <div className={mode === "settings" ? "workspace-body settings-view" : "workspace-body"}>
        <main className="workspace-document" aria-hidden={hideDocument} inert={hideDocument}>
          {main}
        </main>
        <div
          id="workspace-chat"
          className="workspace-chat"
          aria-hidden={!chatVisible}
          inert={!chatVisible}
        >
          {chat}
        </div>
        {mode === "editing" && !solo && !chatVisible && (
          <button className="folded-chat" onClick={() => layout.setCompanionOpen(true)}>
            <MessageCircle size={17} />
            继续讨论
            <ChevronRight size={16} />
          </button>
        )}
      </div>
      {children}
    </div>
  );
}
