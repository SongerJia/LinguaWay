import { exportBackup, importBackup } from "./backup";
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
  type RestoreOutcome,
  type SyncOutcome,
} from "./gitBackup";
import {
  canFolderSync,
  folderHashReset,
  folderSyncDirty,
  folderSyncInfo,
  loadFromFolder,
  saveToFolder,
  setFolderSyncDir,
  setFolderSyncPassphrase,
  type FolderSyncInfo,
} from "./folderSync";
import { IS_DESKTOP } from "./runtime";
import { downloadText } from "./utils";

/**
 * 学习数据同步（统一入口）：个人学习数据只有这一种同步机制，按用户选的后端分发：
 * - git：桌面专属，推到自己的私有 Git 仓库（每台设备一个文件，不冲突）
 * - folder：桌面 / Android 通用，把快照写到指定本地文件夹，配合外置 Git 同步软件
 * - none：只存本机，手动导出 / 导入 JSON
 *
 * 学习材料（试卷 / PDF / 音频）不在这里：见 userPapers.ts + LocalLibrarySettings，
 * 两者靠 paperId 关联，各自独立同步。
 */
export type SyncMode = "none" | "git" | "folder";

const MODE_KEY = "yz-snapshot-sync-mode";
const change = () => dispatchEvent(new Event("yz-snapshot-sync"));
export const onSnapshotSyncChange = (cb: () => void) => {
  const fn = () => cb();
  addEventListener("yz-snapshot-sync", fn);
  const offGit = onGitBackupChange(fn);
  return () => {
    removeEventListener("yz-snapshot-sync", fn);
    offGit();
  };
};

export function syncMode(): SyncMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    if (v === "git" && canGitBackup()) return "git";
    if (v === "folder" && canFolderSync()) return "folder";
  } catch { /* localStorage 不可用 */ }
  return "none";
}

export function setSyncMode(mode: SyncMode): void {
  if (mode === "git" && !canGitBackup()) return;
  if (mode === "folder" && !canFolderSync()) return;
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch { /* 忽略 */ }
  change();
}

/** 当前是否配置了可用的同步后端（有改动才提醒 / 自动同步） */
export async function syncConfigured(): Promise<boolean> {
  const m = syncMode();
  if (m === "git") return Boolean((await gitBackupView())?.configured);
  if (m === "folder") return Boolean((await folderSyncInfo())?.configured);
  return false;
}

/** 当前库相对上次同步是否有改动（忽略 exportedAt） */
export async function syncDirty(): Promise<boolean> {
  const m = syncMode();
  if (m === "git") return gitBackupDirty();
  if (m === "folder") return folderSyncDirty();
  return false;
}

/** 立即同步一次；返回是否真的推送 / 写入了内容 */
export async function syncNow(): Promise<{ ok: boolean; unchanged?: boolean; message?: string }> {
  const m = syncMode();
  if (m === "git") {
    const r: SyncOutcome = await syncGitBackup();
    if (!r.ok) return { ok: false, message: r.message };
    return { ok: true, unchanged: r.unchanged };
  }
  if (m === "folder") {
    const r = await saveToFolder();
    return { ok: true, unchanged: !r.changed };
  }
  return { ok: true, unchanged: true };
}

/** 设置页展示用：上次同步时间、commit、目录等 */
export interface SyncStatus {
  mode: SyncMode;
  configured: boolean;
  dirty: boolean;
  lastAt: string | null;
  detail: string | null;
}

export async function syncStatus(): Promise<SyncStatus> {
  const mode = syncMode();
  const configured = await syncConfigured();
  const dirty = configured ? await syncDirty() : false;
  if (mode === "git" && configured) {
    const last = gitBackupLast();
    return { mode, configured, dirty, lastAt: last.at ?? null, detail: last.commit ? `commit ${last.commit}` : null };
  }
  if (mode === "folder" && configured) {
    const info = await folderSyncInfo();
    return { mode, configured, dirty, lastAt: info?.updatedAt ?? null, detail: info?.dir ?? null };
  }
  return { mode, configured, dirty, lastAt: null, detail: null };
}

/** 恢复：整库覆盖 + 自动留底（下载 JSON 文件） */
export async function restoreFromSnapshot(opts?: { passphrase?: string; snapshot?: GitSnapshot }): Promise<{ restored: boolean; needsPassphrase?: boolean }> {
  const before = JSON.stringify(await exportBackup(), null, 2);
  const download = () => {
    try { downloadText(before, `LinguaWay-pre-restore-${Date.now()}.json`); } catch { /* 留底失败不阻断 */ }
  };
  if (syncMode() === "git" && opts?.snapshot) {
    const r: RestoreOutcome = await restoreGitSnapshot(opts.snapshot, opts.passphrase);
    if ("needsPassphrase" in r) return { restored: false, needsPassphrase: true };
    download();
    folderHashReset();
    return { restored: true };
  }
  if (syncMode() === "folder") {
    download();
    await loadFromFolder(opts?.passphrase);
    return { restored: true };
  }
  return { restored: false };
}

/** 手动兜底：导出 / 导入完整学习数据 JSON */
export async function exportLearningData(): Promise<void> {
  downloadText(JSON.stringify(await exportBackup(), null, 2), `LinguaWay-backup-${Date.now()}.json`);
}
export async function importLearningData(json: unknown): Promise<void> {
  await importBackup(json);
  folderHashReset();
  change();
}

// 供统一设置组件直接使用的底层入口（避免组件各自 import 两套库）
export {
  canGitBackup, canFolderSync, gitBackupView, gitBackupLast, saveGitBackupConfig, folderSyncInfo, listGitSnapshots,
  setFolderSyncDir, setFolderSyncPassphrase, IS_DESKTOP,
};
export type { GitView, GitSnapshot, FolderSyncInfo };
