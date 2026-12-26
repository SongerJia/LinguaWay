# Git 云备份（安装版）说明（v0.3.1）

把「当前账号 + 当前语言」的学习数据快照推到用户自己的 Git 仓库，作为换机 / 防丢的备份。只在 Windows 安装版（Tauri）可用；浏览器 PWA 不提供。

## 一、仓库里放什么

```
linguaway-backup/                    ← 用户自己的**私有**仓库
├─ README.md                        ← 自动生成（说明 + 最后更新时间）
├─ account.json                     ← { name, lastDevice, updatedAt }
├─ en/<deviceId>/backup.json        ← 英语快照（exportBackup() 的 JSON，或 yzenc:v1 密文）
├─ en/<deviceId>/meta.json          ← { exportedAt, encrypted, bytes, account, device, lang }
├─ ja/<deviceId>/backup.json        ← 日语快照
└─ ja/<deviceId>/meta.json
```

- **每台设备一个文件**：`<lang>/<deviceId>/backup.json`，push 永远 fast-forward，不会冲突。
- 快照 = 现有 `exportBackup()`：15 张表（vocab / cards / logs / attempts / days / settings / marks / mastery / memory / chats / methods / aiSyntax / ieltsAttempts / ieltsMastery / ieltsSpeaking）+ studioProgress。
- **不含**：AI 模型 api_key（在 localStorage 的 PreviewModel 里）、账号密码 / cookie（服务端 HttpOnly，前端拿不到）。账号身份只写 `name`（访客则写「访客」）。

## 二、怎么配置

设置 → 数据 → 「Git 云备份（安装版）」：

1. 仓库地址：`https://github.com/<你>/linguaway-backup.git`（建议新建一个**私有**仓库；Gitee / GitLab / 自建 Git 的 HTTPS 地址也走同一套）
2. 分支：默认 `main`；用户名：GitHub 用户名（或 `x-access-token`）
3. 访问令牌：GitHub **fine-grained PAT**，只授权这个备份仓库的 `Contents: Read and write`
4. 备份口令（可选，建议开）：设置 → 打开「备份内容用口令加密」→ 填口令；之后 `backup.json` 写的是 `yzenc:v1:<salt>:<iv>:<密文>`（PBKDF2-SHA256 21 万次 → AES-256-GCM）。口令请记牢，忘了就恢复不了
5. 打开「启用 Git 云备份」；「退出时提醒」默认开；「自动同步间隔」默认 10 分钟

令牌与口令存在 **Windows 凭据管理器**（keyring，服务名 `com.songerjia.cetpath.gitbackup`）；仓库地址 / 分支 / 用户名 / deviceId 在 `%APPDATA%\com.songerjia.cetpath\git-backup\config.json`；本地仓库缓存在同目录 `repo\`。

## 三、什么时候同步

| 时机 | 行为 |
| --- | --- |
| 退出时（点关闭窗口） | 开了启用 + 退出提醒，且「有未同步改动」才弹窗：**同步并退出 / 不保存退出 / 取消**；同步失败显示原因，可「重试同步并退出 / 仍然退出 / 取消」。没改动 / 没开 / 没配置 → 直接退出 |
| 定时（默认 10 分钟） | 每 60 秒检查一次是否到间隔；到点后哈希相同（没改动）直接跳过、不产生 commit；有改动才 commit + push |
| 手动 | 「立即同步」按钮（即使没改动也会走一遍，Rust 侧树相同会返回 unchanged） |

**「有改动」的定义**：`exportBackup()` 去掉 `exportedAt` 后的整份 JSON 的 SHA-256，和上次成功同步时存的哈希（localStorage `yz-git-backup:<lang>:hash`）不同。

同步实现（`src-tauri/src/git_backup.rs`，git2 / libgit2，不依赖系统装 git）：

1. fetch 远端分支 → 把本地缓存分支**硬对齐**到远端最新提交（本地只是缓存，不做合并）
2. 写 `backup.json / meta.json / account.json / README.md` → add → 若树和父提交相同返回 `unchanged`
3. commit（作者「LinguaWay备份」）→ push；被拒（期间别的设备推过）就回到第 1 步重试，最多 3 次
4. push 成功返回短 commit id

## 四、换机恢复

设置 → 数据 → Git 云备份 → 「从仓库恢复…」→ 列出远端所有 `<语言>/<设备>` 快照（账号、时间、加密与否、大小）→ 点「恢复」：

- 快照语言必须和当前学习语言一致（不一致的按钮置灰，提示先切语言）
- 加密快照：本机没有口令时让你输入（输入对了才恢复）；口令错会提示「口令不对，或备份文件损坏」
- **恢复是整库覆盖**：先自动把当前库导出存到 localStorage `yz-pre-restore-backup` 留底，再 `importBackup`；恢复后清掉同步哈希（恢复来的数据算“有改动”，下次同步会把它推上去）
- 恢复完成后页面自动刷新

## 五、边界与已知限制

- 只在安装版可用（`IS_TAURI`）；浏览器端入口隐藏
- 只同步当前语言的库（英语、日语是两套独立本地库；要去另一种语言的备份就在设置里切过去再恢复）
- 不支持 `git@` 的 SSH 地址（`valid_remote` 要求 `https://` / `http://` / `file://`）
- 私有仓库是硬要求（备份里有错题、AI 对话等个人内容）；不放心就开「备份口令加密」
- 不同设备各自的 `backup.json` 独立，**不做跨设备合并**；多设备各记各的，换机时选一份恢复
- 版本差异：恢复的是旧版快照、当前程序升级了数据结构时，由 `importBackup`（bulkPut）自然兼容
- 「退出提醒」通过 Tauri `onCloseRequested` 拦截；强制结束进程 / 断电不会触发，靠定时同步兜底（最多丢一个间隔内的改动）

## 六、代码位置

- `src-tauri/src/git_backup.rs`：`git_backup_config / git_backup_set_config / git_backup_get_passphrase / git_backup_sync / git_backup_list / git_backup_read`；3 个 core 单测（本地裸仓库当远端：首推 root commit、无变更跳过、双设备不冲突 + list/read + 路径校验）
- `src/lib/backupCrypto.ts`（+ `.test.mjs` 3 条：往返、口令错/被改、随机 salt/iv）
- `src/lib/gitBackup.ts`：frontend API（视图、保存、dirty 判定、sync、list、restore、留底）
- `src/components/GitBackupGuard.tsx`：退出拦截弹窗 + 定时自动同步
- `src/components/GitBackupSettings.tsx`：设置 → 数据的配置块
- `src/lib/settings.ts` 新字段：`gitBackupEnabled / gitBackupRemind / gitBackupIntervalMin / gitBackupEncrypt`
- `src-tauri/capabilities/default.json` 加 `core:window:allow-destroy`（同步/不保存后关窗用）