import { invoke } from "@tauri-apps/api/core";
import { exportBackup, importBackup } from "./backup";
import { decryptBackup, encryptBackup, isEncryptedBackup } from "./backupCrypto";
import { getActiveLang } from "./lang";
import { IS_TAURI } from "./runtime";
import { readActiveAccount } from "./account";

/**
 * 本地文件夹同步（桌面 / 移动通用）：把当前语言的学习数据快照写到用户指定的本地文件夹，
 * 或从该文件夹读回并覆盖当前库。移动端配合外部 Git 同步软件即可实现多端同步：
 * 用户在手机上装 Termux / Git 客户端同步这个文件夹，应用本身不需要内置 Git。
 *
 * 约定：<dir>/linguaway/backup.json + meta.json；可选口令加密（yzenc:v1）。
 * 快照只有一份，谁最后写谁生效——外部 Git 软件负责合并/推送。
 */

export interface FolderSyncInfo {
  dir: string;
  configured: boolean;
  backupExists: boolean;
  backupBytes: number;
  updatedAt: string | null;
}

const hashKey = () => `yz-folder-sync-hash:${getActiveLang()}`;

/** 仅存内存（不落盘）的口令，供定时自动同步沿用；关掉应用后需要重新输入 */
let sessionPassphrase = "";
export const setFolderSyncPassphrase = (p: string) => { sessionPassphrase = p.trim(); };

export const canFolderSync = () => IS_TAURI;

export async function folderSyncInfo(): Promise<FolderSyncInfo | null> {
  if (!canFolderSync()) return null;
  return await invoke<FolderSyncInfo>("folder_sync_info");
}

export async function setFolderSyncDir(dir: string | null): Promise<FolderSyncInfo> {
  return invoke<FolderSyncInfo>("set_folder_sync_dir", { dir });
}

/** 当前库的快照哈希（忽略 exportedAt，只比较真实数据） */
async function snapshot(): Promise<{ text: string; hash: string }> {
  const backup = await exportBackup();
  const account = readActiveAccount();
  const payload = { ...backup, account: account ? { uid: account.uid, name: account.name } : null };
  const text = JSON.stringify(payload);
  const stable = { ...payload, exportedAt: "" };
  const hash = await crypto.subtle
    .digest("SHA-256", new TextEncoder().encode(JSON.stringify(stable)))
    .then((d) => Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join(""));
  return { text, hash };
}

export async function folderSyncDirty(): Promise<boolean> {
  if (!canFolderSync()) return false;
  const { hash } = await snapshot();
  return hash !== localStorage.getItem(hashKey());
}

/** 把当前学习数据写入同步文件夹；有口令则加密 */
export async function saveToFolder(pass?: string): Promise<{ info: FolderSyncInfo; changed: boolean }> {
  const { text, hash } = await snapshot();
  const changed = hash !== localStorage.getItem(hashKey());
  const passphrase = (pass ?? sessionPassphrase).trim();
  const encrypted = Boolean(passphrase && passphrase.trim());
  const content = encrypted ? await encryptBackup(text, passphrase!.trim()) : text;
  const account = readActiveAccount();
  const meta = {
    updatedAt: new Date().toISOString(),
    language: getActiveLang(),
    account: account?.name ?? "访客",
    encrypted,
    app: "yingyu-zhidao",
  };
  const info = await invoke<FolderSyncInfo>("write_folder_sync", { content, meta });
  localStorage.setItem(hashKey(), hash);
  return { info, changed };
}

/** 从同步文件夹读回并整库覆盖（调用方应先留底）；返回是否实际导入了内容 */
export async function loadFromFolder(pass?: string): Promise<boolean> {
  const raw = await invoke<string>("read_folder_sync");
  const passphrase = (pass ?? sessionPassphrase).trim();
  const text = isEncryptedBackup(raw)
    ? await decryptBackup(raw, passphrase.trim())
    : raw;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("同步文件夹里的备份不是有效的 JSON（如果已加密，请输入备份口令）");
  }
  await importBackup(json);
  // 导入后当前库与快照一致，清掉 dirty 标记
  const { hash } = await snapshot();
  localStorage.setItem(hashKey(), hash);
  return true;
}

export async function folderHashReset(): Promise<void> {
  localStorage.removeItem(hashKey());
}
