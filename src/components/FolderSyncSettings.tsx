import { useEffect, useState } from "react";
import { canFolderSync, folderSyncDirty, folderSyncInfo, loadFromFolder, saveToFolder, setFolderSyncDir, setFolderSyncPassphrase, type FolderSyncInfo } from "@/lib/folderSync";
import { exportBackup } from "@/lib/backup";
import { downloadText } from "@/lib/utils";
import { setSetting, useSettings } from "@/lib/settings";

const inputCls = "h-9 w-full rounded-[10px] border border-[var(--line)] bg-white px-3 text-[13px] shadow-[var(--elev-1)] outline-none focus:shadow-[0_0_0_2px_var(--blue)]";
const btnCls = "rounded-[9px] border border-[var(--line)] bg-white px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-700)] shadow-[var(--elev-1)] transition hover:bg-[var(--paper-50)] disabled:opacity-50";

/**
 * 本地文件夹同步（桌面 / 移动通用，移动端的主力同步方案）：
 * 指定本地文件夹 → App 把学习数据快照写到 <dir>/linguaway/backup.json，
 * 或从该文件夹读回覆盖当前库；外部 Git 同步软件只需同步这个文件夹即可。
 */
export function FolderSyncSettings() {
  if (!canFolderSync()) return null;
  return <FolderSyncBody />;
}

function FolderSyncBody() {
  const s = useSettings();
  const [info, setInfo] = useState<FolderSyncInfo | null>(null);
  const [dir, setDir] = useState("");
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  const refresh = async () => {
    const [i, d] = await Promise.all([folderSyncInfo(), folderSyncDirty()]);
    setInfo(i);
    setDir(i?.dir ?? "");
    setDirty(d);
  };
  useEffect(() => {
    setFolderSyncPassphrase(pass);
  }, [pass]);
  useEffect(() => {
    void refresh();
  }, [s.language]);

  const save = async (nextDir: string | null) => {
    setBusy(true);
    setMsg(null);
    try {
      const i = await setFolderSyncDir(nextDir);
      await refresh();
      setMsg(nextDir ? "同步文件夹已设置，可以点「保存到文件夹」生成快照" : "已取消文件夹同步");
      return i;
    } catch (e) {
      setMsg((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const doWrite = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await saveToFolder(pass || undefined);
      setInfo(r.info);
      setDirty(false);
      setMsg(`已写入 ${r.info.dir}/linguaway/backup.json${r.changed ? "" : "（内容与快照相同）"}`);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doRead = async () => {
    if (!confirm("从同步文件夹读回快照并覆盖当前学习数据？会先自动留底一份当前库。")) return;
    setBusy(true);
    setMsg(null);
    try {
      const backup = await exportBackup();
      downloadText(JSON.stringify(backup, null, 2), `LinguaWay-restore-backup-${Date.now()}.json`);
      await loadFromFolder(pass || undefined);
      await refresh();
      setMsg("已从文件夹恢复学习数据（已自动留底当前库）");
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-b border-[var(--line-soft)] px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-[15px] font-medium">本地文件夹同步（移动端 / 通用）</div>
          <div className="mt-0.5 text-[13px] text-[var(--ink-500)]">
            指定一个本地文件夹，App 把学习数据写入 <span className="font-[family-name:var(--font-mono)] text-[12px]">linguaway/backup.json</span> 或从中读回；配合手机上的外部 Git 同步软件即可多端同步。
          </div>
        </div>
        <span className="tag-paper">本地</span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          className={`${inputCls} min-w-[260px] flex-1`}
          placeholder="例如 /sdcard/Documents/LinguaWaySync 或 D:\LinguaWaySync"
          value={dir}
          onChange={(e) => setDir(e.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
        <button type="button" className={btnCls} disabled={busy} onClick={() => void save(dir)}>保存目录</button>
        {info?.configured && <button type="button" className={btnCls} disabled={busy} onClick={() => void save(null)}>取消</button>}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input
          type="password"
          className={`${inputCls} w-56`}
          placeholder="备份口令（可选，加密后同步）"
          value={pass}
          onChange={(e) => setPass(e.target.value)}
          autoComplete="off"
        />
        <button type="button" className={btnCls} disabled={busy || !info?.configured} onClick={() => void doWrite()}>保存到文件夹</button>
        <button type="button" className={btnCls} disabled={busy || !info?.backupExists} onClick={() => void doRead()}>从文件夹恢复</button>
        <label className="ml-1 flex items-center gap-1.5 text-[12.5px] text-[var(--ink-700)]">
          <input
            type="checkbox"
            checked={s.gitBackupIntervalMin > 0}
            onChange={(e) => void setSetting("gitBackupIntervalMin", e.target.checked ? 10 : 0)}
          />
          自动同步（每 {s.gitBackupIntervalMin || 10} 分钟）
        </label>
      </div>

      <div className="mt-2 text-[12px] text-[var(--ink-500)]">
        {dirty && <span className="mr-2 text-[var(--amber,#b45309)]">● 有未同步改动</span>}
        {info?.backupExists
          ? `最近快照：${info.updatedAt ? new Date(info.updatedAt).toLocaleString("zh-CN") : "未知时间"} · ${(info.backupBytes / 1024).toFixed(1)} KB`
          : info?.configured
            ? "目录已设置，还没生成快照"
            : "尚未设置同步文件夹"}
      </div>
      {msg && <div className="mt-2 text-[12.5px] text-[var(--ink-700)]">{msg}</div>}
    </div>
  );
}
