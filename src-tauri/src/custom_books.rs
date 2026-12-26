//! 自定义词书（学习材料层）：存在用户资料库目录的 books/<id>.json，和内置只读词书分开，
//! 不进学习数据快照；想跨设备带自定义词书，把资料库目录设到同步盘即可。
//! 格式见 docs/资料格式与模板.md 与 templates/custom-book.template.json。

use std::fs;
use std::path::{Path, PathBuf};

use tauri::AppHandle;

use crate::{app_data, safe_rel};

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct CustomBookMeta {
    pub id: String,
    pub name: String,
    pub language: String,
    pub count: usize,
    pub updated_at: u64,
}

fn books_dir(app: &AppHandle) -> Result<PathBuf, String> {
    // 与 papers_dir 同一套：用户自选目录或默认 appDataDir/papers
    let cfg = app_data(app)?.join(crate::PAPERS_CFG);
    let custom = fs::read_to_string(&cfg)
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| v.get("dir").and_then(|d| d.as_str()).map(PathBuf::from))
        .filter(|p| p.is_absolute());
    let root = match custom {
        Some(d) => d,
        None => app_data(app)?.join(crate::PAPERS_SUBDIR),
    };
    let dir = root.join("books");
    fs::create_dir_all(&dir).map_err(|e| format!("建自定义词书目录失败：{e}"))?;
    Ok(dir)
}

fn check_id(id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || id.len() > 80 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("词书 id 只能用字母、数字、-、_（不超过 80 字符）".into());
    }
    safe_rel(&format!("books/{id}.json"))
}

fn book_path(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(books_dir(app)?.join(check_id(id)?))
}

fn meta_of(path: &Path, id: &str) -> CustomBookMeta {
    let text = fs::read_to_string(path).unwrap_or_default();
    let v: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
    let entries = v.get("entries").and_then(|e| e.as_array());
    CustomBookMeta {
        id: id.to_string(),
        name: v.get("name").and_then(|x| x.as_str()).unwrap_or(id).to_string(),
        language: v.get("language").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        count: entries.map(|e| e.len()).unwrap_or(0),
        updated_at: fs::metadata(path).and_then(|m| m.modified()).ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs()).unwrap_or(0),
    }
}

#[tauri::command]
pub fn custom_books_list(app: AppHandle) -> Result<Vec<CustomBookMeta>, String> {
    let dir = books_dir(&app)?;
    let mut out = Vec::new();
    for e in fs::read_dir(&dir).map_err(|e| format!("读自定义词书目录失败：{e}"))? {
        let e = e.map_err(|e| e.to_string())?;
        let p = e.path();
        if p.is_file() && p.extension().and_then(|x| x.to_str()) == Some("json") {
            if let Some(id) = p.file_stem().and_then(|x| x.to_str()) {
                if check_id(id).is_ok() {
                    out.push(meta_of(&p, id));
                }
            }
        }
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(out)
}

#[tauri::command]
pub fn custom_books_read(app: AppHandle, id: String) -> Result<serde_json::Value, String> {
    let p = book_path(&app, &id)?;
    let text = fs::read_to_string(&p).map_err(|e| format!("读词书失败：{e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("词书不是合法 JSON：{e}"))
}

#[tauri::command]
pub fn custom_books_write(app: AppHandle, id: String, data: serde_json::Value) -> Result<CustomBookMeta, String> {
    let p = book_path(&app, &id)?;
    let text = serde_json::to_string_pretty(&data).map_err(|e| format!("序列化失败：{e}"))?;
    fs::write(&p, text).map_err(|e| format!("写词书失败：{e}"))?;
    Ok(meta_of(&p, &id))
}

#[tauri::command]
pub fn custom_books_delete(app: AppHandle, id: String) -> Result<(), String> {
    let p = book_path(&app, &id)?;
    if p.is_file() {
        fs::remove_file(&p).map_err(|e| format!("删除词书失败：{e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn tmp(tag: &str) -> PathBuf {
        let n = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let d = std::env::temp_dir().join(format!("linguaway-books-test-{tag}-{n}"));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn check_id_rejects_traversal() {
        assert!(check_id("my_book-1").is_ok());
        assert!(check_id("../evil").is_err());
        assert!(check_id("a/b").is_err());
        assert!(check_id("").is_err());
    }
}
