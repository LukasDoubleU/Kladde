mod files;
mod integration;
mod languagetool;
mod large;
mod lt_install;
mod lt_server;
mod mdz;
mod navigation;
mod pieces;
mod recycle;
mod session;
mod update;
mod windows;

use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_window_state::StateFlags;

/// Turns command line arguments into absolute file paths. An absolute path only gets its `.` and `..` resolved
/// by hand (`files::normalize_lexically`), so one file is one tab: making it absolute again (`GetFullPathNameW`)
/// would drop a trailing dot or space of its name and so name another file.
fn paths_from_args(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<String> {
    args.into_iter()
        .filter(|a| !a.starts_with('-'))
        .map(|a| {
            let p = PathBuf::from(&a);
            if p.is_absolute() {
                return files::normalize_lexically(&p).to_string_lossy().to_string();
            }
            let p = cwd.join(p);
            std::path::absolute(&p).unwrap_or(p).to_string_lossy().to_string()
        })
        .collect()
}

/// Runs blocking file I/O on the blocking pool. A user's file may be on a network share that takes 20 s to
/// answer (or a cloud file that downloads first): on one of the async runtime's few worker threads, a handful
/// of such calls (the 2 s change check of a tab) would starve every other command, the session and backup
/// writes of hot exit included.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

/// Frontend errors end up on stderr, visible when running a debug build from a console.
#[tauri::command]
fn frontend_log(message: String) {
    eprintln!("[frontend] {message}");
}

/// Test hook: a file that receives every external link (one URL per line) instead of the browser. Honored only
/// with an isolated profile, so a stray variable can never swallow the links of a real installation.
const OPEN_URL_LOG_ENV: &str = "KLADDE_OPEN_URL_LOG";

fn open_url_log_for(isolated: bool, value: Option<std::ffi::OsString>) -> Option<PathBuf> {
    value.filter(|v| isolated && !v.is_empty()).map(PathBuf::from)
}

/// Appends a line to the test log; false when there is none (no isolated profile, or the variable is unset).
fn log_open(line: &str) -> Result<bool, String> {
    let Some(log) = open_url_log_for(session::isolated_profile().is_some(), std::env::var_os(OPEN_URL_LOG_ENV)) else {
        return Ok(false);
    };
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(log).map_err(|e| e.to_string())?;
    writeln!(file, "{line}").map_err(|e| e.to_string())?;
    Ok(true)
}

/// For the page: true when the URL went into the test log, so the page does not open the browser.
#[tauri::command]
fn open_url_hook(url: String) -> Result<bool, String> {
    log_open(&url)
}

/// Test hook: with `1`, the document viewer skips its cleaning of the rendered document, so a test can prove that
/// the frame it renders into keeps the network out by itself. Honored only with an isolated profile: a stray
/// variable must never switch off the cleaning of a real installation.
const DOCUMENT_NO_CLEAN_ENV: &str = "KLADDE_DOCUMENT_NO_CLEAN";

fn no_clean_for(isolated: bool, value: Option<std::ffi::OsString>) -> bool {
    isolated && value.is_some_and(|v| v == "1")
}

/// For the page: whether the document viewer is to skip its cleaning (test hook, isolated profile only).
#[tauri::command]
fn document_no_clean() -> bool {
    no_clean_for(session::isolated_profile().is_some(), std::env::var_os(DOCUMENT_NO_CLEAN_ENV))
}

/// Hands a link of a cancelled navigation to the system, from a thread of its own: the webview's navigation
/// callback must return quickly. The opener plugin's function works without the plugin being registered (an
/// isolated profile does not register it). Failures only go to stderr: the page has no part in this.
fn open_external(url: String) {
    std::thread::spawn(move || match log_open(&url) {
        Ok(true) => {}
        // An isolated profile does not register the opener plugin because the browser or the mail program would
        // pop up on the screen during a test: without a log the link is dropped, like the page's own openUrl fails.
        Ok(false) if session::isolated_profile().is_some() => eprintln!("[navigation] not opening {url} in an isolated profile"),
        Ok(false) => {
            if let Err(e) = tauri_plugin_opener::open_url(&url, None::<&str>) {
                eprintln!("[navigation] could not open {url}: {e}");
            }
        }
        Err(e) => eprintln!("[navigation] could not log {url}: {e}"),
    });
}

/// A request that may not stay in the window: web and mail links go to the system, the rest is dropped.
fn handle_blocked(decision: navigation::Navigation) {
    if let navigation::Navigation::External(url) = decision {
        open_external(url);
    }
}

/// Opens a document in the program Windows associates with it ("Open in default app" of the document viewer).
/// Only the document types the viewer shows, and only existing files: the page cannot start arbitrary files
/// through this. With the test log the path is logged instead (like links), so tests never start Word.
#[tauri::command]
fn open_in_default_app(app: AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let file = Path::new(&path);
    if !files::is_document_path(file) {
        return Err("Only documents that Kladde shows can be opened this way.".into());
    }
    if !file.is_file() {
        return Err("The file does not exist.".into());
    }
    if log_open(&path)? {
        return Ok(());
    }
    app.opener().open_path(path, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
fn initial_paths() -> Vec<String> {
    let cwd = std::env::current_dir().unwrap_or_default();
    paths_from_args(std::env::args().skip(1), &cwd)
}

#[tauri::command]
async fn read_file(path: String, encoding: Option<String>) -> Result<files::FileContent, String> {
    blocking(move || files::read(&files::fs_path(Path::new(&path)), encoding.as_deref())).await?
}

/// The raw bytes of a document for the viewer, as a binary response (an `ArrayBuffer` in the page, no JSON
/// number array). Refuses files above `files::MAX_DOCUMENT_BYTES`.
#[tauri::command]
async fn read_document(path: String) -> Result<tauri::ipc::Response, files::DocumentReadError> {
    let bytes = tauri::async_runtime::spawn_blocking(move || files::read_limited(&files::fs_path(Path::new(&path)), files::MAX_DOCUMENT_BYTES))
        .await
        .map_err(|e| files::DocumentReadError { kind: "io", message: e.to_string(), size: 0 })??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn write_file(path: String, text: String, encoding: String, bom: bool, eol: String) -> Result<u64, String> {
    blocking(move || {
        let path = files::fs_path(Path::new(&path));
        if mdz::is_archive(&path) {
            return Err("This is an MDZip archive. Kladde does not write plain text over it.".into());
        }
        files::write(&path, &text, &encoding, bom, &eol)
    })
    .await?
}

/// Runs an archive command (mdz.rs) on the blocking pool with the paths in the form for the file system.
async fn archive<T: Send + 'static>(
    path: String,
    f: impl FnOnce(&Path) -> Result<T, mdz::Failure> + Send + 'static,
) -> Result<T, mdz::Failure> {
    blocking(move || f(&files::fs_path(Path::new(&path)))).await.map_err(|message| mdz::Failure { kind: "io", message })?
}

/// Opens the main document of an `.mdz`. `entry`: rather that document, if it is still there. `limit`: the large-file
/// limit of the settings in bytes.
#[tauri::command]
async fn mdz_open(path: String, entry: Option<String>, limit: u64) -> Result<mdz::Opened, mdz::Failure> {
    archive(path, move |path| mdz::open(path, entry.as_deref(), limit)).await
}

/// The images behind links of a document in an `.mdz`, as one binary answer (see `mdz::assets`).
#[tauri::command]
async fn mdz_assets(path: String, document: String, links: Vec<String>) -> Result<tauri::ipc::Response, mdz::Failure> {
    archive(path, move |path| mdz::assets(path, &document, &links)).await.map(tauri::ipc::Response::new)
}

#[tauri::command]
async fn mdz_save(path: String, document: mdz::Document, expected: Vec<mdz::Seen>) -> Result<mdz::Written, mdz::Failure> {
    archive(path, move |path| mdz::save(path, &document, &expected)).await
}

#[tauri::command]
async fn mdz_save_as(path: String, target: String, document: mdz::Document) -> Result<mdz::Written, mdz::Failure> {
    archive(path, move |path| mdz::save_as(path, &files::fs_path(Path::new(&target)), &document)).await
}

#[tauri::command]
async fn mdz_create(path: String, document: mdz::Document, images: Vec<mdz::Image>, replace: bool) -> Result<mdz::Written, mdz::Failure> {
    archive(path, move |path| mdz::create(path, &document, &images, replace)).await
}

/// Adds a pasted image to an `.mdz` at once.
#[tauri::command]
async fn mdz_add_image(path: String, document: String, name: String, base64: String) -> Result<mdz::Added, mdz::Failure> {
    use base64::Engine;
    archive(path, move |path| {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(base64)
            .map_err(|e| mdz::Failure { kind: "io", message: e.to_string() })?;
        mdz::add_image(path, &document, &name, &bytes)
    })
    .await
}

/// The images of an `.mdz` that neither its files nor `texts` (what the editor holds) mention.
#[tauri::command]
async fn mdz_unused_images(path: String, texts: Vec<String>) -> Result<Vec<String>, mdz::Failure> {
    archive(path, move |path| mdz::unused_images(path, &texts)).await
}

#[tauri::command]
async fn mdz_remove_unused(path: String, images: Vec<String>, texts: Vec<String>) -> Result<(mdz::Written, Vec<String>), mdz::Failure> {
    archive(path, move |path| mdz::remove_unused(path, &images, &texts)).await
}

#[tauri::command]
async fn mdz_extract(path: String, folder: String) -> Result<mdz::Extracted, mdz::Failure> {
    archive(path, move |path| mdz::extract(path, &files::fs_path(Path::new(&folder)))).await
}

/// Renames a tab's file inside its own folder and returns the new path as the page writes paths. Never replaces
/// anything (`files::rename_in_folder`). `large_ids` are the open large files of that path: they follow the rename.
#[tauri::command]
async fn rename_file(path: String, new_name: String, large_ids: Vec<u32>, state: State<'_, large::LargeFiles>) -> Result<String, String> {
    let large = state.inner().clone();
    blocking(move || {
        let new_path = files::rename_in_folder(&files::fs_path(Path::new(&path)), &new_name)?;
        for id in large_ids {
            large.renamed(id, &new_path);
        }
        Ok(Path::new(&path).with_file_name(&new_name).to_string_lossy().into_owned())
    })
    .await?
}

/// Writes binary data such as a pasted image, creating missing parent folders.
#[tauri::command]
async fn write_binary(path: String, base64: String) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(base64).map_err(|e| e.to_string())?;
    blocking(move || {
        let path = files::fs_path(Path::new(&path));
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&path, bytes).map_err(|e| files::describe_write_error(&e, &path))
    })
    .await?
}

/// Moves a tab's file to the Recycle Bin and returns the id that `recycle_restore` takes. Only ever recycles: when
/// the bin cannot take the file it fails and the file stays (see recycle.rs). On a worker thread of its own: the
/// shell's file operation needs a COM apartment, and a big file takes a moment.
#[tauri::command]
async fn recycle_file(path: String, state: State<'_, recycle::Recycler>) -> Result<u32, String> {
    let recycler = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || recycler.recycle(&recycle::backend(), Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

/// Puts a recycled file back where it was; returns its path. Never overwrites anything.
#[tauri::command]
async fn recycle_restore(id: u32, state: State<'_, recycle::Recycler>) -> Result<String, String> {
    let recycler = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || recycler.restore(id).map(|p| p.to_string_lossy().into_owned()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn stat_file(path: String) -> Result<files::FileStat, String> {
    blocking(move || files::stat(&files::fs_path(Path::new(&path)))).await
}

/// The change check of open tabs (on focus, and every 2 s for the active tab).
#[tauri::command]
async fn stat_files(paths: Vec<String>) -> Result<Vec<files::FileStat>, String> {
    blocking(move || {
        session::stat_delay();
        paths.iter().map(|p| files::stat(&files::fs_path(Path::new(p)))).collect()
    })
    .await
}

#[tauri::command]
async fn large_open(path: String, state: State<'_, large::LargeFiles>) -> Result<large::LargeOpened, String> {
    let large = state.inner().clone();
    blocking(move || large.open(&files::fs_path(Path::new(&path)))).await?
}

#[tauri::command]
async fn large_info(id: u32, state: State<'_, large::LargeFiles>) -> Result<large::LargeInfo, String> {
    state.info(id)
}

#[tauri::command]
async fn large_lines(
    id: u32,
    start: u64,
    count: u64,
    state: State<'_, large::LargeFiles>,
) -> Result<Vec<large::Line>, String> {
    state.lines(id, start, count)
}

/// Runs on the blocking pool: a search can take seconds on a multi-GB file, and a new search or
/// `large_search_cancel` stops it.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn large_search(
    id: u32,
    query: String,
    line: u64,
    col: u64,
    forward: bool,
    inclusive: bool,
    match_case: bool,
    regex: bool,
    state: State<'_, large::LargeFiles>,
) -> Result<large::SearchResult, String> {
    let file = state.get(id)?;
    let request = large::SearchRequest { query, line, col, forward, inclusive, match_case, regex };
    tauri::async_runtime::spawn_blocking(move || file.search(&request)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn large_search_cancel(id: u32, state: State<'_, large::LargeFiles>) -> Result<(), String> {
    state.cancel_search(id);
    Ok(())
}

#[tauri::command]
async fn large_refresh(id: u32, state: State<'_, large::LargeFiles>) -> Result<large::LargeRefresh, String> {
    state.refresh(id)
}

#[tauri::command]
async fn large_close(id: u32, state: State<'_, large::LargeFiles>) -> Result<(), String> {
    state.close(id);
    Ok(())
}

#[tauri::command]
async fn large_edit(
    id: u32,
    changes: Vec<large::Change>,
    kind: pieces::EditKind,
    state: State<'_, large::LargeFiles>,
) -> Result<large::Edited, String> {
    state.get(id)?.edit(&changes, kind)
}

#[tauri::command]
async fn large_undo(id: u32, redo: bool, state: State<'_, large::LargeFiles>) -> Result<large::Edited, String> {
    state.get(id)?.undo(redo)
}

#[tauri::command]
async fn large_text(id: u32, from: large::Pos, to: large::Pos, state: State<'_, large::LargeFiles>) -> Result<String, String> {
    state.get(id)?.text(from, to)
}

/// Streams a multi-GB document to disk: on the blocking pool. `tab` names the journal to remove
/// once the file is replaced.
#[tauri::command]
async fn large_save(
    app: AppHandle,
    id: u32,
    path: Option<String>,
    tab: String,
    state: State<'_, large::LargeFiles>,
) -> Result<large::LargeOpened, String> {
    let dir = session::backup_dir(&app)?;
    let tab = session::check_name(&tab)?.to_string();
    let files = state.inner().clone();
    let path = path.map(|p| files::fs_path(Path::new(&p)));
    tauri::async_runtime::spawn_blocking(move || files.save(id, path.as_deref(), Some((&dir, &tab))))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn large_backup(app: AppHandle, id: u32, tab: String, state: State<'_, large::LargeFiles>) -> Result<(), String> {
    let dir = session::backup_dir(&app)?;
    let tab = session::check_name(&tab)?.to_string();
    let file = state.get(id)?;
    tauri::async_runtime::spawn_blocking(move || file.backup(&dir, &tab)).await.map_err(|e| e.to_string())?
}

/// Waits for the index of the freshly opened file, so it runs on the blocking pool.
#[tauri::command]
async fn large_restore(
    app: AppHandle,
    id: u32,
    tab: String,
    force: bool,
    state: State<'_, large::LargeFiles>,
) -> Result<large::Restored, String> {
    let dir = session::backup_dir(&app)?;
    let tab = session::check_name(&tab)?.to_string();
    let file = state.get(id)?;
    tauri::async_runtime::spawn_blocking(move || file.restore(&dir, &tab, force)).await.map_err(|e| e.to_string())?
}

/// Whether a large tab has a journal on disk (asked for a tab whose file is missing at the restore).
#[tauri::command]
async fn large_journal_exists(app: AppHandle, tab: String) -> Result<bool, String> {
    let dir = session::backup_dir(&app)?;
    Ok(large::journal_exists(&dir, session::check_name(&tab)?))
}

#[tauri::command]
async fn backup_write(app: AppHandle, id: String, text: String) -> Result<(), String> {
    session::backup_write(&app, &id, &text)
}

#[tauri::command]
async fn backup_read(app: AppHandle, id: String) -> Result<Option<String>, String> {
    session::backup_read(&app, &id)
}

#[tauri::command]
async fn backup_versions(app: AppHandle, id: String) -> Result<Vec<session::BackupVersion>, String> {
    session::backup_versions(&app, &id)
}

#[tauri::command]
async fn backup_read_version(app: AppHandle, id: String, n: u32) -> Result<Option<String>, String> {
    session::backup_read_version(&app, &id, n)
}

/// One LanguageTool check request (see languagetool.rs); the blocking HTTP call runs off the async runtime.
/// An empty `server` is the local LanguageTool managed by Kladde (lt_server.rs), a configured one always wins.
#[tauri::command]
async fn languagetool_check(
    app: AppHandle,
    server: String,
    data: String,
    language: String,
    variants: String,
) -> Result<String, languagetool::CheckError> {
    use languagetool::CheckError;
    let dir = session::data_dir(&app).map_err(|e| CheckError::new("config", e))?;
    tauri::async_runtime::spawn_blocking(move || match lt_server::route(&server, lt_install::is_installed(&dir)) {
        lt_server::Route::Configured => languagetool::check(&server, &data, &language, &variants),
        lt_server::Route::Local => app.state::<lt_server::Managed>().check(&dir, &data, &language, &variants),
        lt_server::Route::NotInstalled => Err(CheckError::new(
            "config",
            "The local LanguageTool is not installed. Download it on the settings page, or set languageToolServer.",
        )),
    })
    .await
    .map_err(|e| CheckError::new("network", e.to_string()))?
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalLanguageTool {
    installed: bool,
    version: &'static str,
    java_version: &'static str,
    /// Bytes on disk of the local LanguageTool and its Java runtime.
    size: u64,
    running: bool,
    installing: bool,
}

/// What the settings page shows of the local LanguageTool.
#[tauri::command]
async fn languagetool_local_status(app: AppHandle) -> Result<LocalLanguageTool, String> {
    let dir = session::data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || LocalLanguageTool {
        installed: lt_install::is_installed(&dir),
        version: lt_install::LT_VERSION,
        java_version: lt_install::JRE_VERSION,
        size: lt_install::size_on_disk(&dir),
        running: app.state::<lt_server::Managed>().is_running(),
        installing: app.state::<lt_install::Installer>().is_busy(),
    })
    .await
    .map_err(|e| e.to_string())
}

/// Downloads and installs the local LanguageTool, reporting progress; see lt_install.rs.
#[tauri::command]
async fn languagetool_local_install(
    app: AppHandle,
    on_event: tauri::ipc::Channel<lt_install::Progress>,
) -> Result<(), lt_install::InstallError> {
    let dir = session::data_dir(&app).map_err(lt_install::InstallError::other)?;
    tauri::async_runtime::spawn_blocking(move || {
        // A running server holds files of the old version open.
        app.state::<lt_server::Managed>().stop();
        let mut last = std::time::Instant::now() - std::time::Duration::from_secs(1);
        app.state::<lt_install::Installer>().run(&dir, &lt_install::sources(), &mut |progress| {
            if last.elapsed() >= std::time::Duration::from_millis(100) {
                last = std::time::Instant::now();
                let _ = on_event.send(progress);
            }
        })
    })
    .await
    .map_err(|e| lt_install::InstallError::other(e.to_string()))?
}

#[tauri::command]
fn languagetool_local_cancel(installer: State<'_, lt_install::Installer>) {
    installer.cancel();
}

/// Stops the local server (grammar checking was turned off); it starts again with the next check.
#[tauri::command]
async fn languagetool_local_stop(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(move || app.state::<lt_server::Managed>().stop()).await;
}

/// Stops the server and deletes the local LanguageTool and its Java runtime.
#[tauri::command]
async fn languagetool_local_remove(app: AppHandle) -> Result<(), String> {
    let dir = session::data_dir(&app)?;
    if app.state::<lt_install::Installer>().is_busy() {
        return Err("LanguageTool is being downloaded. Cancel that first.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<lt_server::Managed>().stop();
        lt_install::remove(&dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn config_read(app: AppHandle, name: String) -> Result<Option<String>, String> {
    session::config_read(&app, &name)
}

#[tauri::command]
async fn config_file(app: AppHandle, name: String, default: String) -> Result<String, String> {
    session::config_file(&app, &name, &default)
}

#[tauri::command]
async fn config_dir(app: AppHandle) -> Result<String, String> {
    Ok(session::config_dir(&app)?.to_string_lossy().to_string())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct IntegrationStatus {
    #[serde(flatten)]
    status: integration::Status,
    /// The start-up offer should be shown: nothing registered yet and not dismissed.
    offer: bool,
    /// All file type groups Kladde can register.
    available: Vec<integration::GroupInfo>,
}

fn current_exe() -> Result<PathBuf, String> {
    std::env::current_exe().map_err(|e| e.to_string())
}

#[tauri::command]
async fn integration_status(app: AppHandle) -> Result<IntegrationStatus, String> {
    let target = integration::target();
    let status = integration::status(&target.base, &current_exe()?);
    let offer = !status.present
        && !integration::offer_dismissed(&session::data_dir(&app)?)
        && (target.real || std::env::var_os(integration::TEST_OFFER_ENV).is_some());
    Ok(IntegrationStatus { status, offer, available: integration::group_infos() })
}

#[tauri::command]
async fn integration_register(groups: Vec<String>, context_menu: bool) -> Result<(), String> {
    let target = integration::target();
    integration::register(&target.base, &current_exe()?, &groups, context_menu)?;
    if target.real {
        integration::notify_shell();
    }
    Ok(())
}

#[tauri::command]
async fn integration_open_default_apps() {
    if integration::target().real {
        integration::open_default_apps();
    }
}

/// Removes everything Kladde registered. Also stops the start-up offer: the user just said no.
#[tauri::command]
async fn integration_unregister(app: AppHandle) -> Result<(), String> {
    let target = integration::target();
    integration::unregister(&target.base)?;
    if target.real {
        integration::notify_shell();
    }
    integration::set_offer_dismissed(&session::data_dir(&app)?)
}

#[tauri::command]
async fn integration_dismiss_offer(app: AppHandle) -> Result<(), String> {
    integration::set_offer_dismissed(&session::data_dir(&app)?)
}

/// WebView2 features wry turns off by default (mini menu, SmartScreen); own browser arguments replace wry's.
const WEBVIEW_DISABLED_FEATURES: &str = "msWebOOUI,msPdfOOUI,msSmartScreenProtection";

/// Where a test instance's window lives: far outside any monitor, so it never shows up on the user's screen.
/// Physical pixels, clear of -32000, which Windows uses for minimized windows.
const BACKGROUND_POSITION: i32 = -20000;

/// Browser arguments of a test instance. Its window is off screen, which Chromium treats as occluded and
/// would stop painting and throttle timers for; tests also run while other windows cover it.
fn background_browser_args(devtools_port: Option<u16>) -> String {
    let mut args = format!(
        "--disable-features={WEBVIEW_DISABLED_FEATURES},CalculateNativeWinOcclusion \
         --disable-backgrounding-occluded-windows --disable-renderer-backgrounding \
         --disable-background-timer-throttling"
    );
    if let Some(port) = devtools_port {
        args.push_str(&format!(" --remote-debugging-port={port}"));
    }
    args
}

/// Creates a window: the main one, or another one for tabs that were moved out (windows.rs). Every window is
/// made here and nowhere else, from the one window config (`create: false` there), so each has the same
/// navigation guards, the same page and CSP, and the same set-up of an isolated profile. `geometry` is where a
/// window other than the main one goes (the main window's place is the window-state plugin's).
pub(crate) fn create_window(app: &AppHandle, label: &str, geometry: Option<windows::Geometry>) -> tauri::Result<()> {
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == windows::MAIN)
        .cloned()
        .expect("tauri.conf.json defines the main window");
    config.label = label.to_string();
    // Only a `tauri dev` build also trusts the Vite dev server (and may reload).
    let dev_url = if cfg!(dev) { app.config().build.dev_url.clone() } else { None };
    let guard = std::sync::Arc::new(navigation::Guard::new(dev_url));
    let new_window_guard = guard.clone();
    let mut window = tauri::WebviewWindowBuilder::from_config(app, &config)?
        // The page is Kladde's own origin and nothing else, whatever the Markdown preview or a bug tries
        // (navigation.rs). Called for every top-level navigation, also those of a script or a form.
        .on_navigation(move |url| match guard.navigation(url) {
            navigation::Navigation::Allow => true,
            other => {
                handle_blocked(other);
                false
            }
        })
        // target=_blank, window.open, middle click: never a window of ours, only the system for web links.
        .on_new_window(move |url, _features| {
            handle_blocked(new_window_guard.new_window(&url));
            tauri::webview::NewWindowResponse::Deny
        });
    let isolated = session::isolated_profile();
    if let Some(dir) = &isolated {
        // A test instance runs next to the user's work and must never take the focus or appear on screen.
        window = window
            .focused(false)
            .focusable(false)
            .skip_taskbar(true)
            // Its own WebView2 profile, never the one of the normal installation. All windows of a process
            // must name the same folder and the same browser arguments, or WebView2 refuses the second one.
            .data_directory(dir.join("webview"))
            // WebView2's environment variables for browser arguments are not honored everywhere (the GitHub
            // Windows runner ignores them), so the DevTools port for the e2e harness is passed here.
            .additional_browser_args(&background_browser_args(session::devtools_port()));
    }
    let window = window.build()?;
    cancel_unparseable_navigations(&window);
    cancel_frame_navigations(&window);
    if isolated.is_some() {
        // Never placed on a monitor: `geometry` is only what `window_list` reports for it.
        show_in_background(&window)?;
    } else if let Some(geometry) = geometry {
        windows::place(&window, windows::onto_monitors(geometry, &windows::work_areas(app)));
    }
    Ok(())
}

/// Tauri's `on_navigation` is only asked about URLs the `url` crate can parse and allows all others, but WebView2
/// still navigates to some of them (`http://xn--a.invalid/`, an invalid IDNA label, replaces the window with an
/// error page, or with the attacker's page when the name resolves). So a second `NavigationStarting` handler,
/// registered after Tauri's and therefore run after it, cancels what does not parse. It never allows anything:
/// the decision for every other URL stays with the guard in `navigation.rs`.
#[cfg(windows)]
fn cancel_unparseable_navigations(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2NavigationStartingEventArgs;
    use webview2_com::NavigationStartingEventHandler;
    let result = window.with_webview(|webview| {
        // SAFETY: COM calls on the webview of our own window, on the UI thread that `with_webview` runs on.
        unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                eprintln!("[navigation] no WebView2 to guard");
                return;
            };
            let handler = NavigationStartingEventHandler::create(Box::new(
                |_, args: Option<ICoreWebView2NavigationStartingEventArgs>| {
                    let Some(args) = args else { return Ok(()) };
                    let mut uri = ::windows::core::PWSTR::null();
                    args.Uri(&mut uri)?;
                    let raw = webview2_com::take_pwstr(uri);
                    if navigation::cancels_unparseable(&raw) {
                        eprintln!("[navigation] cancelled {raw}: not a valid URL");
                        args.SetCancel(true)?;
                    }
                    Ok(())
                },
            ));
            let mut token = 0i64;
            if let Err(e) = core.add_NavigationStarting(&handler, &mut token) {
                eprintln!("[navigation] could not register the guard: {e}");
            }
        }
    });
    if let Err(e) = result {
        eprintln!("[navigation] could not register the guard: {e}");
    }
}

#[cfg(not(windows))]
fn cancel_unparseable_navigations(_window: &tauri::WebviewWindow) {}

/// Tauri's `on_navigation` only sees the top-level frame. The document viewer shows a document from someone else
/// in a sandboxed `srcdoc` frame that must never navigate (a `<meta http-equiv=refresh>`, a link, a script's
/// `location`); WebView2 reports such navigations in `FrameNavigationStarting`, and everything but `about:srcdoc`
/// is cancelled there (`navigation::cancels_frame_navigation`). Like the handler above it never allows anything
/// the page's CSP and the sandbox refuse.
#[cfg(windows)]
fn cancel_frame_navigations(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2NavigationStartingEventArgs;
    use webview2_com::NavigationStartingEventHandler;
    let result = window.with_webview(|webview| {
        // SAFETY: COM calls on the webview of our own window, on the UI thread that `with_webview` runs on.
        unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                eprintln!("[navigation] no WebView2 to guard frames of");
                return;
            };
            let handler = NavigationStartingEventHandler::create(Box::new(
                |_, args: Option<ICoreWebView2NavigationStartingEventArgs>| {
                    let Some(args) = args else { return Ok(()) };
                    let mut uri = ::windows::core::PWSTR::null();
                    args.Uri(&mut uri)?;
                    let raw = webview2_com::take_pwstr(uri);
                    if navigation::cancels_frame_navigation(&raw) {
                        eprintln!("[navigation] cancelled frame navigation to {raw}");
                        args.SetCancel(true)?;
                    }
                    Ok(())
                },
            ));
            let mut token = 0i64;
            if let Err(e) = core.add_FrameNavigationStarting(&handler, &mut token) {
                eprintln!("[navigation] could not register the frame guard: {e}");
            }
        }
    });
    if let Err(e) = result {
        eprintln!("[navigation] could not register the frame guard: {e}");
    }
}

#[cfg(not(windows))]
fn cancel_frame_navigations(_window: &tauri::WebviewWindow) {}

/// Shows a test instance's still hidden window off screen, without activating it and without a taskbar
/// button. Done with Win32 directly: tao moves a window that is to be created outside every monitor back
/// onto the primary one, and its `show()` activates the window.
#[cfg(windows)]
fn show_in_background(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_EXSTYLE, SWP_NOACTIVATE,
        SWP_NOSIZE, SWP_NOZORDER, SW_SHOWNA, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    };
    let hwnd = window.hwnd()?.0;
    // SAFETY: plain Win32 calls on our own, live window (from the thread that owns it, or from a command's
    // thread, which Windows hands over to the owner).
    unsafe {
        // A tool window has no taskbar button and is not in Alt+Tab.
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, (style & !(WS_EX_APPWINDOW as isize)) | WS_EX_TOOLWINDOW as isize);
        let flags = SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
        SetWindowPos(hwnd, std::ptr::null_mut(), BACKGROUND_POSITION, BACKGROUND_POSITION, 0, 0, flags);
        ShowWindow(hwnd, SW_SHOWNA);
    }
    Ok(())
}

#[cfg(not(windows))]
fn show_in_background(_window: &tauri::WebviewWindow) -> tauri::Result<()> {
    Ok(())
}

/// Shows a window once its first tab is rendered (it starts hidden to avoid a flash). A test instance is
/// already shown off screen (`show_in_background`) and must not be activated: `show()` would activate it and
/// `set_focus` even simulates an Alt key press to get the foreground. At the start the main window ends up in
/// front of the other windows that came back with it; a window made later (a moved tab) takes the focus itself.
#[tauri::command]
fn show_window(app: AppHandle, window: tauri::WebviewWindow, state: State<'_, windows::Windows>) -> Result<(), String> {
    let starting = !state.all_shown();
    let last = state.shown(window.label());
    if session::isolated_profile().is_some() {
        return Ok(());
    }
    window.show().map_err(|e| e.to_string())?;
    if !starting {
        return window.set_focus().map_err(|e| e.to_string());
    }
    if last {
        if let Some(main) = app.get_webview_window(windows::MAIN) {
            let _ = main.set_focus();
        }
    }
    Ok(())
}

/// Where to get the WebView2 runtime (Microsoft's page with the Evergreen installers).
const WEBVIEW2_DOWNLOAD: &str = "https://developer.microsoft.com/microsoft-edge/webview2/";

fn missing_webview2_message(error: &str) -> String {
    format!(
        "Kladde needs the Microsoft Edge WebView2 Runtime, which is not installed on this computer or cannot be \
         started ({error}).\n\nInstall the Evergreen WebView2 Runtime from Microsoft ({WEBVIEW2_DOWNLOAD}) and start \
         Kladde again. Windows 11 and up-to-date Windows 10 have it already; the Kladde installer installs it too.\n\n\
         Open the download page now?"
    )
}

/// Without WebView2 the window cannot be created, and Tauri's error would end the process without a word (a
/// release build has no console): the portable exe just did nothing. Checked before anything starts; the user
/// gets a message and the offer to open the download page. An isolated profile (tests) only writes to stderr,
/// so no dialog ever shows up on the desktop. Returns false when Kladde cannot run.
fn webview2_available() -> bool {
    let Err(error) = tauri::webview_version() else { return true };
    let message = missing_webview2_message(&error.to_string());
    eprintln!("{message}");
    if session::isolated_profile().is_some() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDYES, MB_ICONERROR, MB_YESNO};
        let wide = |s: &str| std::ffi::OsStr::new(s).encode_wide().chain(Some(0)).collect::<Vec<u16>>();
        let (text, caption) = (wide(&message), wide("Kladde"));
        // SAFETY: both strings are NUL-terminated and outlive the call; no owner window.
        let answer = unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), caption.as_ptr(), MB_YESNO | MB_ICONERROR) };
        if answer == IDYES {
            let (verb, url) = (wide("open"), wide(WEBVIEW2_DOWNLOAD));
            // SAFETY: as above.
            unsafe {
                windows_sys::Win32::UI::Shell::ShellExecuteW(
                    std::ptr::null_mut(),
                    verb.as_ptr(),
                    url.as_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    1,
                );
            }
        }
    }
    false
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The NSIS uninstaller runs this to remove the file associations before it deletes the exe. Handled
    // before anything else so a running instance (single-instance plugin) does not swallow it.
    if std::env::args().skip(1).any(|a| a == "--unregister-integration") {
        let target = integration::target();
        let _ = integration::unregister(&target.base);
        if target.real {
            integration::notify_shell();
        }
        return;
    }
    if !webview2_available() {
        std::process::exit(1);
    }
    let mut builder = tauri::Builder::default();
    // An isolated profile (KLADDE_DATA_DIR) runs as its own instance, e.g. next to the normal one in tests.
    if session::isolated_profile().is_none() {
        // Must be registered first: a second launch hands its files to the running window.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let paths = paths_from_args(argv.into_iter().skip(1), Path::new(&cwd));
            // To the window that had the focus last: that is where the user works.
            let label = app.state::<windows::Windows>().last_focused();
            let _ = app.emit_to(label.as_str(), "open-paths", paths);
            if let Some(window) = app.get_webview_window(&label) {
                windows::raise(&window);
            }
        }));
        // Not for an isolated profile: the window state lives in the normal config folder, and file dialogs,
        // the browser or Explorer would pop up on the user's screen during a test.
        builder = builder
            .plugin(
                tauri_plugin_window_state::Builder::default()
                    // The frontend shows the window once the first tab is rendered.
                    .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE)
                    // Only the main window: the places of the others are kept with their sessions
                    // (windows.rs), by labels that are given out anew.
                    .with_filter(|label| label == windows::MAIN)
                    .build(),
            )
            .plugin(tauri_plugin_dialog::init())
            .plugin(tauri_plugin_opener::init());
    }
    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(large::LargeFiles::default())
        .manage(recycle::Recycler::default())
        .manage(update::Pending::default())
        .manage(lt_install::Installer::default())
        .setup(|app| {
            // Told when the local LanguageTool starts or stops (the page shows it); nothing runs before the
            // first check request.
            let handle = app.handle().clone();
            app.manage(lt_server::Managed::new(move |state| {
                let _ = handle.emit("languagetool-state", state);
            }));
            // The sessions of all windows are read once, before any window exists: each tab comes back in
            // one window only, and no window prunes backups before every other one is known (windows.rs).
            let dir = session::data_dir(app.handle())?;
            let startup = windows::read_startup(&dir);
            let others = startup.windows.clone();
            let state = windows::Windows::new(startup, windows::load_geometry(&dir));
            let places: Vec<_> = others.iter().map(|label| state.geometry_of(label)).collect();
            app.manage(state);
            create_window(app.handle(), windows::MAIN, None)?;
            for (label, geometry) in others.iter().zip(places) {
                // A window that cannot be made keeps its session file for the next start; nothing of it is
                // pruned meanwhile, because it never says what it holds.
                if let Err(e) = create_window(app.handle(), label, geometry) {
                    eprintln!("[windows] could not open {label}: {e}");
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            let app = window.app_handle();
            match event {
                tauri::WindowEvent::Focused(true) => app.state::<windows::Windows>().focused(window.label()),
                tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => windows::track(app, window),
                tauri::WindowEvent::CloseRequested { .. } if window.label() == windows::MAIN => {
                    app.state::<windows::Windows>().main_close_requested();
                }
                tauri::WindowEvent::Destroyed => windows::destroyed(app, window.label()),
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            frontend_log,
            open_url_hook,
            document_no_clean,
            open_in_default_app,
            read_document,
            show_window,
            initial_paths,
            read_file,
            write_file,
            write_binary,
            mdz_open,
            mdz_assets,
            mdz_save,
            mdz_save_as,
            mdz_create,
            mdz_add_image,
            mdz_unused_images,
            mdz_remove_unused,
            mdz_extract,
            rename_file,
            recycle_file,
            recycle_restore,
            stat_file,
            stat_files,
            windows::finish_interrupted_saves,
            large_open,
            large_info,
            large_lines,
            large_search,
            large_search_cancel,
            large_refresh,
            large_close,
            large_edit,
            large_undo,
            large_text,
            large_save,
            large_backup,
            large_restore,
            large_journal_exists,
            windows::session_load,
            windows::session_save,
            backup_write,
            backup_read,
            backup_versions,
            backup_read_version,
            windows::backup_keep,
            windows::backup_prune,
            windows::window_paths,
            windows::path_elsewhere,
            windows::take_activation,
            windows::tab_move,
            windows::tabs_offered,
            windows::tab_take,
            windows::tab_done,
            windows::drop_target,
            windows::window_close_kind,
            windows::window_close,
            windows::windows_flush,
            windows::flush_ack,
            windows::config_changed,
            windows::run_in_main,
            windows::window_list,
            windows::test_close_window,
            config_read,
            config_file,
            config_dir,
            languagetool_check,
            languagetool_local_status,
            languagetool_local_install,
            languagetool_local_cancel,
            languagetool_local_stop,
            languagetool_local_remove,
            integration_status,
            integration_register,
            integration_open_default_apps,
            integration_unregister,
            integration_dismiss_offer,
            update::update_check,
            update::update_status,
            update::update_install,
        ])
        .build(tauri::generate_context!())
        .expect("error while running Kladde")
        .run(|app, event| {
            // However the process ends (the main window closed, an update's installer): the windows that are
            // open now come back at the next start, so their going away is not a "closed by the user".
            if let tauri::RunEvent::ExitRequested { .. } = event {
                app.state::<windows::Windows>().exiting();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn command_line_paths_keep_their_names() {
        let cwd = Path::new(r"C:\work");
        let args = [
            r"C:\notes\todo.",
            "-x",
            r"draft.txt",
            r"..\other.md",
            r"\\server\share\a b.txt",
            r"C:\notes\.\sub\..\todo.",
            "C:/notes/x/../plan.md",
            r"\\server\share\dir\..\c.txt",
        ]
        .map(String::from);
        assert_eq!(
            paths_from_args(args, cwd),
            [
                r"C:\notes\todo.",
                r"C:\work\draft.txt",
                r"C:\other.md",
                r"\\server\share\a b.txt",
                r"C:\notes\todo.",
                r"C:\notes\plan.md",
                r"\\server\share\c.txt",
            ]
        );
    }

    #[test]
    fn the_document_cleaning_is_only_switched_off_in_an_isolated_profile() {
        let one = Some(std::ffi::OsString::from("1"));
        assert!(!no_clean_for(false, one.clone()));
        assert!(no_clean_for(true, one));
        for other in ["", "0", "true", "yes", "1 "] {
            assert!(!no_clean_for(true, Some(std::ffi::OsString::from(other))), "{other:?}");
        }
        assert!(!no_clean_for(true, None));
    }

    #[test]
    fn the_open_url_log_needs_an_isolated_profile() {
        let log = Some(std::ffi::OsString::from("urls.txt"));
        assert_eq!(open_url_log_for(false, log.clone()), None);
        assert_eq!(open_url_log_for(true, log.clone()), Some(PathBuf::from("urls.txt")));
        assert_eq!(open_url_log_for(true, Some(std::ffi::OsString::new())), None);
        assert_eq!(open_url_log_for(true, None), None);
    }

    #[test]
    fn background_instances_keep_rendering_and_open_devtools_only_on_request() {
        let args = background_browser_args(None);
        // One --disable-features switch: Chromium only reads the last one, so wry's defaults go in it too.
        assert_eq!(args.matches("--disable-features=").count(), 1);
        assert!(args.contains(WEBVIEW_DISABLED_FEATURES));
        assert!(args.contains("CalculateNativeWinOcclusion"));
        assert!(!args.contains("--remote-debugging-port"));
        assert!(background_browser_args(Some(9340)).ends_with(" --remote-debugging-port=9340"));
    }
}
