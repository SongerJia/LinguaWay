//! 本地文件夹同步（桌面 / 移动通用）：把学习数据快照写到用户指定的本地文件夹，
//! 或从该文件夹读回快照并覆盖当前库。移动端配合外置 Git 同步软件即可实现多端同步
//! （用户在手机上装 Termux / Git 客户端同步这个文件夹，应用本身不需要内置 Git）。
//!
//! 目录约定：配置存 appDataDir/folder-sync.json 的 { "dir": "..." }；
//! 快照文件固定为 <dir>/linguaway/backup.json 与 <dir>/linguaway/meta.json。
//! 不依赖 git2 / keyring / dialog，纯 std::fs，Android 上同样可用。

use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

const CFG_FILE: &str = "folder-sync.json";
const SUBDIR: &str = "linguaway";
const BACKUP_FILE: &str = "backup.json";
const META_FILE: &str = "meta.json";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSyncInfo {
    dir: String,
    configured: bool,
    backup_exists: bool,
    backup_bytes: u64,
    updated_at: Option<String>,
}

fn cfg_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("拿不到应用数据目录：{e}"))?
        .join(CFG_FILE))
}

fn read_dir(app: &AppHandle) -> Option<PathBuf> {
    let raw = fs::read_to_string(cfg_path(app).ok()?).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let d = v.get("dir")?.as_str()?.trim();
    if d.is_empty() {
        None
    } else {
        Some(PathBuf::from(d))
    }
}

fn snapshot_dir(dir: &Path) -> PathBuf {
    dir.join(SUBDIR)
}

fn info_of(dir: Option<&Path>) -> FolderSyncInfo {
    let Some(dir) = dir else {
        return FolderSyncInfo {
            dir: String::new(),
            configured: false,
            backup_exists: false,
            backup_bytes: 0,
            updated_at: None,
        };
    };
    let backup = snapshot_dir(dir).join(BACKUP_FILE);
    let meta = snapshot_dir(dir).join(META_FILE);
    let (backup_exists, backup_bytes, updated_at) = if backup.is_file() {
        let bytes = fs::metadata(&backup).map(|m| m.len()).unwrap_or(0);
        let updated_at = fs::read_to_string(&meta)
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
            .and_then(|v| v.get("updatedAt").and_then(|x| x.as_str()).map(str::to_owned));
        (true, bytes, updated_at)
    } else {
        (false, 0, None)
    };
    FolderSyncInfo {
        dir: dir.to_string_lossy().into_owned(),
        configured: true,
        backup_exists,
        backup_bytes,
        updated_at,
    }
}

/// 校验用户填的文件夹：绝对路径、不是盘符根、可创建、可写
fn validate_dir(dir: &Path) -> Result<PathBuf, String> {
    if !dir.is_absolute() {
        return Err("请填写完整路径的文件夹（如 D:\\LinguaWaySync 或 /sdcard/Documents/LinguaWaySync）".into());
    }
    if !dir.components().any(|c| matches!(c, Component::Normal(_))) {
        return Err("不能把盘符根目录当同步文件夹，请选一个具体的文件夹".into());
    }
    fs::create_dir_all(dir).map_err(|e| format!("建不了这个文件夹（检查权限 / 路径）：{e}"))?;
    let probe = dir.join(format!(".lw-write-{}", std::process::id()));
    fs::write(&probe, b"ok").map_err(|e| format!("这个文件夹不可写：{e}"))?;
    let _ = fs::remove_file(&probe);
    Ok(dir.to_path_buf())
}

#[tauri::command]
pub fn folder_sync_info(app: AppHandle) -> Result<FolderSyncInfo, String> {
    Ok(info_of(read_dir(&app).as_deref()))
}

/// 设置同步文件夹（dir = None / 空 表示取消配置）
#[tauri::command]
pub fn set_folder_sync_dir(app: AppHandle, dir: Option<String>) -> Result<FolderSyncInfo, String> {
    let chosen = dir.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let path = match chosen {
        None => {
            let _ = fs::remove_file(cfg_path(&app)?);
            return Ok(info_of(None));
        }
        Some(d) => validate_dir(Path::new(d))?,
    };
    let cfg = serde_json::json!({ "dir": path.to_string_lossy() });
    fs::write(cfg_path(&app)?, serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?)
        .map_err(|e| format!("保存同步目录配置失败：{e}"))?;
    Ok(info_of(Some(&path)))
}

/// 把当前学习数据快照写进文件夹（content 已是前端序列化/可选加密后的完整文本）
#[tauri::command]
pub fn write_folder_sync(app: AppHandle, content: String, meta: serde_json::Value) -> Result<FolderSyncInfo, String> {
    let dir = read_dir(&app).ok_or_else(|| "还没设置同步文件夹".to_string())?;
    let snap = snapshot_dir(&dir);
    fs::create_dir_all(&snap).map_err(|e| format!("建同步目录失败：{e}"))?;
    let tmp = snap.join(format!("{BACKUP_FILE}.tmp"));
    fs::write(&tmp, content.as_bytes()).map_err(|e| format!("写入快照失败：{e}"))?;
    fs::rename(&tmp, snap.join(BACKUP_FILE)).map_err(|e| format!("替换快照失败：{e}"))?;
    fs::write(
        snap.join(META_FILE),
        serde_json::to_string_pretty(&meta).map_err(|e| e.to_string())?,
    )
    .map_err(|e| format!("写入同步元信息失败：{e}"))?;
    Ok(info_of(Some(&dir)))
}

/// 从文件夹读回快照文本（前端按备份口令解密后导入）
#[tauri::command]
pub fn read_folder_sync(app: AppHandle) -> Result<String, String> {
    let dir = read_dir(&app).ok_or_else(|| "还没设置同步文件夹".to_string())?;
    let backup = snapshot_dir(&dir).join(BACKUP_FILE);
    fs::read_to_string(&backup).map_err(|e| format!("读取快照失败（文件不存在或字数超限）：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn tmp(tag: &str) -> PathBuf {
        let n = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let d = std::env::temp_dir().join(format!("lw-folder-sync-{tag}-{n}"));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn validate_dir_checks_absolute_and_writable() {
        assert!(validate_dir(Path::new("relative/dir")).is_err());
        let d = tmp("ok");
        assert!(validate_dir(&d).is_ok());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn info_of_reports_missing_backup() {
        let d = tmp("info");
        let i = info_of(Some(&d));
        assert!(i.configured);
        assert!(!i.backup_exists);
        assert_eq!(i.backup_bytes, 0);
        let _ = fs::remove_dir_all(&d);
    }
}
