import { useState, useMemo } from "react";
import { Check, ChevronDown, Globe, Pencil, Pin, PinOff, Plus, Trash2 } from "lucide-react";
import { Input, Menu, MenuItem, MenuSeparator } from "../../components/ui";
import type { Session } from "../../lib/schema";

const modeLabels: Readonly<Record<Session["mode"], string>> = {
  discuss: "讨论",
  write: "写作",
  review: "审阅",
};

function formatRelativeTime(iso: string): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (seconds < 60) return "刚刚";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `大约 ${months} 个月前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

function focusPickerSearch(input: HTMLInputElement | null) {
  if (!input) return;
  const timer = window.setTimeout(() => input.focus(), 0);
  return () => window.clearTimeout(timer);
}

type HistoryProps = {
  sessions: Session[];
  selectedId?: string;
  onOpen: (id: string) => void;
  onTogglePin: (session: Session) => Promise<void>;
  onEdit: (action: "rename" | "delete", session: Session) => void;
};

function SessionOptions({ sessions, selectedId, onOpen, onTogglePin, onEdit }: HistoryProps) {
  const [pickerFilter, setPickerFilter] = useState("");
  const pickerQuery = pickerFilter.trim().toLowerCase();
  const pickerSessions = pickerQuery
    ? sessions.filter((item) =>
        ((item.title || "新对话") + " " + modeLabels[item.mode])
          .toLowerCase()
          .includes(pickerQuery),
      )
    : sessions;

  return (
    <>
      <div className="chat-picker-search">
        <Input
          ref={focusPickerSearch}
          aria-label="搜索对话"
          placeholder="搜索对话…"
          value={pickerFilter}
          onChange={(event) => setPickerFilter(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) {
              event.stopPropagation();
              return;
            }
            if (event.key === "ArrowDown" || event.key === "Enter") {
              const first = event.currentTarget
                .closest('[role="menu"]')
                ?.querySelector<HTMLElement>(".chat-picker-options [role=menuitem]");
              event.preventDefault();
              event.stopPropagation();
              if (event.key === "ArrowDown") first?.focus();
              else first?.click();
            } else if (event.key !== "Escape" && event.key !== "Tab") {
              event.stopPropagation();
            }
          }}
        />
      </div>
      <div className="chat-picker-options" aria-label="对话列表" role="group">
        {pickerSessions.map((session) => {
          const title = session.title || "新对话";
          return (
            <div className="chat-picker-row" key={session.id} role="group" aria-label={title}>
              <MenuItem onSelect={() => onOpen(session.id)}>
                <Check
                  size={14}
                  className={session.id === selectedId ? "opacity-100" : "opacity-0"}
                />
                <span className="chat-picker-option">
                  <span title={title}>{title}</span>
                  <span className="chat-session-meta">
                    {session.pinned && <Pin size={12} aria-label="已置顶" />}
                    {formatRelativeTime(session.updated_at || session.created_at) || "刚才"} ·{" "}
                    {modeLabels[session.mode]}
                    {session.visibility_scope === "global" && (
                      <Globe size={11} aria-label="全局资料" />
                    )}
                  </span>
                </span>
              </MenuItem>
              <MenuItem
                label={session.pinned ? "取消置顶" : "置顶"}
                onSelect={() => void onTogglePin(session)}
              >
                {session.pinned ? <PinOff size={14} /> : <Pin size={14} />}
              </MenuItem>
              <MenuItem label="重命名对话" onSelect={() => onEdit("rename", session)}>
                <Pencil size={14} />
              </MenuItem>
              <MenuItem label="删除对话" danger onSelect={() => onEdit("delete", session)}>
                <Trash2 size={14} />
              </MenuItem>
            </div>
          );
        })}
        {!pickerSessions.length && <p className="directory-empty">没有匹配的对话</p>}
      </div>
    </>
  );
}

export function SessionMenu({
  sessions,
  onNew,
  onClear,
  ...history
}: HistoryProps & { onNew: () => void; onClear: () => void }) {
  const [sortBy, setSortBy] = useState<"updated" | "title">("updated");
  const sortedSessions = useMemo(() => {
    return [...sessions].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (sortBy === "title") return (a.title || "").localeCompare(b.title || "", "zh-CN");
      return (b.updated_at || b.created_at).localeCompare(a.updated_at || a.created_at);
    });
  }, [sessions, sortBy]);

  return (
    <Menu
      label="切换对话"
      iconOnly
      icon={<ChevronDown size={14} />}
      size="small-icon"
      align="start"
    >
      <MenuItem onSelect={onNew}>
        <Plus size={14} /> 新对话
      </MenuItem>
      {sessions.length > 0 && (
        <>
          <SessionOptions sessions={sortedSessions} {...history} />
          <MenuSeparator />
          <div role="group" aria-label="对话排序与清理" className="chat-picker-footer">
            <MenuItem label="按最近更新排序" onSelect={() => setSortBy("updated")}>
              <Check size={13} className={sortBy === "updated" ? "opacity-100" : "opacity-0"} />
              最近更新
            </MenuItem>
            <MenuItem label="按标题排序" onSelect={() => setSortBy("title")}>
              <Check size={13} className={sortBy === "title" ? "opacity-100" : "opacity-0"} />
              标题
            </MenuItem>
            <MenuItem danger onSelect={onClear}>
              清空全部对话
            </MenuItem>
          </div>
        </>
      )}
    </Menu>
  );
}
