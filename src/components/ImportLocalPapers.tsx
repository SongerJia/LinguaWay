import { useRef, useState, type ChangeEvent } from "react";
import { invalidatePaperIndex } from "@/lib/papers";
import { IS_DESKTOP, IS_TAURI } from "@/lib/runtime";
import { importPaperFiles, pickPapersFromDisk, type ImportSummary } from "@/lib/userPapers";

/**
 * 「导入本地试卷」入口（安装版 / 移动版通用）：
 * - 桌面：用系统文件对话框（dialog:allow-open），支持一次选多个 .json / .pdf；
 * - 移动：用 <input type="file"> 选本机文件，走 Rust 的 import_user_paper_files；
 * - 浏览器 PWA：不渲染（没有资料库，请把题库放到 public/papers 后重新构建）。
 */
export function ImportLocalPapers() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  if (!IS_TAURI) return null;

  const show = (s: ImportSummary | null) => {
    if (!s) return;
    const parts: string[] = [];
    if (s.imported.length) parts.push(`已导入 ${s.imported.length} 套：${s.imported.map((p) => p.title).join("、")}`);
    if (s.errors.length) parts.push(`未导入：${s.errors.join("；")}`);
    if (s.notes?.length) parts.push(s.notes.join("；"));
    setMsg(parts.join("。") || "没有变化");
    if (s.imported.length) {
      invalidatePaperIndex();
      window.setTimeout(() => window.location.reload(), 1200);
    }
  };

  const run = async () => {
    setBusy(true);
    setMsg(null);
    try {
      show(await pickPapersFromDisk());
    } catch (e) {
      setMsg(`导入出错：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const runFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    setBusy(true);
    setMsg(null);
    try {
      show(await importPaperFiles(files));
    } catch (err) {
      setMsg(`导入出错：${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {IS_DESKTOP() ? (
        <button type="button" className="pill" onClick={() => void run()} disabled={busy}>
          {busy ? "导入中…" : "导入本地试卷"}
        </button>
      ) : (
        <>
          <input ref={fileRef} type="file" multiple accept=".json,.pdf" className="hidden" onChange={(e) => void runFiles(e)} />
          <button type="button" className="pill" onClick={() => fileRef.current?.click()} disabled={busy}>
            {busy ? "导入中…" : "导入本地试卷"}
          </button>
        </>
      )}
      {msg && <span className="max-w-80 text-[12px] leading-4 text-[var(--ink-500)]">{msg}</span>}
    </span>
  );
}
