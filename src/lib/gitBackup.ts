import { invoke } from "@tauri-apps/api/core";
import { exportBackup, importBackup } from "./backup";
import { decryptBackup, encryptBackup, isEncryptedBackup } from "./backupCrypto";
import { getActiveLang } from "./lang";
import { IS_DESKTOP } from "./runtime";
import { getSettings } from "./settings";

/**
 * Git 云备份（仅安装版 / Tauri）：把当前语言的学习数据快照推到用户自己的 Git 仓库。
 *
 * - 数据：exportBackup() 的 JSON（不含 api_key / 密码 / cookie）+ 账号名 + 时间；
 * - 仓库：每台设备一个文件 <lang>/<deviceId>/backup.json（Rust 侧 git2 操作，永不冲突）；
 * - 加密：设置里开「备份口令加密」后，backup.json 写 yzenc:v1 密文；
 * - 触发：退出时有未同步改动就提醒（见 GitBackupGuard）、每 N 分钟自动同步（有改动才推）、手动「立即同步」；
 * - 「有改动」= 去掉 exportedAt 后的整份快照的 SHA-256 与上次成功同步时不同。
 */

export interface GitView {
  configured: boolean;
  remote: string;
  branch: string;
  username: string;
  deviceId: string;
  hasToken: boolean;
  hasPassphrase: boolean;
}

export interface GitSyncResult {
  commit: string;
  unchanged: boolean;
}

export interface GitSnapshot {
  lang: string;
  device: string;
  exportedAt: string;
  encrypted: boolean;
  account: string;
  bytes: number;
}

export interface GitLast {
  at?: string;
  ok?: boolean;
  commit?: string;
  message?: string;
}

export type SyncOutcome = { ok: true; unchanged: boolean; commit: string } | { ok: false; message: string };

export const canGitBackup = () => IS_DESKTOP;

const langKey = (k: string) => `yz-git-backup:${getActiveLang()}:${k}`;

function accountName(): string {
  try {
    const raw = localStorage.getItem("yz-active-account");
    if (raw) {
      const acc = JSON.parse(raw) as { name?: string };
      if (acc?.name?.trim()) return acc.name.trim();
    }
  } catch {
    /* 访客 */
  }
  return "访客";
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 去掉 exportedAt 的整份快照（用来判断“有没有改动”） */
async function fingerprint(): Promise<{ clean: string; hash: string }> {
  const b = (await exportBackup()) as Record<string, unknown>;
  const clean = JSON.stringify({ ...b, exportedAt: "" });
  return { clean, hash: await sha256Hex(clean) };
}

export async function gitBackupView(): Promise<GitView | null> {
  if (!IS_DESKTOP) return null;
  try {
    return await invoke<GitView>("git_backup_config");
  } catch {
    return null;
  }
}

/** 保存仓库 / 分支 / 用户名；token / passphrase：undefined = 保持，"" = 清除 */
export async function saveGitBackupConfig(patch: {
  remote: string;
  branch: string;
  username: string;
  token?: string;
  passphrase?: string;
}): Promise<GitView> {
  const res = await invoke<GitView>("git_backup_set_config", {
    remote: patch.remote,
    branch: patch.branch,
    username: patch.username,
    token: patch.token === undefined ? null : patch.token,
    passphrase: patch.passphrase === undefined ? null : patch.passphrase,
  });
  emit();
  return res;
}

export function gitBackupLast(): GitLast {
  try {
    return JSON.parse(localStorage.getItem(langKey("last")) ?? "{}") as GitLast;
  } catch {
    return {};
  }
}

function saveLast(v: GitLast) {
  try {
    localStorage.setItem(langKey("last"), JSON.stringify(v));
  } catch {
    /* 忽略 */
  }
  emit();
}

/** 有没有“上次同步之后的新改动”（没配置 / 没令牌时按没有改动算） */
export async function gitBackupDirty(): Promise<boolean> {
  const view = await gitBackupView();
  if (!view?.configured || !view.hasToken) return false;
  const { hash } = await fingerprint();
  return localStorage.getItem(langKey("hash")) !== hash;
}

function emit() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("yz-git-backup"));
}

/**
 * 同步一次当前语言的学习数据。
 * @param force true = 不看“有没有改动”，直接走一遍（Rust 侧内容树相同会自动返回 unchanged）
 */
export async function syncGitBackup(force = false): Promise<SyncOutcome> {
  if (!IS_DESKTOP) return { ok: false, message: "Git 云备份只在安装版可用" };
  const view = await gitBackupView();
  if (!view?.configured) return { ok: false, message: "还没有配置 Git 备份（仓库地址 / 用户名）" };
  if (!view.hasToken) return { ok: false, message: "还没有填写访问令牌" };

  const s = await getSettings();
  const { hash } = await fingerprint();
  if (!force && localStorage.getItem(langKey("hash")) === hash) return { ok: true, unchanged: true, commit: gitBackupLast().commit ?? "" };

  const b = (await exportBackup()) as Record<string, unknown>;
  const now = new Date().toISOString();
  const full = JSON.stringify({ ...b, exportedAt: now });
  let payload = full;
  const encrypted = !!s.gitBackupEncrypt;
  if (encrypted) {
    if (!view.hasPassphrase) return { ok: false, message: "已开启备份加密，但还没设置备份口令" };
    const pass = await invoke<string | null>("git_backup_get_passphrase").catch(() => null);
    if (!pass) return { ok: false, message: "读不到备份口令，请到设置里重新填一次口令" };
    payload = await encryptBackup(full, pass);
  }
  const lang = getActiveLang();
  const dt = now.slice(0, 16).replace("T", " ");
  try {
    const res = await invoke<GitSyncResult>("git_backup_sync", {
      lang,
      payload,
      encrypted,
      exportedAt: now,
      account: accountName(),
      message: `LinguaWay自动备份 ${dt}（${lang === "ja" ? "日语" : "英语"}）`,
    });
    localStorage.setItem(langKey("hash"), hash);
    saveLast({ at: now, ok: true, commit: res.commit, message: res.unchanged ? "没有变化" : "已同步" });
    return { ok: true, unchanged: res.unchanged, commit: res.commit };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    saveLast({ at: now, ok: false, message });
    return { ok: false, message };
  }
}

/** 远端有哪些设备的快照（最近的在最前） */
export async function listGitSnapshots(): Promise<GitSnapshot[]> {
  if (!IS_DESKTOP) return [];
  return invoke<GitSnapshot[]>("git_backup_list");
}

export type RestoreOutcome = { restored: true } | { needsPassphrase: true };

/**
 * 从远端某台设备的快照整库覆盖恢复当前语言的数据。
 * 恢复前把当前库导出一份存在 localStorage（yz-pre-restore-backup）留底；恢复后返回，调用方 reload。
 */
export async function restoreGitSnapshot(snap: GitSnapshot, passphrase?: string): Promise<RestoreOutcome> {
  const cur = getActiveLang();
  if (snap.lang !== cur) {
    throw new Error(`这是${snap.lang === "ja" ? "日语" : "英语"}的备份，请先在设置里切换到${snap.lang === "ja" ? "日语" : "英语"}再恢复`);
  }
  const text = await invoke<string>("git_backup_read", { lang: snap.lang, device: snap.device });
  let json: unknown;
  if (isEncryptedBackup(text)) {
    let pass = passphrase;
    if (!pass) {
      const view = await gitBackupView();
      pass = view?.hasPassphrase ? ((await invoke<string | null>("git_backup_get_passphrase").catch(() => null)) ?? undefined) : undefined;
    }
    if (!pass) return { needsPassphrase: true };
    const plain = await decryptBackup(text, pass).catch(() => {
      throw new Error("备份口令不对，或备份文件损坏");
    });
    json = JSON.parse(plain);
  } else {
    json = JSON.parse(text);
  }
  try {
    localStorage.setItem("yz-pre-restore-backup", JSON.stringify(await exportBackup()));
  } catch {
    /* 留底失败不影响恢复 */
  }
  await importBackup(json);
  localStorage.removeItem(langKey("hash")); // 恢复出来的数据算“有改动”，下次同步会把它推上去
  emit();
  return { restored: true };
}

/** 恢复前留底的那份（设置页可提示 / 下载） */
export function preRestoreBackup(): string | null {
  try {
    return localStorage.getItem("yz-pre-restore-backup");
  } catch {
    return null;
  }
}

/** 订阅同步状态变化（返回取消函数） */
export function onGitBackupChange(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("yz-git-backup", cb);
  return () => window.removeEventListener("yz-git-backup", cb);
}