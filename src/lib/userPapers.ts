import { invoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "./runtime";
import type { PaperIndexItem, SectionIndexItem } from "./papers";

/**
 * 安装版（Tauri）的用户本地资料库。
 *
 * 安装包里内置的试卷在只读资源目录里（/papers/...）；用户自己导入的试卷放在
 * appDataDir/papers/（Rust 侧命令管理），URL 仍然用同一套 /papers/... 约定：
 * - fetch 拦截：`/papers/...` 拿不到（404 等）时，回落到资料库读同名文件；
 * - 目录合并：loadPaperIndex() 在内置目录之后追加 listUserPapers() 读出来的套卷；
 * - 导入 / 删除：走 Rust 命令（只允许动资料库目录，内置文件删不到）。
 */

const CONTENT_TYPE: Record<string, string> = {
  json: "application/json",
  pdf: "application/pdf",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  txt: "text/plain; charset=utf-8",
};

const contentType = (rel: string) => CONTENT_TYPE[(rel.split(".").pop() ?? "").toLowerCase()] ?? "application/octet-stream";

let installed = false;

/**
 * Tauri 的 asset 协议找不到文件时不是 404，而是回退到 index.html 且状态 200（MIME 可能还按请求的扩展名给）。
 * 所以不能只看 res.ok：再看响应开头几个字节是不是 HTML，是就当"内置没有这个文件"。
 * 只读第一个分片，不把整个 PDF 读进内存。
 */
async function looksLikeHtml(res: Response): Promise<boolean> {
  try {
    const reader = res.clone().body?.getReader();
    if (!reader) return false;
    const { value } = await reader.read();
    void reader.cancel().catch(() => {});
    if (!value || !value.length) return false;
    const head = new TextDecoder("utf-8").decode(value.subarray(0, 256)).trimStart().toLowerCase();
    return head.startsWith("<!doctype html") || head.startsWith("<html");
  } catch {
    return false;
  }
}

/**
 * 在 Tauri 里接管 `/papers/...` 的 fetch：内置资源拿不到（404 / 回退 HTML）就回落读用户资料库。
 * 各类文件（JSON / PDF / 词框 / 解析层 / 音频）都走同一条回落，papers.ts 等原来的 URL 约定不用改。
 */
export function installLocalPapers(): void {
  if (!IS_TAURI || installed) return;
  installed = true;
  const orig = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await orig(input, init);
    let url: URL;
    try {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      url = new URL(raw, location.href);
    } catch {
      return res;
    }
    if (url.origin !== location.origin || !url.pathname.startsWith("/papers/")) return res;
    const missing = !res.ok || (await looksLikeHtml(res));
    if (!missing) return res;
    let rel: string;
    try {
      rel = decodeURIComponent(url.pathname.slice("/papers/".length));
    } catch {
      return res;
    }
    if (!rel) return res;
    try {
      const buf = await invoke<ArrayBuffer>("read_user_asset", { rel });
      return new Response(buf, { status: 200, headers: { "content-type": contentType(rel) } });
    } catch {
      return res; // 资料库里也没有：把内置的原始响应（404 或回退的 HTML）交回调用方
    }
  };
}

const EXAM_RE = /^(jlpt-n[1-5]|cet[46]|kaoyan[12]|ielts-(a|gt))$/;

type RawQuestion = { options?: unknown[] };
type RawGroup = { questions?: RawQuestion[] };
type RawSection = { id?: string; kind?: string; part?: string; title?: string; subtitle?: string; from?: string; groups?: RawGroup[] };

/** 把一份试卷 JSON 整理成目录项（和 scripts/check-papers.mjs 写 index.json 的口径一致） */
export function paperToIndexItem(raw: unknown): PaperIndexItem | null {
  const p = raw as Record<string, unknown> | null;
  if (!p || typeof p.id !== "string" || typeof p.exam !== "string" || !EXAM_RE.test(p.exam)) return null;
  if (typeof p.title !== "string" || !Array.isArray(p.sections) || !p.sections.length) return null;
  const sections: SectionIndexItem[] = (p.sections as RawSection[]).map((s) => {
    const qs = (Array.isArray(s.groups) ? s.groups : []).flatMap((g) => (Array.isArray(g.questions) ? g.questions : []));
    return {
      id: String(s.id ?? ""),
      kind: s.kind as SectionIndexItem["kind"],
      part: String(s.part ?? ""),
      title: String(s.title ?? ""),
      ...(s.subtitle ? { subtitle: String(s.subtitle) } : {}),
      questionCount: qs.length,
      choiceCount: qs.filter((q) => Array.isArray(q.options) && q.options.length > 0).length,
      ...(s.from ? { from: String(s.from) } : {}),
    };
  });
  return {
    id: p.id,
    exam: p.exam as PaperIndexItem["exam"],
    year: Number.isInteger(p.year) ? (p.year as number) : 0,
    ...(typeof p.month === "number" ? { month: p.month } : {}),
    ...(typeof p.set === "number" ? { set: p.set } : {}),
    title: p.title,
    ...(typeof p.label === "string" ? { label: p.label } : {}),
    ...(p.sample ? { sample: true } : {}),
    questionCount: sections.reduce((n, s) => n + s.questionCount, 0),
    hasAudio: !!p.audio,
    ...(typeof p.durationMinutes === "number" ? { durationMinutes: p.durationMinutes } : {}),
    sections,
  };
}

/** 资料库里的用户试卷目录（非 Tauri 返回空） */
export async function listUserPapers(): Promise<PaperIndexItem[]> {
  if (!IS_TAURI) return [];
  let names: string[] = [];
  try {
    names = await invoke<string[]>("list_user_papers");
  } catch {
    return [];
  }
  const out: PaperIndexItem[] = [];
  for (const name of names) {
    try {
      // 走被 installLocalPapers 接管过的 fetch：内置 404 → 资料库读同名文件
      const r = await fetch(`/papers/${encodeURIComponent(name)}`);
      if (!r.ok) continue;
      const item = paperToIndexItem(await r.json());
      if (item) out.push({ ...item, local: true });
    } catch {
      /* 单个坏文件不影响别的 */
    }
  }
  return out;
}

export interface ImportSummary {
  imported: { id: string; title: string }[];
  errors: string[];
  notes: string[];
}

/** 弹系统文件对话框选试卷（.json / .pdf），导入到资料库；取消返回 null */
export async function pickPapersFromDisk(): Promise<ImportSummary | null> {
  if (!IS_TAURI) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: true,
    title: "选择要导入的试卷（.json / .pdf）",
    filters: [{ name: "试卷 JSON / 原卷 PDF", extensions: ["json", "pdf"] }],
  });
  if (!selected) return null;
  const paths = Array.isArray(selected) ? selected : [selected];
  if (!paths.length) return null;
  return importPaperPaths(paths);
}

/** 直接按路径导入（拖拽到窗口 / 其他入口用） */
export async function importPaperPaths(paths: string[]): Promise<ImportSummary> {
  if (!IS_TAURI) return { imported: [], errors: ["只在安装版可用"], notes: [] };
  return invoke<ImportSummary>("import_user_papers", { paths });
}

/** 从 <input type="file"> 选中的文件导入（Android / 无文件对话框场景） */
export async function importPaperFiles(files: File[]): Promise<ImportSummary> {
  if (!IS_TAURI) return { imported: [], errors: ["只在安装版可用"], notes: [] };
  const payload = await Promise.all(
    files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })),
  );
  return invoke<ImportSummary>("import_user_paper_files", { files: payload });
}

/** 删掉资料库里自己导入的一套试卷（内置的删不到） */
export async function removeUserPaper(id: string): Promise<void> {
  if (!IS_TAURI) return;
  await invoke("remove_user_paper", { id });
}

/** 资料库目录（界面里显示位置用） */
export async function localPapersDir(): Promise<string> {
  if (!IS_TAURI) return "";
  try {
    return await invoke<string>("user_papers_dir");
  } catch {
    return "";
  }
}

// ---------- 资料库目录：可自选 / 恢复默认 / 打开目录 ----------

export interface PapersDirInfo {
  current: string;
  defaultDir: string;
  custom: boolean;
  files: number;
  bytes: number;
}

export async function papersDirInfo(): Promise<PapersDirInfo | null> {
  if (!IS_TAURI) return null;
  try {
    return await invoke<PapersDirInfo>("papers_dir_info");
  } catch {
    return null;
  }
}

/** 设置资料库目录（null = 恢复默认）；Rust 侧会把旧目录里的文件复制过去 */
export async function setPapersDir(dir: string | null): Promise<PapersDirInfo> {
  return invoke<PapersDirInfo>("set_papers_dir", { dir });
}

/** 弹文件夹选择框 → 设置资料库目录；取消返回 null */
export async function choosePapersDir(): Promise<PapersDirInfo | null> {
  if (!IS_TAURI) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({ directory: true, multiple: false, title: "选择资料库文件夹" });
  if (!selected || Array.isArray(selected)) return null;
  return setPapersDir(selected);
}

/** 用系统文件管理器打开资料库目录 */
export async function openPapersDir(): Promise<void> {
  if (!IS_TAURI) return;
  await invoke("open_papers_dir");
}

export interface LibraryReport {
  files: number;
  bytes: number;
  papers: number;
  issues: string[];
  orphans: number;
  orphanBytes: number;
}

/** 资料库体检：占用、损坏试卷、缺失资源、孤立文件 */
export async function userPapersReport(): Promise<LibraryReport | null> {
  if (!IS_TAURI) return null;
  try {
    const r = await invoke<Omit<LibraryReport, "orphanBytes"> & { orphan_bytes: number }>("user_papers_report");
    return { ...r, orphanBytes: r.orphan_bytes };
  } catch {
    return null;
  }
}

/** 清理不被任何试卷引用的孤立文件，返回删除个数与释放字节 */
export async function cleanupUserPapers(): Promise<{ deleted: number; bytes: number }> {
  if (!IS_TAURI) return { deleted: 0, bytes: 0 };
  const [deleted, bytes] = await invoke<[number, number]>("cleanup_user_papers");
  return { deleted, bytes };
}