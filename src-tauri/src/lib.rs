mod git_backup;

use std::fs;
use std::path::{Component, Path, PathBuf};

use tauri::{AppHandle, Manager};

/// 用户资料库（appDataDir/papers）：安装版里用户自己导入的试卷放这里，
/// 和安装包里内置的 public/papers 分开存放；内置目录只读，卸载/升级不碰这里。
const PAPERS_SUBDIR: &str = "papers";
/// 单个资源文件上限（误选超大文件时直接拒绝）
const MAX_ASSET_BYTES: u64 = 200 * 1024 * 1024;

fn papers_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("拿不到应用数据目录：{e}"))?
        .join(PAPERS_SUBDIR);
    fs::create_dir_all(&dir).map_err(|e| format!("建资料库目录失败：{e}"))?;
    Ok(dir)
}

/// 只接受普通相对路径（a/b/c.json），拒绝绝对路径、`..`、盘符，防止越出资料库目录
fn safe_rel(rel: &str) -> Result<PathBuf, String> {
    let rel = rel.trim().trim_start_matches('/');
    if rel.is_empty() {
        return Err("路径为空".into());
    }
    let p = Path::new(rel);
    if p.is_absolute() {
        return Err("不允许绝对路径".into());
    }
    for c in p.components() {
        match c {
            Component::Normal(_) => {}
            _ => return Err("路径里不允许 . / .. 之类".into()),
        }
    }
    Ok(p.to_path_buf())
}

/// 用户资料库目录（界面里显示「资料库位置」用）
#[tauri::command]
fn user_papers_dir(app: AppHandle) -> Result<String, String> {
    Ok(papers_dir(&app)?.to_string_lossy().into_owned())
}

/// 读资料库里一个文件（前端 fetch `/papers/...` 拿不到内置文件时回落调这里）→ 原始字节
#[tauri::command]
fn read_user_asset(app: AppHandle, rel: String) -> Result<tauri::ipc::Response, String> {
    let root = papers_dir(&app)?;
    let path = root.join(safe_rel(&rel)?);
    let meta = fs::metadata(&path).map_err(|_| format!("资料库里没有：{rel}"))?;
    if !meta.is_file() {
        return Err(format!("不是文件：{rel}"));
    }
    if meta.len() > MAX_ASSET_BYTES {
        return Err("文件超过 200MB，拒绝读取".into());
    }
    let bytes = fs::read(&path).map_err(|e| format!("读文件失败：{e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// 资料库里有哪些试卷 JSON（顶层 *.json，不含 index.json）。前端拿文件名后再去 fetch 读内容拼目录
#[tauri::command]
fn list_user_papers(app: AppHandle) -> Result<Vec<String>, String> {
    let root = papers_dir(&app)?;
    let mut names = Vec::new();
    for entry in fs::read_dir(&root).map_err(|e| format!("读资料库目录失败：{e}"))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if name.ends_with(".json") && name != "index.json" && !name.ends_with(".words.json") {
                names.push(name.to_string());
            }
        }
    }
    names.sort();
    Ok(names)
}

#[derive(serde::Serialize, Default)]
struct ImportSummary {
    imported: Vec<ImportedPaper>,
    errors: Vec<String>,
    notes: Vec<String>,
}

#[derive(serde::Serialize)]
struct ImportedPaper {
    id: String,
    title: String,
}

/// 把一份试卷 JSON 里引用的文件（/papers/...）从原目录拷进资料库
fn copy_referenced(src_dir: &Path, root: &Path, url: &str, what: &str) -> Result<bool, String> {
    if url.is_empty() {
        return Ok(false);
    }
    let path = url.split('?').next().unwrap_or(url);
    let Some(rel) = path.strip_prefix("/papers/") else {
        return Ok(false); // 不是内置路径约定（比如 http 外链），不处理
    };
    let rel = safe_rel(rel)?;
    let file_name = rel
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("{what} 路径不对：{url}"))?;
    // 约定：源文件与试卷 JSON 放在同一目录，文件名相同
    let from = src_dir.join(file_name);
    if !from.is_file() {
        return Err(format!("{what} 缺少同目录文件 {file_name}（{url}）"));
    }
    let to = root.join(&rel);
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("建目录失败：{e}"))?;
    }
    fs::copy(&from, &to).map_err(|e| format!("拷贝 {file_name} 失败：{e}"))?;
    Ok(true)
}

fn import_one_json(src: &Path, root: &Path, summary: &mut ImportSummary) -> Result<(), String> {
    let text = fs::read_to_string(src).map_err(|e| format!("读 {} 失败：{e}", src.display()))?;
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| format!("不是合法 JSON：{e}"))?;
    let id = v
        .get("id")
        .and_then(|x| x.as_str())
        .ok_or_else(|| "缺少 id".to_string())?
        .to_string();
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
    if stem != id {
        return Err(format!("文件名（{stem}.json）和里面的 id（{id}）不一致，请改成 {id}.json"));
    }
    if !v.get("sections").map(|s| s.is_array()).unwrap_or(false) {
        return Err("缺少 sections 数组，不像试卷 JSON".into());
    }
    safe_rel(&format!("{id}.json"))?;

    let src_dir = src.parent().unwrap_or_else(|| Path::new("."));
    let mut missing = Vec::new();
    if let Some(pdf) = v.get("pdf") {
        for (key, what) in [("src", "原卷 PDF"), ("words", "词框 words.json")] {
            if let Some(url) = pdf.get(key).and_then(|x| x.as_str()) {
                if let Err(e) = copy_referenced(src_dir, root, url, what) {
                    missing.push(e);
                }
            }
        }
    }
    if let Some(audio) = v.get("audio") {
        if let Some(url) = audio.get("src").and_then(|x| x.as_str()) {
            if let Err(e) = copy_referenced(src_dir, root, url, "听力音频") {
                summary.notes.push(format!("{id}：{e}（试卷照常导入，只是没有音频）"));
            }
        }
    }
    if !missing.is_empty() {
        // 缺卷面文件：不导入这份 JSON，原因合成一条返回（调用方统一记进 errors）
        return Err(format!("缺少同目录的卷面文件 —— {}", missing.join("；")));
    }

    let to = root.join(format!("{id}.json"));
    fs::copy(src, &to).map_err(|e| format!("写 {} 失败：{e}", to.display()))?;
    let title = v.get("title").and_then(|x| x.as_str()).unwrap_or(&id).to_string();
    summary.imported.push(ImportedPaper { id, title });
    Ok(())
}

fn import_one(path: &Path, root: &Path, summary: &mut ImportSummary) {
    if path.is_dir() {
        let Ok(rd) = fs::read_dir(path) else {
            summary.errors.push(format!("读不了目录：{}", path.display()));
            return;
        };
        let mut n = 0;
        for e in rd.flatten() {
            let p = e.path();
            if p.is_file() && p.extension().and_then(|x| x.to_str()) == Some("json") {
                let fname = p.file_name().and_then(|x| x.to_str()).unwrap_or("");
                if fname == "index.json" || fname.ends_with(".words.json") {
                    continue; // 目录索引和卷面词框不是试卷
                }
                if let Err(err) = import_one_json(&p, root, summary) {
                    summary.errors.push(format!("{}：{err}", p.display()));
                } else {
                    n += 1;
                }
            }
        }
        if n == 0 && summary.errors.is_empty() {
            summary.errors.push(format!("目录里没有试卷 JSON：{}", path.display()));
        }
        return;
    }
    let ext = path.extension().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "json" => {
            if let Err(e) = import_one_json(path, root, summary) {
                summary.errors.push(format!("{}：{e}", path.display()));
            }
        }
        "pdf" => {
            // 选的是 PDF：要求旁边有同名 .json 试卷文件，再按 JSON 的路子导
            let json = path.with_extension("json");
            if json.is_file() {
                if let Err(e) = import_one_json(&json, root, summary) {
                    summary.errors.push(format!("{}：{e}", json.display()));
                }
            } else {
                summary.errors.push(format!(
                    "{}：PDF 旁边要有一份同名的 .json 试卷文件（{}）",
                    path.display(),
                    json.file_name().and_then(|x| x.to_str()).unwrap_or("同名.json")
                ));
            }
        }
        _ => summary.errors.push(format!("{}：只支持导入 .json / .pdf / 文件夹", path.display())),
    }
}

/// 导入用户自己的试卷：路径可以是 JSON、PDF（旁边要有同名 JSON）、或文件夹。逐个导入，失败的放进 errors 不影响别的
#[tauri::command]
fn import_user_papers(app: AppHandle, paths: Vec<String>) -> Result<ImportSummary, String> {
    let root = papers_dir(&app)?;
    let mut summary = ImportSummary::default();
    if paths.is_empty() {
        summary.errors.push("没有选择文件".into());
        return Ok(summary);
    }
    for p in paths {
        import_one(Path::new(&p), &root, &mut summary);
    }
    Ok(summary)
}

/// 删掉用户自己导入的一套试卷（JSON + 它引用的卷面文件）。内置试卷删不到（只动资料库目录）
#[tauri::command]
fn remove_user_paper(app: AppHandle, id: String) -> Result<(), String> {
    safe_rel(&format!("{id}.json"))?;
    let root = papers_dir(&app)?;
    let json_path = root.join(format!("{id}.json"));
    if let Ok(text) = fs::read_to_string(&json_path) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            let mut rels: Vec<String> = Vec::new();
            if let Some(pdf) = v.get("pdf") {
                for key in ["src", "words"] {
                    if let Some(url) = pdf.get(key).and_then(|x| x.as_str()) {
                        if let Some(rel) = url.split('?').next().unwrap_or(url).strip_prefix("/papers/") {
                            rels.push(rel.to_string());
                        }
                    }
                }
            }
            if let Some(url) = v.get("audio").and_then(|a| a.get("src")).and_then(|x| x.as_str()) {
                if let Some(rel) = url.split('?').next().unwrap_or(url).strip_prefix("/papers/") {
                    rels.push(rel.to_string());
                }
            }
            for rel in rels {
                if let Ok(rel) = safe_rel(&rel) {
                    let target = root.join(rel);
                    if target.is_file() {
                        let _ = fs::remove_file(target);
                    }
                }
            }
        }
    }
    if json_path.is_file() {
        fs::remove_file(&json_path).map_err(|e| format!("删除失败：{e}"))?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            user_papers_dir,
            read_user_asset,
            list_user_papers,
            import_user_papers,
            remove_user_paper,
            git_backup::git_backup_config,
            git_backup::git_backup_set_config,
            git_backup::git_backup_get_passphrase,
            git_backup::git_backup_sync,
            git_backup::git_backup_list,
            git_backup::git_backup_read
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn tmp(tag: &str) -> PathBuf {
        let n = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let d = std::env::temp_dir().join(format!("yuzhidao-test-{tag}-{n}"));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn safe_rel_keeps_paths_inside_library() {
        assert!(safe_rel("a/b.json").is_ok());
        assert!(safe_rel("ok.json").is_ok());
        // 前导斜杠当相对路径处理，逃不出去
        assert_eq!(safe_rel("/ok.json").unwrap(), PathBuf::from("ok.json"));
        // 上跳、绝对路径、空路径都拒绝
        assert!(safe_rel("../secret.txt").is_err());
        assert!(safe_rel("a/../../b.json").is_err());
        assert!(safe_rel("").is_err());
        #[cfg(windows)]
        assert!(safe_rel(r"C:\Windows\win.ini").is_err());
    }

    fn write_paper(dir: &Path, id: &str, with_pdf: bool) {
        fs::write(
            dir.join(format!("{id}.json")),
            format!(
                r#"{{"id":"{id}","exam":"jlpt-n3","year":2026,"title":"测试卷","pdf":{{"src":"/papers/pdf/{id}.pdf","words":"/papers/pdf/{id}.words.json"}},"sections":[]}}"#
            ),
        )
        .unwrap();
        if with_pdf {
            fs::write(dir.join(format!("{id}.pdf")), b"%PDF-1.4 fake").unwrap();
            fs::write(dir.join(format!("{id}.words.json")), b"{\"pages\":[]}").unwrap();
        }
    }

    #[test]
    fn import_one_json_copies_paper_and_its_assets() {
        let src = tmp("src");
        let root = tmp("root");
        write_paper(&src, "my-jlpt", true);

        let mut s = ImportSummary::default();
        import_one_json(&src.join("my-jlpt.json"), &root, &mut s).unwrap();
        assert_eq!(s.imported.len(), 1);
        assert_eq!(s.imported[0].id, "my-jlpt");
        assert!(root.join("my-jlpt.json").is_file());
        assert!(root.join("pdf/my-jlpt.pdf").is_file());
        assert!(root.join("pdf/my-jlpt.words.json").is_file());

        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn import_one_json_fails_cleanly_when_assets_missing() {
        let src = tmp("src2");
        let root = tmp("root2");
        write_paper(&src, "broken", false);

        let mut s = ImportSummary::default();
        import_one(&src.join("broken.pdf"), &root, &mut s); // 选 PDF 但没有同名 JSON → 报错
        let mut s2 = ImportSummary::default();
        import_one(&src.join("broken.json"), &root, &mut s2); // 缺 PDF / 词框 → 报错，不写坏文件
        assert!(s.errors.len() == 1);
        assert!(!s2.errors.is_empty());
        assert!(s2.imported.is_empty());
        assert!(!root.join("broken.json").exists());

        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn import_folder_skips_index_and_bad_id() {
        let src = tmp("src3");
        let root = tmp("root3");
        write_paper(&src, "good-one", true);
        fs::write(src.join("index.json"), b"[]").unwrap();
        fs::write(src.join("wrong-name.json"), br#"{"id":"other","exam":"jlpt-n3","year":1,"title":"x","sections":[]}"#).unwrap();

        let mut s = ImportSummary::default();
        import_one(&src, &root, &mut s);
        assert_eq!(s.imported.len(), 1);
        assert_eq!(s.imported[0].id, "good-one");
        assert_eq!(s.errors.len(), 1);

        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&root);
    }
}