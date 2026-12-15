//! Several windows in one process (issue #45): which windows exist, their session files and places on the
//! screen, the hand-over of tabs between them, and everything that has to be decided for all windows at once
//! (which backups may be deleted, which window has a file open, finishing killed saves, quitting).
//!
//! The first window is `main` and keeps `session.json`; every other window is `w-<n>` with `window-<n>.json`.
//! Backups and large-file journals stay in the one `backup` folder, named by tab id, so a tab that changes
//! windows keeps them. See docs/architecture.md, "Windows".

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewWindow};

use crate::session;

pub const MAIN: &str = "main";

/// How long a window that exists may take to accept a tab, and a new one to start and accept it.
const TAKE_TIMEOUT: Duration = Duration::from_secs(10);
const TAKE_TIMEOUT_NEW: Duration = Duration::from_secs(30);
/// How long the windows get to write their sessions when Kladde quits or installs an update.
const FLUSH_TIMEOUT: Duration = Duration::from_secs(5);
/// A close request for another window waits this long for one for the main window: a request to end the
/// process (`taskkill`, an installer) asks every window at the same moment, and then nothing is moved.
const CLOSE_GRACE: Duration = Duration::from_millis(150);

pub fn label_of(n: u32) -> String {
    format!("w-{n}")
}

/// The number of a window that is not the main one.
pub fn number_of(label: &str) -> Option<u32> {
    let n: u32 = label.strip_prefix("w-")?.parse().ok()?;
    (n > 0 && label_of(n) == label).then_some(n)
}

/// The session file of a window: `session.json` stays the main window's, so an older Kladde and an older
/// profile keep working.
pub fn session_file(label: &str) -> Option<String> {
    if label == MAIN {
        return Some("session.json".into());
    }
    number_of(label).map(|n| format!("window-{n}.json"))
}

fn label_of_file(name: &str) -> Option<String> {
    let n: u32 = name.strip_prefix("window-")?.strip_suffix(".json")?.parse().ok()?;
    let label = label_of(n);
    (session_file(&label).as_deref() == Some(name)).then_some(label)
}

fn same_path_key(path: &str) -> String {
    path.replace('/', "\\").to_lowercase()
}

// ---------------------------------------------------------------- places on the screen

/// A rectangle in physical pixels of the virtual screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Where a window is when it is neither maximized nor minimized (outer position and size, physical pixels),
/// and whether it is maximized.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Geometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

/// The part of a window's top edge that must be on a monitor for the window to count as reachable.
const GRAB_WIDTH: i32 = 120;
const GRAB_HEIGHT: i32 = 24;
/// Where the pointer holds a dropped tab, from the window's top left corner (logical pixels): inside the
/// first tab, below the title bar.
const TAB_GRAB_X: f64 = 70.0;
const TAB_GRAB_Y: f64 = 48.0;
/// How far "Move to new window" puts the new window from the old one (logical pixels).
const NEW_WINDOW_OFFSET: f64 = 40.0;

/// Moves a window into a work area, and makes it smaller where it does not fit.
pub fn clamp_into(g: Geometry, area: Rect) -> Geometry {
    let width = g.width.min(area.width).max(1);
    let height = g.height.min(area.height).max(1);
    let max_x = area.x + (area.width - width.min(area.width)) as i32;
    let max_y = area.y + (area.height - height.min(area.height)) as i32;
    Geometry { x: g.x.clamp(area.x, max_x.max(area.x)), y: g.y.clamp(area.y, max_y.max(area.y)), width, height, ..g }
}

/// Whether enough of the window's title bar lies on the work area to take hold of it.
fn reachable(g: &Geometry, area: &Rect) -> bool {
    let overlap = |a0: i32, a1: i32, b0: i32, b1: i32| a1.min(b1) - a0.max(b0);
    let across = overlap(g.x, g.x + g.width as i32, area.x, area.x + area.width as i32);
    let down = overlap(g.y, g.y + GRAB_HEIGHT, area.y, area.y + area.height as i32);
    across >= GRAB_WIDTH.min(g.width as i32) && down >= GRAB_HEIGHT.min(g.height as i32)
}

/// A remembered place, on the monitors that are there now (the first is the primary one): unchanged while its
/// title bar is on one of them, otherwise moved onto the primary monitor. A monitor that was unplugged must
/// not leave a window where nobody can reach it.
pub fn onto_monitors(g: Geometry, areas: &[Rect]) -> Geometry {
    match areas.first() {
        Some(primary) if !areas.iter().any(|a| reachable(&g, a)) => clamp_into(g, *primary),
        _ => g,
    }
}

/// The place of a window made for a tab that was dropped at `point`: the tab strip under the pointer, the
/// size of the window it came from, inside the monitor's work area.
pub fn dropped_at(point: (i32, i32), size: (u32, u32), scale: f64, area: Rect) -> Geometry {
    let x = point.0 - (TAB_GRAB_X * scale).round() as i32;
    let y = point.1 - (TAB_GRAB_Y * scale).round() as i32;
    clamp_into(Geometry { x, y, width: size.0, height: size.1, maximized: false }, area)
}

/// The place of a window made by "Move to new window": a little down and to the right of its source.
pub fn offset_from(source: Rect, scale: f64, area: Rect) -> Geometry {
    let by = (NEW_WINDOW_OFFSET * scale).round() as i32;
    clamp_into(Geometry { x: source.x + by, y: source.y + by, width: source.width, height: source.height, maximized: false }, area)
}

const GEOMETRY_FILE: &str = "windows.json";

#[derive(Serialize, Deserialize, Default)]
struct GeometryFile {
    version: u32,
    windows: HashMap<String, Geometry>,
}

pub fn load_geometry(dir: &Path) -> HashMap<String, Geometry> {
    fs::read(dir.join(GEOMETRY_FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<GeometryFile>(&bytes).ok())
        .map(|file| file.windows)
        .unwrap_or_default()
}

fn save_geometry(dir: &Path, windows: &HashMap<String, Geometry>) {
    let file = GeometryFile { version: 1, windows: windows.clone() };
    match serde_json::to_vec(&file) {
        Ok(json) => {
            if let Err(e) = crate::files::write_atomic(&dir.join(GEOMETRY_FILE), &json) {
                eprintln!("[windows] could not save {GEOMETRY_FILE}: {e}");
            }
        }
        Err(e) => eprintln!("[windows] could not save {GEOMETRY_FILE}: {e}"),
    }
}

// ---------------------------------------------------------------- the sessions at the start

/// A file a window has open: no other window opens it (`text`: in a tab that can write it).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OpenPath {
    pub path: String,
    pub text: bool,
}

/// What the session files say at the start, with every tab in one window only.
#[derive(Debug, Default, PartialEq)]
pub struct Startup {
    /// The session each window restores, by label. The main window has none on a first start.
    pub sessions: HashMap<String, String>,
    /// The other windows to open, in the order of their numbers.
    pub windows: Vec<String>,
    /// Windows whose session has no tab left (or cannot be read): they are not opened and their file goes.
    pub stale: Vec<String>,
    /// Every file path a session names: a save that was killed is finished for these before a tab is restored.
    pub paths: Vec<String>,
    /// The files of each window, until the window itself says what it has open.
    pub open: HashMap<String, Vec<OpenPath>>,
    /// Windows whose session file is there but could not be read now (held by another program, say). They are
    /// not opened, the file stays for the next start, and nothing is pruned in this run: their backups are
    /// only named by a file nobody could read.
    pub unread: Vec<String>,
}

/// Decides what each window restores from the session files as they are on disk (`(label, json)`).
///
/// A kill in the middle of a move leaves a tab in two sessions (the target lists it before the source drops
/// it, see docs/architecture.md): the main window keeps it, then the window with the lower number, and the
/// other one loses it. A session that lost nothing is passed on byte for byte. A file tab without unsaved
/// text whose path another window already has is dropped too; one with unsaved text is kept, because its
/// backup must never be thrown away unseen.
pub fn plan_startup(mut stored: Vec<(String, String)>) -> Startup {
    stored.sort_by_key(|(label, _)| number_of(label).unwrap_or(0));
    let mut plan = Startup::default();
    let mut ids: HashSet<String> = HashSet::new();
    let mut texts: HashSet<String> = HashSet::new();
    for (label, json) in stored {
        let main = label == MAIN;
        if !main && number_of(&label).is_none() {
            continue;
        }
        let mut value: Value = match serde_json::from_str(&json) {
            Ok(value) => value,
            Err(_) => {
                // The window says so itself, as it always did; another window has nothing to open.
                if main {
                    plan.sessions.insert(label, json);
                } else {
                    plan.stale.push(label);
                }
                continue;
            }
        };
        let Some(tabs) = value.get_mut("tabs").and_then(Value::as_array_mut) else {
            if main {
                plan.sessions.insert(label, json);
            } else {
                plan.stale.push(label);
            }
            continue;
        };
        let before = tabs.len();
        let mut own_ids = Vec::new();
        let mut own_texts = Vec::new();
        let mut open = Vec::new();
        tabs.retain(|tab| {
            let text = |name: &str| tab.get(name).and_then(Value::as_str);
            let Some(id) = text("id") else { return true };
            if ids.contains(id) {
                return false;
            }
            // A kind this version does not know opens as text, so it counts as a tab that writes its file.
            let writes = !matches!(text("kind"), Some("image" | "document" | "compare" | "settings"));
            if let Some(path) = text("path") {
                let key = same_path_key(path);
                let unsaved = tab.get("hasBackup").and_then(Value::as_bool).unwrap_or(false) || text("kind") == Some("large");
                if writes && !unsaved && texts.contains(&key) {
                    return false;
                }
                plan.paths.push(path.to_string());
                if writes {
                    own_texts.push(key);
                }
                open.push(OpenPath { path: path.to_string(), text: writes });
            }
            own_ids.push(id.to_string());
            true
        });
        let changed = tabs.len() != before;
        if !main && tabs.is_empty() {
            plan.stale.push(label);
            continue;
        }
        ids.extend(own_ids);
        texts.extend(own_texts);
        plan.open.insert(label.clone(), open);
        if !main {
            plan.windows.push(label.clone());
        }
        plan.sessions.insert(label, if changed { value.to_string() } else { json });
    }
    plan
}

/// Reads the session files of a data folder and removes those of windows that are not opened again.
pub fn read_startup(dir: &Path) -> Startup {
    let mut stored = Vec::new();
    let mut unread = Vec::new();
    if let Ok(json) = fs::read_to_string(dir.join("session.json")) {
        stored.push((MAIN.to_string(), json));
    }
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let Some(label) = label_of_file(&entry.file_name().to_string_lossy()) else { continue };
            match fs::read_to_string(entry.path()) {
                Ok(json) => stored.push((label, json)),
                Err(e) => {
                    eprintln!("[windows] could not read {}: {e}", entry.path().display());
                    unread.push(label);
                }
            }
        }
    }
    let mut plan = plan_startup(stored);
    plan.unread = unread;
    for label in &plan.stale {
        if let Some(name) = session_file(label) {
            let _ = fs::remove_file(dir.join(name));
        }
    }
    plan
}

// ---------------------------------------------------------------- state

#[derive(Debug, PartialEq, Eq)]
enum TransferState {
    /// Waiting for the target window to take it.
    Offered,
    /// The target has the tabs and is adding them.
    Taken,
    Done(bool),
}

struct Transfer {
    target: String,
    payload: Option<String>,
    state: TransferState,
    since: Instant,
}

#[derive(Default, PartialEq, Eq)]
enum Finish {
    #[default]
    Waiting,
    Running,
    Done,
}

#[derive(Default)]
struct Inner {
    /// Every window that exists (or is about to), the main one included.
    labels: HashSet<String>,
    next: u32,
    /// A window's session file could not be read at the start: no backup is deleted in this run.
    prune_blocked: bool,
    last_focused: Option<String>,
    /// The sessions read at the start, until their window asks for them.
    sessions: HashMap<String, String>,
    startup_paths: Vec<String>,
    finish: Finish,
    /// Windows of the start that have not shown themselves yet.
    awaiting_show: HashSet<String>,
    /// The tab ids whose backups each window needs, as the window last said.
    keeps: HashMap<String, HashSet<String>>,
    open: HashMap<String, Vec<OpenPath>>,
    geometry: HashMap<String, Geometry>,
    geometry_dirty: bool,
    geometry_saver: bool,
    transfers: HashMap<u64, Transfer>,
    next_transfer: u64,
    quitting: bool,
    main_close: Option<Instant>,
    /// Windows that still have to say that their session is written (`windows_flush`).
    flushing: HashSet<String>,
    /// The file each window is to show, asked for by another window that was told to open it.
    activate: HashMap<String, Activation>,
}

/// A file a window is to bring to the front (`text_only`: in a tab that can write it, not in a viewer).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activation {
    path: String,
    text_only: bool,
}

/// Process-wide state of the windows (managed by Tauri).
#[derive(Default)]
pub struct Windows {
    inner: Mutex<Inner>,
    changed: Condvar,
    /// Held while a window says which backups it needs and while backups are deleted, so that no pruning
    /// works on a list that a window has just replaced (see `backup_prune`).
    pruning: Mutex<()>,
}

impl Windows {
    pub fn new(startup: Startup, geometry: HashMap<String, Geometry>) -> Self {
        let mut inner = Inner::default();
        inner.labels.insert(MAIN.to_string());
        for label in &startup.windows {
            inner.labels.insert(label.clone());
            inner.awaiting_show.insert(label.clone());
        }
        inner.awaiting_show.insert(MAIN.to_string());
        // Numbers are not reused while a window file of that number may still be around.
        inner.next = startup.windows.iter().chain(&startup.stale).chain(&startup.unread).filter_map(|l| number_of(l)).max().unwrap_or(0);
        inner.prune_blocked = !startup.unread.is_empty();
        inner.geometry = geometry.into_iter().filter(|(label, _)| startup.windows.contains(label)).collect();
        inner.sessions = startup.sessions;
        inner.startup_paths = startup.paths;
        inner.open = startup.open;
        Windows { inner: Mutex::new(inner), ..Default::default() }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn exists(&self, label: &str) -> bool {
        self.lock().labels.contains(label)
    }

    pub fn labels(&self) -> Vec<String> {
        let mut labels: Vec<String> = self.lock().labels.iter().cloned().collect();
        labels.sort_by_key(|l| number_of(l).unwrap_or(0));
        labels
    }

    /// A label for a new window. It counts as existing from now on, so nothing is pruned before it has said
    /// what it holds.
    pub fn allocate(&self) -> String {
        let mut inner = self.lock();
        inner.next += 1;
        let label = label_of(inner.next);
        inner.labels.insert(label.clone());
        label
    }

    /// The window is gone: nothing waits for it any more and its tabs are someone else's.
    pub fn forget(&self, label: &str) {
        let mut inner = self.lock();
        inner.labels.remove(label);
        inner.keeps.remove(label);
        inner.open.remove(label);
        inner.sessions.remove(label);
        inner.awaiting_show.remove(label);
        inner.flushing.remove(label);
        inner.activate.remove(label);
        if inner.geometry.remove(label).is_some() {
            inner.geometry_dirty = true;
        }
        if inner.last_focused.as_deref() == Some(label) {
            inner.last_focused = None;
        }
        drop(inner);
        self.changed.notify_all();
    }

    pub fn focused(&self, label: &str) {
        self.lock().last_focused = Some(label.to_string());
    }

    /// The window that had the focus last: files from Explorer and the command line open there.
    pub fn last_focused(&self) -> String {
        let inner = self.lock();
        inner.last_focused.clone().filter(|l| inner.labels.contains(l)).unwrap_or_else(|| MAIN.to_string())
    }

    fn take_session(&self, label: &str) -> Option<String> {
        self.lock().sessions.remove(label)
    }

    // -------- backups

    fn set_keep(&self, label: &str, keep: Vec<String>) {
        let mut inner = self.lock();
        if inner.labels.contains(label) {
            inner.keeps.insert(label.to_string(), keep.into_iter().collect());
        }
    }

    /// The tab ids whose backups and journals must stay: what all windows together need. None while a window
    /// has not said yet what it holds (it is still starting): nothing may be deleted then.
    pub fn keep_all(&self) -> Option<HashSet<String>> {
        let inner = self.lock();
        if inner.prune_blocked || !inner.labels.iter().all(|label| inner.keeps.contains_key(label)) {
            return None;
        }
        Some(inner.keeps.values().flatten().cloned().collect())
    }

    /// No backup is deleted any more in this run.
    pub fn block_pruning(&self) {
        self.lock().prune_blocked = true;
    }

    // -------- one window per file

    fn set_open(&self, label: &str, open: Vec<OpenPath>) {
        let mut inner = self.lock();
        if inner.labels.contains(label) {
            inner.open.insert(label.to_string(), open);
        }
    }

    /// Another window that has the file open (`text_only`: in a tab that can write it).
    pub fn holder_of(&self, except: &str, path: &str, text_only: bool) -> Option<String> {
        let key = same_path_key(path);
        let inner = self.lock();
        let mut holders: Vec<&String> = inner
            .open
            .iter()
            .filter(|(label, open)| {
                label.as_str() != except
                    && inner.labels.contains(*label)
                    && open.iter().any(|o| (o.text || !text_only) && same_path_key(&o.path) == key)
            })
            .map(|(label, _)| label)
            .collect();
        holders.sort_by_key(|l| number_of(l).unwrap_or(0));
        holders.first().map(|l| l.to_string())
    }

    /// Kept until the window asks: the event that tells it may come before its page listens.
    fn ask_to_activate(&self, label: &str, path: &str, text_only: bool) {
        self.lock().activate.insert(label.to_string(), Activation { path: path.to_string(), text_only });
    }

    fn take_activation(&self, label: &str) -> Option<Activation> {
        self.lock().activate.remove(label)
    }

    // -------- tabs that change windows

    fn offer(&self, target: &str, payload: String) -> u64 {
        let mut inner = self.lock();
        inner.next_transfer += 1;
        let id = inner.next_transfer;
        let transfer = Transfer { target: target.to_string(), payload: Some(payload), state: TransferState::Offered, since: Instant::now() };
        inner.transfers.insert(id, transfer);
        id
    }

    /// The offers a window has not taken yet (a new window asks when it is up; it was not there for the event).
    fn offered_to(&self, label: &str) -> Vec<u64> {
        let inner = self.lock();
        let mut ids: Vec<u64> = inner
            .transfers
            .iter()
            .filter(|(_, t)| t.target == label && t.state == TransferState::Offered)
            .map(|(id, _)| *id)
            .collect();
        ids.sort_unstable();
        ids
    }

    /// The target takes the tabs. None when the offer is gone: the source gave up waiting and keeps them.
    fn take(&self, id: u64, label: &str) -> Option<String> {
        let mut inner = self.lock();
        let transfer = inner.transfers.get_mut(&id)?;
        if transfer.target != label || transfer.state != TransferState::Offered {
            return None;
        }
        transfer.state = TransferState::Taken;
        transfer.payload.take()
    }

    fn done(&self, id: u64, label: &str, ok: bool) {
        let mut inner = self.lock();
        if let Some(transfer) = inner.transfers.get_mut(&id) {
            if transfer.target == label && transfer.state != TransferState::Done(true) {
                transfer.state = TransferState::Done(ok);
            }
        }
        drop(inner);
        self.changed.notify_all();
    }

    /// Waits for the target's answer. True: the target has the tabs in its session, the source drops them.
    /// False: the source keeps them (the target refused, never took them in time, or is gone). An offer that
    /// was taken is waited for without a limit: the target has the tabs and will say what became of them.
    fn wait(&self, id: u64, take_timeout: Duration) -> bool {
        let mut inner = self.lock();
        loop {
            let Some(transfer) = inner.transfers.get(&id) else { return false };
            let ended = match transfer.state {
                TransferState::Done(ok) => Some(ok),
                _ if !inner.labels.contains(&transfer.target) => Some(false),
                TransferState::Offered if transfer.since.elapsed() >= take_timeout => Some(false),
                _ => None,
            };
            if let Some(ok) = ended {
                inner.transfers.remove(&id);
                return ok;
            }
            inner = self.changed.wait_timeout(inner, Duration::from_millis(100)).unwrap_or_else(|e| e.into_inner()).0;
        }
    }

    // -------- quitting

    pub fn quitting(&self) -> bool {
        self.lock().quitting
    }

    /// The process is ending (the main window is gone, an update is being installed): the windows that are
    /// destroyed from now on were not closed by the user, and come back at the next start.
    pub fn exiting(&self) {
        self.lock().quitting = true;
    }

    pub fn main_close_requested(&self) {
        self.lock().main_close = Some(Instant::now());
    }

    /// Whether the whole process is being closed, not one window.
    fn closing_all(&self) -> bool {
        let inner = self.lock();
        inner.quitting || inner.main_close.is_some_and(|at| at.elapsed() < Duration::from_secs(3))
    }

    fn flush_begin(&self, asking: &str, quit: bool) -> Vec<String> {
        let mut inner = self.lock();
        if quit {
            inner.quitting = true;
        }
        let others: Vec<String> = inner.labels.iter().filter(|l| l.as_str() != asking).cloned().collect();
        inner.flushing = others.iter().cloned().collect();
        others
    }

    fn flush_ack(&self, label: &str) {
        self.lock().flushing.remove(label);
        self.changed.notify_all();
    }

    fn flush_wait(&self, timeout: Duration) {
        let end = Instant::now() + timeout;
        let mut inner = self.lock();
        while !inner.flushing.is_empty() && Instant::now() < end {
            inner = self.changed.wait_timeout(inner, Duration::from_millis(100)).unwrap_or_else(|e| e.into_inner()).0;
        }
        inner.flushing.clear();
    }

    // -------- places

    pub fn geometry_of(&self, label: &str) -> Option<Geometry> {
        self.lock().geometry.get(label).copied()
    }

    fn set_geometry(&self, label: &str, geometry: Geometry) {
        let mut inner = self.lock();
        if inner.labels.contains(label) && inner.geometry.insert(label.to_string(), geometry) != Some(geometry) {
            inner.geometry_dirty = true;
        }
    }

    fn geometry_snapshot(&self) -> HashMap<String, Geometry> {
        let mut inner = self.lock();
        inner.geometry_dirty = false;
        inner.geometry.clone()
    }

    /// True for the caller that has to start the thread which writes `windows.json` a moment later.
    fn geometry_needs_saver(&self) -> bool {
        let mut inner = self.lock();
        if !inner.geometry_dirty || inner.geometry_saver {
            return false;
        }
        inner.geometry_saver = true;
        true
    }

    /// For the saver thread: the places to write, or None when nothing changed and the thread may end.
    fn geometry_to_save(&self) -> Option<HashMap<String, Geometry>> {
        let mut inner = self.lock();
        if !inner.geometry_dirty {
            inner.geometry_saver = false;
            return None;
        }
        inner.geometry_dirty = false;
        Some(inner.geometry.clone())
    }

    /// A window of the start has shown itself. True when it was the last one: the main window then gets the focus.
    pub fn shown(&self, label: &str) -> bool {
        let mut inner = self.lock();
        inner.awaiting_show.remove(label) && inner.awaiting_show.is_empty()
    }

    pub fn all_shown(&self) -> bool {
        self.lock().awaiting_show.is_empty()
    }
}

// ---------------------------------------------------------------- windows on the screen

fn isolated() -> bool {
    session::isolated_profile().is_some()
}

/// Brings a window to the front. Never for a test instance: its windows stay in the background (lib.rs).
pub fn raise(window: &WebviewWindow) {
    if isolated() {
        return;
    }
    let _ = window.unminimize();
    let _ = window.set_focus();
}

fn rect_of(monitor: &tauri::Monitor) -> Rect {
    let area = monitor.work_area();
    Rect { x: area.position.x, y: area.position.y, width: area.size.width, height: area.size.height }
}

/// The work areas of the monitors, the primary one first.
pub fn work_areas(app: &AppHandle) -> Vec<Rect> {
    let primary = app.primary_monitor().ok().flatten().map(|m| rect_of(&m));
    let mut areas: Vec<Rect> = primary.into_iter().collect();
    for monitor in app.available_monitors().unwrap_or_default() {
        let rect = rect_of(&monitor);
        if !areas.contains(&rect) {
            areas.push(rect);
        }
    }
    areas
}

/// Puts a window that is still hidden where it was. Twice: a move onto a monitor with another scale factor
/// changes the size, and only the second round sets it at the scale that then applies.
pub fn place(window: &WebviewWindow, geometry: Geometry) {
    for _ in 0..2 {
        let _ = window.set_position(PhysicalPosition::new(geometry.x, geometry.y));
        let (Ok(outer), Ok(inner)) = (window.outer_size(), window.inner_size()) else { continue };
        let width = geometry.width.saturating_sub(outer.width.saturating_sub(inner.width)).max(1);
        let height = geometry.height.saturating_sub(outer.height.saturating_sub(inner.height)).max(1);
        let _ = window.set_size(PhysicalSize::new(width, height));
    }
    if geometry.maximized {
        let _ = window.maximize();
    }
}

/// Remembers where a window is, for the next start. The main window is the window-state plugin's.
pub fn track(app: &AppHandle, window: &tauri::Window) {
    let label = window.label();
    if label == MAIN || isolated() || !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(true) {
        return;
    }
    let state = app.state::<Windows>();
    let maximized = window.is_maximized().unwrap_or(false);
    let geometry = if maximized {
        // The place it returns to when it is restored is the one seen before it was maximized.
        match state.geometry_of(label) {
            Some(known) => Geometry { maximized: true, ..known },
            None => return,
        }
    } else {
        let (Ok(position), Ok(size)) = (window.outer_position(), window.outer_size()) else { return };
        Geometry { x: position.x, y: position.y, width: size.width, height: size.height, maximized: false }
    };
    state.set_geometry(label, geometry);
    save_geometry_soon(app);
}

/// Writes `windows.json` shortly after the last change: a window that is dragged reports a move per frame.
pub fn save_geometry_soon(app: &AppHandle) {
    if !app.state::<Windows>().geometry_needs_saver() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(400));
        let Some(windows) = app.state::<Windows>().geometry_to_save() else { break };
        if let Ok(dir) = session::data_dir(&app) {
            save_geometry(&dir, &windows);
        }
    });
}

fn save_geometry_now(app: &AppHandle) {
    if let Ok(dir) = session::data_dir(app) {
        save_geometry(&dir, &app.state::<Windows>().geometry_snapshot());
    }
}

/// A window is gone (closed by Kladde, or destroyed by anything else).
pub fn destroyed(app: &AppHandle, label: &str) {
    let state = app.state::<Windows>();
    // Closing the main window quits Kladde with all its windows. Its page made every window write its session
    // first (`windows_flush`); a main window that went away any other way still leaves the sessions that the
    // windows keep writing as they change.
    if label == MAIN {
        state.exiting();
        save_geometry_now(app);
        app.exit(0);
        return;
    }
    // Kladde is ending: this window was not closed, it comes back where it is.
    if state.quitting() {
        return;
    }
    // A window that Kladde closed itself was forgotten first (`window_close`, a failed `tab_move`). This one
    // went away some other way: its session file is still there and names backups, so nothing is pruned in
    // this run. It comes back with its tabs at the next start.
    if state.exists(label) {
        state.block_pruning();
    }
    state.forget(label);
    save_geometry_soon(app);
}

fn default_size(app: &AppHandle, scale: f64) -> (u32, u32) {
    let config = app.config().app.windows.iter().find(|w| w.label == MAIN).cloned();
    let (width, height) = config.map(|c| (c.width, c.height)).unwrap_or((1100.0, 760.0));
    ((width * scale).round() as u32, (height * scale).round() as u32)
}

/// Where a new window for a moved tab goes.
fn new_geometry(app: &AppHandle, source: &WebviewWindow, at: Option<(i32, i32)>) -> Geometry {
    let monitor = match at {
        Some((x, y)) => app.monitor_from_point(x as f64, y as f64).ok().flatten(),
        None => source.current_monitor().ok().flatten(),
    }
    .or_else(|| app.primary_monitor().ok().flatten());
    let (area, scale) = match &monitor {
        Some(monitor) => (rect_of(monitor), monitor.scale_factor()),
        None => (Rect { x: 0, y: 0, width: 1920, height: 1080 }, 1.0),
    };
    let normal = !source.is_maximized().unwrap_or(false) && !source.is_minimized().unwrap_or(false);
    let size = match source.outer_size() {
        Ok(size) if normal => (size.width, size.height),
        _ => default_size(app, scale),
    };
    match at {
        Some(point) => dropped_at(point, size, scale, area),
        None => {
            let position = source.outer_position().map(|p| (p.x, p.y)).unwrap_or((area.x, area.y));
            // A test window is far off screen: its new window is placed as if it were at the corner.
            let position = if isolated() { (area.x, area.y) } else { position };
            offset_from(Rect { x: position.0, y: position.1, width: size.0, height: size.1 }, scale, area)
        }
    }
}

// ---------------------------------------------------------------- commands

#[tauri::command]
pub async fn session_load(window: WebviewWindow, state: State<'_, Windows>) -> Result<Option<String>, String> {
    // Read once, at the start, for all windows together (`read_startup`); a window made later has no session.
    Ok(state.take_session(window.label()))
}

#[tauri::command]
pub async fn session_save(app: AppHandle, window: WebviewWindow, json: String, state: State<'_, Windows>) -> Result<(), String> {
    let label = window.label();
    // A window that was closed has given its tabs away: a late write would bring its file back.
    if !state.exists(label) {
        return Ok(());
    }
    let name = session_file(label).ok_or_else(|| format!("Unknown window: {label}"))?;
    session::save(&app, &name, &json)
}

/// A window says which backups it needs from now on. Called before a session save writes any backup, so a
/// pruning started by another window can never delete a backup that is being written.
#[tauri::command]
pub async fn backup_keep(window: WebviewWindow, keep: Vec<String>, state: State<'_, Windows>) -> Result<(), String> {
    let _guard = state.pruning.lock().unwrap_or_else(|e| e.into_inner());
    state.set_keep(window.label(), keep);
    Ok(())
}

/// Deletes the backups and journals that no window needs. One window must never delete another window's:
/// the decision is made here, on what all windows hold, and not at all while one of them has not reported yet.
#[tauri::command]
pub async fn backup_prune(app: AppHandle, window: WebviewWindow, keep: Vec<String>, state: State<'_, Windows>) -> Result<(), String> {
    let dir = session::backup_dir(&app)?;
    let _guard = state.pruning.lock().unwrap_or_else(|e| e.into_inner());
    state.set_keep(window.label(), keep);
    match state.keep_all() {
        Some(keep) => session::prune(&dir, &keep),
        None => Ok(()),
    }
}

/// Resolves what a Kladde killed inside a save left next to the files of the sessions
/// (`files::finish_interrupted_save`). Every window calls this before it restores its tabs, and it runs once,
/// for the files of all sessions as they were at the start: a window made later must not "finish" a save that
/// another window is in the middle of. Best effort: a path that cannot be recovered is skipped.
#[tauri::command]
pub async fn finish_interrupted_saves(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Windows>();
        let paths = {
            let mut inner = state.lock();
            while inner.finish == Finish::Running {
                inner = state.changed.wait_timeout(inner, Duration::from_millis(100)).unwrap_or_else(|e| e.into_inner()).0;
            }
            if inner.finish == Finish::Done {
                return;
            }
            inner.finish = Finish::Running;
            std::mem::take(&mut inner.startup_paths)
        };
        for path in paths {
            if let Err(e) = crate::files::finish_interrupted_save(&crate::files::fs_path(Path::new(&path))) {
                eprintln!("Could not finish an interrupted save of {path}: {e}");
            }
        }
        state.lock().finish = Finish::Done;
        state.changed.notify_all();
    })
    .await
    .map_err(|e| e.to_string())
}

/// A window says which files it has open.
#[tauri::command]
pub async fn window_paths(window: WebviewWindow, open: Vec<OpenPath>, state: State<'_, Windows>) -> Result<(), String> {
    state.set_open(window.label(), open);
    Ok(())
}

/// Whether another window has the file open. With `focus`, that window shows the tab and comes to the front.
#[tauri::command]
pub async fn path_elsewhere(
    app: AppHandle,
    window: WebviewWindow,
    path: String,
    text_only: bool,
    focus: bool,
    state: State<'_, Windows>,
) -> Result<bool, String> {
    let Some(label) = state.holder_of(window.label(), &path, text_only) else { return Ok(false) };
    if focus {
        state.ask_to_activate(&label, &path, text_only);
        let _ = app.emit_to(label.as_str(), "activate-path", ());
        if let Some(other) = app.get_webview_window(&label) {
            raise(&other);
        }
    }
    Ok(true)
}

/// The file another window asked this one to show, once (after the "activate-path" event, and at the start).
#[tauri::command]
pub async fn take_activation(window: WebviewWindow, state: State<'_, Windows>) -> Result<Option<Activation>, String> {
    Ok(state.take_activation(window.label()))
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MoveTarget {
    /// A window that exists.
    Window { label: String },
    /// A new window where the tab was dropped (physical screen pixels).
    NewAt { x: i32, y: i32 },
    /// A new window next to the one the tab comes from ("Move to new window").
    NewOffset,
}

/// Hands tabs to another window and waits for its answer. The tabs travel as the JSON the page made; this
/// side only keeps it until the target takes it. True: the target has them in its session on disk and the
/// caller drops them. False: the caller keeps them.
#[tauri::command]
pub async fn tab_move(app: AppHandle, window: WebviewWindow, target: MoveTarget, payload: String, front: bool) -> Result<bool, String> {
    let source = window.label().to_string();
    let state = app.state::<Windows>();
    if state.quitting() {
        return Ok(false);
    }
    let (label, id, created) = match target {
        MoveTarget::Window { label } => {
            if label == source || !state.exists(&label) {
                return Ok(false);
            }
            let id = state.offer(&label, payload);
            let _ = app.emit_to(label.as_str(), "tab-incoming", id);
            (label, id, false)
        }
        MoveTarget::NewAt { .. } | MoveTarget::NewOffset => {
            let at = match target {
                MoveTarget::NewAt { x, y } => Some((x, y)),
                _ => None,
            };
            let geometry = new_geometry(&app, &window, at);
            let label = state.allocate();
            state.set_geometry(&label, geometry);
            // Offered before the window exists: it asks for its offers when its page is up.
            let id = state.offer(&label, payload);
            if let Err(e) = crate::create_window(&app, &label, Some(geometry)) {
                state.forget(&label);
                state.wait(id, Duration::ZERO);
                return Err(format!("Could not open a new window: {e}"));
            }
            (label, id, true)
        }
    };
    let waiter = app.clone();
    let timeout = if created { TAKE_TIMEOUT_NEW } else { TAKE_TIMEOUT };
    let ok = tauri::async_runtime::spawn_blocking(move || waiter.state::<Windows>().wait(id, timeout))
        .await
        .map_err(|e| e.to_string())?;
    let target_window = app.get_webview_window(&label);
    if created {
        if ok {
            save_geometry_soon(&app);
        } else if let Some(target_window) = target_window {
            // A window that never took its tab has nothing to show.
            state.forget(&label);
            let _ = target_window.destroy();
        }
    } else if ok && front {
        if let Some(target_window) = target_window {
            raise(&target_window);
        }
    }
    Ok(ok)
}

/// The offers waiting for this window.
#[tauri::command]
pub async fn tabs_offered(window: WebviewWindow, state: State<'_, Windows>) -> Result<Vec<u64>, String> {
    Ok(state.offered_to(window.label()))
}

/// The target takes the tabs of an offer; null when the offer is gone.
#[tauri::command]
pub async fn tab_take(window: WebviewWindow, id: u64, state: State<'_, Windows>) -> Result<Option<String>, String> {
    Ok(state.take(id, window.label()))
}

/// The target's answer: `ok` when the tabs are in its session on disk.
#[tauri::command]
pub async fn tab_done(window: WebviewWindow, id: u64, ok: bool, state: State<'_, Windows>) -> Result<(), String> {
    state.done(id, window.label(), ok);
    Ok(())
}

/// Test hook of `drop_target`: where a dragged tab is to count as dropped. Honored only with an isolated
/// profile, which in turn never looks at the real pointer (it is the user's).
#[derive(Deserialize)]
pub struct DropHint {
    label: Option<String>,
    x: Option<i32>,
    y: Option<i32>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DropTarget {
    /// Over another window of Kladde.
    Window { label: String },
    /// Anywhere else (physical screen pixels).
    Outside { x: i32, y: i32 },
}

fn drop_target_for(hint: Option<DropHint>, source: &str, exists: impl Fn(&str) -> bool) -> DropTarget {
    let hint = hint.unwrap_or(DropHint { label: None, x: None, y: None });
    match hint.label {
        Some(label) if label != source && exists(&label) => DropTarget::Window { label },
        _ => DropTarget::Outside { x: hint.x.unwrap_or(200), y: hint.y.unwrap_or(200) },
    }
}

/// The window of ours that is topmost under a point of the screen.
#[cfg(windows)]
fn window_at(app: &AppHandle, x: i32, y: i32) -> Option<String> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};
    // SAFETY: plain Win32 queries; a window that goes away meanwhile only makes them answer null.
    let root = unsafe {
        let hwnd = WindowFromPoint(POINT { x, y });
        if hwnd.is_null() {
            return None;
        }
        GetAncestor(hwnd, GA_ROOT)
    };
    app.webview_windows()
        .into_iter()
        .find(|(_, window)| window.hwnd().is_ok_and(|h| h.0 == root))
        .map(|(label, _)| label)
}

#[cfg(not(windows))]
fn window_at(_app: &AppHandle, _x: i32, _y: i32) -> Option<String> {
    None
}

/// Where a dragged tab was let go: over another window of Kladde (the one on top there), or anywhere else.
/// Asked of the system, not of the page: only it knows what is under the pointer outside the window.
#[tauri::command]
pub async fn drop_target(app: AppHandle, window: WebviewWindow, hint: Option<DropHint>, state: State<'_, Windows>) -> Result<DropTarget, String> {
    let source = window.label();
    if isolated() {
        return Ok(drop_target_for(hint, source, |label| state.exists(label)));
    }
    let point = app.cursor_position().map_err(|e| e.to_string())?;
    let (x, y) = (point.x.round() as i32, point.y.round() as i32);
    Ok(match window_at(&app, x, y) {
        Some(label) if label != source && state.exists(&label) => DropTarget::Window { label },
        _ => DropTarget::Outside { x, y },
    })
}

/// What a close request for a window that is not the main one means: `"window"` (the user closes it: its tabs
/// go back to the main window) or `"quit"` (the whole process is asked to end: every window stays as it is and
/// comes back at the next start). It waits a moment for the main window's own close request.
#[tauri::command]
pub async fn window_close_kind(app: AppHandle) -> Result<&'static str, String> {
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(CLOSE_GRACE);
        if app.state::<Windows>().closing_all() { "quit" } else { "window" }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Closes a window that has no tab left (they went back to the main window, or the last one was closed): its
/// session file goes with it. Never the main window.
#[tauri::command]
pub async fn window_close(app: AppHandle, window: WebviewWindow, state: State<'_, Windows>) -> Result<(), String> {
    let label = window.label().to_string();
    let Some(name) = session_file(&label).filter(|_| label != MAIN) else {
        return Err("The main window is closed by quitting.".into());
    };
    // First: from now on a late session write of this window is ignored.
    state.forget(&label);
    let path: PathBuf = session::data_dir(&app)?.join(name);
    if let Err(e) = fs::remove_file(&path) {
        if e.kind() != std::io::ErrorKind::NotFound {
            eprintln!("[windows] could not remove {}: {e}", path.display());
        }
    }
    save_geometry_soon(&app);
    window.destroy().map_err(|e| e.to_string())
}

/// Makes every other window write its session and waits for them (a few seconds at most): before an update
/// is installed, which ends the process, and with `quit` when the main window closes (only it quits Kladde;
/// no tab changes windows any more then).
#[tauri::command]
pub async fn windows_flush(app: AppHandle, window: WebviewWindow, quit: bool) -> Result<(), String> {
    if quit && window.label() != MAIN {
        return Err("Only the main window quits Kladde.".into());
    }
    let others = app.state::<Windows>().flush_begin(window.label(), quit);
    for label in &others {
        let _ = app.emit_to(label.as_str(), "flush-session", quit);
    }
    tauri::async_runtime::spawn_blocking(move || app.state::<Windows>().flush_wait(FLUSH_TIMEOUT))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn flush_ack(window: WebviewWindow, state: State<'_, Windows>) -> Result<(), String> {
    state.flush_ack(window.label());
    Ok(())
}

/// A setting whose current state the windows keep in their sessions (word wrap, spell and grammar checking):
/// the settings page changed it, and the other windows follow like the one it was changed in.
#[derive(Clone, Serialize, Deserialize)]
pub struct Follow {
    name: String,
    value: bool,
}

#[derive(Clone, Serialize)]
struct ConfigChanged<'a> {
    name: &'a str,
    follow: Option<Follow>,
}

/// A window changed settings.json, keybindings.json or theme.css: the other windows read it again.
#[tauri::command]
pub async fn config_changed(
    app: AppHandle,
    window: WebviewWindow,
    name: String,
    follow: Option<Follow>,
    state: State<'_, Windows>,
) -> Result<(), String> {
    let name = session::check_name(&name)?;
    for label in state.labels() {
        if label != window.label() {
            let _ = app.emit_to(label.as_str(), "config-changed", ConfigChanged { name, follow: follow.clone() });
        }
    }
    Ok(())
}

/// Runs a command in the main window and brings it to the front: for what exists once only (the update check
/// and its banner).
#[tauri::command]
pub async fn run_in_main(app: AppHandle, action: String) -> Result<(), String> {
    app.emit_to(MAIN, "run-action", action).map_err(|e| e.to_string())?;
    if let Some(main) = app.get_webview_window(MAIN) {
        raise(&main);
    }
    Ok(())
}

#[derive(Serialize)]
pub struct WindowInfo {
    label: String,
    /// Where the window is, or (a test instance, which stays off screen) where it would be.
    geometry: Option<Geometry>,
}

/// The windows that exist, the main one first.
#[tauri::command]
pub async fn window_list(state: State<'_, Windows>) -> Result<Vec<WindowInfo>, String> {
    Ok(state.labels().into_iter().map(|label| WindowInfo { geometry: state.geometry_of(&label), label }).collect())
}

/// Test hook: asks a window to close like its title bar button does. Isolated profile only.
#[tauri::command]
pub async fn test_close_window(app: AppHandle, label: String) -> Result<(), String> {
    if !isolated() {
        return Err("Only for tests.".into());
    }
    let window = app.get_webview_window(&label).ok_or_else(|| format!("No window {label}"))?;
    window.close().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tab(id: &str, path: Option<&str>, kind: &str, has_backup: bool) -> Value {
        serde_json::json!({ "id": id, "kind": kind, "path": path, "title": id, "hasBackup": has_backup, "cursor": 0 })
    }

    fn session(tabs: &[Value]) -> String {
        serde_json::json!({ "version": 1, "activeId": null, "wordWrap": false, "zoom": 0, "tabs": tabs }).to_string()
    }

    fn ids(json: &str) -> Vec<String> {
        let value: Value = serde_json::from_str(json).unwrap();
        value["tabs"].as_array().unwrap().iter().map(|t| t["id"].as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn nothing_is_pruned_once_pruning_is_blocked() {
        let windows = Windows::new(Startup::default(), HashMap::new());
        windows.set_keep(MAIN, vec!["a".into()]);
        assert_eq!(windows.keep_all(), Some(HashSet::from(["a".to_string()])));
        windows.block_pruning();
        assert_eq!(windows.keep_all(), None);
    }

    #[test]
    fn labels_and_session_files() {
        assert_eq!(session_file(MAIN).as_deref(), Some("session.json"));
        assert_eq!(session_file("w-3").as_deref(), Some("window-3.json"));
        for bad in ["w-0", "w-03", "w-", "w-x", "x-1", "w-1 ", "../w-1", ""] {
            assert_eq!(session_file(bad), None, "{bad:?}");
        }
        assert_eq!(label_of_file("window-12.json").as_deref(), Some("w-12"));
        for bad in ["window-0.json", "window-01.json", "window-.json", "window-1.json.bak", "session.json", "windows.json"] {
            assert_eq!(label_of_file(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn an_old_single_session_is_passed_on_unchanged() {
        // Byte for byte, also with fields and spacing this version does not write.
        let old = r#"{ "version": 1, "activeId": "a", "wordWrap": true, "zoom": 2, "future": [1, 2],
            "tabs": [ { "id": "a", "kind": "text", "path": "C:\\notes\\a.txt", "title": "a.txt", "hasBackup": true, "cursor": 3 } ] }"#;
        let plan = plan_startup(vec![(MAIN.into(), old.into())]);
        assert_eq!(plan.sessions.get(MAIN).map(String::as_str), Some(old));
        assert!(plan.windows.is_empty() && plan.stale.is_empty());
        assert_eq!(plan.paths, [r"C:\notes\a.txt"]);
        assert_eq!(plan.open[MAIN], [OpenPath { path: r"C:\notes\a.txt".into(), text: true }]);
        // No session at all: the main window starts empty.
        assert_eq!(plan_startup(vec![]), Startup::default());
    }

    #[test]
    fn a_tab_in_two_sessions_is_restored_once() {
        // A kill between "the target wrote its session" and "the source wrote its own".
        let main = session(&[tab("a", Some(r"C:\a.txt"), "text", false), tab("moved", None, "text", true)]);
        let second = session(&[tab("moved", None, "text", true), tab("b", Some(r"C:\b.txt"), "text", false)]);
        let third = session(&[tab("b", Some(r"C:\b.txt"), "text", false), tab("moved", None, "text", true)]);
        let plan = plan_startup(vec![("w-3".into(), third), ("w-2".into(), second.clone()), (MAIN.into(), main.clone())]);
        // The main window comes first and loses nothing, so its session is the file as it is.
        assert_eq!(plan.sessions[MAIN], main);
        assert_eq!(ids(&plan.sessions["w-2"]), ["b"]);
        // Everything the third window lists is somewhere else already: it is not opened.
        assert_eq!(plan.windows, ["w-2"]);
        assert_eq!(plan.stale, ["w-3"]);
        assert!(!plan.sessions.contains_key("w-3"));
        // Other fields of a session that lost a tab stay.
        let value: Value = serde_json::from_str(&plan.sessions["w-2"]).unwrap();
        assert_eq!(value["version"], 1);
        assert_eq!(value["wordWrap"], false);
    }

    #[test]
    fn one_window_per_file_but_unsaved_text_is_never_dropped() {
        let main = session(&[tab("a", Some(r"C:\Notes\a.txt"), "text", false), tab("doc", Some(r"C:\x.docx"), "document", false)]);
        let other = session(&[
            // The same file without unsaved text: dropped (the path compares like the page does).
            tab("a2", Some("c:/notes/A.TXT"), "text", false),
            // The same file with unsaved text under another id: kept, its backup must not go unseen.
            tab("a3", Some(r"C:\notes\a.txt"), "text", true),
            // A large tab may have a journal whatever `hasBackup` says.
            tab("a4", Some(r"C:\notes\a.txt"), "large", false),
            // A viewer of a file is not a writer; a text tab of a file another window only views is fine.
            tab("x", Some(r"C:\x.docx"), "text", false),
            tab("doc2", Some(r"C:\notes\a.txt"), "document", false),
        ]);
        let plan = plan_startup(vec![(MAIN.into(), main), ("w-1".into(), other)]);
        assert_eq!(ids(&plan.sessions["w-1"]), ["a3", "a4", "x", "doc2"]);
        assert!(plan.open["w-1"].contains(&OpenPath { path: r"C:\notes\a.txt".into(), text: false }));
    }

    #[test]
    fn empty_and_unreadable_window_sessions_are_not_opened() {
        let plan = plan_startup(vec![
            (MAIN.into(), "not json".into()),
            ("w-1".into(), session(&[])),
            ("w-2".into(), "{".into()),
            ("w-4".into(), r#"{"version":1}"#.into()),
            ("w-5".into(), session(&[tab("t", None, "text", true)])),
            ("bogus".into(), session(&[tab("u", None, "text", true)])),
        ]);
        // The main window reports its unreadable session itself, as before.
        assert_eq!(plan.sessions[MAIN], "not json");
        assert_eq!(plan.windows, ["w-5"]);
        assert_eq!(plan.stale, ["w-1", "w-2", "w-4"]);
        // A new window never takes the number of a file that was just removed.
        let windows = Windows::new(plan, HashMap::new());
        assert_eq!(windows.allocate(), "w-6");
        assert_eq!(windows.allocate(), "w-7");
    }

    #[test]
    fn startup_reads_the_data_folder_and_removes_stale_files() {
        let dir = std::env::temp_dir().join(format!("kladde-windows-startup-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let main = session(&[tab("a", None, "text", true)]);
        fs::write(dir.join("session.json"), &main).unwrap();
        fs::write(dir.join("window-2.json"), session(&[tab("a", None, "text", true)])).unwrap();
        fs::write(dir.join("window-3.json"), session(&[tab("c", None, "text", true)])).unwrap();
        fs::write(dir.join("windows.json"), r#"{"version":1,"windows":{"w-3":{"x":5,"y":6,"width":700,"height":500,"maximized":true}}}"#).unwrap();
        let plan = read_startup(&dir);
        assert_eq!(plan.sessions[MAIN], main);
        assert_eq!(plan.windows, ["w-3"]);
        assert!(!dir.join("window-2.json").exists(), "the duplicate-only window file is removed");
        assert!(dir.join("window-3.json").exists());
        let geometry = load_geometry(&dir);
        assert_eq!(geometry["w-3"], Geometry { x: 5, y: 6, width: 700, height: 500, maximized: true });
        // Places of windows that are not opened are not kept.
        let windows = Windows::new(plan, HashMap::from([("w-3".into(), geometry["w-3"]), ("w-9".into(), geometry["w-3"])]));
        assert!(windows.geometry_of("w-3").is_some() && windows.geometry_of("w-9").is_none());
        save_geometry(&dir, &windows.geometry_snapshot());
        assert_eq!(load_geometry(&dir).len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_window_file_that_cannot_be_read_blocks_pruning_and_keeps_its_number() {
        let dir = std::env::temp_dir().join(format!("kladde-windows-unread-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("session.json"), session(&[tab("a", None, "text", true)])).unwrap();
        // A folder of that name cannot be read as a file, like a file another program holds.
        fs::create_dir_all(dir.join("window-4.json")).unwrap();
        let plan = read_startup(&dir);
        assert_eq!(plan.unread, ["w-4"]);
        assert!(plan.windows.is_empty() && plan.stale.is_empty());
        assert!(dir.join("window-4.json").exists(), "it stays for the next start");
        let windows = Windows::new(plan, HashMap::new());
        // Its backups are named by nothing this run can see: the main window alone must not prune.
        windows.set_keep(MAIN, vec!["a".into()]);
        assert_eq!(windows.keep_all(), None);
        // And a new window does not take its file.
        assert_eq!(windows.allocate(), "w-5");
        let _ = fs::remove_dir_all(&dir);
    }

    fn two_windows() -> Windows {
        let plan = plan_startup(vec![(MAIN.into(), session(&[])), ("w-1".into(), session(&[tab("b", None, "text", true)]))]);
        Windows::new(plan, HashMap::new())
    }

    #[test]
    fn nothing_is_pruned_until_every_window_has_reported() {
        let windows = two_windows();
        assert_eq!(windows.keep_all(), None);
        windows.set_keep(MAIN, vec!["a".into()]);
        // The other window is still starting: its backups are only named by its session file.
        assert_eq!(windows.keep_all(), None);
        windows.set_keep("w-1", vec!["b".into(), "c".into()]);
        assert_eq!(windows.keep_all(), Some(HashSet::from(["a".to_string(), "b".into(), "c".into()])));
        // A window that is being made counts from the moment it has a label.
        let new = windows.allocate();
        assert_eq!(windows.keep_all(), None);
        windows.set_keep(&new, vec![]);
        assert!(windows.keep_all().is_some());
        // A closed window's tabs are someone else's (the main window took them before).
        windows.forget("w-1");
        assert_eq!(windows.keep_all(), Some(HashSet::from(["a".to_string()])));
        // And it cannot come back with a late report.
        windows.set_keep("w-1", vec!["zombie".into()]);
        assert_eq!(windows.keep_all(), Some(HashSet::from(["a".to_string()])));
    }

    #[test]
    fn pruning_keeps_what_any_window_needs() {
        let dir = std::env::temp_dir().join(format!("kladde-windows-prune-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let files = ["a.txt", "a.1.txt", "b.txt", "b.2.txt", "b.1.tmp", "big.large.json", "big.17.add", "gone.txt", "gone.large.json", "gone.3.add"];
        for name in files {
            fs::write(dir.join(name), name).unwrap();
        }
        let windows = two_windows();
        // Window A (main) holds "a", window B holds "b" and the large tab "big"; "gone" is nobody's.
        windows.set_keep(MAIN, vec!["a".into()]);
        if let Some(keep) = windows.keep_all() {
            session::prune(&dir, &keep).unwrap();
        }
        // B has not reported: A's pruning deleted nothing at all.
        assert_eq!(fs::read_dir(&dir).unwrap().count(), files.len());
        windows.set_keep("w-1", vec!["b".into(), "big".into()]);
        // Now A prunes again (every session save of a window ends with it).
        windows.set_keep(MAIN, vec!["a".into()]);
        session::prune(&dir, &windows.keep_all().unwrap()).unwrap();
        let mut left: Vec<String> = fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        left.sort();
        assert_eq!(left, ["a.1.txt", "a.txt", "b.1.tmp", "b.2.txt", "b.txt", "big.17.add", "big.large.json"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_is_open_in_one_window() {
        let plan = plan_startup(vec![
            (MAIN.into(), session(&[tab("a", Some(r"C:\a.txt"), "text", false)])),
            ("w-1".into(), session(&[tab("b", Some(r"C:\dir\b.txt"), "text", false), tab("d", Some(r"C:\d.docx"), "document", false)])),
        ]);
        let windows = Windows::new(plan, HashMap::new());
        // Known from the session files before any window has reported.
        assert_eq!(windows.holder_of(MAIN, "c:/DIR/b.txt", false).as_deref(), Some("w-1"));
        assert_eq!(windows.holder_of("w-1", r"C:\dir\b.txt", false), None);
        assert_eq!(windows.holder_of("w-1", r"C:\a.txt", true).as_deref(), Some(MAIN));
        // A viewer does not stand in the way of opening the file as text.
        assert_eq!(windows.holder_of(MAIN, r"C:\d.docx", false).as_deref(), Some("w-1"));
        assert_eq!(windows.holder_of(MAIN, r"C:\d.docx", true), None);
        windows.set_open("w-1", vec![]);
        assert_eq!(windows.holder_of(MAIN, r"C:\dir\b.txt", false), None);
        windows.set_open("w-1", vec![OpenPath { path: r"C:\dir\b.txt".into(), text: true }]);
        // What a window is asked to show waits for it, and is handed out once.
        windows.ask_to_activate("w-1", r"C:\dir\b.txt", true);
        assert_eq!(windows.take_activation(MAIN), None);
        assert_eq!(windows.take_activation("w-1"), Some(Activation { path: r"C:\dir\b.txt".into(), text_only: true }));
        assert_eq!(windows.take_activation("w-1"), None);
        windows.forget("w-1");
        assert_eq!(windows.holder_of(MAIN, r"C:\dir\b.txt", false), None);
    }

    #[test]
    fn a_transfer_ends_with_the_tabs_in_exactly_one_window() {
        let windows = two_windows();
        // Taken and confirmed: the source drops the tabs.
        let id = windows.offer("w-1", "tabs".into());
        assert_eq!(windows.offered_to("w-1"), [id]);
        assert_eq!(windows.take(id, MAIN), None, "only the target takes");
        assert_eq!(windows.take(id, "w-1").as_deref(), Some("tabs"));
        assert_eq!(windows.take(id, "w-1"), None, "once");
        assert!(windows.offered_to("w-1").is_empty());
        windows.done(id, "w-1", true);
        assert!(windows.wait(id, Duration::from_secs(5)));
        // Refused by the target: the source keeps them.
        let id = windows.offer("w-1", "tabs".into());
        windows.done(id, "w-1", false);
        assert!(!windows.wait(id, Duration::from_secs(5)));
        // Never taken: the source keeps them, and the target cannot take them afterwards.
        let id = windows.offer("w-1", "tabs".into());
        assert!(!windows.wait(id, Duration::ZERO));
        assert_eq!(windows.take(id, "w-1"), None);
        // Taken: no time limit applies any more, the answer decides.
        let id = windows.offer("w-1", "tabs".into());
        assert!(windows.take(id, "w-1").is_some());
        std::thread::scope(|scope| {
            let waiter = scope.spawn(|| windows.wait(id, Duration::ZERO));
            std::thread::sleep(Duration::from_millis(250));
            assert!(!waiter.is_finished());
            windows.done(id, "w-1", true);
            assert!(waiter.join().unwrap());
        });
        // The target went away without an answer: the source keeps them.
        let id = windows.offer("w-1", "tabs".into());
        assert!(windows.take(id, "w-1").is_some());
        windows.forget("w-1");
        assert!(!windows.wait(id, Duration::from_secs(5)));
    }

    #[test]
    fn quitting_waits_for_the_other_windows() {
        let windows = two_windows();
        assert!(!windows.closing_all());
        windows.main_close_requested();
        assert!(windows.closing_all());
        assert_eq!(windows.flush_begin(MAIN, true), ["w-1"]);
        assert!(windows.quitting());
        let started = Instant::now();
        std::thread::scope(|scope| {
            scope.spawn(|| windows.flush_wait(Duration::from_secs(5)));
            windows.flush_ack("w-1");
        });
        assert!(started.elapsed() < Duration::from_secs(4));
        // Without a flush (the main window went away, an update ends the process) nothing moves either.
        let ending = two_windows();
        ending.exiting();
        assert!(ending.quitting() && ending.closing_all());
        // A window that never answers only costs the timeout. Any window can ask the others (an update).
        assert_eq!(windows.flush_begin("w-1", false), [MAIN]);
        windows.flush_wait(Duration::from_millis(50));
    }

    #[test]
    fn the_last_window_of_the_start_gives_the_focus_to_main() {
        let windows = two_windows();
        assert!(!windows.all_shown());
        assert!(!windows.shown(MAIN));
        assert!(windows.shown("w-1"));
        assert!(windows.all_shown());
        // A window made later is not part of the start.
        let new = windows.allocate();
        assert!(!windows.shown(&new));
        assert_eq!(windows.last_focused(), MAIN);
        windows.focused(&new);
        assert_eq!(windows.last_focused(), new);
        windows.forget(&new);
        assert_eq!(windows.last_focused(), MAIN);
    }

    const SCREEN: Rect = Rect { x: 0, y: 0, width: 1920, height: 1040 };
    const LEFT: Rect = Rect { x: -1280, y: 100, width: 1280, height: 984 };

    #[test]
    fn a_window_whose_monitor_is_gone_comes_back_on_the_primary_one() {
        let on_left = Geometry { x: -1200, y: 150, width: 900, height: 700, maximized: false };
        // Both monitors there: unchanged.
        assert_eq!(onto_monitors(on_left, &[SCREEN, LEFT]), on_left);
        // The left monitor is gone: onto the primary one, same size.
        assert_eq!(onto_monitors(on_left, &[SCREEN]), Geometry { x: 0, y: 150, ..on_left });
        // Only a sliver of the title bar is left on screen: moved as well.
        let sliver = Geometry { x: 1900, y: 10, width: 900, height: 700, maximized: true };
        assert_eq!(onto_monitors(sliver, &[SCREEN]), Geometry { x: 1020, ..sliver });
        // The title bar above the screen cannot be reached either.
        let above = Geometry { x: 100, y: -300, width: 900, height: 700, maximized: false };
        assert_eq!(onto_monitors(above, &[SCREEN]).y, 0);
        // Hanging over the edge with the title bar in reach is the user's choice.
        let over = Geometry { x: 1500, y: 800, width: 900, height: 700, maximized: false };
        assert_eq!(onto_monitors(over, &[SCREEN]), over);
        // Bigger than the monitor that is left: made to fit.
        let huge = Geometry { x: -5000, y: -5000, width: 3840, height: 2160, maximized: false };
        assert_eq!(onto_monitors(huge, &[SCREEN]), Geometry { x: 0, y: 0, width: 1920, height: 1040, maximized: false });
        // No monitor known (cannot be asked): left alone.
        assert_eq!(onto_monitors(on_left, &[]), on_left);
    }

    #[test]
    fn a_new_window_stays_inside_the_work_area() {
        // The tab strip under the pointer.
        assert_eq!(dropped_at((800, 300), (1100, 760), 1.0, SCREEN), Geometry { x: 730, y: 252, width: 1100, height: 760, maximized: false });
        // Scaled displays hold the tab at the same place of the window.
        assert_eq!(dropped_at((800, 300), (1100, 760), 2.0, SCREEN).x, 660);
        // Dropped near the corner: moved back inside, not cut off.
        let corner = dropped_at((1900, 1030), (1100, 760), 1.0, SCREEN);
        assert_eq!((corner.x, corner.y), (820, 280));
        // On a monitor left of the primary one (negative coordinates).
        let left = dropped_at((-1270, 110), (1100, 760), 1.0, LEFT);
        assert_eq!((left.x, left.y), (-1280, 100));
        // "Move to new window": offset from the source, same size, inside the area.
        let source = Rect { x: 100, y: 80, width: 1100, height: 760 };
        assert_eq!(offset_from(source, 1.5, SCREEN), Geometry { x: 160, y: 140, width: 1100, height: 760, maximized: false });
        let at_edge = offset_from(Rect { x: 820, y: 280, ..source }, 1.0, SCREEN);
        assert_eq!((at_edge.x, at_edge.y), (820, 280));
    }

    #[test]
    fn the_drop_hint_of_tests_names_a_window_or_a_point() {
        let exists = |label: &str| label == "w-2" || label == MAIN;
        let hint = |label: Option<&str>, x, y| Some(DropHint { label: label.map(String::from), x, y });
        assert_eq!(drop_target_for(hint(Some("w-2"), None, None), MAIN, exists), DropTarget::Window { label: "w-2".into() });
        // The own window and a window that is gone are "anywhere else".
        assert_eq!(drop_target_for(hint(Some(MAIN), Some(5), Some(6)), MAIN, exists), DropTarget::Outside { x: 5, y: 6 });
        assert_eq!(drop_target_for(hint(Some("w-9"), None, None), MAIN, exists), DropTarget::Outside { x: 200, y: 200 });
        assert_eq!(drop_target_for(None, MAIN, exists), DropTarget::Outside { x: 200, y: 200 });
    }
}
