import { useEffect, useState } from "react";
import { db } from "@/lib/db";
import { invalidatePaperIndex, loadPaperIndex } from "@/lib/papers";
import { IS_DESKTOP } from "@/lib/runtime";
import { choosePapersDir, cleanupUserPapers, openPapersDir, papersDirInfo, setPapersDir, userPapersReport, type LibraryReport, type PapersDirInfo } from "@/lib/userPapers";

function sizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/**
 * 设置 → 数据 → 「本地资料库（安装版）」块：
 * 显示当前目录（默认 / 自定义）、文件数与占用、选择文件夹 / 恢复默认 / 打开目录。
 * 目录改好后 Rust 侧会把旧目录里的文件复制到新目录；随后刷新页面重建试卷目录。
 */
export function LocalLibrarySettings() {
  const [info, setInfo] = useState<PapersDirInfo | null>(null);
  const [report, setReport] = useState<LibraryReport | null>(null);
  const [missingIds, setMissingIds] = useState<string[]>([]);
  const [busy, setBusy] = useState<"" | "choose" | "reset" | "open" | "clean">("");
  const [msg, setMsg] = useState<string | null>(null);

  const refresh = () => {
    void papersDirInfo().then((v) => v && setInfo(v));
    void userPapersReport().then(setReport);
    // 分开同步后，学习记录里可能还存在本机没有导入材料的试卷：只提示、不删记录
    void Promise.all([
      loadPaperIndex(),
      db.attempts.toArray(),
      db.marks.toArray(),
      db.mastery.toArray(),
    ]).then(([idx, attempts, marks, mastery]) => {
      const have = new Set(idx.map((p) => p.id));
      const ids = new Set<string>();
      for (const r of [...attempts, ...marks, ...mastery]) {
        const pid = (r as { paperId?: string }).paperId;
        if (pid && !pid.startsWith("ielts:") && !have.has(pid)) ids.add(pid);
      }
      setMissingIds([...ids].sort());
    }).catch(() => setMissingIds([]));
  };

  useEffect(() => {
    refresh();
  }, []);

  const reloadSoon = (text: string) => {
    setMsg(text);
    invalidatePaperIndex();
    window.setTimeout(() => window.location.reload(), 900);
  };

  const choose = async () => {
    setBusy("choose");
    setMsg(null);
    try {
      const res = await choosePapersDir();
      if (!res) return; // 取消选择
      setInfo(res);
      reloadSoon("已切换资料库目录，旧目录里的文件已复制过去，正在刷新…");
    } catch (e) {
      setMsg(`切换失败：${(e as Error).message}`);
    } finally {
      setBusy("");
    }
  };

  const reset = async () => {
    setBusy("reset");
    setMsg(null);
    try {
      const res = await setPapersDir(null);
      setInfo(res);
      reloadSoon("已恢复默认资料库目录，正在刷新…");
    } catch (e) {
      setMsg(`恢复失败：${(e as Error).message}`);
    } finally {
      setBusy("");
    }
  };

  const open = async () => {
    setBusy("open");
    setMsg(null);
    try {
      await openPapersDir();
    } catch (e) {
      setMsg(`打开目录失败：${(e as Error).message}`);
    } finally {
      setBusy("");
    }
  };

  const clean = async () => {
    if (!report?.orphans) return;
    if (!confirm(`清理 ${report.orphans} 个孤立文件（释放约 ${sizeText(report.orphanBytes)}）？只删不被任何试卷 JSON 引用的文件，试卷本体不会动。`)) return;
    setBusy("clean");
    setMsg(null);
    try {
      const r = await cleanupUserPapers();
      setMsg(`已清理 ${r.deleted} 个文件，释放 ${sizeText(r.bytes)}`);
      refresh();
    } catch (e) {
      setMsg(`清理失败：${(e as Error).message}`);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="border-t border-[var(--line-soft)] px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[15px] font-medium">
            学习材料（资料库）
            {info && <span className="ml-2 align-middle text-[12px] font-normal text-[var(--ink-500)]">{info.custom ? "自定义目录" : "默认目录"}</span>}
          </div>
          <div className="mt-0.5 text-[13px] leading-5 text-[var(--ink-500)]">
            自己导入的试卷（真题训练页「导入本地试卷」，或把 JSON / PDF 直接拖到窗口）存放在这个文件夹；与学习数据分开保存、分开同步。想让材料也跨设备使用，把目录设到同步盘即可。
          </div>
        </div>
        <div className="flex flex-none flex-wrap items-center gap-2">
          {IS_DESKTOP() && (
            <button type="button" className="pill" disabled={busy !== ""} onClick={() => void choose()}>
              {busy === "choose" ? "选择中…" : "选择文件夹…"}
            </button>
          )}
          <button type="button" className="pill" disabled={busy !== "" || !info?.custom} onClick={() => void reset()}>
            {busy === "reset" ? "恢复中…" : "恢复默认"}
          </button>
          {IS_DESKTOP() && (
            <button type="button" className="pill" disabled={busy !== ""} onClick={() => void open()}>
              打开目录
            </button>
          )}
        </div>
      </div>
      <div className="mt-2.5 text-[12.5px] leading-5 text-[var(--ink-700)]">
        {info ? (
          <>
            <span className="break-all font-[family-name:var(--font-mono)] text-[12px]">{info.current}</span>
            <span className="ml-2 text-[var(--ink-500)]">
              · {info.files} 个文件 · 占用 {sizeText(info.bytes)}
            </span>
          </>
        ) : (
          <span className="text-[var(--ink-500)]">正在读取资料库位置…</span>
        )}
      </div>
      {msg && <div className="mt-1.5 text-[12.5px] leading-4 text-[var(--ink-500)]">{msg}</div>}
      {missingIds.length > 0 && (
        <div className="mt-3 rounded-[10px] border border-[var(--line)] bg-[var(--paper-50)] p-3 text-[12.5px] leading-5">
          <div className="font-medium">学习记录里有 {missingIds.length} 套试卷本机找不到卷面</div>
          <div className="mt-1 text-[var(--ink-500)]">
            学习数据已同步，但对应的 PDF / 词框还没导入（材料不随学习数据同步）。导入同名试卷后，错题、笔迹与统计会自动对上；记录不会被删除。
          </div>
          <div className="mt-1.5 break-all font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-700)]">{missingIds.slice(0, 12).join("、")}{missingIds.length > 12 ? " …" : ""}</div>
        </div>
      )}
      {report && (report.issues.length > 0 || report.orphans > 0) && (
        <div className="mt-3 rounded-[10px] border border-[var(--line)] bg-[var(--paper-50)] p-3 text-[12.5px] leading-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">资料库体检 · {report.papers} 套试卷</span>
            {report.orphans > 0 && (
              <button type="button" className="pill" disabled={busy !== ""} onClick={() => void clean()}>
                {busy === "clean" ? "清理中…" : `清理 ${report.orphans} 个孤立文件（${sizeText(report.orphanBytes)}）`}
              </button>
            )}
          </div>
          {report.issues.length > 0 && (
            <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-[var(--ink-500)]">
              {report.issues.slice(0, 6).map((s) => <li key={s}>{s}</li>)}
              {report.issues.length > 6 && <li>……还有 {report.issues.length - 6} 条</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}