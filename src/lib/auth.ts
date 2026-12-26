/*
 * 本地账号身份（「记住账号」）：LinguaWay 把学习数据存在本机 IndexedDB，
 * 跨设备同步走 Git 仓库（桌面）或本地文件夹（移动端），不需要服务器账号与密码。
 *
 * - 输入昵称 → 用昵称的 FNV-1a 稳定算出 uid（同一昵称在任意设备得到同一个 uid，
 *   从而落到同一个分库 yingyu-zhidao:u<uid>，Git 恢复后数据自动对上）；
 * - 身份只存在 localStorage 的 yz-active-account，切换/忘记账号时整页刷新切库；
 * - 沿用 ActiveAccount 结构，老用户的本地分库与 yz-active-account 零迁移。
 */
import { useEffect, useState } from "react";
import { ACTIVE_ACCOUNT, writeActiveAccount, type ActiveAccount } from "./account";

/* 账号：只记昵称，不连服务器；本地库按稳定 uid 分库隔离 */
export type Me = ActiveAccount | null;
let me: Me = ACTIVE_ACCOUNT;
const emit = () => dispatchEvent(new Event("yz-auth"));

const KNOWN_KEY = "yz-known-accounts";

/** 本机记住过的账号（昵称 → uid），切换账号时直接用 */
export function knownAccounts(): ActiveAccount[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KNOWN_KEY) || "[]") as ActiveAccount[];
    return Array.isArray(raw)
      ? raw.filter((a) => a && typeof a.uid === "number" && a.uid > 0 && typeof a.name === "string" && a.name.trim())
      : [];
  } catch {
    return [];
  }
}

function remember(acc: ActiveAccount) {
  const list = knownAccounts().filter((a) => a.name !== acc.name);
  list.unshift(acc);
  try {
    localStorage.setItem(KNOWN_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {
    /* 忽略存储异常 */
  }
}

/** 昵称 → 稳定正整数 uid（FNV-1a 32 位，取 31 位保证 > 0） */
function uidOf(name: string): number {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(name)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h & 0x7fffffff) || 1;
}

/** 本地身份无需请求服务器，直接返回当前记住的账号 */
export function loadMe(): Promise<Me> {
  me = ACTIVE_ACCOUNT;
  emit();
  return Promise.resolve(me);
}

export function useMe(): Me | undefined {
  const [v, setV] = useState<Me>(me);
  useEffect(() => {
    const on = () => setV(me);
    addEventListener("yz-auth", on);
    void loadMe();
    return () => removeEventListener("yz-auth", on);
  }, []);
  return v;
}

/** 记住一个账号（无需密码）：已有同名账号复用它的 uid，否则按昵称稳定生成 */
export async function signIn(name: string): Promise<ActiveAccount> {
  const clean = name.trim().slice(0, 40);
  if (clean.length < 1) throw new Error("请输入要记住的昵称");
  const known = knownAccounts().find((a) => a.name === clean);
  const acc: ActiveAccount = known ?? { uid: uidOf(clean), name: clean };
  writeActiveAccount(acc);
  remember(acc);
  me = acc;
  location.replace("/"); // 整页刷新，切到这个账号的本地库
  return acc;
}

/** 忘记当前账号（只清身份，不删本机学习数据；想再回来输入同一个昵称即可） */
export async function signOut(): Promise<void> {
  writeActiveAccount(null);
  me = null;
  location.replace("/welcome");
}
