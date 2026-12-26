import { useRef, useState } from "react";
import type { Update } from "@tauri-apps/plugin-updater";
import { IS_DESKTOP } from "@/lib/runtime";

type State =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "none" }
  | { phase: "found"; version: string; notes: string }
  | { phase: "downloading"; progress: number | null }
  | { phase: "done" }
  | { phase: "error"; message: string };

function friendly(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  if (/404|release json|latest\.json|not found/i.test(raw)) return `没有找到更新清单（latest.json）——这一版可能还没有带签名发布，或网络不通。(${raw})`;
  return raw;
}

/**
 * 设置 → 关于 → 「检查更新」（仅安装版）：
 * tauri-plugin-updater 读配置里的 endpoints（GitHub Releases 的 latest.json）→ 有新版就显示版本与说明 →
 * 「下载并安装」走 downloadAndInstall（进度）→ tauri-plugin-process 的 relaunch 重启到新版本。
 * 没配签名 / 没有 latest.json 时给出可读的失败原因，不影响其它功能。
 */
export function UpdaterCheck() {
  const [state, setState] = useState<State>({ phase: "idle" });
  const updRef = useRef<Update | null>(null);
  if (!IS_DESKTOP()) return null;

  const busy = state.phase === "checking" || state.phase === "downloading";

  const doCheck = async () => {
    setState({ phase: "checking" });
    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const upd = await check();
      if (!upd) {
        updRef.current = null;
        setState({ phase: "none" });
        return;
      }
      updRef.current = upd;
      setState({ phase: "found", version: upd.version, notes: upd.body ?? "" });
    } catch (e) {
      setState({ phase: "error", message: friendly(e) });
    }
  };

  const doInstall = async () => {
    const upd = updRef.current;
    if (!upd) return;
    setState({ phase: "downloading", progress: null });
    try {
      let total = 0;
      let got = 0;
      await upd.downloadAndInstall((ev) => {
        if (ev.event === "Started") total = ev.data.contentLength ?? 0;
        else if (ev.event === "Progress") {
          got += ev.data.chunkLength;
          setState({ phase: "downloading", progress: total ? Math.min(100, Math.round((got / total) * 100)) : null });
        } else if (ev.event === "Finished") setState({ phase: "downloading", progress: 100 });
      });
      setState({ phase: "done" });
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (e) {
      setState({ phase: "error", message: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className="border-t border-[var(--line-soft)] px-5 py-3.5 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-[var(--ink-700)]">检查更新</span>
        <button type="button" className="pill" disabled={busy} onClick={() => void doCheck()}>
          {state.phase === "checking" ? "检查中…" : "检查更新"}
        </button>
        <span className="text-[12.5px] leading-4 text-[var(--ink-500)]">
          {state.phase === "idle" && "从 GitHub Releases 的 latest.json 看有没有新版本（自动更新）。"}
          {state.phase === "checking" && "正在检查…"}
          {state.phase === "none" && "已是最新版本。"}
          {state.phase === "found" && `发现新版本 v${state.version}`}
          {state.phase === "downloading" && (state.progress == null ? "正在下载并安装…" : `正在下载并安装… ${state.progress}%`)}
          {state.phase === "done" && "安装完成，正在重启…"}
        </span>
      </div>
      {state.phase === "found" && (
        <div className="mt-2 flex flex-wrap items-start gap-2">
          {state.notes && (
            <p className="max-h-24 max-w-xl overflow-auto rounded-[8px] bg-[var(--paper-100)] px-2.5 py-1.5 text-[12.5px] leading-4 whitespace-pre-line text-[var(--ink-700)]">
              {state.notes}
            </p>
          )}
          <button type="button" className="inline-flex h-9 items-center rounded-[10px] bg-[var(--blue)] px-3.5 text-[13px] font-medium text-white" onClick={() => void doInstall()}>
            下载并安装（完成后自动重启）
          </button>
        </div>
      )}
      {state.phase === "error" && <p className="mt-1.5 text-[12.5px] leading-4 text-[var(--red)]">检查更新失败：{state.message}</p>}
    </div>
  );
}