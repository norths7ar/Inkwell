import { useScopedError } from "../../lib/useScopedError";
import { useEffect, useState } from "react";
import { Check, Copy, Download, HardDrive, RefreshCw, Trash2 } from "lucide-react";
import { Alert, Button, Dialog } from "../../components/ui";
import { errorText, remove, request } from "../../lib/api";
import { flushCreativeDocuments } from "../../lib/documentSaving";
import {
  backupRecordSchema,
  systemStatusSchema,
  type BackupRecord,
  type SystemStatus,
} from "../../lib/schema";

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function DataServicePanel() {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [copiedPath, setCopiedPath] = useState(false);
  const [deletingBackup, setDeletingBackup] = useState<BackupRecord | null>(null);

  const [deleteError, setDeleteError] = useScopedError(deletingBackup);

  async function reload() {
    setLoading(true);
    setError("");
    try {
      setStatus(await request("/system/status", systemStatusSchema));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void reload();
  }, []);

  async function createBackup() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await flushCreativeDocuments();
      const record = await request("/backups", backupRecordSchema, { method: "POST" });
      setMessage(`已创建备份：${record.name}`);
      await reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteBackup() {
    if (!deletingBackup) return;
    setBusy(true);
    setDeleteError("");
    setMessage("");
    try {
      await remove(`/backups/${encodeURIComponent(deletingBackup.name)}`);
      setDeletingBackup(null);
      await reload();
    } catch (failure) {
      setDeleteError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  function downloadBackup(name: string) {
    const link = document.createElement("a");
    link.href = `/api/backups/${encodeURIComponent(name)}`;
    link.download = name;
    link.click();
  }

  async function copyDataDir(dir: string) {
    try {
      await navigator.clipboard.writeText(dir);
      setCopiedPath(true);
      window.setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      /* Clipboard unavailable. */
    }
  }

  return (
    <div className="settings-measure">
      <Alert>{error}</Alert>
      {message && (
        <div className="settings-toast" role="status">
          <Check size={13} />
          {message}
        </div>
      )}

      <div className="settings-sec-head">
        <div>
          <h3 className="settings-sec-title">整库备份</h3>
          <p className="settings-sec-sub">
            将全部作品、对话与封面打包，备份保存在运行墨匣的设备上。恢复前请停止墨匣服务，解压备份覆盖下方数据目录后重启。
          </p>
        </div>
        <Button
          variant="primary"
          size="compact"
          disabled={busy}
          onClick={() => void createBackup()}
        >
          <HardDrive size={14} />
          {busy ? "备份中…" : "创建备份"}
        </Button>
      </div>

      <h4 className="settings-sec-title settings-backup-list-title">服务端已有备份</h4>
      {status && status.backups.length > 0 ? (
        <div>
          {status.backups.map((item) => (
            <div className="backup-row" key={item.name}>
              <div className="flat-row-label">
                <span className="flat-row-title">{item.name}</span>
                <span className="flat-row-desc">
                  {formatBytes(item.size_bytes)} ·{" "}
                  {new Date(item.created_at).toLocaleString("zh-CN")}
                </span>
              </div>
              <div className="settings-actions settings-actions-tight">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="accent"
                  title="下载备份"
                  aria-label={`下载备份 ${item.name}`}
                  onClick={() => downloadBackup(item.name)}
                >
                  <Download size={14} />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="danger"
                  title="删除备份"
                  aria-label={`删除备份 ${item.name}`}
                  onClick={() => setDeletingBackup(item)}
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="flat-row-desc">
          {loading ? "正在读取备份列表…" : status ? "服务端暂无备份。" : "未能读取备份列表。"}
        </p>
      )}

      <div className="settings-sec-head">
        <h3 className="settings-sec-title">服务与存储</h3>
        <Button type="button" variant="link" disabled={loading} onClick={() => void reload()}>
          <RefreshCw size={12} className="spin-icon" />
          刷新
        </Button>
      </div>

      {loading && !status ? (
        <p className="flat-row-desc">正在读取服务状态…</p>
      ) : status ? (
        <div>
          <div className="kv-row">
            <span className="kv-key">服务地址</span>
            <span className="kv-val">
              <span className="kv-code">{`http://${status.host}:${status.port}`}</span>
            </span>
          </div>
          <div className="kv-row">
            <span className="kv-key">内容规模</span>
            <span className="kv-val">
              {status.books} 部作品 · {status.sessions} 段对话
            </span>
          </div>
          <div className="kv-row">
            <span className="kv-key">数据占用</span>
            <span className="kv-val">
              {formatBytes(status.database_bytes + status.wal_bytes + status.attachments_bytes)}
            </span>
          </div>
          <div className="kv-row">
            <span className="kv-key">数据目录</span>
            <span className="kv-val">
              <span className="kv-code" title={status.data_dir}>
                {status.data_dir}
              </span>
              <Button
                type="button"
                variant="link"
                onClick={() => void copyDataDir(status.data_dir)}
              >
                {copiedPath ? (
                  <>
                    <Check size={12} />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy size={12} />
                    复制
                  </>
                )}
              </Button>
            </span>
          </div>
        </div>
      ) : null}

      <Dialog
        open={deletingBackup !== null}
        onOpenChange={(value) => {
          if (!value && !busy) setDeletingBackup(null);
        }}
        title="删除备份"
        description={`确定删除服务端备份「${deletingBackup?.name ?? ""}」吗？删除后无法恢复。`}
      >
        <Alert>{deleteError}</Alert>
        <div className="dialog-actions">
          <Button disabled={busy} onClick={() => setDeletingBackup(null)}>
            取消
          </Button>
          <Button tone="danger" disabled={busy} onClick={() => void confirmDeleteBackup()}>
            确认删除
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
