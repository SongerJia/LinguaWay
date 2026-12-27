import { useEffect, useState, type ReactNode } from "react";
import { Switch } from "@/components/ui";
import { setSetting, useSettings } from "@/lib/settings";
import {
  canFolderSync, canGitBackup, folderSyncInfo, gitBackupLast, gitBackupView,
  listGitSnapshots, onSnapshotSyncChange, restoreFromSnapshot, saveGitBackupConfig,
  setFolderSyncDir, setFolderSyncPassphrase, setSyncMode, syncConfigured, syncDirty, syncMode,
  syncNow, type GitSnapshot, type GitView, type SyncMode,
} from "@/lib/snapshotSync";

const inputCls = "h-9 w-full rounded-[10px] border border-[var(--line)] bg-white px-2.5 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-300)]";
const btnCls = "inline-flex h-9 items-center rounded-[10px] bg-[var(--blue)] px-3.5 text-[13px] font-medium text-white disabled:opacity-60";
const btnSub = "inline-flex h-9 items-center rounded-[10px] border border-[var(--line)] bg-white px-3 text-[13px] font-medium text-[var(--ink-700)] disabled:opacity-50";

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1.5 sm:grid-cols-[96px_minmax(0,1fr)] sm:items-center sm:gap-2">
      <div className="text-[13px] text-[var(--ink-700)]">{label}</div>
      <div>{children}</div>
    </div>
  );
}

/**
 * 设置 → 数据 → 「学习数据同步」：个人学习数据唯一的同步入口。
 * 选一个后端（Git 仓库 / 本地文件夹），两者共用 dirty、10 分钟自动同步、退出提醒和恢复留底。
 * 学习材料（试卷 PDF/JSON）不在这里，见「学习材料（资料库）」。
 */
export function SnapshotSyncSettings() {
  const s = useSettings();
  const [mode, setMode] = useState<SyncMode>(syncMode());
  const [configured, setConfigured] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState("");

  useEffect(() => {
    const refresh = () => {
      setMode(syncMode());
      void syncConfigured().then(setConfigured);
      void syncDirty().then(setDirty);
    };
    refresh();
    return onSnapshotSyncChange(refresh);
  }, [s.language]);

  const choose = (next: SyncMode) => {
    setSyncMode(next);
    setMode(next);
    setMsg(null);
    void syncConfigured().then(setConfigured);
  };

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg(`出错：${(e as Error).message}`);
    } finally {
      setBusy("");
      void syncConfigured().then(setConfigured);
      void syncDirty().then(setDirty);
    }
  };

  const lastAt = mode === "git" && configured ? gitBackupLast().at : null;
  const statusText = !configured
    ? mode === "none" ? "不同步（只存本机）" : "选好后端参数并保存后即可同步"
    : `${dirty ? "● 有未同步改动" : "○ 已同步"}${lastAt ? ` · 上次 ${new Date(lastAt).toLocaleString()}` : " · 还没同步过"}`;

  return (
    <div className="border-t border-[var(--line-soft)] px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[15px] font-medium">学习数据同步</div>
          <div className="mt-0.5 text-[13px] leading-5 text-[var(--ink-500)]">
            只同步生词、进度、错题、笔迹与学习档案（纯 JSON，可选加密）；<strong>不含试卷 PDF / 音频</strong>——材料单独放在「学习材料（资料库）」。
          </div>
        </div>
        <span className="text-[12.5px] text-[var(--ink-500)]">{statusText}</span>
      </div>

      <div className="mt-4 flex flex-wrap gap-2" role="radiogroup" aria-label="同步方式">
        {([
          { v: "none", label: "不同步" },
          ...(canGitBackup() ? [{ v: "git", label: "Git 仓库（桌面）" }] : []),
          ...(canFolderSync() ? [{ v: "folder", label: "本地文件夹" }] : []),
        ] as { v: SyncMode; label: string }[]).map((o) => (
          <button key={o.v} type="button" role="radio" aria-checked={mode === o.v} onClick={() => choose(o.v)} className={`pill ${mode === o.v ? "pill-on" : ""}`}>
            {o.label}
          </button>
        ))}
      </div>

      {mode === "git" && <GitForm busy={busy} setBusy={setBusy} onMsg={setMsg} onConfigured={() => void syncConfigured().then(setConfigured)} />}
      {mode === "folder" && <FolderForm busy={busy} setBusy={setBusy} onMsg={setMsg} onConfigured={() => void syncConfigured().then(setConfigured)} />}

      {mode !== "none" && (
        <div className="mt-4 grid max-w-2xl gap-2 border-t border-[var(--line-soft)] pt-3">
          <div className="flex items-center justify-between gap-3 text-[13px] text-[var(--ink-700)]">
            <span>退出时提醒（有未同步改动才弹）</span>
            <Switch label="退出时提醒同步" checked={s.gitBackupRemind} onChange={(v) => void setSetting("gitBackupRemind", v)} />
          </div>
          <div className="flex items-center justify-between gap-3 text-[13px] text-[var(--ink-700)]">
            <span>自动同步间隔（断电兜底；有改动才推）</span>
            <select
              className="h-9 rounded-[10px] border border-[var(--line)] bg-white px-2 text-[13px]"
              value={String(s.gitBackupIntervalMin)}
              onChange={(e) => void setSetting("gitBackupIntervalMin", Number(e.target.value))}
            >
              <option value="5">每 5 分钟</option>
              <option value="10">每 10 分钟</option>
              <option value="15">每 15 分钟</option>
              <option value="30">每 30 分钟</option>
              <option value="0">关闭</option>
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button type="button" className={btnCls} disabled={!configured || busy !== ""} onClick={() => void run("sync", async () => {
              const r = await syncNow();
              setMsg(r.ok ? (r.unchanged ? "已经是最新的（没有改动）" : "同步完成") : `同步失败：${r.message}`);
            })}>
              {busy === "sync" ? "同步中…" : "立即同步"}
            </button>
            <button type="button" className={btnSub} disabled={!configured || busy !== ""} onClick={() => void run("restore", async () => {
              const r = await restoreFromSnapshot();
              if (r.restored) { setMsg("已恢复，正在刷新…"); location.reload(); }
              else setMsg("备份已加密，请在下方口令框输入口令后重试");
            })}>
              恢复本机数据
            </button>
            <span className="text-[12.5px] text-[var(--ink-500)]">恢复前会把当前库下载成 JSON 留底</span>
          </div>
        </div>
      )}

      {msg && <div className="mt-2 text-[12.5px] leading-5 text-[var(--ink-700)]">{msg}</div>}
    </div>
  );
}

function GitForm({ busy, setBusy, onMsg, onConfigured }: {
  busy: string; setBusy: (v: string) => void; onMsg: (m: string | null) => void; onConfigured: () => void;
}) {
  const s = useSettings();
  const [view, setView] = useState<GitView | null>(null);
  const [remote, setRemote] = useState("");
  const [branch, setBranch] = useState("main");
  const [username, setUsername] = useState("");
  const [token, setToken] = useState("");
  const [pass, setPass] = useState("");
  const [snaps, setSnaps] = useState<GitSnapshot[] | null>(null);
  const [passTry, setPassTry] = useState("");
  const [pending, setPending] = useState<GitSnapshot | null>(null);

  useEffect(() => {
    void gitBackupView().then((v) => {
      if (!v) return;
      setView(v);
      setRemote(v.remote || "");
      setBranch(v.branch || "main");
      setUsername(v.username || "");
    });
  }, []);

  const save = async () => {
    setBusy("save");
    onMsg(null);
    try {
      const v = await saveGitBackupConfig({ remote, branch: branch || "main", username, token: token || undefined, passphrase: pass || undefined });
      setView(v);
      setToken(""); setPass("");
      onMsg("已保存（令牌/口令存系统凭据管理器）");
      onConfigured();
    } catch (e) { onMsg(`保存失败：${(e as Error).message}`); }
    finally { setBusy(""); }
  };

  const restore = async (snap: GitSnapshot, key?: string) => {
    setBusy("restore");
    onMsg(null);
    try {
      const r = await restoreFromSnapshot({ snapshot: snap, passphrase: key });
      if (r.restored) { onMsg("已恢复，正在刷新…"); location.reload(); }
      else if (r.needsPassphrase) { setPending(snap); setPassTry(""); }
    } catch (e) { onMsg(`恢复失败：${(e as Error).message}`); }
    finally { setBusy(""); }
  };

  return (
    <div className="mt-4 grid max-w-2xl gap-2.5">
      <div className="text-[12.5px] text-[var(--ink-500)]">用自己的<strong>私有仓库</strong>，每台设备一个文件，互不冲突；令牌与口令只存系统凭据管理器。</div>
      <Line label="仓库地址"><input className={inputCls} placeholder="https://github.com/<你>/linguaway-backup.git" value={remote} onChange={(e) => setRemote(e.target.value)} spellCheck={false} /></Line>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <Line label="分支"><input className={inputCls} placeholder="main" value={branch} onChange={(e) => setBranch(e.target.value)} spellCheck={false} /></Line>
        <Line label="用户名"><input className={inputCls} placeholder="GitHub 用户名" value={username} onChange={(e) => setUsername(e.target.value)} spellCheck={false} autoComplete="off" /></Line>
      </div>
      <Line label="访问令牌"><input className={inputCls} type="password" autoComplete="off" placeholder={view?.hasToken ? "已保存（不修改请留空）" : "fine-grained PAT，只授权此仓库 Contents 读写"} value={token} onChange={(e) => setToken(e.target.value)} /></Line>
      <Line label="备份口令"><input className={inputCls} type="password" autoComplete="off" placeholder={view?.hasPassphrase ? "已保存（不修改请留空）" : "建议设置；忘了无法恢复"} value={pass} onChange={(e) => setPass(e.target.value)} /></Line>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btnCls} disabled={busy !== ""} onClick={() => void save()}>{busy === "save" ? "保存中…" : "保存配置"}</button>
        {view?.configured && <button type="button" className={btnSub} disabled={busy !== ""} onClick={() => void listGitSnapshots().then(setSnaps, (e) => onMsg(`读取失败：${(e as Error).message}`))}>查看远端快照</button>}
      </div>
      <div className="flex items-center justify-between gap-3 text-[13px] text-[var(--ink-700)]">
        <span>备份内容用口令加密（建议开启）</span>
        <Switch label="备份内容用口令加密" checked={s.gitBackupEncrypt} onChange={(v) => void setSetting("gitBackupEncrypt", v)} />
      </div>
      {snaps !== null && (
        <div className="rounded-[10px] bg-[var(--paper-50)] p-3 shadow-[inset_0_0_0_1px_var(--line-soft)]">
          <div className="text-[13px] font-medium">远端快照（选一个整库覆盖；恢复前自动留底）</div>
          {snaps.length === 0 ? <div className="mt-2 text-[13px] text-[var(--ink-500)]">远端还没有备份</div> : (
            <ul className="mt-2 grid gap-1.5">
              {snaps.map((sn) => (
                <li key={`${sn.lang}/${sn.device}`} className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="text-[var(--ink-700)]">{sn.lang === "ja" ? "日语" : "英语"} · {sn.account || "—"} · {sn.exportedAt ? new Date(sn.exportedAt).toLocaleString() : "—"} · {sn.encrypted ? "加密" : "明文"} · {Math.max(1, Math.round(sn.bytes / 1024))} KB</span>
                  <button type="button" className="pill" disabled={busy !== "" || sn.lang !== s.language} onClick={() => void restore(sn)}>恢复</button>
                </li>
              ))}
            </ul>
          )}
          {pending && (
            <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
              <input className={inputCls} type="password" placeholder="请输入备份口令" value={passTry} onChange={(e) => setPassTry(e.target.value)} />
              <button type="button" className={btnCls} disabled={!passTry || busy !== ""} onClick={() => void restore(pending, passTry)}>解密并恢复</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function FolderForm({ busy, setBusy, onMsg, onConfigured }: {
  busy: string; setBusy: (v: string) => void; onMsg: (m: string | null) => void; onConfigured: () => void;
}) {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof folderSyncInfo>>>(null);
  const [dir, setDir] = useState("");
  const [pass, setPass] = useState("");

  useEffect(() => {
    void folderSyncInfo().then((i) => { setInfo(i); setDir(i?.dir ?? ""); });
    setFolderSyncPassphrase(pass);
  }, [pass]);

  const save = async (next: string | null) => {
    setBusy("save");
    onMsg(null);
    try {
      const i = await setFolderSyncDir(next);
      setInfo(i);
      onMsg(next ? `已设置：${i.dir}/linguaway/backup.json` : "已取消文件夹同步");
      onConfigured();
    } catch (e) { onMsg((e as Error).message); }
    finally { setBusy(""); }
  };

  return (
    <div className="mt-4 grid max-w-2xl gap-2.5">
      <div className="text-[12.5px] text-[var(--ink-500)]">把学习数据写入指定本地文件夹的 <span className="font-[family-name:var(--font-mono)]">linguaway/backup.json</span>，配合手机/电脑上的外置 Git 同步软件即可多端同步，不需要账号与服务器。</div>
      <div className="flex flex-wrap items-center gap-2">
        <input className={`${inputCls} min-w-[260px] flex-1`} placeholder="例如 /sdcard/Documents/LinguaWaySync 或 D:\LinguaWaySync" value={dir} onChange={(e) => setDir(e.target.value)} spellCheck={false} />
        <button type="button" className={btnCls} disabled={busy !== ""} onClick={() => void save(dir)}>保存目录</button>
        {info?.configured && <button type="button" className={btnSub} disabled={busy !== ""} onClick={() => void save(null)}>取消</button>}
      </div>
      <Line label="备份口令"><input className={inputCls} type="password" autoComplete="off" placeholder="可选，加密后同步；忘了无法恢复" value={pass} onChange={(e) => setPass(e.target.value)} /></Line>
      <div className="text-[12px] text-[var(--ink-500)]">{info?.backupExists ? `最近快照：${info.updatedAt ? new Date(info.updatedAt).toLocaleString() : "—"} · ${(info.backupBytes / 1024).toFixed(1)} KB` : info?.configured ? "目录已设置，还没生成快照" : "尚未设置同步文件夹"}</div>
    </div>
  );
}
