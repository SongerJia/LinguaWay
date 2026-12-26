import { isTauri } from "@tauri-apps/api/core";

/**
 * 当前是否跑在 Tauri 桌面/移动壳里（Windows 安装版、以后的安卓版），
 * 浏览器 PWA 里为 false。
 * 壳里没有 nginx 的 /api/、/yd/ 代理，也没有 Service Worker 要注册，
 * 所以 https 迁移、SW 注册这些只属于网页端的行为都要先问这一句。
 */
export const IS_TAURI = isTauri();

/** 移动端壳（Android / iOS）：Git 云备份、检查更新、自由选择文件夹等桌面专属入口要隐藏 */
export const IS_MOBILE = IS_TAURI && /android|iphone|ipad|ipod/i.test(navigator.userAgent);
/** 桌面安装版：Git 云备份、自动更新、资料库目录选择仅在这里可用 */
export const IS_DESKTOP = IS_TAURI && !IS_MOBILE;