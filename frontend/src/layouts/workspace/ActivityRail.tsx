import type { ReactNode } from "react";
import {
  BookOpen,
  FileClock,
  FileText,
  Globe,
  ListTree,
  MessageCircle,
  Pencil,
  Search,
  Settings2,
  Trash2,
  UserRound,
} from "lucide-react";
import type { AppRoute } from "../../lib/workspaceSession";

const creativeRoutes = [
  { route: "chapters", label: "章节正文", icon: BookOpen },
  { route: "outline", label: "提纲", icon: ListTree },
  { route: "characters", label: "角色", icon: UserRound },
  { route: "world", label: "背景设定", icon: Globe },
  { route: "notes", label: "笔记", icon: FileText },
] as const;

function RailAction({
  label,
  title,
  icon,
  onClick,
  active,
  expanded,
  count = 0,
  bottom,
}: {
  label: string;
  title?: string;
  icon: ReactNode;
  onClick?: () => void;
  active?: boolean;
  expanded?: boolean;
  count?: number;
  bottom?: boolean;
}) {
  return (
    <button
      type="button"
      className={bottom ? "rail-action rail-bottom" : "rail-action"}
      aria-label={count > 0 ? `${label}（${count}）` : label}
      aria-current={active ? "page" : undefined}
      aria-expanded={expanded}
      title={title ?? label}
      onClick={onClick}
      disabled={!onClick}
    >
      {icon}
      {count > 0 && (
        <span className="rail-badge" aria-hidden="true">
          {count > 99 ? "99+" : count}
        </span>
      )}
    </button>
  );
}

export function ActivityRail({
  route,
  pendingCount,
  trashCount,
  onRouteChange,
  searchOpen,
  onSearch,
  onBookSettings,
  bookSettingsActive = false,
  globalSettingsActive = false,
  onSettings,
}: {
  route: AppRoute;
  pendingCount: number;
  trashCount: number;
  onRouteChange: (route: AppRoute) => void;
  searchOpen: boolean;
  onSearch: () => void;
  onBookSettings?: () => void;
  bookSettingsActive?: boolean;
  globalSettingsActive?: boolean;
  onSettings: () => void;
}) {
  return (
    <nav className="activity-region" aria-label="作品导航">
      <div className="rail-header">
        <button
          type="button"
          className="rail-logo"
          aria-label="返回书架"
          title="返回书架"
          onClick={() => onRouteChange("shelf")}
        >
          <img src="/inkwell.svg?v=2" alt="" />
        </button>
      </div>
      <div className="rail-primary">
        {creativeRoutes.map(({ route: target, label, icon: Icon }) => (
          <RailAction
            key={target}
            label={label}
            icon={<Icon size={18} />}
            active={!bookSettingsActive && !globalSettingsActive && route === target}
            onClick={() => onRouteChange(target)}
          />
        ))}
      </div>
      <span className="rail-space" />
      <div className="rail-secondary">
        <RailAction
          label="讨论"
          icon={<MessageCircle size={18} />}
          active={!bookSettingsActive && !globalSettingsActive && route === "discussion"}
          onClick={() => onRouteChange("discussion")}
        />
        <RailAction
          label="待审变更"
          icon={<FileClock size={18} />}
          active={!bookSettingsActive && !globalSettingsActive && route === "pending"}
          count={pendingCount}
          onClick={() => onRouteChange("pending")}
        />
        <RailAction
          label="全书搜索"
          title="全书搜索 · Ctrl+K"
          icon={<Search size={18} />}
          expanded={searchOpen}
          onClick={onSearch}
        />
        <RailAction
          label="作品设置"
          active={bookSettingsActive}
          icon={<Pencil size={18} />}
          onClick={onBookSettings}
        />
        <RailAction
          label="回收站"
          icon={<Trash2 size={18} />}
          active={!bookSettingsActive && !globalSettingsActive && route === "trash"}
          count={trashCount}
          onClick={() => onRouteChange("trash")}
        />
      </div>
      <RailAction
        label="全局设置"
        active={globalSettingsActive}
        icon={<Settings2 size={18} />}
        onClick={onSettings}
        bottom
      />
    </nav>
  );
}
