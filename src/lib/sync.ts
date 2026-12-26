import { ACTIVE_ACCOUNT, scopedKey } from "./account";
import { db, openGuestDb } from "./db";

/**
 * 本机访客库记录合并：用户「记住账号」后，如果之前以访客身份用过，
 * 可把访客库里的学习记录合并到当前账号分库（不覆盖已有记录）。
 *
 * 跨设备同步不在这里：见 lib/snapshotSync.ts（Git 仓库 / 本地文件夹快照）。
 */
export const SYNC_TABLES = [
  "vocab", "cards", "logs", "attempts", "days", "settings", "marks", "mastery",
  "memory", "chats", "methods", "aiSyntax", "ieltsAttempts", "ieltsMastery", "ieltsSpeaking",
] as const;
type Tbl = (typeof SYNC_TABLES)[number];
type Row = Record<string, unknown>;

const GUEST_DISMISSED = scopedKey("yz-guest-dismissed");

/** 检查本机未记住账号时的访客库里是否有尚未认领的学习记录 */
export async function countUnclaimedGuestRecords(): Promise<number> {
  if (!ACTIVE_ACCOUNT) return 0;
  try {
    if (localStorage.getItem(GUEST_DISMISSED)) return 0;
  } catch {
    return 0;
  }
  const guest = openGuestDb();
  if (!guest) return 0;
  try {
    await guest.open();
    const coreTables: Tbl[] = ["vocab", "attempts", "marks", "mastery", "chats", "methods", "ieltsAttempts", "ieltsMastery", "ieltsSpeaking"];
    let count = 0;
    for (const tbl of coreTables) {
      if (guest.tables.some((t) => t.name === tbl)) count += await guest.table(tbl).count();
    }
    return count;
  } catch {
    return 0;
  } finally {
    guest.close();
  }
}

/** 用户确认后，把本机访客库里的记录合并进当前账号分库（不覆盖已有） */
export async function claimGuestRecords(): Promise<number> {
  if (!ACTIVE_ACCOUNT) return 0;
  const guest = openGuestDb();
  if (!guest) return 0;
  let imported = 0;
  try {
    await guest.open();
    for (const tbl of SYNC_TABLES) {
      if (!guest.tables.some((t) => t.name === tbl)) continue;
      const rows = (await guest.table(tbl).toArray()) as Row[];
      if (!rows.length) continue;
      const target = db.table(tbl);
      const pk = target.schema.primKey;
      const pkName = pk.keyPath as string;
      for (const row of rows) {
        const existing = pkName ? await target.get((row as Record<string, unknown>)[pkName] as never) : undefined;
        if (existing) continue;
        if (tbl === "logs" || tbl === "memory") {
          const { id: _id, ...rest } = row;
          await target.add(rest as never);
        } else {
          await target.put(row as never);
        }
        imported++;
      }
    }
    localStorage.setItem(GUEST_DISMISSED, "claimed");
    return imported;
  } finally {
    guest.close();
  }
}

export function dismissGuestRecords(): void {
  try {
    localStorage.setItem(GUEST_DISMISSED, "dismissed");
  } catch { /* ignore */ }
}
