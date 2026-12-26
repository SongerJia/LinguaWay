mod folder_sync;
#[cfg(desktop)]
mod git_backup;

use std::fs;
use std::path::{Component, Path, PathBuf};

use tauri::{AppHandle, Manager};

/// 用户资料库默认目录（appDataDir/papers）：安装版里用户自己导入的试卷放这里，
/// 和安装包里内置的 public/papers 分开存放；内置目录只读，卸载/升级不碰这里。
/// 用户可以在设置里换目录（记在 appDataDir/papers-config.json 的 dir 字段）。
const PAPERS_SUBDIR: &str = "papers";
const PAPERS_CFG: &str = "papers-config.json";
/// 单个资源文件上限（误选超大文件时直接拒绝）
const MAX_ASSET_BYTES: u64 = 200 * 1024 * 1024;

fn app_data(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| format!("拿不到应用数据目录：{e}"))
}

fn default_papers_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data(app)?.join(PAPERS_SUBDIR))
}

/// 用户在设置里自己选的资料库目录（没有 / 不是绝对路径就当没设置）
fn custom_papers_dir(app: &AppHandle) -> Option<PathBuf> {
    let text = fs::read_to_string(app_data(app).ok()?.join(PAPERS_CFG)).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    let s = v.get("dir")?.as_str()?.trim().to_string();
    if s.is_empty() {
        return None;
    }
    let p = PathBuf::from(s);
    if p.is_absolute() {
        Some(p)
    } else {
        None
    }
}

fn papers_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = match custom_papers_dir(app) {
        Some(d) => d,
        None => default_papers_dir(app)?,
    };
    fs::create_dir_all(&dir).map_err(|e| format!("建资料库目录失败：{e}"))?;
    Ok(dir)
}

/// 目录里有多少文件、总字节（递归）
fn dir_stats(dir: &Path) -> (u64, u64) {
    let mut files = 0u64;
    let mut bytes = 0u64;
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                let (f, b) = dir_stats(&p);
                files += f;
                bytes += b;
            } else if let Ok(m) = e.metadata() {
                files += 1;
                bytes += m.len();
            }
        }
    }
    (files, bytes)
}

/// 把旧资料库的文件复制到新目录（同名覆盖），返回复制的文件数
fn copy_dir_all(src: &Path, dst: &Path) -> Result<u64, String> {
    fs::create_dir_all(dst).map_err(|e| format!("建新资料库目录失败：{e}"))?;
    let mut n = 0u64;
    for e in fs::read_dir(src).map_err(|e| format!("读旧资料库目录失败：{e}"))?.flatten() {
        let p = e.path();
        let to = dst.join(e.file_name());
        if p.is_dir() {
            n += copy_dir_all(&p, &to)?;
        } else if p.is_file() {
            fs::copy(&p, &to).map_err(|e| format!("复制 {} 失败：{e}", p.display()))?;
            n += 1;
        }
    }
    Ok(n)
}

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PapersDirInfo {
    current: String,
    default_dir: String,
    custom: bool,
    files: u64,
    bytes: u64,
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

fn papers_dir_info_of(app: &AppHandle) -> Result<PapersDirInfo, String> {
    let def = default_papers_dir(app)?;
    let cur = papers_dir(app)?;
    let (files, bytes) = dir_stats(&cur);
    Ok(PapersDirInfo {
        custom: cur != def,
        current: cur.to_string_lossy().into_owned(),
        default_dir: def.to_string_lossy().into_owned(),
        files,
        bytes,
    })
}

/// 资料库目录信息：当前 / 默认 / 是否自定义 / 文件数 / 字节数
#[tauri::command]
fn papers_dir_info(app: AppHandle) -> Result<PapersDirInfo, String> {
    papers_dir_info_of(&app)
}

/// 设置资料库目录（dir = None 恢复默认）。切换时把旧目录里的文件复制到新目录（同名覆盖）。
/// 返回新目录的信息；校验：必须是绝对路径、不能是盘符根目录、可创建、可写。
#[tauri::command]
fn set_papers_dir(app: AppHandle, dir: Option<String>) -> Result<PapersDirInfo, String> {
    let old = papers_dir(&app)?;
    let cfg_path = app_data(&app)?.join(PAPERS_CFG);
    let chosen = dir.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(PathBuf::from);
    let new_dir = match chosen.as_ref() {
        None => default_papers_dir(&app)?, // 恢复默认
        Some(p) => {
            if !p.is_absolute() {
                return Err("请选择一个完整路径的文件夹".into());
            }
            // 盘符根（C:\）或 / 不要当资料库：至少要有一个真正的文件夹名
            if !p.components().any(|c| matches!(c, Component::Normal(_))) {
                return Err("不能把盘符根目录当资料库，请选一个具体的文件夹（例如 D:\\LinguaWay资料库）".into());
            }
            fs::create_dir_all(p).map_err(|e| format!("建不了这个文件夹（检查权限 / 磁盘）：{e}"))?;
            let probe = p.join(".yz-write-test");
            fs::write(&probe, b"ok").map_err(|e| format!("这个文件夹不可写：{e}"))?;
            let _ = fs::remove_file(&probe);
            p.clone()
        }
    };
    fs::create_dir_all(&new_dir).map_err(|e| format!("建资料库目录失败：{e}"))?;
    if old != new_dir && old.is_dir() {
        copy_dir_all(&old, &new_dir).map_err(|e| format!("搬移资料库里已有的文件失败（已取消切换）：{e}"))?;
    }
    match chosen {
        Some(p) => {
            let text = serde_json::json!({ "dir": p.to_string_lossy() }).to_string();
            fs::write(&cfg_path, text).map_err(|e| format!("保存资料库配置失败：{e}"))?;
        }
        None => {
            let _ = fs::remove_file(&cfg_path);
        }
    }
    papers_dir_info_of(&app)
}

/// 用系统文件管理器打开资料库目录（Windows 资源管理器 / macOS Finder / Linux xdg-open）
#[tauri::command]
fn open_papers_dir(app: AppHandle) -> Result<(), String> {
    let dir = papers_dir(&app)?;
    #[cfg(target_os = "windows")]
    let mut cmd = std::process::Command::new("explorer");
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("open");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = std::process::Command::new("xdg-open");
    cmd.arg(dir.as_os_str()).spawn().map_err(|e| format!("打开目录失败：{e}"))?;
    Ok(())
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

/// 从前端 <input type="file"> 传来的文件内容导入（移动端 / 无文件对话框场景）。
/// 先落到临时目录，再走与磁盘路径完全相同的 import_one 校验；无论成功失败都清理临时目录。
#[derive(serde::Deserialize)]
struct UploadedFile {
    name: String,
    data: Vec<u8>,
}

#[tauri::command]
fn import_user_paper_files(app: AppHandle, files: Vec<UploadedFile>) -> Result<ImportSummary, String> {
    let root = papers_dir(&app)?;
    let mut summary = ImportSummary::default();
    if files.is_empty() {
        summary.errors.push("没有选择文件".into());
        return Ok(summary);
    }
    let tmp = app_data(&app)?.join(format!("_import_tmp_{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).map_err(|e| format!("建临时导入目录失败：{e}"))?;
    let mut paths: Vec<PathBuf> = Vec::new();
    for f in files {
        let name = Path::new(&f.name)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        if name.is_empty() || name.starts_with('.') {
            summary.errors.push(format!("文件名不合法：{}", f.name));
            continue;
        }
        let p = tmp.join(&name);
        if fs::write(&p, &f.data).is_err() {
            summary.errors.push(format!("写入临时文件失败：{name}"));
            continue;
        }
        paths.push(p);
    }
    for p in &paths {
        import_one(p, &root, &mut summary);
    }
    let _ = fs::remove_dir_all(&tmp);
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

/// 从试卷 JSON 里抽出它引用的所有 /papers/... 相对路径（卷面 PDF、词框、音频）
fn paper_refs(v: &serde_json::Value) -> Vec<String> {
    let mut out = Vec::new();
    for key in ["src", "words"] {
        if let Some(url) = v.get("pdf").and_then(|p| p.get(key)).and_then(|x| x.as_str()) {
            if let Some(rel) = url.split('?').next().unwrap_or(url).strip_prefix("/papers/") {
                out.push(rel.to_string());
            }
        }
    }
    if let Some(url) = v.get("audio").and_then(|a| a.get("src")).and_then(|x| x.as_str()) {
        if let Some(rel) = url.split('?').next().unwrap_or(url).strip_prefix("/papers/") {
            out.push(rel.to_string());
        }
    }
    out
}

#[derive(serde::Serialize, Default)]
struct LibraryReport {
    files: u64,
    bytes: u64,
    papers: u64,
    issues: Vec<String>,
    orphans: u64,
    orphan_bytes: u64,
}

fn collect_files(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(root) else { return out };
    for e in entries.flatten() {
        let p = e.path();
        if p.is_dir() {
            out.extend(collect_files(&p));
        } else if p.is_file() {
            out.push(p);
        }
    }
    out
}

fn rel_of(root: &Path, p: &Path) -> String {
    p.strip_prefix(root).unwrap_or(p).to_string_lossy().replace('\\', "/")
}

/// 扫描资料库：文件数/占用/试卷数、缺卷面文件的试卷、以及不被任何试卷引用的孤立文件
#[tauri::command]
fn user_papers_report(app: AppHandle) -> Result<LibraryReport, String> {
    let root = papers_dir(&app)?;
    let all = collect_files(&root);
    let mut rep = LibraryReport { files: all.len() as u64, ..Default::default() };
    let mut referenced = std::collections::HashSet::new();
    for p in &all {
        rep.bytes += fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    }
    for p in &all {
        let rel = rel_of(&root, p);
        if !rel.ends_with(".json") || rel == "index.json" || rel.ends_with(".words.json") { continue; }
        let Ok(text) = fs::read_to_string(p) else { continue };
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else {
            rep.issues.push(format!("{rel}：JSON 格式损坏"));
            continue;
        };
        if v.get("id").and_then(|x| x.as_str()) != Some(p.file_stem().and_then(|x| x.to_str()).unwrap_or("")) {
            rep.issues.push(format!("{rel}：文件名的 id 与 JSON 里的 id 不一致"));
        }
        rep.papers += 1;
        referenced.insert(rel.clone());
        for r in paper_refs(&v) {
            if let Ok(safe) = safe_rel(&r) {
                let s = safe.to_string_lossy().replace('\\', "/");
                referenced.insert(s.clone());
                if !root.join(&safe).is_file() {
                    rep.issues.push(format!("{rel}：缺少引用的资源 {s}"));
                }
            }
        }
    }
    for p in &all {
        let rel = rel_of(&root, p);
        if !referenced.contains(&rel) {
            rep.orphans += 1;
            rep.orphan_bytes += fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        }
    }
    Ok(rep)
}

/// 清理资料库里不被任何试卷 JSON 引用的孤立文件（如删除试卷后残留的 PDF / 词框 / 音频）
#[tauri::command]
fn cleanup_user_papers(app: AppHandle) -> Result<(u64, u64), String> {
    let root = papers_dir(&app)?;
    let all = collect_files(&root);
    let mut referenced = std::collections::HashSet::new();
    for p in &all {
        let rel = rel_of(&root, p);
        if !rel.ends_with(".json") || rel == "index.json" || rel.ends_with(".words.json") { continue; }
        if let Ok(text) = fs::read_to_string(p) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                referenced.insert(rel);
                for r in paper_refs(&v) {
                    if let Ok(safe) = safe_rel(&r) {
                        referenced.insert(safe.to_string_lossy().replace('\\', "/"));
                    }
                }
            }
        }
    }
    let mut deleted = 0u64;
    let mut bytes = 0u64;
    for p in all {
        let rel = rel_of(&root, &p);
        if !referenced.contains(&rel) {
            bytes += fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            if fs::remove_file(p).is_ok() { deleted += 1; }
        }
    }
    Ok((deleted, bytes))
}

/// 前端据此隐藏桌面专属入口（Git 云备份 / 检查更新 / 选择资料库目录）
#[tauri::command]
fn app_platform() -> String {
    std::env::consts::OS.to_string()
}

/// 改为新 identifier（com.songerjia.linguaway）后首次启动时，把旧 com.songerjia.cetpath
/// 的 appData 一次性拷过来，避免老用户的学习数据、资料库与 Git 备份配置"消失"。
#[cfg(desktop)]
fn migrate_legacy_appdata(app: &AppHandle) {
    let Ok(new_dir) = app.path().app_data_dir() else { return };
    if new_dir.exists() {
        return;
    }
    let Ok(appdata) = std::env::var("APPDATA") else { return };
    let old_dir = Path::new(&appdata).join("com.songerjia.cetpath");
    if !old_dir.is_dir() {
        return;
    }
    fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
        fs::create_dir_all(to)?;
        for e in fs::read_dir(from)? {
            let e = e?;
            let src = e.path();
            let dst = to.join(e.file_name());
            if src.is_dir() {
                copy_dir(&src, &dst)?;
            } else {
                fs::copy(&src, &dst)?;
            }
        }
        Ok(())
    }
    if let Err(e) = copy_dir(&old_dir, &new_dir) {
        eprintln!("迁移旧应用数据失败：{e}");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();
    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }))
            .plugin(tauri_plugin_window_state::Builder::default().build())
            .plugin(tauri_plugin_dialog::init())
            // 自动更新（设置页「检查更新」）：插件读 latest.json → 下载安装 → process 插件重启
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init());
    }
    builder
        .setup(|app| {
            #[cfg(desktop)]
            migrate_legacy_appdata(app.handle());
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
            app_platform,
            folder_sync::folder_sync_info,
            folder_sync::set_folder_sync_dir,
            folder_sync::write_folder_sync,
            folder_sync::read_folder_sync,
            user_papers_dir,
            papers_dir_info,
            set_papers_dir,
            open_papers_dir,
            read_user_asset,
            list_user_papers,
            import_user_papers,
            import_user_paper_files,
            remove_user_paper,
            user_papers_report,
            cleanup_user_papers,
            #[cfg(desktop)]
            git_backup::git_backup_config,
            #[cfg(desktop)]
            git_backup::git_backup_set_config,
            #[cfg(desktop)]
            git_backup::git_backup_get_passphrase,
            #[cfg(desktop)]
            git_backup::git_backup_sync,
            #[cfg(desktop)]
            git_backup::git_backup_list,
            #[cfg(desktop)]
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
        let d = std::env::temp_dir().join(format!("linguaway-test-{tag}-{n}"));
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
    fn library_report_and_cleanup_remove_only_orphans() {
        let root = tmp("lib-report");
        fs::create_dir_all(root.join("pdf")).unwrap();
        fs::write(
            root.join("ok.json"),
            r#"{"id":"ok","exam":"jlpt-n3","title":"好卷","pdf":{"src":"/papers/pdf/ok.pdf","words":"/papers/pdf/ok.words.json"},"sections":[]}"#,
        ).unwrap();
        fs::write(root.join("pdf/ok.pdf"), b"%PDF-1.4").unwrap();
        fs::write(root.join("pdf/ok.words.json"), b"{\"pages\":[]}").unwrap();
        fs::write(root.join("pdf/orphan.pdf"), b"%PDF-1.4 orphan").unwrap();

        // 通过纯函数口径核查引用集合与孤立文件
        let all = collect_files(&root);
        let v: serde_json::Value = serde_json::from_str(&fs::read_to_string(root.join("ok.json")).unwrap()).unwrap();
        let refs = paper_refs(&v);
        assert!(refs.contains(&"pdf/ok.pdf".to_string()));
        assert!(refs.contains(&"pdf/ok.words.json".to_string()));
        let orphans: Vec<String> = all.iter().map(|p| rel_of(&root, p)).filter(|r| !refs.contains(r) && r != "ok.json").collect();
        assert_eq!(orphans, vec!["pdf/orphan.pdf".to_string()]);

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