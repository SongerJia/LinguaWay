import { useEffect, useRef } from "react";
import { canFolderSync, folderSyncDirty, folderSyncInfo, saveToFolder } from "@/lib/folderSync";
import { getSettings } from "@/lib/settings";

/**
 * 本地文件夹自动同步守护：
 * - 每 60 秒检查一次，距上次检查超过设置里的间隔（复用 Git 备份的间隔设置，默认 10 分钟），
 *   且已配置同步目录、且有未同步改动时写入快照；
 * - 移动端切到后台（visibilitychange hidden）时立刻补写一次，避免被系统杀掉丢数据。
 * 与桌面 Git 备份互不干扰（各存各的 hash 标记）。
 */
export function FolderSyncGuard() {
  const lastCheck = useRef(Date.now());
  useEffect(() => {
    if (!canFolderSync()) return;
    const tick = async () => {
      const s = await getSettings();
      const minutes = s.gitBackupIntervalMin;
      if (!minutes) return;
      const now = Date.now();
      if (now - lastCheck.current < minutes * 60_000) return;
      lastCheck.current = now;
      try {
        const info = await folderSyncInfo();
        if (!info?.configured) return;
        if (!(await folderSyncDirty())) return;
        await saveToFolder();
      } catch {
        // 自动同步失败不打扰用户，下次再试；手动入口会给出具体错误
      }
    };
    const timer = window.setInterval(() => void tick(), 60_000);
    const onHide = () => {
      if (document.visibilityState === "hidden") void tick();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, []);
  return null;
}
