import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Switch } from "@/components/ui";
import { setSetting, useSettings } from "@/lib/settings";
import {
  canGitBackup,
  gitBackupDirty,
  gitBackupLast,
  gitBackupView,
  listGitSnapshots,
  onGitBackupChange,
  restoreGitSnapshot,
  saveGitBackupConfig,
  syncGitBackup,
  type GitSnapshot,
  type GitView,
} from "@/lib/gitBackup";

const inputCls =
  "h-9 w-full rounded-[10px] border border-[var(--line)] bg-white px-2.5 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-300)]";
const btnCls = "inline-flex h-9 items-center rounded-[10px] bg-[var(--blue)] px-3.5 text-[13px] font-medium text-white disabled:opacity-60";

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1.5 sm:grid-cols-[96px_minmax(0,1fr)] sm:items-center sm:gap-2">
      <div className="text-[13px] text-[var(--ink-700)]">{label}</div>
      <div>{children}</div>
    </div>
  );
}

/**
 * 设置 → 数据 → 「Git 云备份」块（仅安装版）。
 * 仓库地址 / 分支 / 用户名 / 令牌 / 备份口令在 Rust 侧保存（令牌与口令进系统凭据管理器）；
 * 开关与间隔是普通设置项（随语言库保存）。
 */
export function GitBackupSettings() {
  const s = useSettings();
  const [view, setView] = useState<GitView | null>(null);
  const [remote, setRemote] = useState("");
  const [branch, setBranch] = useState("main");
  const [username, setUsername] = useState("");
  const [token, setToken] = useState("");
  const [pass, setPass] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<"" | "save" | "sync" | "list" | "restore">("");
  const [dirty, setDirty] = useState(false);
  const [snaps, setSnaps] = useState<GitSnapshot[] | null>(null);
  const [pendingPass, setPendingPass] = useState<GitSnapshot | null>(null);
  const [passTry, setPassTry] = useState("");

  const refreshDirty = () => {
    void gitBackupDirty().then(setDirty, () => setDirty(false));
  };

  useEffect(() => {
    if (!canGitBackup()) return;
    void gitBackupView().then((v) => {
      if (!v) return;
      setView(v);
      setRemote(v.remote || "");
      setBranch(v.branch || "main");
      setUsername(v.username || "");
    });
    refreshDirty();
  }, []);

  useEffect(() => {
    if (!canGitBackup()) return;
    return onGitBackupChange(() => {
      void gitBackupView().then((v) => v && setView(v));
      refreshDirty();
    });
  }, []);

  if (!canGitBackup()) return null;

  const last = gitBackupLast();
  const configured = !!view?.configured && !!view?.hasToken;
  const lastText = last.at ? `${new Date(last.at).toLocaleString()} ${last.ok ? `成功（${last.commit ?? ""}）` : `失败：${last.message ?? ""}`}` : "还没同步过";

  const save = async () => {
    setBusy("save");
    setMsg(null);
    try {
      const v = await saveGitBackupConfig({
        remote,
        branch: branch || "main",
        username,
        token: token ? token : undefined,
        passphrase: pass ? pass : undefined,
      });
      setView(v);
      setToken("");
      setPass("");
      setMsg("已保存");
      refreshDirty();
    } catch (e) {
      setMsg(`保存失败：${(e as Error).message}`);
    } finally {
      setBusy("");
    }
  };

  const sync = async () => {
    setBusy("sync");
    setMsg(null);
    const r = await syncGitBackup(true);
    setMsg(r.ok ? (r.unchanged ? "远端已经是最新的（没有改动）" : `已同步：${r.commit}`) : `同步失败：${r.message}`);
    setBusy("");
    refreshDirty();
  };

  const list = async () => {
    setBusy("list");
    setMsg(null);
    try {
      setSnaps(await listGitSnapshots());
    } catch (e) {
      setMsg(`读取远端失败：${(e as Error).message}`);
    } finally {
      setBusy("");
    }
  };

  const restore = async (snap: GitSnapshot, passphrase?: string) => {
    setBusy("restore");
    setMsg(null);
    try {
      const r = await restoreGitSnapshot(snap, passphrase);
      if ("needsPassphrase" in r) {
        setPendingPass(snap);
        setPassTry("");
        return;
      }
      setMsg("已恢复，正在刷新…");
      window.location.reload();
    } catch (e) {
      setMsg(`恢复失败：${(e as Error).message}`);
      setPendingPass(null);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="border-t border-[var(--line-soft)] px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[15px] font-medium">Git 云备份（安装版）</div>
          <div className="mt-0.5 text-[13px] leading-5 text-[var(--ink-500)]">
            把当前语言的学习数据快照推到自己的 Git 仓库（每台设备一个文件，互不覆盖）。请用<strong>私有仓库</strong>；令牌只存在系统凭据管理器里，不会写进备份。
          </div>
        </div>
        <Switch label="启用 Git 云备份" checked={s.gitBackupEnabled} onChange={(v) => void setSetting("gitBackupEnabled", v)} />
      </div>

      <div className="mt-4 grid max-w-2xl gap-2.5">
        <Line label="仓库地址">
          <input className={inputCls} placeholder="https://github.com/<你>/linguaway-backup.git" value={remote} onChange={(e) => setRemote(e.target.value)} spellCheck={false} />
        </Line>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <Line label="分支">
            <input className={inputCls} placeholder="main" value={branch} onChange={(e) => setBranch(e.target.value)} spellCheck={false} />
          </Line>
          <Line label="用户名">
            <input className={inputCls} placeholder="GitHub 用户名" value={username} onChange={(e) => setUsername(e.target.value)} spellCheck={false} autoComplete="off" />
          </Line>
        </div>
        <Line label="访问令牌">
          <input
            className={inputCls}
            type="password"
            autoComplete="off"
            placeholder={view?.hasToken ? "已保存（不修改请留空）" : "fine-grained PAT，只授权这个仓库的 Contents 读写"}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </Line>
        <Line label="备份口令">
          <input
            className={inputCls}
            type="password"
            autoComplete="off"
            placeholder={view?.hasPassphrase ? "已保存（不修改请留空）" : "开启加密时用；请记牢，忘了恢复不了"}
            value={pass}
            onChange={(e) => setPass(e.target.value)}
          />
        </Line>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btnCls} disabled={busy !== ""} onClick={() => void save()}>
            {busy === "save" ? "保存中…" : "保存配置"}
          </button>
          {msg && <span className="text-[12.5px] leading-4 text-[var(--ink-500)]">{msg}</span>}
        </div>
      </div>

      <div className="mt-4 grid max-w-2xl gap-2 border-t border-[var(--line-soft)] pt-3">
        <div className="flex items-center justify-between gap-3 text-[13px] text-[var(--ink-700)]">
          <span>退出时提醒（有未同步改动才弹）</span>
          <Switch label="退出时提醒同步" checked={s.gitBackupRemind} onChange={(v) => void setSetting("gitBackupRemind", v)} />
        </div>
        <div className="flex items-center justify-between gap-3 text-[13px] text-[var(--ink-700)]">
          <span>
            备份内容用口令加密
            <span className="ml-1 text-[12px] text-[var(--ink-500)]">（建议开启：仓库万一被公开，内容也是 yzenc 密文）</span>
          </span>
          <Switch label="备份内容用口令加密" checked={s.gitBackupEncrypt} onChange={(v) => void setSetting("gitBackupEncrypt", v)} />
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
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" className={btnCls} disabled={!configured || busy !== ""} onClick={() => void sync()}>
          {busy === "sync" ? "同步中…" : "立即同步"}
        </button>
        <button type="button" className="pill" disabled={!configured || busy !== ""} onClick={() => void list()}>
          {busy === "list" ? "读取中…" : "从仓库恢复…"}
        </button>
        <span className="text-[12.5px] text-[var(--ink-500)]">
          {lastText}
          {configured && dirty ? " · 有未同步改动" : configured && last.ok ? " · 已同步" : ""}
        </span>
      </div>

      {snaps !== null && (
        <div className="mt-3 max-w-2xl rounded-[10px] bg-[var(--paper-50)] p-3 shadow-[inset_0_0_0_1px_var(--line-soft)]">
          <div className="text-[13px] font-medium">远端快照（选一个整库覆盖恢复；恢复前会自动把当前库留底）</div>
          {snaps.length === 0 ? (
            <div className="mt-2 text-[13px] text-[var(--ink-500)]">远端还没有备份</div>
          ) : (
            <ul className="mt-2 grid gap-1.5">
              {snaps.map((sn) => (
                <li key={`${sn.lang}/${sn.device}`} className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="text-[var(--ink-700)]">
                    {sn.lang === "ja" ? "日语" : sn.lang === "en" ? "英语" : sn.lang} · {sn.account || "—"} · {sn.exportedAt ? new Date(sn.exportedAt).toLocaleString() : "—"} ·{" "}
                    {sn.encrypted ? "加密" : "明文"} · {Math.max(1, Math.round(sn.bytes / 1024))} KB · 设备 {sn.device.slice(0, 8)}
                  </span>
                  <button
                    type="button"
                    className="pill"
                    disabled={busy !== "" || sn.lang !== (s.language ?? "en")}
                    title={sn.lang !== (s.language ?? "en") ? "请先切到对应语言再恢复" : undefined}
                    onClick={() => void restore(sn)}
                  >
                    恢复
                  </button>
                </li>
              ))}
            </ul>
          )}
          {pendingPass && (
            <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
              <input
                className={inputCls}
                type="password"
                autoComplete="off"
                placeholder="这份备份已加密，请输入备份口令"
                value={passTry}
                onChange={(e) => setPassTry(e.target.value)}
              />
              <button type="button" className={btnCls} disabled={!passTry || busy !== ""} onClick={() => void restore(pendingPass, passTry)}>
                解密并恢复
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}