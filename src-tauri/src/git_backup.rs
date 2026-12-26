//! Git 备份同步：把当前语言的学习数据快照（已由前端序列化 / 可选加密）推到用户自己的 Git 仓库。
//!
//! 仓库结构（每设备一个文件，push 永远 fast-forward，不会冲突）：
//!   <lang>/<deviceId>/backup.json   学习数据快照（明文 JSON 或 yzenc:v1:… 密文）
//!   <lang>/<deviceId>/meta.json     快照元信息（时间 / 是否加密 / 字节数 / 账号名）
//!   account.json                    { name, lastDevice, updatedAt }
//!   README.md                       说明
//!
//! 同步策略：本地仓库只是缓存 —— 每次先 fetch 远端分支的最新提交，把本地分支硬对齐过去，
//! 写入本次的完整快照文件，再 commit + push；push 被拒（期间别的设备推过）就再 fetch 对齐后重试。
//! 快照本来就是“全量快照”，旧的本设备未推送提交会被新快照覆盖，不需要合并。
//!
//! 凭证：仓库地址 / 分支 / 用户名 / deviceId 存 appDataDir/git-backup/config.json；
//! 令牌与备份口令存系统凭据管理器（keyring），不进 config、不进 settings、不进备份。

use std::fs;
use std::path::{Path, PathBuf};

use git2::{
    Cred, CredentialType, ErrorCode, FetchOptions, ObjectType, Oid, PushOptions, RemoteCallbacks, Repository, ResetType,
    Signature, TreeWalkMode, TreeWalkResult,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const SERVICE: &str = "com.songerjia.cetpath.gitbackup";
const TOKEN_KEY: &str = "git-token";
const PASS_KEY: &str = "backup-passphrase";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitCfg {
    pub remote: String,
    pub branch: String,
    pub username: String,
    pub device_id: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitConfigView {
    pub configured: bool,
    pub remote: String,
    pub branch: String,
    pub username: String,
    pub device_id: String,
    pub has_token: bool,
    pub has_passphrase: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub commit: String,
    pub unchanged: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub lang: String,
    pub device: String,
    pub exported_at: String,
    pub encrypted: bool,
    pub account: String,
    pub bytes: u64,
}

// ---------- 路径 / 配置 / 凭据 ----------

fn base_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("拿不到应用数据目录：{e}"))?
        .join("git-backup");
    fs::create_dir_all(&dir).map_err(|e| format!("建目录失败：{e}"))?;
    Ok(dir)
}

fn load_cfg(dir: &Path) -> Option<GitCfg> {
    let text = fs::read_to_string(dir.join("config.json")).ok()?;
    serde_json::from_str(&text).ok()
}

fn save_cfg(dir: &Path, cfg: &GitCfg) -> Result<(), String> {
    let text = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(dir.join("config.json"), text).map_err(|e| format!("写配置失败：{e}"))
}

fn secret_get(key: &str) -> Option<String> {
    keyring::Entry::new(SERVICE, key).ok()?.get_password().ok().filter(|s| !s.is_empty())
}

fn secret_set(key: &str, val: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(SERVICE, key).map_err(|e| format!("打开系统凭据失败：{e}"))?;
    entry.set_password(val).map_err(|e| format!("保存到系统凭据失败：{e}"))
}

fn secret_del(key: &str) {
    if let Ok(entry) = keyring::Entry::new(SERVICE, key) {
        let _ = entry.delete_credential();
    }
}

fn view_of(cfg: Option<GitCfg>) -> GitConfigView {
    let has_token = secret_get(TOKEN_KEY).is_some();
    let has_passphrase = secret_get(PASS_KEY).is_some();
    match cfg {
        Some(c) if !c.remote.is_empty() && !c.branch.is_empty() && !c.username.is_empty() => GitConfigView {
            configured: true,
            remote: c.remote,
            branch: c.branch,
            username: c.username,
            device_id: c.device_id,
            has_token,
            has_passphrase,
        },
        other => GitConfigView {
            has_token,
            has_passphrase,
            remote: other.as_ref().map(|c| c.remote.clone()).unwrap_or_default(),
            branch: other.as_ref().map(|c| c.branch.clone()).unwrap_or_default(),
            username: other.as_ref().map(|c| c.username.clone()).unwrap_or_default(),
            device_id: other.map(|c| c.device_id).unwrap_or_default(),
            configured: false,
        },
    }
}

/// 只允许 HTTPS（个人访问令牌不会明文传输）；file:// 方便本机与单测用本地裸仓库当远端
fn valid_remote(remote: &str) -> bool {
    let r = remote.trim();
    (r.starts_with("https://") || r.starts_with("file://")) && r.len() > 10
}

/// 取出 URL 主机名（去 userinfo 与端口），用于校验凭据回调的目标主机
fn remote_host(url: &str) -> Option<String> {
    let rest = url.trim().strip_prefix("https://")?;
    let authority = rest.split('/').next()?;
    let host = authority.rsplit('@').next()?.split(':').next()?;
    if host.is_empty() { None } else { Some(host.to_ascii_lowercase()) }
}

// ---------- git 底层 ----------

fn callbacks<'a>(username: &'a str, token: &'a str, expected_host: &'a str) -> RemoteCallbacks<'a> {
    let mut cb = RemoteCallbacks::new();
    cb.credentials(move |url, _from_url, allowed| {
        // 只把令牌交给用户配置的那个主机；远端重定向到别的主机时直接拒绝，避免令牌泄露
        if remote_host(url).as_deref().unwrap_or("") != expected_host {
            return Err(git2::Error::from_str("远端主机与配置不一致，已拒绝发送凭据"));
        }
        if allowed.contains(CredentialType::USER_PASS_PLAINTEXT) {
            Cred::userpass_plaintext(username, token)
        } else if allowed.contains(CredentialType::USERNAME) {
            Cred::username(username)
        } else {
            Err(git2::Error::from_str("远端要求的认证方式不支持（需要 HTTPS 用户名 + 访问令牌）"))
        }
    });
    cb
}

fn open_repo(repo_dir: &Path, cfg: &GitCfg) -> Result<Repository, String> {
    match Repository::open(repo_dir) {
        Ok(repo) => {
            let url_ok = repo.find_remote("origin").map(|r| r.url().ok() == Some(cfg.remote.as_str())).unwrap_or(false);
            if !url_ok {
                match repo.find_remote("origin") {
                    Ok(_) => repo.remote_set_url("origin", &cfg.remote).map_err(|e| format!("更新 origin 失败：{e}"))?,
                    Err(_) => {
                        repo.remote("origin", &cfg.remote).map_err(|e| format!("添加 origin 失败：{e}"))?;
                    }
                }
            }
            Ok(repo)
        }
        Err(_) => {
            fs::create_dir_all(repo_dir).map_err(|e| format!("建本地仓库目录失败：{e}"))?;
            let repo = Repository::init(repo_dir).map_err(|e| format!("初始化本地仓库失败：{e}"))?;
            repo.remote("origin", &cfg.remote).map_err(|e| format!("添加 origin 失败：{e}"))?;
            Ok(repo)
        }
    }
}

/// fetch 远端分支，返回远端最新提交（远端还没有这个分支时返回 None）
fn fetch_remote_tip(repo: &Repository, cfg: &GitCfg, token: &str) -> Result<Option<Oid>, String> {
    let mut remote = repo.find_remote("origin").map_err(|e| format!("找不到 origin：{e}"))?;
    let host = remote_host(&cfg.remote).unwrap_or_default();
    let mut fo = FetchOptions::new();
    fo.remote_callbacks(callbacks(&cfg.username, token, &host));
    let res = remote.fetch(&[cfg.branch.as_str()], Some(&mut fo), None);
    if let Err(e) = res {
        let msg = e.message().to_lowercase();
        if e.code() == ErrorCode::NotFound || msg.contains("couldn't find remote ref") || msg.contains("not found") {
            return Ok(None); // 远端空仓库 / 还没有这个分支
        }
        return Err(format!("拉取远端失败：{}", e.message()));
    }
    let name = format!("refs/remotes/origin/{}", cfg.branch);
    Ok(repo.find_reference(&name).ok().and_then(|r| r.target()))
}

fn write_files(repo_dir: &Path, files: &[(String, Vec<u8>)]) -> Result<(), String> {
    for (rel, data) in files {
        let p = repo_dir.join(rel);
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("建目录失败：{e}"))?;
        }
        fs::write(&p, data).map_err(|e| format!("写 {rel} 失败：{e}"))?;
    }
    Ok(())
}

fn short(oid: Oid) -> String {
    oid.to_string().chars().take(7).collect()
}

/// 核心同步：把 files 写进仓库 → 提交 → 推到远端；push 被拒（期间别的设备推过）就重新对齐再试，最多 3 次。
/// 本地仓库只是缓存：每轮先把本地分支硬对齐到远端最新提交，再写本次的完整快照（不做合并）。
fn sync_core(repo_dir: &Path, cfg: &GitCfg, token: &str, files: &[(String, Vec<u8>)], message: &str) -> Result<SyncResult, String> {
    let branch_ref = format!("refs/heads/{}", cfg.branch);
    let mut last_err = String::new();
    for attempt in 0..3 {
        let repo = open_repo(repo_dir, cfg)?;
        let tip = fetch_remote_tip(&repo, cfg, token)?;
        if tip.is_none() && repo.find_reference(&branch_ref).is_ok() {
            // 远端被清空（之前推过、现在分支没了）：本地缓存也丢掉重来
            drop(repo);
            fs::remove_dir_all(repo_dir).map_err(|e| format!("重建本地缓存失败：{e}"))?;
            continue;
        }

        match tip {
            Some(oid) => {
                let obj = repo.find_object(oid, None).map_err(|e| format!("找不到远端提交：{e}"))?;
                repo.reference(&branch_ref, oid, true, "sync: 对齐远端").map_err(|e| format!("更新本地分支失败：{e}"))?;
                repo.set_head(&branch_ref).map_err(|e| format!("设置 HEAD 失败：{e}"))?;
                repo.reset(&obj, ResetType::Hard, None).map_err(|e| format!("重置本地工作区失败：{e}"))?;
            }
            None => {
                // 远端空仓库：本地也从空分支开始
                if let Ok(mut r) = repo.find_reference(&branch_ref) {
                    let _ = r.delete();
                }
                repo.set_head(&branch_ref).map_err(|e| format!("设置 HEAD 失败：{e}"))?;
            }
        }

        write_files(repo_dir, files)?;
        let mut index = repo.index().map_err(|e| format!("读 index 失败：{e}"))?;
        for (rel, _) in files {
            index.add_path(Path::new(rel)).map_err(|e| format!("暂存 {rel} 失败：{e}"))?;
        }
        index.write().map_err(|e| format!("写 index 失败：{e}"))?;
        let tree_oid = index.write_tree().map_err(|e| format!("写 tree 失败：{e}"))?;
        let parent = match tip {
            Some(oid) => Some(repo.find_commit(oid).map_err(|e| format!("读远端提交失败：{e}"))?),
            None => None,
        };
        if let Some(ref c) = parent {
            if c.tree_id() == tree_oid {
                return Ok(SyncResult { commit: short(c.id()), unchanged: true });
            }
        }
        let sig = Signature::now("LinguaWay备份", "backup@linguaway.local").map_err(|e| format!("签名失败：{e}"))?;
        let tree = repo.find_tree(tree_oid).map_err(|e| format!("读 tree 失败：{e}"))?;
        let parents: Vec<&git2::Commit> = parent.iter().collect();
        let new_oid = repo
            .commit(Some(&branch_ref), &sig, &sig, message, &tree, &parents)
            .map_err(|e| format!("提交失败：{e}"))?;

        let mut remote = repo.find_remote("origin").map_err(|e| format!("找不到 origin：{e}"))?;
        let host = remote_host(&cfg.remote).unwrap_or_default();
        let mut po = PushOptions::new();
        po.remote_callbacks(callbacks(&cfg.username, token, &host));
        let refspec = format!("{branch_ref}:{branch_ref}");
        match remote.push(&[refspec.as_str()], Some(&mut po)) {
            Ok(()) => return Ok(SyncResult { commit: short(new_oid), unchanged: false }),
            Err(e) => {
                last_err = e.message().to_string();
                if attempt == 2 {
                    break;
                }
            }
        }
    }
    Err(format!("推送失败（已重试）：{last_err}"))
}

/// 列出远端各设备的快照（读 <lang>/<device>/meta.json）
fn list_core(repo_dir: &Path, cfg: &GitCfg, token: &str) -> Result<Vec<Snapshot>, String> {
    let repo = open_repo(repo_dir, cfg)?;
    let Some(oid) = fetch_remote_tip(&repo, cfg, token)? else {
        return Ok(vec![]);
    };
    let commit = repo.find_commit(oid).map_err(|e| e.to_string())?;
    let tree = commit.tree().map_err(|e| e.to_string())?;
    let mut out: Vec<Snapshot> = Vec::new();
    let walk = tree.walk(TreeWalkMode::PreOrder, |root, entry| {
        if entry.kind() == Some(ObjectType::Blob) && entry.name().ok() == Some("meta.json") {
            let parts: Vec<&str> = root.trim_end_matches('/').split('/').collect();
            if parts.len() == 2 {
                if let Ok(blob) = repo.find_blob(entry.id()) {
                    if let Ok(v) = serde_json::from_slice::<serde_json::Value>(blob.content()) {
                        out.push(Snapshot {
                            lang: parts[0].to_string(),
                            device: parts[1].to_string(),
                            exported_at: v["exportedAt"].as_str().unwrap_or("").to_string(),
                            encrypted: v["encrypted"].as_bool().unwrap_or(false),
                            account: v["account"].as_str().unwrap_or("").to_string(),
                            bytes: v["bytes"].as_u64().unwrap_or(0),
                        });
                    }
                }
            }
        }
        TreeWalkResult::Ok
    });
    let _ = walk;
    out.sort_by(|a, b| b.exported_at.cmp(&a.exported_at));
    Ok(out)
}

fn check_seg(s: &str) -> Result<(), String> {
    if s.is_empty() || s.contains('/') || s.contains('\\') || s.contains("..") {
        return Err("非法的语言或设备标识".into());
    }
    Ok(())
}

/// 读远端某个设备某语言的快照正文
fn read_core(repo_dir: &Path, cfg: &GitCfg, token: &str, lang: &str, device: &str) -> Result<String, String> {
    check_seg(lang)?;
    check_seg(device)?;
    let repo = open_repo(repo_dir, cfg)?;
    let oid = fetch_remote_tip(&repo, cfg, token)?.ok_or_else(|| "远端仓库还没有备份".to_string())?;
    let commit = repo.find_commit(oid).map_err(|e| e.to_string())?;
    let tree = commit.tree().map_err(|e| e.to_string())?;
    let entry = tree
        .get_path(Path::new(&format!("{lang}/{device}/backup.json")))
        .map_err(|_| format!("远端找不到 {lang}/{device}/backup.json"))?;
    let blob = repo.find_blob(entry.id()).map_err(|e| e.to_string())?;
    String::from_utf8(blob.content().to_vec()).map_err(|_| "备份文件不是 UTF-8 文本".to_string())
}

// ---------- Tauri 命令 ----------

#[tauri::command]
pub fn git_backup_config(app: AppHandle) -> Result<GitConfigView, String> {
    let dir = base_dir(&app)?;
    Ok(view_of(load_cfg(&dir)))
}

/// 保存配置。token / passphrase 传 None 表示保持原值，传空字符串表示清除。
#[tauri::command]
pub fn git_backup_set_config(
    app: AppHandle,
    remote: String,
    branch: String,
    username: String,
    token: Option<String>,
    passphrase: Option<String>,
) -> Result<GitConfigView, String> {
    let dir = base_dir(&app)?;
    let remote = remote.trim().to_string();
    let branch = if branch.trim().is_empty() { "main".to_string() } else { branch.trim().to_string() };
    let username = username.trim().to_string();
    if !valid_remote(&remote) {
        return Err("仓库地址要以 https:// 开头（也可以是 file:// 本地仓库；不允许 http:// 明文传令牌）".into());
    }
    if username.is_empty() {
        return Err("请填写用户名（GitHub 可以用你的 GitHub 用户名）".into());
    }
    if branch.contains(' ') || branch.starts_with('/') || branch.contains("..") {
        return Err("分支名不合法".into());
    }
    if let Some(t) = token.as_deref() {
        let t = t.trim();
        if t.is_empty() {
            secret_del(TOKEN_KEY);
        } else {
            secret_set(TOKEN_KEY, t)?;
        }
    }
    if let Some(p) = passphrase.as_deref() {
        if p.is_empty() {
            secret_del(PASS_KEY);
        } else {
            secret_set(PASS_KEY, p)?;
        }
    }
    let device_id = load_cfg(&dir).map(|c| c.device_id).filter(|s| !s.is_empty()).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let cfg = GitCfg { remote, branch, username, device_id };
    save_cfg(&dir, &cfg)?;
    Ok(view_of(Some(cfg)))
}

/// 加密同步时把备份口令交给前端做 WebCrypto 加密（口令存在系统凭据里，不落盘）
#[tauri::command]
pub fn git_backup_get_passphrase() -> Result<Option<String>, String> {
    Ok(secret_get(PASS_KEY))
}

#[tauri::command]
pub fn git_backup_sync(
    app: AppHandle,
    lang: String,
    payload: String,
    encrypted: bool,
    exported_at: String,
    account: String,
    message: String,
) -> Result<SyncResult, String> {
    check_seg(&lang)?;
    let dir = base_dir(&app)?;
    let cfg = load_cfg(&dir).ok_or_else(|| "还没有配置 Git 备份".to_string())?;
    if !cfg.remote.is_empty() && cfg.branch.is_empty() {
        return Err("Git 备份配置不完整".into());
    }
    let token = secret_get(TOKEN_KEY).ok_or_else(|| "还没有填访问令牌".to_string())?;
    let dev = cfg.device_id.clone();
    let bytes = payload.len() as u64;
    let meta = serde_json::json!({
        "exportedAt": exported_at, "encrypted": encrypted, "bytes": bytes, "account": account, "device": dev, "lang": lang,
    });
    let account_json = serde_json::json!({ "name": account, "lastDevice": dev, "updatedAt": exported_at });
    let readme = format!(
        "# LinguaWay · 学习数据备份\n\n这个仓库由「LinguaWay」桌面版自动维护：每台设备把当前语言的学习数据快照放在 `<语言>/<设备>/backup.json`。\n\n- `en/` 英语、`ja/` 日语；每台设备一个文件，互不覆盖。\n- 换机恢复：LinguaWay → 设置 → 数据 → Git 云备份 → 「从仓库恢复」。\n- 请保持本仓库为**私有**仓库；如开启了备份口令加密，`backup.json` 的内容是密文（`yzenc:v1:...`），口令不在仓库里。\n- 最后更新：{exported_at}（{account}）\n\n"
    );
    let files: Vec<(String, Vec<u8>)> = vec![
        (format!("{lang}/{dev}/backup.json"), payload.into_bytes()),
        (format!("{lang}/{dev}/meta.json"), meta.to_string().into_bytes()),
        ("account.json".into(), account_json.to_string().into_bytes()),
        ("README.md".into(), readme.into_bytes()),
    ];
    sync_core(&dir.join("repo"), &cfg, &token, &files, &message)
}

#[tauri::command]
pub fn git_backup_list(app: AppHandle) -> Result<Vec<Snapshot>, String> {
    let dir = base_dir(&app)?;
    let cfg = load_cfg(&dir).ok_or_else(|| "还没有配置 Git 备份".to_string())?;
    let token = secret_get(TOKEN_KEY).ok_or_else(|| "还没有填访问令牌".to_string())?;
    list_core(&dir.join("repo"), &cfg, &token)
}

#[tauri::command]
pub fn git_backup_read(app: AppHandle, lang: String, device: String) -> Result<String, String> {
    let dir = base_dir(&app)?;
    let cfg = load_cfg(&dir).ok_or_else(|| "还没有配置 Git 备份".to_string())?;
    let token = secret_get(TOKEN_KEY).ok_or_else(|| "还没有填访问令牌".to_string())?;
    read_core(&dir.join("repo"), &cfg, &token, &lang, &device)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let d = std::env::temp_dir().join(format!("linguaway-git-test-{tag}-{n}"));
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn bare_remote(dir: &Path) -> String {
        let remote_dir = dir.join("remote.git");
        Repository::init_bare(&remote_dir).unwrap();
        remote_dir.to_string_lossy().into_owned()
    }

    fn cfg_for(remote: &str, device: &str) -> GitCfg {
        GitCfg { remote: remote.to_string(), branch: "main".to_string(), username: "u".to_string(), device_id: device.to_string() }
    }

    fn files(lang: &str, device: &str, payload: &str) -> Vec<(String, Vec<u8>)> {
        vec![
            (format!("{lang}/{device}/backup.json"), payload.as_bytes().to_vec()),
            (format!("{lang}/{device}/meta.json"), format!(r#"{{"exportedAt":"2026-12-26T10:00:00Z","encrypted":false,"bytes":{},"account":"tester"}}"#, payload.len()).into_bytes()),
            ("account.json".into(), br#"{"name":"tester","lastDevice":"x"}"#.to_vec()),
            ("README.md".into(), b"# readme\n".to_vec()),
        ]
    }

    #[test]
    fn first_sync_pushes_root_commit_and_second_unchanged_skips() {
        let d = tmp("base");
        let remote = bare_remote(&d);
        let repo = d.join("repo");
        let cfg = cfg_for(&remote, "dev1");

        let r1 = sync_core(&repo, &cfg, "t", &files("en", "dev1", r#"{"v":1}"#), "backup 1").unwrap();
        assert!(!r1.unchanged);
        assert_eq!(r1.commit.len(), 7);
        // 远端 refs/heads/main 指向新提交
        let bare = Repository::open(&remote).unwrap();
        assert!(bare.find_reference("refs/heads/main").is_ok());

        // 同样内容再推：树相同 → unchanged
        let r2 = sync_core(&repo, &cfg, "t", &files("en", "dev1", r#"{"v":1}"#), "backup 1").unwrap();
        assert!(r2.unchanged);

        // 内容变了 → 新提交
        let r3 = sync_core(&repo, &cfg, "t", &files("en", "dev1", r#"{"v":2}"#), "backup 2").unwrap();
        assert!(!r3.unchanged);
        assert_ne!(r1.commit, r3.commit);

        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn two_devices_do_not_conflict_and_list_reads_both() {
        let d = tmp("two");
        let remote = bare_remote(&d);
        let repo_a = d.join("a");
        let repo_b = d.join("b");
        let cfg_a = cfg_for(&remote, "devA");
        let cfg_b = cfg_for(&remote, "devB");

        sync_core(&repo_a, &cfg_a, "t", &files("en", "devA", r#"{"who":"a"}"#), "a1").unwrap();
        sync_core(&repo_b, &cfg_b, "t", &files("ja", "devB", r#"{"who":"b"}"#), "b1").unwrap();
        // A 再推一次：远端 main 已被 B 推进 → 先 fetch 对齐再提交（不冲突）
        sync_core(&repo_a, &cfg_a, "t", &files("en", "devA", r#"{"who":"a2"}"#), "a2").unwrap();

        let list = list_core(&repo_a, &cfg_a, "t").unwrap();
        assert_eq!(list.len(), 2);
        assert!(list.iter().any(|s| s.lang == "en" && s.device == "devA"));
        assert!(list.iter().any(|s| s.lang == "ja" && s.device == "devB"));
        assert_eq!(read_core(&repo_b, &cfg_b, "t", "en", "devA").unwrap(), r#"{"who":"a2"}"#);
        assert!(read_core(&repo_b, &cfg_b, "t", "../x", "devA").is_err());

        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn empty_remote_branch_returns_none_and_valid_remote_checks() {
        let d = tmp("empty");
        let remote = bare_remote(&d);
        let cfg = cfg_for(&remote, "dev");
        let repo = open_repo(&d.join("repo"), &cfg).unwrap();
        assert!(fetch_remote_tip(&repo, &cfg, "t").unwrap().is_none());
        assert!(valid_remote("https://github.com/me/linguaway-backup.git"));
        assert!(valid_remote("file:///C:/x/y.git"));
        assert!(!valid_remote("http://github.com/me/x.git"));
        assert!(!valid_remote("git@github.com:me/x.git"));
        assert!(!valid_remote("https://"));
        assert_eq!(remote_host("https://token@github.com/me/x.git").as_deref(), Some("github.com"));
        assert_eq!(remote_host("https://GITHUB.COM:443/me/x.git").as_deref(), Some("github.com"));
        assert_eq!(remote_host("file:///C:/x/y.git"), None);
        let _ = fs::remove_dir_all(&d);
    }
}