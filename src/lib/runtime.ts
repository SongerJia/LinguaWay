import { invoke, isTauri } from "@tauri-apps/api/core";

/**
 * 当前是否跑在 Tauri 桌面/移动壳里（Windows 安装版、Android APK），
 * 浏览器 PWA 里为 false。
 * 壳里没有 nginx 的 /api/、/yd/ 代理，也没有 Service Worker 要注册，
 * 所以 https 迁移、SW 注册这些只属于网页端的行为都要先问这一句。
 */
export const IS_TAURI = isTauri();

/** 真实平台由 Rust 的 app_platform 命令提供（启动时 initPlatform 拉取）；未拉取前按 UA 兜底 */
let platform: string | null = null;
export async function initPlatform(): Promise<void> {
  if (!IS_TAURI) return;
  platform = await invoke<string>("app_platform").catch(() => navigator.userAgent);
}

const ua = () => platform ?? navigator.userAgent;
/** 移动端壳（Android / iOS）：Git 云备份、检查更新、自由选择文件夹等桌面专属入口要隐藏 */
export const IS_MOBILE = () => IS_TAURI && /android|iphone|ipad|ipod/i.test(ua());
/** 桌面安装版：Git 云备份、自动更新、资料库目录选择仅在这里可用 */
export const IS_DESKTOP = () => IS_TAURI && !IS_MOBILE();
