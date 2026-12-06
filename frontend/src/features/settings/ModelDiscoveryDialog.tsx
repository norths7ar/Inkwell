import { useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Badge, Button, Dialog, Input } from "../../components/ui";
import type { CatalogStatus } from "../../lib/schema";
import type { Discovered, ModelForm, ProviderForm } from "./modelConfiguration";

export function formatCompactTokens(value: number): string {
  if (value >= 1_000_000) {
    const m = value / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (value >= 1_000) {
    const k = value / 1_000;
    return `${Number.isInteger(k) ? k : k.toFixed(0)}K`;
  }
  return String(value);
}

export function ModelDiscoveryDialog({
  provider,
  models,
  discovered,
  busy,
  catalogStatus,
  catalogBusy,
  onRefreshCatalog,
  onDiscover,
  onClose,
  onImport,
}: {
  provider: ProviderForm;
  models: ModelForm[];
  discovered: Discovered[] | null;
  busy: boolean;
  catalogStatus: CatalogStatus | null;
  catalogBusy: boolean;
  onRefreshCatalog: () => Promise<CatalogStatus | null>;
  onDiscover: () => Promise<void>;
  onClose: () => void;
  onImport: (selected: string[]) => void;
}) {
  const [discoverFilter, setDiscoverFilter] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const filteredDiscovered = useMemo(() => {
    if (!discovered) return [];
    const q = discoverFilter.trim().toLowerCase();
    return q
      ? discovered.filter(
          (model) =>
            model.model_id.toLowerCase().includes(q) ||
            model.display_name.toLowerCase().includes(q),
        )
      : discovered;
  }, [discovered, discoverFilter]);

  return (
    <Dialog
      open={discovered !== null}
      onOpenChange={(value) => {
        if (!value && !busy) onClose();
      }}
      title={`发现模型 · ${provider.name}`}
      className="discover-dialog"
    >
      <div className="settings-stack">
        {catalogStatus && (!catalogStatus.cached || catalogStatus.stale) && (
          <div className="row spread">
            <span className="flat-row-desc">
              {!catalogStatus.cached
                ? "同步模型目录后，可自动预填上下文长度与协议。"
                : "本地模型目录已过期，建议更新后再导入。"}
            </span>
            <Button
              type="button"
              variant="link"
              disabled={busy || catalogBusy}
              onClick={() => {
                void onRefreshCatalog().then((next) => {
                  if (next) void onDiscover();
                });
              }}
            >
              <RefreshCw size={12} className="spin-icon" />
              {catalogBusy ? "更新中…" : catalogStatus.cached ? "更新并刷新" : "立即同步"}
            </Button>
          </div>
        )}
        <Input
          placeholder="筛选模型 ID 或名称…"
          aria-label="筛选发现的模型"
          value={discoverFilter}
          onChange={(event) => setDiscoverFilter(event.target.value)}
        />
        <div className="row spread">
          <span className="flat-row-desc">
            共发现 {discovered?.length ?? 0} 个模型 · 添加后随模型配置保存
          </span>
          <div className="settings-actions">
            <Button
              type="button"
              variant="link"
              disabled={busy || !discovered}
              onClick={() =>
                setSelected(
                  (discovered ?? [])
                    .filter(
                      (model) =>
                        model.supported && !models.some((item) => item.model_id === model.model_id),
                    )
                    .map((model) => model.model_id),
                )
              }
            >
              全选新模型
            </Button>
            <Button
              type="button"
              variant="link"
              disabled={busy || selected.length === 0}
              onClick={() => setSelected([])}
            >
              清空
            </Button>
          </div>
        </div>
        <div className="discover-list">
          {filteredDiscovered.map((model) => {
            const exists = models.some((item) => item.model_id === model.model_id);
            const checked = selected.includes(model.model_id);
            const metaParts = [model.model_id];
            if (model.context_window) {
              metaParts.push(`${formatCompactTokens(model.context_window)} 上下文`);
            }
            if (model.max_output_tokens) {
              metaParts.push(`${formatCompactTokens(model.max_output_tokens)} 输出`);
            }
            return (
              <label
                key={model.model_id}
                className={`discover-row ${exists || !model.supported ? "is-disabled" : ""}`}
                title={!model.supported ? model.unsupported_reason || "不支持接入" : undefined}
              >
                <input
                  type="checkbox"
                  checked={exists || checked}
                  disabled={exists || !model.supported || busy}
                  onChange={() =>
                    setSelected((items) =>
                      items.includes(model.model_id)
                        ? items.filter((item) => item !== model.model_id)
                        : [...items, model.model_id],
                    )
                  }
                />
                <div className="discover-row-main">
                  <span>{model.display_name || model.model_id}</span>
                  <span className="discover-row-meta">{metaParts.join(" · ")}</span>
                </div>
                {!model.supported && <Badge tone="warning">不支持</Badge>}
                {exists && <Badge>已导入</Badge>}
              </label>
            );
          })}
          {filteredDiscovered.length === 0 && (
            <p className="flat-row-desc settings-empty">没有匹配的模型</p>
          )}
        </div>
        <div className="dialog-actions">
          <Button disabled={busy} onClick={onClose}>
            关闭
          </Button>
          <Button
            variant="primary"
            disabled={busy || selected.length === 0}
            onClick={() => onImport(selected)}
          >
            添加选中（{selected.length}）
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
