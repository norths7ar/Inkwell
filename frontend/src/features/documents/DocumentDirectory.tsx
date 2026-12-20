import { useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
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
import { Columns2 } from "lucide-react";
import { BrowserItem } from "../../components/item-browser/ItemBrowser";
import type { Chapter, Entry, EntryFolder, EntryKind, Volume } from "../../lib/schema";
import type { AppRoute, DocumentSelection } from "../../lib/workspaceSession";
import { documentTarget, type DocumentTransfer } from "./documentTransfer";

import { entryForRoute, isEntryRoute, type EntryRoute } from "../../lib/documentKinds";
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
  transfer: DocumentTransfer;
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
  onReference: (selection: DocumentSelection) => void;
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
  transfer,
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
  onReference,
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
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  function directoryTarget(target: string, resolve: (id: string) => (() => void) | null) {
    return documentTarget(({ from, key }) => {
      if (from !== "directory" || key === target) return null;
      const drop = resolve(key.slice(key.indexOf(":") + 1));
      if (!drop) return null;
      return { preview: () => setDropTarget(target), leave: () => setDropTarget(null), drop };
    });
  }

  function volumeTarget(target: string, volumeId: string | null, before?: Chapter) {
    return directoryTarget(target, (id) => {
      const index = data.chapters.findIndex((item) => item.id === id);
      const chapter = data.chapters[index];
      if (!chapter) return null;
      if (chapter.volume_id === volumeId) {
        if (!before) return null;
        const next = data.chapters.find((item, i) => i > index && item.volume_id === volumeId);
        if (next?.id === before.id) return null;
      }
      return () => void moveChapterToVolume(chapter, volumeId, before?.id);
    });
  }

  function folderTarget(target: string, kind: EntryKind, category: string) {
    return directoryTarget(target, (id) => {
      if (entrySort !== "order") return null;
      const entry = data.entries.find((item) => item.id === id);
      return entry ? () => void moveEntry(entry, kind, category) : null;
    });
  }

  function referenceButton(selection: DocumentSelection, title: string) {
    return (
      <button
        type="button"
        className="reference-link"
        aria-label={"对照 " + title}
        title="放到参考页"
        onClick={(event) => {
          event.stopPropagation();
          onReference(selection);
        }}
      >
        <Columns2 size={14} />
      </button>
    );
  }
  function renderChapterRow(item: Chapter) {
    const dropKey = `chapter:${item.id}`;
    const isSelected = selected?.kind === "chapter" && selected.id === item.id;
    const relTime = formatRelativeTime(item.updated_at || item.created_at);
    return (
      <BrowserItem
        key={item.id}
        className={`${dropTarget === dropKey ? "is-drop-before" : ""}`}
        {...transfer.source("directory", dropKey, item.title)}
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
        ref={volumeTarget(dropKey, item.volume_id, item)}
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
            {referenceButton({ kind: "chapter", id: item.id }, item.title)}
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
    const scope = { local: "公开", global: "仅全局", private: "仅自己" }[item.visibility];
    const dropKey = `entry:${item.id}`;
    const isSelected = selected?.kind === "entry" && selected.id === item.id;
    const relTime = formatRelativeTime(item.updated_at || item.created_at);
    return (
      <BrowserItem
        className={`${dropTarget === dropKey ? "is-drop-before" : ""}`}
        key={item.id}
        {...transfer.source("directory", dropKey, item.title)}
        onContextMenu={(event) => {
          event.preventDefault();
          setDirMenu({
            x: event.clientX,
            y: event.clientY,
            target: { kind: "entry", id: item.id },
          });
        }}
        ref={directoryTarget(dropKey, (id) =>
          entrySort === "order" ? () => void dropEntryOnEntry(id, item) : null,
        )}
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
              className={`entry-vis-btn ${"is-" + item.visibility}`}
              disabled={busy}
              title={
                {
                  local: "公开 · 点击改为仅全局",
                  global: "仅全局 · 点击改为仅自己",
                  private: "仅自己 · 点击改为公开",
                }[item.visibility]
              }
              aria-label={`${item.title} 可见性：${scope}`}
              onClick={(event) => {
                event.stopPropagation();
                void toggleEntryVisibility(item);
              }}
            >
              <span className="entry-vis-label">{scope}</span>
              <span className="entry-vis-dot" aria-hidden="true" />
            </button>
            {referenceButton({ kind: "entry", id: item.id }, item.title)}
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
    const cfg = entryForRoute(activeRoute);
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
          ref={folderTarget(uncategorizedDropKey, kind, "")}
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
                ref={folderTarget(folderKey, kind, folder.title)}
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
              ref={volumeTarget(uncategorizedDropKey, null)}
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
                    ref={volumeTarget(dropKey, volume.id)}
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
