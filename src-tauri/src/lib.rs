// Torinoko PDF - native side (Tauri 2).
// Responsibilities: local file I/O (atomic saves), settings, file search, Windows font lookup,
// and calling the bundled qpdf executable for encryption/decryption/compression/repair.
// No network access is performed anywhere in this file.

use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};

const MAX_FILE: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB
static COUNTER: AtomicU64 = AtomicU64::new(0);

struct StartupFiles(Mutex<Vec<String>>);

// ------------------------------------------------------------------ helpers

fn io_msg(e: &std::io::Error, path: &Path) -> String {
    let p = path.display();
    match e.raw_os_error() {
        Some(112) | Some(39) | Some(28) => {
            return format!("ディスクの空き容量が不足しています: {p}")
        }
        Some(32) | Some(33) => return format!("ファイルが他のアプリで使用中です: {p}"),
        _ => {}
    }
    match e.kind() {
        ErrorKind::NotFound => format!("ファイルまたはフォルダが見つかりません: {p}"),
        ErrorKind::PermissionDenied => {
            format!("アクセスが拒否されました（書き込み権限がない可能性があります）: {p}")
        }
        _ => format!("ファイル操作に失敗しました: {p} ({e})"),
    }
}

fn unique_suffix() -> String {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let t = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{}-{}-{}", std::process::id(), t, n)
}

/// Writes data to `path` atomically: temp file in the same folder, fsync, then rename.
/// The original file is untouched if anything fails (e.g. disk full).
fn atomic_write(path: &Path, data: &[u8]) -> Result<(), String> {
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "保存先のフォルダが不正です".to_string())?;
    if !dir.is_dir() {
        return Err(format!("保存先のフォルダが存在しません: {}", dir.display()));
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let tmp = dir.join(format!(".{}.{}.tmp", name, unique_suffix()));
    let result = (|| -> std::io::Result<()> {
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)?;
        Ok(())
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(&tmp);
        return Err(io_msg(&e, path));
    }
    Ok(())
}

fn header(req: &Request<'_>, key: &str) -> Option<String> {
    req.headers()
        .get(key)
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn body_bytes(req: &Request<'_>) -> Result<Vec<u8>, String> {
    match req.body() {
        InvokeBody::Raw(b) => Ok(b.clone()),
        _ => Err("データ形式が不正です".into()),
    }
}

fn app_temp_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("一時フォルダを取得できません: {e}"))?
        .join("tmp");
    fs::create_dir_all(&base).map_err(|e| io_msg(&e, &base))?;
    Ok(base)
}

/// Temp file that is removed when dropped.
struct TempFile(PathBuf);
impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn temp_file(app: &AppHandle, ext: &str) -> Result<TempFile, String> {
    Ok(TempFile(app_temp_dir(app)?.join(format!(
        "op-{}.{}",
        unique_suffix(),
        ext
    ))))
}

fn cleanup_temp(app: &AppHandle) {
    if let Ok(dir) = app_temp_dir(app) {
        if let Ok(rd) = fs::read_dir(&dir) {
            for e in rd.flatten() {
                let old = e
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.elapsed().ok())
                    .map(|d| d > Duration::from_secs(3600))
                    .unwrap_or(true);
                if old {
                    let _ = fs::remove_file(e.path());
                }
            }
        }
    }
}

// ------------------------------------------------------------------ file commands

#[tauri::command]
async fn read_file(path: String) -> Result<Response, String> {
    let p = PathBuf::from(&path);
    let meta = fs::metadata(&p).map_err(|e| io_msg(&e, &p))?;
    if !meta.is_file() {
        return Err(format!("ファイルではありません: {path}"));
    }
    if meta.len() > MAX_FILE {
        return Err("2GBを超えるファイルは開けません".into());
    }
    let data = fs::read(&p).map_err(|e| io_msg(&e, &p))?;
    Ok(Response::new(data))
}

#[tauri::command]
async fn write_file(request: Request<'_>) -> Result<(), String> {
    let path = header(&request, "x-path").ok_or("保存先が指定されていません")?;
    let data = body_bytes(&request)?;
    atomic_write(Path::new(&path), &data)
}

#[derive(Serialize)]
struct FileStat {
    exists: bool,
    is_file: bool,
    size: u64,
    modified: u64,
    readonly: bool,
}

#[tauri::command]
async fn file_stat(path: String) -> Result<FileStat, String> {
    match fs::metadata(&path) {
        Ok(m) => Ok(FileStat {
            exists: true,
            is_file: m.is_file(),
            size: m.len(),
            modified: m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
            readonly: m.permissions().readonly(),
        }),
        Err(_) => Ok(FileStat {
            exists: false,
            is_file: false,
            size: 0,
            modified: 0,
            readonly: false,
        }),
    }
}

#[tauri::command]
async fn search_files(
    dir: String,
    query: String,
    max_results: Option<usize>,
    max_depth: Option<usize>,
) -> Result<Vec<String>, String> {
    let root = PathBuf::from(&dir);
    if !root.is_dir() {
        return Err(format!("フォルダが見つかりません: {dir}"));
    }
    let q = query.to_lowercase();
    let max = max_results.unwrap_or(500).min(5000);
    let depth = max_depth.unwrap_or(6).min(20);
    let mut out = Vec::new();
    let mut stack = vec![(root, 0usize)];
    let mut visited = 0usize;
    while let Some((d, lv)) = stack.pop() {
        let rd = match fs::read_dir(&d) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for e in rd.flatten() {
            visited += 1;
            if visited > 200_000 || out.len() >= max {
                return Ok(out);
            }
            let ft = match e.file_type() {
                Ok(f) => f,
                Err(_) => continue,
            };
            if ft.is_symlink() {
                continue;
            }
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || name.starts_with('$') {
                continue;
            }
            if ft.is_dir() {
                if lv < depth && !matches!(name.as_str(), "node_modules" | "Windows" | "AppData") {
                    stack.push((e.path(), lv + 1));
                }
            } else if name.to_lowercase().ends_with(".pdf")
                && (q.is_empty() || name.to_lowercase().contains(&q))
            {
                out.push(e.path().to_string_lossy().to_string());
            }
        }
    }
    Ok(out)
}

// ------------------------------------------------------------------ settings

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("設定フォルダを取得できません: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| io_msg(&e, &dir))?;
    Ok(dir.join("settings.json"))
}

#[tauri::command]
async fn load_settings(app: AppHandle) -> Result<String, String> {
    let p = settings_path(&app)?;
    match fs::read_to_string(&p) {
        Ok(s) if s.len() < 10 * 1024 * 1024 => Ok(s),
        _ => Ok("{}".into()),
    }
}

#[tauri::command]
async fn save_settings(app: AppHandle, json: String) -> Result<(), String> {
    if serde_json::from_str::<serde_json::Value>(&json).is_err() {
        return Err("設定データが不正です".into());
    }
    let p = settings_path(&app)?;
    atomic_write(&p, json.as_bytes())
}

// ------------------------------------------------------------------ window / startup

#[tauri::command]
fn take_startup_files(state: State<'_, StartupFiles>) -> Vec<String> {
    let mut g = state.0.lock().unwrap_or_else(|e| e.into_inner());
    std::mem::take(&mut *g)
}

#[tauri::command]
fn set_fullscreen(window: tauri::WebviewWindow, value: bool) -> Result<(), String> {
    window.set_fullscreen(value).map_err(|e| e.to_string())
}

#[tauri::command]
fn is_fullscreen(window: tauri::WebviewWindow) -> bool {
    window.is_fullscreen().unwrap_or(false)
}

// ------------------------------------------------------------------ fonts

#[derive(Serialize)]
struct SystemFont {
    path: String,
    file: String,
}

#[tauri::command]
async fn list_system_fonts() -> Vec<SystemFont> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(w) = std::env::var("WINDIR") {
        dirs.push(PathBuf::from(w).join("Fonts"));
    }
    if let Ok(l) = std::env::var("LOCALAPPDATA") {
        dirs.push(
            PathBuf::from(l)
                .join("Microsoft")
                .join("Windows")
                .join("Fonts"),
        );
    }
    let mut out = Vec::new();
    for d in dirs {
        if let Ok(rd) = fs::read_dir(&d) {
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                let lower = name.to_lowercase();
                if lower.ends_with(".ttf") || lower.ends_with(".ttc") {
                    out.push(SystemFont {
                        path: e.path().to_string_lossy().to_string(),
                        file: name,
                    });
                }
            }
        }
    }
    out
}

// ------------------------------------------------------------------ qpdf

fn qpdf_path(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(res) = app.path().resource_dir() {
        for c in [
            res.join("qpdf").join("bin").join("qpdf.exe"),
            res.join("qpdf").join("bin").join("qpdf"),
        ] {
            if c.is_file() {
                return Ok(c);
            }
        }
    }
    // development fallback: qpdf on PATH
    Ok(PathBuf::from(if cfg!(windows) {
        "qpdf.exe"
    } else {
        "qpdf"
    }))
}

struct QpdfOut {
    code: i32,
    stdout: String,
    stderr: String,
}

/// Runs qpdf with arguments supplied through an "@-" argument file on stdin, so that passwords
/// never appear on the process command line.
fn run_qpdf(app: &AppHandle, args: &[String]) -> Result<QpdfOut, String> {
    let exe = qpdf_path(app)?;
    let mut cmd = Command::new(&exe);
    cmd.arg("@-")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("PDF処理エンジン(qpdf)を起動できません: {e}"))?;
    {
        let mut stdin = child.stdin.take().ok_or("qpdfへの入力に失敗しました")?;
        let mut list = String::new();
        for a in args {
            if a.contains('\n') || a.contains('\r') {
                return Err("パスワードに改行は使用できません".into());
            }
            list.push_str(a);
            list.push('\n');
        }
        stdin
            .write_all(list.as_bytes())
            .map_err(|e| e.to_string())?;
    }
    // stdin is closed here; read stdout/stderr concurrently to avoid pipe dead-locks
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let status = output.status;
    Ok(QpdfOut {
        code: status.code().unwrap_or(-1),
        stdout,
        stderr,
    })
}

#[derive(Serialize)]
struct EncryptionInfo {
    encrypted: bool,
    password_ok: bool,
    owner: bool,
    restrictions: Vec<String>,
    raw: String,
}

fn write_input(app: &AppHandle, data: &[u8]) -> Result<TempFile, String> {
    let t = temp_file(app, "pdf")?;
    fs::write(&t.0, data).map_err(|e| io_msg(&e, &t.0))?;
    Ok(t)
}

/// Inspects encryption state. password may be empty.
#[tauri::command]
async fn pdf_encryption_info(
    app: AppHandle,
    request: Request<'_>,
) -> Result<EncryptionInfo, String> {
    let password = header(&request, "x-password").unwrap_or_default();
    let data = body_bytes(&request)?;
    let input = write_input(&app, &data)?;
    let enc = run_qpdf(
        &app,
        &[
            "--is-encrypted".into(),
            input.0.to_string_lossy().to_string(),
        ],
    )?;
    if enc.code == 2 {
        return Ok(EncryptionInfo {
            encrypted: false,
            password_ok: true,
            owner: true,
            restrictions: vec![],
            raw: String::new(),
        });
    }
    let out = run_qpdf(
        &app,
        &[
            format!("--password={password}"),
            "--show-encryption".into(),
            input.0.to_string_lossy().to_string(),
        ],
    )?;
    let text = format!("{}\n{}", out.stdout, out.stderr);
    // qpdf exits 0 for --show-encryption even with a wrong password, so check the message too
    let lower = text.to_lowercase();
    let password_ok = !lower.contains("incorrect password supplied")
        && !(out.code == 2 && lower.contains("invalid password"));
    let owner = text.contains("Supplied password is owner password");
    let restrictions = text
        .lines()
        .filter(|l| l.trim_end().ends_with(": not allowed"))
        .map(|l| l.trim().trim_end_matches(": not allowed").to_string())
        .collect();
    Ok(EncryptionInfo {
        encrypted: true,
        password_ok,
        owner,
        restrictions,
        raw: text,
    })
}

/// Decrypts a PDF with the given password (only used after the UI verified the user may edit it).
#[tauri::command]
async fn pdf_decrypt(app: AppHandle, request: Request<'_>) -> Result<Response, String> {
    let password = header(&request, "x-password").unwrap_or_default();
    let data = body_bytes(&request)?;
    let input = write_input(&app, &data)?;
    let output = temp_file(&app, "pdf")?;
    let out = run_qpdf(
        &app,
        &[
            format!("--password={password}"),
            "--decrypt".into(),
            input.0.to_string_lossy().to_string(),
            output.0.to_string_lossy().to_string(),
        ],
    )?;
    if out.code == 2 {
        return Err(format!(
            "復号に失敗しました: {}",
            out.stderr.lines().next().unwrap_or("")
        ));
    }
    let bytes = fs::read(&output.0).map_err(|e| io_msg(&e, &output.0))?;
    Ok(Response::new(bytes))
}

/// Encrypts with AES-256. Headers: x-user, x-owner (url-encoded), x-perms (comma list).
#[tauri::command]
async fn pdf_encrypt(app: AppHandle, request: Request<'_>) -> Result<Response, String> {
    let user = header(&request, "x-user").unwrap_or_default();
    let owner = header(&request, "x-owner").unwrap_or_default();
    let perms = header(&request, "x-perms").unwrap_or_default();
    if owner.is_empty() && user.is_empty() {
        return Err("パスワードを入力してください".into());
    }
    let data = body_bytes(&request)?;
    let input = write_input(&app, &data)?;
    let output = temp_file(&app, "pdf")?;
    let mut args: Vec<String> = vec![
        "--encrypt".into(),
        user.clone(),
        if owner.is_empty() {
            user.clone()
        } else {
            owner
        },
        "256".into(),
    ];
    for p in perms.split(',').map(|s| s.trim()).filter(|s| !s.is_empty()) {
        match p {
            "no-print" => args.push("--print=none".into()),
            "low-print" => args.push("--print=low".into()),
            "no-modify" => args.push("--modify=none".into()),
            "no-extract" => args.push("--extract=n".into()),
            "no-annotate" => args.push("--annotate=n".into()),
            "no-assemble" => args.push("--assemble=n".into()),
            "no-form" => args.push("--form=n".into()),
            _ => {}
        }
    }
    args.push("--".into());
    args.push(input.0.to_string_lossy().to_string());
    args.push(output.0.to_string_lossy().to_string());
    let out = run_qpdf(&app, &args)?;
    if out.code == 2 {
        return Err(format!(
            "暗号化に失敗しました: {}",
            out.stderr.lines().next().unwrap_or("")
        ));
    }
    let bytes = fs::read(&output.0).map_err(|e| io_msg(&e, &output.0))?;
    Ok(Response::new(bytes))
}

/// Lossless structural compression / repair (object streams, recompressed flate).
#[tauri::command]
async fn pdf_optimize(app: AppHandle, request: Request<'_>) -> Result<Response, String> {
    let data = body_bytes(&request)?;
    let mode = header(&request, "x-mode").unwrap_or_else(|| "compress".into());
    let input = write_input(&app, &data)?;
    let output = temp_file(&app, "pdf")?;
    let mut args: Vec<String> = Vec::new();
    if mode == "compress" {
        args.extend(
            [
                "--object-streams=generate",
                "--compress-streams=y",
                "--recompress-flate",
                "--compression-level=9",
            ]
            .map(String::from),
        );
    }
    args.push(input.0.to_string_lossy().to_string());
    args.push(output.0.to_string_lossy().to_string());
    let out = run_qpdf(&app, &args)?;
    if out.code == 2 {
        return Err(format!(
            "PDFを処理できませんでした: {}",
            out.stderr.lines().next().unwrap_or("")
        ));
    }
    let bytes = fs::read(&output.0).map_err(|e| io_msg(&e, &output.0))?;
    Ok(Response::new(bytes))
}

#[tauri::command]
async fn qpdf_available(app: AppHandle) -> bool {
    run_qpdf(&app, &["--version".into()])
        .map(|o| o.code == 0)
        .unwrap_or(false)
}

// ------------------------------------------------------------------ entry

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let startup: Vec<String> = std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-') && a.to_lowercase().ends_with(".pdf"))
        .collect();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(StartupFiles(Mutex::new(startup)))
        .setup(|app| {
            cleanup_temp(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_file,
            write_file,
            file_stat,
            search_files,
            load_settings,
            save_settings,
            take_startup_files,
            set_fullscreen,
            is_fullscreen,
            list_system_fonts,
            pdf_encryption_info,
            pdf_decrypt,
            pdf_encrypt,
            pdf_optimize,
            qpdf_available
        ])
        .build(tauri::generate_context!())
        .expect("failed to build app")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                cleanup_temp(app);
            }
        });
}
