import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getSettings } from "@/lib/settings";
import { syncConfigured, syncDirty, syncMode, syncNow } from "@/lib/snapshotSync";

type Phase = "ask" | "syncing" | "error";

/**
 * 学习数据同步守护（挂在应用根上，所有路由都生效；桌面 / 移动共用）：
 * 1) 退出拦截：选了同步后端 + 已配置 + 退出提醒开着 + 有未同步改动时才弹窗；
 *    没改动 / 没选 / 没配置 → 直接放行。
 * 2) 定时自动同步：每 60 秒检查一次，达到设置间隔（默认 10 分钟）且有改动才写/推，
 *    断电或崩溃场景靠它兜底。
 */
export function SnapshotSyncGuard() {
  const [prompt, setPrompt] = useState<{ phase: Phase; error?: string } | null>(null);
  const promptRef = useRef(prompt);
  promptRef.current = prompt;

  useEffect(() => {
    if (syncMode() === "none") return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        const off = await getCurrentWindow().onCloseRequested(async (event) => {
          if (disposed || promptRef.current) return;
          try {
            const s = await getSettings();
            if (!s.gitBackupRemind || !(await syncConfigured())) return;
            if (!(await syncDirty())) return;
            event.preventDefault();
            setPrompt({ phase: "ask" });
          } catch { /* 检查失败就不拦退出 */ }
        });
        unlisten = () => off();
      } catch { /* 非 Tauri 环境 */ }
    })();
    return () => { disposed = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    if (syncMode() === "none") return;
    let stopping = false;
    let running = false;
    let lastRun = 0;
    const tick = async () => {
      if (stopping || running) return;
      try {
        const s = await getSettings();
        if (!(s.gitBackupIntervalMin > 0) || !(await syncConfigured())) return;
        if (Date.now() - lastRun < s.gitBackupIntervalMin * 60_000) return;
        running = true;
        lastRun = Date.now();
        const r = await syncNow();
        if (!r.ok) console.warn("[snapshot-sync] 自动同步失败：", r.message);
      } catch { /* 下次再试 */ }
      finally { running = false; }
    };
    const first = window.setTimeout(() => void tick(), 20_000);
    const timer = window.setInterval(() => void tick(), 60_000);
    return () => { stopping = true; window.clearTimeout(first); window.clearInterval(timer); };
  }, []);

  const quit = async (syncFirst: boolean) => {
    if (!syncFirst) { await getCurrentWindow().destroy(); return; }
    setPrompt({ phase: "syncing" });
    const r = await syncNow();
    if (r.ok) { await getCurrentWindow().destroy(); return; }
    setPrompt({ phase: "error", error: r.message });
  };

  if (!prompt) return null;
  const target = syncMode() === "git" ? "Git 仓库" : "同步文件夹";
  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/35 p-4" role="dialog" aria-modal="true" aria-label="退出前同步">
      <div className="w-full max-w-md rounded-[16px] bg-[var(--paper-50)] p-5 shadow-[var(--elev-2)]">
        <h2 className="text-[16px] font-semibold text-[var(--ink)]">学习记录有未同步的改动</h2>
        <p className="mt-2 text-[13px] leading-5 text-[var(--ink-700)]">要先把这份改动同步到{target}再退出吗？</p>
        {prompt.phase === "error" && <p className="mt-2 text-[13px] leading-5 text-[var(--red)]">同步失败：{prompt.error}</p>}
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {prompt.phase === "syncing" ? (
            <span className="text-[13px] text-[var(--ink-500)]">正在同步…</span>
          ) : (
            <>
              <button type="button" className="pill" onClick={() => setPrompt(null)}>取消</button>
              <button type="button" className="pill" onClick={() => void quit(false)}>不保存退出</button>
              <button type="button" className="inline-flex h-9 items-center rounded-[10px] bg-[var(--blue)] px-3.5 text-[13px] font-medium text-white" onClick={() => void quit(true)}>
                {prompt.phase === "error" ? "重试同步并退出" : "同步并退出"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
