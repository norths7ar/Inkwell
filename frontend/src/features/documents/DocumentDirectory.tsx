import {
  useState,
  type Dispatch,
  type DragEvent,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FolderPlus,
  GripVertical,
  Plus,
} from "lucide-react";
import {
  Button,
  DirectoryToolbar,
  EmptyState,
  Menu,
  MenuItem,
  MenuSeparator,
} from "../../components/ui";
import { BrowserItem } from "../../components/item-browser/ItemBrowser";
import type { Chapter, Entry, EntryFolder, EntryKind, Volume } from "../../lib/schema";
import type { AppRoute, DocumentSelection } from "../../lib/workspaceSession";

export type EntryRoute = "characters" | "world" | "outline" | "notes";
type EntrySortMode = "order" | "updated" | "title";

export type DirectoryMenu = {
  x: number;
  y: number;
  target:
    | { kind: "chapter"; id: string }
    | { kind: "entry"; id: string }
    | { kind: "volume"; id: string }
    | { kind: "folder"; id: string; entryKind: EntryKind };
};

export const entryRouteConfig: Record<
  EntryRoute,
  {
    kind: EntryKind;
    label: string;
    itemLabel: string;
    newTitle: string;
    searchLabel: string;
    searchPlaceholder: string;
    emptyTitle: string;
  }
> = {
  characters: {
    kind: "character",
    label: "角色",
    itemLabel: "人物",
    newTitle: "新人物",
    searchLabel: "筛选角色",
    searchPlaceholder: "筛选角色…",
    emptyTitle: "暂无角色",
  },
  world: {
    kind: "world",
    label: "背景设定",
    itemLabel: "条目",
    newTitle: "新条目",
    searchLabel: "筛选背景设定",
    searchPlaceholder: "筛选背景设定…",
    emptyTitle: "暂无背景设定",
  },
  outline: {
    kind: "outline",
    label: "提纲",
    itemLabel: "提纲",
    newTitle: "新提纲",
    searchLabel: "筛选提纲",
    searchPlaceholder: "筛选提纲…",
    emptyTitle: "暂无提纲",
  },
  notes: {
    kind: "note",
    label: "笔记",
    itemLabel: "笔记",
    newTitle: "新笔记",
    searchLabel: "筛选笔记",
    searchPlaceholder: "筛选笔记…",
    emptyTitle: "暂无笔记",
  },
};

export const entryKinds: readonly {
  value: EntryKind;
  label: string;
  route: EntryRoute;
}[] = [
  { value: "character", label: "角色", route: "characters" },
  { value: "world", label: "背景设定", route: "world" },
  { value: "outline", label: "提纲", route: "outline" },
  { value: "note", label: "笔记", route: "notes" },
];

export function isEntryRoute(route: AppRoute): route is EntryRoute {
  return route === "characters" || route === "world" || route === "outline" || route === "notes";
}

export function formatRelativeTime(iso: string): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMs = Date.now() - ts;
  if (diffMs < 60_000) return "刚刚";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

function sortEntriesList(items: Entry[], mode: EntrySortMode): Entry[] {
  const list = [...items];
  if (mode === "updated") {
    list.sort((a, b) => (b.updated_at || b.created_at).localeCompare(a.updated_at || a.created_at));
  } else if (mode === "title") {
    list.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
  } else {
    list.sort((a, b) => a.sort_order - b.sort_order);
  }
  return list;
}

type DirectoryProps = {
  bookId: string | null;
  route: AppRoute;
  data: { chapters: Chapter[]; entries: Entry[]; volumes: Volume[]; folders: EntryFolder[] };
  selected: DocumentSelection | null;
  loaded: boolean;
  busy: boolean;
  collapsedGroups: Record<string, boolean>;
  setCollapsedGroups: Dispatch<SetStateAction<Record<string, boolean>>>;
  setGroupForm: (form: {
    target: "volume" | "folder";
    entryKind?: EntryKind;
    title: string;
    description: string;
  }) => void;
  setDirMenu: (menu: DirectoryMenu) => void;
  choose: (selection: DocumentSelection, route?: Exclude<AppRoute, "shelf">) => void;
  createChapterDirect: (volumeId?: string | null) => void;
  createEntryDirect: (kind: EntryKind, category?: string) => void;
  moveEntry: (item: Entry, nextKind: EntryKind, nextCategory: string) => Promise<boolean>;
  moveChapterToVolume: (
    item: Chapter,
    nextVolumeId: string | null,
    beforeId?: string,
  ) => Promise<void>;
  dropEntryOnEntry: (dragId: string, target: Entry) => Promise<void>;
  toggleEntryVisibility: (item: Entry) => Promise<void>;
  renderChapterMenuItems: (item: Chapter) => ReactNode;
  renderEntryMenuItems: (item: Entry) => ReactNode;
  renderFolderMenuItems: (
    item: EntryFolder,
    kind: EntryKind,
    index: number,
    length: number,
  ) => ReactNode;
  renderVolumeMenuItems: (item: Volume, index: number, length: number) => ReactNode;
};

export function DocumentDirectory({
  bookId,
  route,
  data,
  selected,
  loaded,
  busy,
  collapsedGroups,
  setCollapsedGroups,
  setGroupForm,
  setDirMenu,
  choose,
  createChapterDirect,
  createEntryDirect,
  moveEntry,
  moveChapterToVolume,
  dropEntryOnEntry,
  toggleEntryVisibility,
  renderChapterMenuItems,
  renderEntryMenuItems,
  renderFolderMenuItems,
  renderVolumeMenuItems,
}: DirectoryProps) {
  const [chapterFilter, setChapterFilter] = useState("");
  const [entryFilter, setEntryFilter] = useState("");
  const [filterBookId, setFilterBookId] = useState(bookId);
  if (filterBookId !== bookId) {
    setFilterBookId(bookId);
    setChapterFilter("");
    setEntryFilter("");
  }
  const [entrySort, setEntrySort] = useState<EntrySortMode>("order");
  const [dragItem, setDragItem] = useState<{
    kind: "chapter" | "entry";
    id: string;
  } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const draggedIndex =
    dragItem?.kind === "chapter"
      ? data.chapters.findIndex((chapter) => chapter.id === dragItem.id)
      : -1;
  const draggedChapter = data.chapters[draggedIndex];
  const nextSibling =
    draggedChapter &&
    data.chapters.find(
      (chapter, index) => index > draggedIndex && chapter.volume_id === draggedChapter.volume_id,
    );

  function draggedEntryId(targetId: string) {
    if (dragItem?.kind !== "entry" || dragItem.id === targetId || entrySort !== "order")
      return null;
    return dragItem.id;
  }

  function leaveDropTarget(event: DragEvent<HTMLElement>, key: string) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
      return;
    setDropTarget((current) => (current === key ? null : current));
  }

  function renderChapterRow(item: Chapter) {
    const canMoveBefore =
      draggedChapter && draggedChapter.id !== item.id && nextSibling?.id !== item.id;
    const dropKey = `chapter:${item.id}`;
    const isSelected = selected?.kind === "chapter" && selected.id === item.id;
    const relTime = formatRelativeTime(item.updated_at || item.created_at);
    return (
      <BrowserItem
        key={item.id}
        className={`${dropTarget === dropKey ? "is-drop-before" : ""}`}
        draggable
        onMouseDown={(event) => {
          if (event.button === 0 && event.detail > 1) event.preventDefault();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          setDirMenu({
            x: event.clientX,
            y: event.clientY,
            target: { kind: "chapter", id: item.id },
          });
        }}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          setDragItem({ kind: "chapter", id: item.id });
        }}
        onDragOver={(event) => {
          event.stopPropagation();
          if (canMoveBefore) {
            event.preventDefault();
            setDropTarget(dropKey);
          } else {
            setDropTarget(null);
          }
        }}
        onDragLeave={(event) => leaveDropTarget(event, dropKey)}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setDropTarget(null);
          if (canMoveBefore) void moveChapterToVolume(draggedChapter, item.volume_id, item.id);
          setDragItem(null);
        }}
        onDragEnd={() => {
          setDragItem(null);
          setDropTarget(null);
        }}
        selected={isSelected}
        title={item.title}
        meta={`${item.word_count.toLocaleString("zh-CN")} 字${relTime ? ` · ${relTime}` : ""}`}
        onActivate={() => choose({ kind: "chapter", id: item.id }, "chapters")}
        leading={
          <span className="directory-drag-handle" aria-hidden="true">
            <GripVertical size={13} />
          </span>
        }
        actions={
          <>
            <div
              className="directory-actions"
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <Menu label={`${item.title}的操作`} iconOnly size="small-icon">
                {renderChapterMenuItems(item)}
              </Menu>
            </div>
          </>
        }
      />
    );
  }

  function renderEntryRow(item: Entry) {
    const dropKey = `entry:${item.id}`;
    const isSelected = selected?.kind === "entry" && selected.id === item.id;
    const relTime = formatRelativeTime(item.updated_at || item.created_at);
    return (
      <BrowserItem
        className={`${dropTarget === dropKey ? "is-drop-before" : ""}`}
        key={item.id}
        draggable={entrySort === "order"}
        onContextMenu={(event) => {
          event.preventDefault();
          setDirMenu({
            x: event.clientX,
            y: event.clientY,
            target: { kind: "entry", id: item.id },
          });
        }}
        onDragStart={(event) => {
          if (entrySort !== "order") return;
          event.dataTransfer.effectAllowed = "move";
          setDragItem({ kind: "entry", id: item.id });
        }}
        onDragOver={(event) => {
          event.stopPropagation();
          if (draggedEntryId(item.id)) {
            event.preventDefault();
            setDropTarget(dropKey);
          } else {
            setDropTarget(null);
          }
        }}
        onDragLeave={(event) => leaveDropTarget(event, dropKey)}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setDropTarget(null);
          const dragId = draggedEntryId(item.id);
          if (dragId) void dropEntryOnEntry(dragId, item);
          setDragItem(null);
        }}
        onDragEnd={() => {
          setDragItem(null);
          setDropTarget(null);
        }}
        selected={isSelected}
        title={item.title}
        meta={relTime}
        onActivate={() => choose({ kind: "entry", id: item.id })}
        leading={
          <span
            className={`directory-drag-handle ${entrySort !== "order" ? "is-disabled" : ""}`}
            aria-hidden="true"
          >
            <GripVertical size={13} />
          </span>
        }
        actions={
          <>
            <button
              type="button"
              className={`entry-vis-btn ${item.visibility === "global" ? "is-global" : "is-local"}`}
              disabled={busy}
              title={
                item.visibility === "global"
                  ? "仅全局资料会话可见，点击改为公开"
                  : "所有会话可见，点击改为仅全局"
              }
              aria-label={`${item.title} 可见性：${item.visibility === "global" ? "仅全局" : "公开"}`}
              onClick={(event) => {
                event.stopPropagation();
                void toggleEntryVisibility(item);
              }}
            >
              <span className="entry-vis-label">
                {item.visibility === "global" ? "仅全局" : "公开"}
              </span>
              <span className="entry-vis-dot" aria-hidden="true" />
            </button>
            <div
              className="directory-actions"
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <Menu label={`${item.title}的操作`} iconOnly size="small-icon">
                {renderEntryMenuItems(item)}
              </Menu>
            </div>
          </>
        }
      />
    );
  }

  function renderEntryDirectory(activeRoute: EntryRoute) {
    const cfg = entryRouteConfig[activeRoute];
    const kind = cfg.kind;
    const q = entryFilter.trim().toLowerCase();
    const kindFolders = data.folders.filter((f) => f.kind === kind);
    const kindEntries = data.entries.filter((e) => e.kind === kind);

    const matchesQuery = (item: Entry) =>
      !q || item.title.toLowerCase().includes(q) || item.category.toLowerCase().includes(q);

    const uncategorized = sortEntriesList(
      kindEntries.filter((item) => !item.category.trim() && matchesQuery(item)),
      entrySort,
    );

    const folderBuckets = kindFolders.map((folder) => {
      const folderMatches = !q || folder.title.toLowerCase().includes(q);
      const items = sortEntriesList(
        kindEntries.filter(
          (item) => item.category.trim() === folder.title && (folderMatches || matchesQuery(item)),
        ),
        entrySort,
      );
      return {
        folder,
        items,
        visible: !q || folderMatches || items.length > 0,
      };
    });

    const uncategorizedDropKey = `uncategorized:${kind}`;

    return (
      <>
        <DirectoryToolbar
          searchValue={entryFilter}
          onSearchChange={setEntryFilter}
          searchLabel={cfg.searchLabel}
          searchPlaceholder={cfg.searchPlaceholder}
          create={
            <Menu label={`新建${cfg.label}`} iconOnly icon={<Plus size={15} />} size="toolbar-icon">
              <MenuItem onSelect={() => createEntryDirect(kind, "")}>
                <FilePlus2 size={14} />
                新建{cfg.itemLabel}
              </MenuItem>
              <MenuItem
                onSelect={() =>
                  setGroupForm({
                    target: "folder",
                    entryKind: kind,
                    title: "",
                    description: "",
                  })
                }
              >
                <FolderPlus size={14} />
                新建文件夹
              </MenuItem>
            </Menu>
          }
          more={
            <Menu label={`${cfg.label}列表操作`} iconOnly size="toolbar-icon">
              <MenuItem onSelect={() => setEntrySort("order")}>
                <Check size={14} className={entrySort === "order" ? "opacity-100" : "opacity-0"} />
                按手动排序
              </MenuItem>
              <MenuItem onSelect={() => setEntrySort("updated")}>
                <Check
                  size={14}
                  className={entrySort === "updated" ? "opacity-100" : "opacity-0"}
                />
                按最近更新
              </MenuItem>
              <MenuItem onSelect={() => setEntrySort("title")}>
                <Check size={14} className={entrySort === "title" ? "opacity-100" : "opacity-0"} />
                按名称排序
              </MenuItem>
              {kindFolders.length > 0 && (
                <>
                  <MenuSeparator />
                  <MenuItem
                    onSelect={() => {
                      setCollapsedGroups((cur) => {
                        const next = { ...cur };
                        for (const f of kindFolders) {
                          delete next[`folder:${kind}:${f.title}`];
                        }
                        return next;
                      });
                    }}
                  >
                    <ChevronDown size={14} />
                    展开全部文件夹
                  </MenuItem>
                  <MenuItem
                    onSelect={() => {
                      setCollapsedGroups((cur) => {
                        const next = { ...cur };
                        for (const f of kindFolders) {
                          next[`folder:${kind}:${f.title}`] = true;
                        }
                        return next;
                      });
                    }}
                  >
                    <ChevronRight size={14} />
                    折叠全部文件夹
                  </MenuItem>
                </>
              )}
            </Menu>
          }
        />

        <div
          className={`directory-uncategorized ${dropTarget === uncategorizedDropKey ? "is-drop-target" : ""}`}
          onDragOver={(event) => {
            if (entrySort === "order" && dragItem?.kind === "entry") {
              event.preventDefault();
              setDropTarget(uncategorizedDropKey);
            }
          }}
          onDragLeave={(event) => leaveDropTarget(event, uncategorizedDropKey)}
          onDrop={(event) => {
            event.preventDefault();
            setDropTarget(null);
            if (entrySort === "order" && dragItem?.kind === "entry") {
              const dragged = data.entries.find((e) => e.id === dragItem.id);
              if (dragged) void moveEntry(dragged, kind, "");
            }
            setDragItem(null);
          }}
        >
          {uncategorized.map((item) => renderEntryRow(item))}
        </div>

        {folderBuckets.map(({ folder, items, visible }, index) => {
          if (!visible) return null;
          const folderKey = `folder:${kind}:${folder.title}`;
          const collapsed = q ? false : Boolean(collapsedGroups[folderKey]);
          return (
            <section className="directory-group" key={folder.id}>
              <div
                className={`directory-group-header ${dropTarget === folderKey ? "is-drop-target" : ""}`}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setDirMenu({
                    x: event.clientX,
                    y: event.clientY,
                    target: { kind: "folder", id: folder.id, entryKind: kind },
                  });
                }}
                onDragOver={(event) => {
                  if (dragItem?.kind === "entry") {
                    event.preventDefault();
                    setDropTarget(folderKey);
                  }
                }}
                onDragLeave={(event) => leaveDropTarget(event, folderKey)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDropTarget(null);
                  if (dragItem?.kind === "entry") {
                    const dragged = data.entries.find((e) => e.id === dragItem.id);
                    if (dragged) void moveEntry(dragged, kind, folder.title);
                  }
                  setDragItem(null);
                }}
              >
                <button
                  type="button"
                  className="directory-group-toggle"
                  aria-expanded={!collapsed}
                  onClick={() =>
                    setCollapsedGroups((cur) => ({
                      ...cur,
                      [folderKey]: !collapsed,
                    }))
                  }
                >
                  {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                  <div className="directory-group-heading">
                    <span className="directory-group-name">{folder.title}</span>
                    {folder.description && (
                      <span className="directory-group-subtitle">{folder.description}</span>
                    )}
                  </div>
                </button>
                <span className="directory-group-count">{items.length}</span>
                <div className="directory-actions">
                  <Button
                    variant="ghost"
                    size="small-icon"
                    title={`在 ${folder.title} 新建${cfg.itemLabel}`}
                    aria-label={`在 ${folder.title} 新建${cfg.itemLabel}`}
                    onClick={() => createEntryDirect(kind, folder.title)}
                  >
                    <Plus size={14} />
                  </Button>
                  <Menu label={`${folder.title}的操作`} iconOnly size="small-icon">
                    {renderFolderMenuItems(folder, kind, index, kindFolders.length)}
                  </Menu>
                </div>
              </div>
              {!collapsed && (
                <div className="directory-group-items">
                  {items.length > 0 ? (
                    items.map((item) => renderEntryRow(item))
                  ) : (
                    <p className="directory-group-empty">此文件夹暂无条目</p>
                  )}
                </div>
              )}
            </section>
          );
        })}

        {loaded && kindEntries.length === 0 && kindFolders.length === 0 && (
          <EmptyState title={cfg.emptyTitle}>
            <Button onClick={() => createEntryDirect(kind, "")}>
              <Plus size={14} />
              新建{cfg.itemLabel}
            </Button>
          </EmptyState>
        )}
      </>
    );
  }

  if (isEntryRoute(route)) return renderEntryDirectory(route);
  if (route !== "chapters") return null;
  return (
    <>
      <DirectoryToolbar
        searchValue={chapterFilter}
        onSearchChange={setChapterFilter}
        searchLabel="筛选章节"
        searchPlaceholder="筛选章节…"
        create={
          <Menu label="新建章节或分卷" iconOnly icon={<Plus size={15} />} size="toolbar-icon">
            <MenuItem onSelect={() => createChapterDirect(null)}>
              <FilePlus2 size={14} />
              新建章节
            </MenuItem>
            <MenuItem
              onSelect={() =>
                setGroupForm({
                  target: "volume",
                  title: "",
                  description: "",
                })
              }
            >
              <FolderPlus size={14} />
              新建分卷
            </MenuItem>
          </Menu>
        }
        more={
          data.volumes.length > 0 && (
            <Menu label="章节列表操作" iconOnly size="toolbar-icon">
              <MenuItem
                onSelect={() => {
                  setCollapsedGroups((cur) => {
                    const next = { ...cur };
                    for (const v of data.volumes) delete next[`volume:${v.id}`];
                    return next;
                  });
                }}
              >
                <ChevronDown size={14} />
                展开全部分卷
              </MenuItem>
              <MenuItem
                onSelect={() => {
                  setCollapsedGroups((cur) => {
                    const next = { ...cur };
                    for (const v of data.volumes) next[`volume:${v.id}`] = true;
                    return next;
                  });
                }}
              >
                <ChevronRight size={14} />
                折叠全部分卷
              </MenuItem>
            </Menu>
          )
        }
      />

      {(() => {
        const chapterQuery = chapterFilter.trim().toLowerCase();
        const uncategorizedChapters = data.chapters.filter(
          (item) =>
            item.volume_id === null &&
            (!chapterQuery || item.title.toLowerCase().includes(chapterQuery)),
        );
        const uncategorizedDropKey = "volume:none";
        return (
          <>
            <div
              className={`directory-uncategorized ${dropTarget === uncategorizedDropKey ? "is-drop-target" : ""}`}
              onDragOver={(event) => {
                if (draggedChapter && draggedChapter.volume_id !== null) {
                  event.preventDefault();
                  setDropTarget(uncategorizedDropKey);
                }
              }}
              onDragLeave={(event) => leaveDropTarget(event, uncategorizedDropKey)}
              onDrop={(event) => {
                event.preventDefault();
                setDropTarget(null);
                if (draggedChapter) void moveChapterToVolume(draggedChapter, null);
                setDragItem(null);
              }}
            >
              {uncategorizedChapters.map((item) => renderChapterRow(item))}
            </div>

            {data.volumes.map((volume, index) => {
              const dropKey = `volume:${volume.id}`;
              const collapsed = chapterQuery ? false : Boolean(collapsedGroups[dropKey]);
              const volumeMatches =
                !chapterQuery || volume.title.toLowerCase().includes(chapterQuery);
              const volumeChapters = data.chapters.filter(
                (item) =>
                  item.volume_id === volume.id &&
                  (volumeMatches || item.title.toLowerCase().includes(chapterQuery)),
              );
              if (chapterQuery && !volumeMatches && volumeChapters.length === 0) {
                return null;
              }
              return (
                <section className="directory-group" key={volume.id}>
                  <div
                    className={`directory-group-header ${dropTarget === dropKey ? "is-drop-target" : ""}`}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setDirMenu({
                        x: event.clientX,
                        y: event.clientY,
                        target: { kind: "volume", id: volume.id },
                      });
                    }}
                    onDragOver={(event) => {
                      if (draggedChapter && draggedChapter.volume_id !== volume.id) {
                        event.preventDefault();
                        setDropTarget(dropKey);
                      }
                    }}
                    onDragLeave={(event) => leaveDropTarget(event, dropKey)}
                    onDrop={(event) => {
                      event.preventDefault();
                      setDropTarget(null);
                      if (draggedChapter) void moveChapterToVolume(draggedChapter, volume.id);
                      setDragItem(null);
                    }}
                  >
                    <button
                      type="button"
                      className="directory-group-toggle"
                      aria-expanded={!collapsed}
                      onClick={() =>
                        setCollapsedGroups((cur) => ({
                          ...cur,
                          [dropKey]: !collapsed,
                        }))
                      }
                    >
                      {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                      <div className="directory-group-heading">
                        <span className="directory-group-name">{volume.title}</span>
                        {volume.description && (
                          <span className="directory-group-subtitle">{volume.description}</span>
                        )}
                      </div>
                    </button>
                    <span className="directory-group-count">{volumeChapters.length}</span>
                    <div className="directory-actions">
                      <Button
                        variant="ghost"
                        size="small-icon"
                        title={`在 ${volume.title} 新建章节`}
                        aria-label={`在 ${volume.title} 新建章节`}
                        onClick={() => createChapterDirect(volume.id)}
                      >
                        <Plus size={14} />
                      </Button>
                      <Menu label={`${volume.title}的操作`} iconOnly size="small-icon">
                        {renderVolumeMenuItems(volume, index, data.volumes.length)}
                      </Menu>
                    </div>
                  </div>
                  {!collapsed && (
                    <div className="directory-group-items">
                      {volumeChapters.length > 0 ? (
                        volumeChapters.map((item) => renderChapterRow(item))
                      ) : (
                        <p className="directory-group-empty">此卷暂无章节</p>
                      )}
                    </div>
                  )}
                </section>
              );
            })}
          </>
        );
      })()}
      {loaded && data.chapters.length === 0 && data.volumes.length === 0 && (
        <EmptyState title="暂无章节">
          <Button onClick={() => createChapterDirect(null)}>
            <Plus size={14} />
            新建章节
          </Button>
        </EmptyState>
      )}
    </>
  );
}
