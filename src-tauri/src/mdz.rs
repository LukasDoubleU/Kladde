//! MDZip archives (`.mdz`): a ZIP file with a Markdown note and its images. Spec: https://mdzip.org
//!
//! The only place that uses the `mdzip-core` crate, so that it can be replaced (docs/decisions.md). The crate does
//! the format: reading the ZIP, the rules for names, manifest and entry point, copying untouched entries as they
//! are. What it leaves to the application is here:
//!
//! - limits that fit an editor, checked before anything is read or unpacked;
//! - writing: one write at a time per archive, each starting from the archive that is on the disk now, checked
//!   before it replaces anything, and swapped in like every other save (`files::write_safely`);
//! - telling the page which file it changed (`Written::before`), so that a change by another program right before
//!   Kladde's own write is still noticed;
//! - packing images, finding unused ones and extracting to a folder.
//!
//! Nothing is unpacked to the disk for viewing, and an archive that breaks a rule is refused, never repaired.

use crate::files;
use mdzip_core::{
    create as create_archive, nfc, Application, CreateOptions, ErrorCode, Limits, LinkTarget, LinkUse, MdzArchive, MdzError,
    Mode, Update, MANIFEST_NAME, PRODUCER_CORE_NAME,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

const MB: u64 = 1024 * 1024;
/// The largest archive file. Reading and writing hold it in memory, a save twice.
pub const MAX_ARCHIVE_BYTES: u64 = 256 * MB;
/// The largest note in an archive. The page passes the large-file limit of the settings, which is lower by default.
pub const MAX_DOCUMENT_BYTES: u64 = 50 * MB;
/// The largest image that is shown or added.
pub const MAX_IMAGE_BYTES: u64 = 64 * MB;
/// How many bytes of images one answer to the page holds; the page asks again for the rest.
const MAX_BATCH_BYTES: usize = 64 * 1024 * 1024;

const LIMITS: Limits = Limits {
    max_entries: 10_000,
    max_total_uncompressed: 1024 * MB,
    max_entry_uncompressed: 256 * MB,
    // Deflate cannot do better than 1032:1, and a blank screenshot as BMP comes close.
    max_compression_ratio: 1000.0,
    ratio_applies_above: MB,
};

/// The image types the page may show: the same as the scope of the asset protocol (tauri.conf.json).
const IMAGE_TYPES: [(&str, &str); 11] = [
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("jfif", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("bmp", "image/bmp"),
    ("ico", "image/x-icon"),
    ("avif", "image/avif"),
    ("apng", "image/apng"),
    ("svg", "image/svg+xml"),
];

fn image_type(name: &str) -> Option<&'static str> {
    let ext = name.rsplit('/').next()?.rsplit_once('.')?.1;
    IMAGE_TYPES.iter().find(|(e, _)| e.eq_ignore_ascii_case(ext)).map(|(_, mime)| *mime)
}

/// Why something with an archive failed. `kind` is for the page: `missing` (no such file), `changed` (another
/// program changed the archive since the page last saw it), `exists` (nothing is replaced unasked), `refused` (the
/// archive breaks a rule or a limit), `io` (reading or writing the file failed).
#[derive(Debug, Serialize)]
pub struct Failure {
    pub kind: &'static str,
    pub message: String,
}

type Result<T> = std::result::Result<T, Failure>;

fn failure<T>(kind: &'static str, message: impl Into<String>) -> Result<T> {
    Err(Failure { kind, message: message.into() })
}

impl From<MdzError> for Failure {
    fn from(e: MdzError) -> Self {
        let what = match e.code() {
            ErrorCode::ZipInvalid => "It is damaged or not a ZIP archive that MDZip allows",
            ErrorCode::ZipEncrypted => "It is encrypted, which MDZip does not allow",
            ErrorCode::PathInvalid
            | ErrorCode::PathEmpty
            | ErrorCode::PathLeadingSlash
            | ErrorCode::PathTraversal
            | ErrorCode::PathReservedChar
            | ErrorCode::PathControlChar => "It has a file name that MDZip does not allow",
            ErrorCode::DuplicatePath | ErrorCode::PathConflict => "Two of its files have the same name",
            ErrorCode::ManifestInvalid => "Its manifest.json is not valid",
            ErrorCode::EntryPointInvalid | ErrorCode::EntryPointMissing => "Its manifest names a main document that cannot be used",
            ErrorCode::EntryPointUnresolved => "It does not say which Markdown file is the main document",
            ErrorCode::VersionUnsupported => "It needs a newer version of the MDZip format than Kladde knows",
            ErrorCode::ModeUnsupported => "Its manifest has a mode that Kladde does not know",
            ErrorCode::LimitExceeded => "It is larger than Kladde opens",
            ErrorCode::TextInvalid => "Its main document is not UTF-8 text",
            _ => "It cannot be used",
        };
        Failure { kind: "refused", message: format!("{what}: {}.", e.message().trim_end_matches('.')) }
    }
}

/// The state of a file on the disk, as the page keeps it for the check for changes by other programs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Seen {
    pub mtime: u64,
    pub size: u64,
}

fn seen(path: &Path) -> Option<Seen> {
    let stat = files::stat(path);
    (stat.exists && stat.is_file).then_some(Seen { mtime: stat.mtime, size: stat.size })
}

fn missing<T>() -> Result<T> {
    failure("missing", "The file does not exist.")
}

/// Reads and checks the archive. The state comes from before the reading: a change in between is then seen as one.
fn load(path: &Path) -> Result<(MdzArchive, Seen)> {
    let Some(before) = seen(path) else { return missing() };
    let bytes = files::read_limited(path, MAX_ARCHIVE_BYTES).map_err(|e| Failure {
        kind: match e.kind {
            "notFound" => "missing",
            "tooLarge" => "refused",
            _ => "io",
        },
        message: e.message,
    })?;
    Ok((parse(bytes)?, before))
}

/// From bytes, never from a path: the crate would otherwise resolve links to files next to the archive.
fn parse(bytes: Vec<u8>) -> Result<MdzArchive> {
    let archive = MdzArchive::open_with_limits(bytes, LIMITS)?;
    // The crate refuses two files of one name, but lets the same folder entry through twice.
    let mut folders = HashSet::new();
    if let Some(twice) = archive.directories().find(|d| !folders.insert(nfc(d))) {
        return failure("refused", format!("Two of its files have the same name: '{twice}'."));
    }
    Ok(archive)
}

/// The main document by the rules of the spec, with an error the user can do something with.
fn entry_point(archive: &MdzArchive) -> Result<String> {
    archive.entry_point().map_err(|e| {
        let code = e.code();
        let mut failure = Failure::from(e);
        if code == ErrorCode::EntryPointMissing {
            let wanted = archive.manifest().and_then(|m| m.get("entryPoint")).and_then(|v| v.as_str()).unwrap_or_default();
            let wanted = nfc(wanted.strip_prefix("./").unwrap_or(wanted)).to_lowercase();
            if let Some(near) = archive.files().find(|f| nfc(f).to_lowercase() == wanted) {
                failure.message += &format!(" There is a '{near}', but upper and lower case matter in an archive.");
            }
        } else if code == ErrorCode::EntryPointUnresolved {
            let documents = archive.documents();
            if !documents.is_empty() && documents.iter().all(|d| d.contains('/')) {
                failure.message += &format!(" Markdown files in folders: {}.", some_of(&documents));
            }
        }
        failure
    })
}

/// The first names of a list, for a message.
fn some_of(names: &[&str]) -> String {
    const SHOWN: usize = 8;
    let mut text = names.iter().take(SHOWN).copied().collect::<Vec<_>>().join(", ");
    if names.len() > SHOWN {
        text += &format!(" and {} more", names.len() - SHOWN);
    }
    text
}

/// The bytes of one entry, refused by its declared size first; the crate then never unpacks more than declared.
fn read_entry(archive: &MdzArchive, name: &str, limit: u64) -> Result<Vec<u8>> {
    let size = archive.entry_info(name).map_or(0, |e| e.size);
    if size > limit {
        return failure("refused", format!("'{name}' has {} MB, more than the {} MB that Kladde opens.", size / MB, limit / MB));
    }
    Ok(archive.read_bytes(name)?)
}

const BOM: &[u8] = b"\xEF\xBB\xBF";

/// The document as text. Unlike a loose text file it must be UTF-8 (the spec), so nothing is guessed or replaced.
fn decode(name: &str, bytes: Vec<u8>) -> Result<(String, bool)> {
    let bom = bytes.starts_with(BOM);
    let body = if bom { bytes[BOM.len()..].to_vec() } else { bytes };
    match String::from_utf8(body) {
        Ok(text) if text.contains('\0') => failure("refused", format!("Its main document '{name}' is not text (it has NUL bytes).")),
        Ok(text) => Ok((text, bom)),
        Err(_) => failure("refused", format!("Its main document '{name}' is not UTF-8 text.")),
    }
}

/// Whether every number of the manifest survives being read and written: whole numbers beyond 64 bits would come
/// back rounded. Such a manifest is never written, so nobody's field changes silently.
fn numbers_survive(manifest: &str) -> bool {
    let mut chars = manifest.char_indices().peekable();
    while let Some((start, c)) = chars.next() {
        if c == '"' {
            while let Some((_, c)) = chars.next() {
                match c {
                    '\\' => drop(chars.next()),
                    '"' => break,
                    _ => {}
                }
            }
        } else if c == '-' || c.is_ascii_digit() {
            let mut end = start + 1;
            while let Some(&(i, c)) = chars.peek() {
                if !(c.is_ascii_digit() || matches!(c, '.' | 'e' | 'E' | '+' | '-')) {
                    break;
                }
                end = i + 1;
                chars.next();
            }
            let number = &manifest[start..end];
            if !number.contains(['.', 'e', 'E']) && number.parse::<i64>().is_err() && number.parse::<u64>().is_err() {
                return false;
            }
        }
    }
    true
}

fn check_writable(archive: &MdzArchive) -> Result<()> {
    if archive.contains(MANIFEST_NAME) {
        let bytes = archive.read_bytes(MANIFEST_NAME)?;
        if !numbers_survive(&String::from_utf8_lossy(&bytes)) {
            return failure("refused", "Its manifest.json has a number that Kladde could not write back unchanged, so Kladde does not change this archive.");
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- reading

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    /// The name of the main document in the archive.
    pub entry: String,
    /// With `\n` line breaks, like every text the page gets.
    pub text: String,
    pub bom: bool,
    pub eol: String,
    pub mixed_eol: bool,
    pub mtime: u64,
    pub size: u64,
    /// The archive is a collection of documents, of which only the main one is shown.
    pub project: bool,
    /// The images in the archive.
    pub images: Vec<String>,
    /// How many files there are besides the document and the manifest.
    pub others: usize,
    /// What the user should know about the archive.
    pub warnings: Vec<String>,
}

/// Opens the main document. `entry` asks for a certain one (the document a tab was editing) if it is still there.
pub fn open(path: &Path, entry: Option<&str>, limit: u64) -> Result<Opened> {
    let (archive, state) = load(path)?;
    let main = entry_point(&archive)?;
    let entry = entry.and_then(|e| archive.find(e)).map_or(main, str::to_owned);
    let (text, bom) = decode(&entry, read_entry(&archive, &entry, limit.min(MAX_DOCUMENT_BYTES))?)?;
    let (eol, mixed_eol) = files::eol_counts(&text);
    // A document without a line break gets the line ending the spec prefers, not the one of the platform.
    let eol = if text.contains(['\r', '\n']) { eol } else { "LF" };
    let mut warnings = Vec::new();
    let links: Vec<&str> = archive.special_files().collect();
    if !links.is_empty() {
        warnings.push(format!(
            "It contains symbolic links, which MDZip does not allow. They are ignored and stay in the archive: {}.",
            some_of(&links)
        ));
    }
    if let Err(e) = check_writable(&archive) {
        warnings.push(e.message);
    }
    Ok(Opened {
        text: if text.contains('\r') { text.replace("\r\n", "\n").replace('\r', "\n") } else { text },
        bom,
        eol: eol.to_string(),
        mixed_eol,
        mtime: state.mtime,
        size: state.size,
        project: archive.mode() == Mode::Project,
        images: images_of(&archive),
        others: archive.files().filter(|f| *f != MANIFEST_NAME && *f != entry).count(),
        warnings,
        entry,
    })
}

#[derive(Serialize)]
struct Asset {
    /// `ok`, `missing` (no image of the archive), `unreadable`, or `later` (ask again, the answer is full).
    status: &'static str,
    entry: Option<String>,
    #[serde(rename = "type")]
    mime: Option<&'static str>,
    offset: usize,
    length: usize,
}

/// The images that `links`, as written in `document`, lead to. The page gets them as one binary answer: the length
/// of a JSON list (4 bytes, little endian), the list with one `Asset` per link, then the bytes it points into.
/// One call for all of them, so the archive is read once.
pub fn assets(path: &Path, document: &str, links: &[String]) -> Result<Vec<u8>> {
    let (archive, _) = load(path)?;
    let mut list = Vec::with_capacity(links.len());
    let mut data = Vec::new();
    let mut have: HashMap<String, (usize, usize)> = HashMap::new();
    for link in links {
        let mut asset = Asset { status: "missing", entry: None, mime: None, offset: 0, length: 0 };
        if let LinkTarget::Internal { entry, .. } = archive.resolve_link(document, link, LinkUse::Embed) {
            asset.mime = image_type(&entry);
            if asset.mime.is_some() {
                if let Some(&(offset, length)) = have.get(&entry) {
                    (asset.status, asset.offset, asset.length) = ("ok", offset, length);
                } else if !data.is_empty() && data.len() as u64 + archive.entry_info(&entry).map_or(0, |e| e.size) > MAX_BATCH_BYTES as u64 {
                    asset.status = "later";
                } else {
                    match read_entry(&archive, &entry, MAX_IMAGE_BYTES) {
                        Ok(bytes) => {
                            (asset.status, asset.offset, asset.length) = ("ok", data.len(), bytes.len());
                            have.insert(entry.clone(), (data.len(), bytes.len()));
                            data.extend_from_slice(&bytes);
                        }
                        Err(_) => asset.status = "unreadable",
                    }
                }
                asset.entry = Some(entry);
            }
        }
        list.push(asset);
    }
    let list = serde_json::to_vec(&list).map_err(|e| Failure { kind: "io", message: e.to_string() })?;
    let mut out = Vec::with_capacity(4 + list.len() + data.len());
    out.extend_from_slice(&(list.len() as u32).to_le_bytes());
    out.extend_from_slice(&list);
    out.extend_from_slice(&data);
    Ok(out)
}

// ---------------------------------------------------------------- writing

/// One lock per archive: a save, a paste and a removal each start from what the one before it wrote.
fn lock_of(path: &Path) -> Arc<Mutex<()>> {
    static LOCKS: Mutex<Option<HashMap<String, Arc<Mutex<()>>>>> = Mutex::new(None);
    let mut locks = LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    locks.get_or_insert_default().entry(path.to_string_lossy().to_lowercase()).or_default().clone()
}

/// What a write did, for the page's check for changes by other programs.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Written {
    /// The archive this write started from. When that is not the one the page knows, another program changed it
    /// before, and the page must still say so.
    pub before: Option<Seen>,
    pub after: Seen,
    /// The main document of the archive, which can be another one than the document that was written.
    pub entry_point: String,
    /// The images in the archive now.
    pub images: Vec<String>,
}

/// A new archive that passed `verify`.
struct New {
    bytes: Vec<u8>,
    entry_point: String,
    images: Vec<String>,
}

impl New {
    fn written(self, path: &Path, before: Option<Seen>) -> Written {
        Written { before, after: after_write(path, &self.bytes), entry_point: self.entry_point, images: self.images }
    }
}

fn images_of(archive: &MdzArchive) -> Vec<String> {
    archive.files().filter(|f| image_type(f).is_some()).map(str::to_owned).collect()
}

fn application() -> Application {
    Application::new("Kladde", env!("CARGO_PKG_VERSION")).url(env!("CARGO_PKG_REPOSITORY"))
}

fn after_write(path: &Path, bytes: &[u8]) -> Seen {
    match seen(path) {
        Some(now) if now.size == bytes.len() as u64 => now,
        // Another program was there already: a state that no file has makes the next check notice it.
        _ => Seen::default(),
    }
}

/// Checks a new archive before it may replace anything: it opens, the main document is still the same, the entries
/// `touched` are what they should be (`None`: gone), and every other entry and manifest field is there unchanged.
/// The crate promises all that; the user's file does not depend on the promise.
fn verify(old: Option<&MdzArchive>, new: &MdzArchive, touched: &[(&str, Option<&[u8]>)]) -> Result<()> {
    let broken = |what: String| failure("refused", format!("The new archive failed a check, so nothing was written ({what})."));
    for (name, bytes) in touched {
        let now = new.contains(name).then(|| new.read_bytes(name)).transpose()?;
        if now.as_deref() != *bytes {
            return broken(format!("'{name}' is not what was to be written"));
        }
    }
    let Some(old) = old else { return Ok(()) };
    if nfc(&entry_point(old)?) != nfc(&entry_point(new)?) {
        return broken("the main document changed".into());
    }
    let changed: HashSet<String> = touched.iter().map(|(name, _)| nfc(name)).chain([MANIFEST_NAME.to_string()]).collect();
    for name in old.files().filter(|name| !changed.contains(&nfc(name))) {
        let (was, is) = (old.entry_info(name), new.entry_info(name));
        // Name, method, sizes, time, attributes and checksum; reading compares the data with that checksum.
        if was != is || new.read_bytes(name).is_err() {
            return broken(format!("'{name}' would change"));
        }
    }
    let added = touched.iter().filter(|(name, bytes)| bytes.is_some() && !old.contains(name)).count();
    let removed = touched.iter().filter(|(name, bytes)| bytes.is_none() && old.contains(name)).count();
    let manifest = usize::from(!old.contains(MANIFEST_NAME));
    if new.files().len() + removed != old.files().len() + added + manifest
        || !old.directories().eq(new.directories())
        || !old.special_files().eq(new.special_files())
    {
        return broken("the number of files is wrong".into());
    }
    if let (Some(was), Some(is)) = (old.manifest(), new.manifest()) {
        if was.iter().any(|(key, value)| key != "modified" && is.get(key) != Some(value)) {
            return broken("a field of the manifest would change".into());
        }
    }
    Ok(())
}

/// Builds a changed archive from `old` and checks it. `touched` is what `change` does, for the check.
fn changed(old: &MdzArchive, mut change: Update, touched: &[(&str, Option<&[u8]>)]) -> Result<New> {
    check_writable(old)?;
    if old.manifest().is_none() {
        // The crate adds the manifest that the spec asks of whoever writes an archive, but knows no application.
        let mut producer = serde_json::Map::new();
        let application = application();
        producer.insert(
            "application".into(),
            serde_json::json!({ "name": application.name, "version": application.version, "url": application.url }),
        );
        producer.insert("core".into(), serde_json::json!({ "name": PRODUCER_CORE_NAME }));
        change = change.set("producer", serde_json::Value::Object(producer));
    }
    // The bytes are exactly what they are to be, line endings included.
    checked(Some(old), old.update(&change.keep_line_endings())?, touched)
}

fn checked(old: Option<&MdzArchive>, bytes: Vec<u8>, touched: &[(&str, Option<&[u8]>)]) -> Result<New> {
    if bytes.len() as u64 > MAX_ARCHIVE_BYTES {
        return failure("refused", format!("The archive would be larger than {} MB.", MAX_ARCHIVE_BYTES / MB));
    }
    let new = parse(bytes)?;
    verify(old, &new, touched)?;
    Ok(New { entry_point: entry_point(&new)?, images: images_of(&new), bytes: new.into_bytes() })
}

/// Changes the archive at `path`: reads what is on the disk now, lets `change` make the new archive from it and
/// swaps that in. `expected` are the states the page knows; another one is a change by another program that the user
/// has not decided about (`changed`). Empty: whatever is there is the base.
fn modify<T>(path: &Path, expected: &[Seen], change: impl Fn(&MdzArchive) -> Result<(New, T)>) -> Result<(Written, T)> {
    let lock = lock_of(path);
    let _held = lock.lock().unwrap_or_else(|e| e.into_inner());
    for _ in 0..3 {
        let (archive, before) = load(path)?;
        if !expected.is_empty() && !expected.contains(&before) {
            return failure("changed", "Another program changed the archive.");
        }
        let (new, result) = change(&archive)?;
        // Building it took a moment: when another program wrote meanwhile, start again from its version.
        if seen(path) != Some(before) {
            continue;
        }
        write(path, &new.bytes)?;
        return Ok((new.written(path, Some(before)), result));
    }
    failure("io", "Another program keeps changing the archive.")
}

fn write(path: &Path, bytes: &[u8]) -> Result<()> {
    files::write_safely(path, bytes).map_err(|e| Failure { kind: "io", message: files::describe_write_error(&e, path) })
}

/// The document as it is stored.
#[derive(Clone, Deserialize)]
pub struct Document {
    pub entry: String,
    /// With `\n` line breaks.
    pub text: String,
    pub bom: bool,
    pub eol: String,
}

impl Document {
    fn bytes(&self) -> Result<Vec<u8>> {
        let body = files::encode_text(&self.text, encoding_rs::UTF_8, &self.eol).map_err(|e| Failure { kind: "io", message: e })?;
        let bytes = if self.bom { [BOM, &body].concat() } else { body };
        if bytes.len() as u64 > MAX_DOCUMENT_BYTES {
            return failure("refused", format!("The text is larger than the {} MB that Kladde opens in an archive.", MAX_DOCUMENT_BYTES / MB));
        }
        Ok(bytes)
    }
}

/// Saves the document into its archive.
pub fn save(path: &Path, document: &Document, expected: &[Seen]) -> Result<Written> {
    let bytes = document.bytes()?;
    let (written, ()) = modify(path, expected, |archive| {
        let change = Update::new().write(&document.entry, &bytes);
        Ok((changed(archive, change, &[(&document.entry, Some(&bytes))])?, ()))
    })?;
    Ok(written)
}

/// Save As from one archive to another: everything of `source` as it is on the disk now, with the document replaced.
/// The user agreed to replace `target` in the file dialog. `source` is only read.
pub fn save_as(source: &Path, target: &Path, document: &Document) -> Result<Written> {
    let (archive, _) = load(source)?;
    let bytes = document.bytes()?;
    let new = changed(&archive, Update::new().write(&document.entry, &bytes), &[(&document.entry, Some(&bytes))])?;
    let lock = lock_of(target);
    let _held = lock.lock().unwrap_or_else(|e| e.into_inner());
    write(target, &new.bytes)?;
    Ok(new.written(target, None))
}

/// An image file that goes into a new archive under `name`.
#[derive(Deserialize)]
pub struct Image {
    pub name: String,
    pub file: String,
}

/// Creates an archive with the document, a manifest and images from the disk, which are only read. `replace`: the
/// user agreed to replace `path`; otherwise a file that is there stays and this fails (`exists`).
pub fn create(path: &Path, document: &Document, images: &[Image], replace: bool) -> Result<Written> {
    let text = document.bytes()?;
    let mut contents: Vec<(String, Vec<u8>)> = vec![(document.entry.clone(), text)];
    for image in images {
        if image_type(&image.name).is_none() || image_type(&image.file).is_none() {
            return failure("refused", format!("{} is not an image.", image.file));
        }
        let bytes = files::read_limited(&files::fs_path(Path::new(&image.file)), MAX_IMAGE_BYTES)
            .map_err(|e| Failure { kind: "io", message: format!("Could not read {}: {}", image.file, e.message) })?;
        contents.push((image.name.clone(), bytes));
    }
    let title = path.file_stem().map(|s| s.to_string_lossy().into_owned()).filter(|s| !s.is_empty());
    let options = CreateOptions {
        title,
        entry_point: Some(document.entry.clone()),
        application: Some(application()),
        // The page decides; it asks for LF in a new archive.
        keep_line_endings: true,
        ..CreateOptions::default()
    };
    let bytes = create_archive(contents.iter().map(|(name, bytes)| (name, bytes)), &options)?;
    let touched: Vec<(&str, Option<&[u8]>)> = contents.iter().map(|(name, bytes)| (name.as_str(), Some(bytes.as_slice()))).collect();
    let new = checked(None, bytes, &touched)?;
    let lock = lock_of(path);
    let _held = lock.lock().unwrap_or_else(|e| e.into_inner());
    if replace {
        write(path, &new.bytes)?;
    } else {
        files::write_new(path, &new.bytes).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                return Failure { kind: "exists", message: "There is already a file with that name.".into() };
            }
            Failure { kind: "io", message: files::describe_write_error(&e, path) }
        })?;
    }
    Ok(new.written(path, None))
}

#[derive(Debug, Serialize)]
pub struct Added {
    #[serde(flatten)]
    pub written: Written,
    pub name: String,
    /// The address of the image as the document has to write it.
    pub link: String,
}

/// Adds a pasted image as `images/<name>` (with a number when that is taken) and says how `document` links to it.
/// It never fails for a change by another program: nothing of that is replaced, and `Written::before` tells the page.
pub fn add_image(path: &Path, document: &str, name: &str, bytes: &[u8]) -> Result<Added> {
    if image_type(name).is_none() || name.contains('/') {
        return failure("refused", "Kladde cannot show this kind of image.");
    }
    if bytes.is_empty() || bytes.len() as u64 > MAX_IMAGE_BYTES {
        return failure("refused", format!("The image is empty or larger than {} MB.", MAX_IMAGE_BYTES / MB));
    }
    let (stem, ext) = name.rsplit_once('.').unwrap_or((name, "png"));
    let (written, name) = modify(path, &[], |archive| {
        // Not only the exact name: two names that differ in case could not be extracted side by side on Windows.
        let taken: HashSet<String> =
            archive.files().chain(archive.directories()).chain(archive.special_files()).map(|f| nfc(f.trim_end_matches('/')).to_lowercase()).collect();
        let name = (1..)
            .map(|n| if n == 1 { format!("images/{stem}.{ext}") } else { format!("images/{stem}-{n}.{ext}") })
            .find(|n| !taken.contains(&n.to_lowercase()))
            .unwrap_or_default();
        Ok((changed(archive, Update::new().write(&name, bytes), &[(&name, Some(bytes))])?, name))
    })?;
    // The name is Kladde's own (letters, digits, dots and dashes): nothing in it needs encoding.
    let link = format!("{}{name}", "../".repeat(document.matches('/').count()));
    Ok(Added { written, name, link })
}

// ---------------------------------------------------------------- unused images

/// `&#228;` and `&#xE4;` as characters, `&amp;` as `&`.
fn without_entities(text: &str) -> String {
    static NUMERIC: LazyLock<Regex> = LazyLock::new(|| Regex::new("&#(?:([0-9]{1,7})|[xX]([0-9a-fA-F]{1,6}));").unwrap());
    NUMERIC
        .replace_all(text, |c: &regex::Captures| {
            let code = c.get(1).map_or_else(|| u32::from_str_radix(&c[2], 16).ok(), |d| d.as_str().parse().ok());
            code.and_then(char::from_u32).map_or_else(|| c[0].to_owned(), String::from)
        })
        .replace("&amp;", "&")
}

/// Text as it may spell a file name: as it is, with `%XX` decoded, and with Markdown's backslashes and HTML's
/// character references undone.
fn spellings(text: &str) -> Vec<String> {
    let mut decoded = Vec::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let pair = bytes.get(i + 1..i + 3).and_then(|p| std::str::from_utf8(p).ok()).and_then(|p| u8::from_str_radix(p, 16).ok());
        match pair {
            Some(byte) if bytes[i] == b'%' => {
                decoded.push(byte);
                i += 3;
            }
            _ => {
                decoded.push(bytes[i]);
                i += 1;
            }
        }
    }
    let decoded = String::from_utf8_lossy(&decoded).into_owned();
    let mut all = vec![text.to_owned(), decoded];
    for plain in all.clone() {
        let undone = without_entities(&plain.replace('\\', ""));
        if undone != plain {
            all.push(undone);
        }
    }
    all.iter().map(|t| nfc(t).to_lowercase()).collect()
}

/// Whether `text` names the file: its name, not as the end of a longer one (`a.png` is not in `banana.png`).
fn names(text: &str, file: &str) -> bool {
    text.match_indices(file).any(|(at, _)| !text[..at].chars().next_back().is_some_and(char::is_alphanumeric))
}

/// The images that nothing refers to. Deliberately generous in what counts as a reference: the bare file name
/// anywhere in a text of the archive (every Markdown file, HTML, CSS, SVG, the manifest) or in `texts` (what is in
/// the editor and not saved yet). A forgotten image costs some space, a deleted one that was needed is lost.
fn unused(archive: &MdzArchive, texts: &[String]) -> Result<Vec<String>> {
    let images: Vec<&str> = archive.files().filter(|f| image_type(f).is_some()).collect();
    let mut all: Vec<String> = texts.iter().flat_map(|t| spellings(t)).collect();
    for name in archive.files() {
        if image_type(name).is_none_or(|mime| mime == "image/svg+xml") {
            all.extend(spellings(&String::from_utf8_lossy(&archive.read_bytes(name)?)));
        }
    }
    // A named character (`&uuml;`) can stand in a link too. Kladde has no table of the two thousand names, so where
    // one occurs, only plain file names can be told to be unused.
    static NAMED: LazyLock<Regex> = LazyLock::new(|| Regex::new("&([a-z][a-z0-9]{1,31});").unwrap());
    let unclear = all.iter().any(|t| NAMED.captures_iter(t).any(|c| !matches!(&c[1], "amp" | "lt" | "gt" | "quot" | "nbsp")));
    let is_unused = |image: &&str| {
        let file = nfc(image.rsplit('/').next().unwrap_or(image)).to_lowercase();
        let plain = file.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
        !(unclear && !plain) && !all.iter().any(|text| names(text, &file))
    };
    Ok(images.into_iter().filter(is_unused).map(str::to_owned).collect())
}

pub fn unused_images(path: &Path, texts: &[String]) -> Result<Vec<String>> {
    unused(&load(path)?.0, texts)
}

/// Removes the images the user agreed to, if they are still unused in the archive that is on the disk now.
pub fn remove_unused(path: &Path, images: &[String], texts: &[String]) -> Result<(Written, Vec<String>)> {
    modify(path, &[], |archive| {
        let gone: Vec<String> = unused(archive, texts)?.into_iter().filter(|name| images.contains(name)).collect();
        if gone.is_empty() {
            return failure("refused", "All of these images are in use now.");
        }
        let change = gone.iter().fold(Update::new(), |change, name| change.remove(name));
        let touched: Vec<(&str, Option<&[u8]>)> = gone.iter().map(|name| (name.as_str(), None)).collect();
        Ok((changed(archive, change, &touched)?, gone))
    })
}

// ---------------------------------------------------------------- extracting

#[derive(Debug, Serialize)]
pub struct Extracted {
    pub folder: String,
    pub files: usize,
    /// Symbolic links, which are never created.
    pub skipped: Vec<String>,
}

/// The names that could not stand side by side in a Windows folder, or not under their own name.
fn windows_problems(archive: &MdzArchive) -> Vec<String> {
    // One character for one, like the file system compares names.
    let upper = |s: &str| -> String {
        s.chars()
            .map(|c| {
                let mut up = c.to_uppercase();
                match (up.next(), up.next()) {
                    (Some(one), None) => one,
                    _ => c,
                }
            })
            .collect()
    };
    let mut problems = Vec::new();
    // Every file and folder by its upper case name: how it is spelled, and whether it is a file.
    let mut seen: HashMap<String, (String, bool)> = HashMap::new();
    for name in archive.files().chain(archive.directories()) {
        let is_file = !name.ends_with('/');
        let name = nfc(name.trim_end_matches('/'));
        if files::win32_renames(Path::new(&name)) {
            problems.push(format!("{name} (not a valid name on Windows)"));
            continue;
        }
        let ends = name.match_indices('/').map(|(i, _)| i).chain([name.len()]);
        for end in ends {
            let part = &name[..end];
            let file = is_file && end == name.len();
            let (spelled, was_file) = seen.entry(upper(part)).or_insert_with(|| (part.to_owned(), file));
            if spelled != part || *was_file != file {
                problems.push(format!("{name} (the same name as {spelled} on Windows)"));
                break;
            }
        }
    }
    problems
}

/// Writes the files of the archive into a new folder `<archive name>` in `parent` (with a number when that exists),
/// so nothing that is there can be overwritten. Every name is checked before the first file is written.
pub fn extract(path: &Path, parent: &Path) -> Result<Extracted> {
    let (archive, _) = load(path)?;
    let problems = windows_problems(&archive);
    if !problems.is_empty() {
        let problems: Vec<&str> = problems.iter().map(String::as_str).collect();
        return failure("refused", format!("Nothing was extracted, because these files cannot be stored in a Windows folder: {}.", some_of(&problems)));
    }
    let io = |e: std::io::Error| Failure { kind: "io", message: files::describe_write_error(&e, parent) };
    let stem = path.file_stem().map(|s| s.to_string_lossy().trim_end_matches(['.', ' ']).to_owned()).filter(|s| !s.is_empty());
    let stem = stem.unwrap_or_else(|| "archive".into());
    let mut n = 1;
    let folder = loop {
        let folder = parent.join(if n == 1 { stem.clone() } else { format!("{stem} ({n})") });
        // `create_dir` and not a check before it: it fails when anything has the name.
        match std::fs::create_dir(&folder) {
            Ok(()) => break folder,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && n < 1000 => n += 1,
            Err(e) => return Err(io(e)),
        }
    };
    // Windows marks files from the internet; what comes out of a marked archive is marked as well.
    let mark = std::fs::read(stream(path, "Zone.Identifier")).ok();
    let incomplete = |e: Failure| Failure { kind: e.kind, message: format!("{} The folder {} is incomplete.", e.message, shown(&folder)) };
    let target = |name: &str| name.split('/').filter(|s| !s.is_empty()).fold(folder.clone(), |at, part| at.join(part));
    let mut count = 0;
    for name in archive.directories() {
        std::fs::create_dir_all(target(name)).map_err(|e| incomplete(io(e)))?;
    }
    for name in archive.files() {
        let write = || -> Result<()> {
            let file = target(name);
            if let Some(dir) = file.parent() {
                std::fs::create_dir_all(dir).map_err(io)?;
            }
            let bytes = archive.read_bytes(name)?;
            let mut out = std::fs::OpenOptions::new().write(true).create_new(true).open(&file).map_err(io)?;
            std::io::Write::write_all(&mut out, &bytes).map_err(io)?;
            drop(out);
            if let Some(mark) = &mark {
                let _ = std::fs::write(stream(&file, "Zone.Identifier"), mark);
            }
            Ok(())
        };
        write().map_err(incomplete)?;
        count += 1;
    }
    Ok(Extracted { folder: shown(&folder), files: count, skipped: archive.special_files().map(str::to_owned).collect() })
}

/// A named stream of a file (NTFS).
fn stream(path: &Path, name: &str) -> PathBuf {
    let mut full = path.as_os_str().to_owned();
    full.push(format!(":{name}"));
    full.into()
}

/// A path without the `\\?\` that `files::fs_path` added.
fn shown(path: &Path) -> String {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\UNC\") {
        Some(share) => format!(r"\\{share}"),
        None => text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned(),
    }
}

// ---------------------------------------------------------------- a second line of defence

/// Whether a plain text write would destroy an archive: a file named `.mdz` that is a ZIP. Every write of an archive
/// tab goes through this module; should one ever take the way of ordinary text files, it stops here.
pub fn is_archive(path: &Path) -> bool {
    use std::io::Read;
    if !path.extension().is_some_and(|e| e.eq_ignore_ascii_case("mdz")) {
        return false;
    }
    let mut head = [0u8; 4];
    std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut head)).is_ok() && (head == *b"PK\x03\x04" || head == *b"PK\x05\x06")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// One entry of a test archive, written exactly as given: also what no honest tool would write.
    #[derive(Clone)]
    struct Raw {
        name: Vec<u8>,
        /// The name in the local header, when that is another one.
        local: Option<Vec<u8>>,
        data: Vec<u8>,
        /// What is stored, when it is not `data` itself.
        packed: Option<Vec<u8>>,
        method: u16,
        flags: u16,
        size: Option<u32>,
        mode: u32,
        time: u16,
    }

    fn raw(name: &str, data: impl AsRef<[u8]>) -> Raw {
        let mode = if name.ends_with('/') { 0o040755 } else { 0o100644 };
        Raw { name: name.into(), local: None, data: data.as_ref().into(), packed: None, method: 0, flags: 0, size: None, mode, time: 0x6000 }
    }

    /// Deflated with another compressor than the crate's, so a copy that was packed again would be seen.
    fn deflated(name: &str, data: &[u8]) -> Raw {
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).compression_level(Some(1));
        zip.start_file("x", options).unwrap();
        zip.write_all(data).unwrap();
        let bytes = zip.finish().unwrap().into_inner();
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        let mut packed = Vec::new();
        std::io::Read::read_to_end(&mut archive.by_index_raw(0).unwrap(), &mut packed).unwrap();
        Raw { packed: Some(packed), method: 8, ..raw(name, data) }
    }

    fn crc32(data: &[u8]) -> u32 {
        !data.iter().fold(!0u32, |mut crc, &byte| {
            crc ^= byte as u32;
            for _ in 0..8 {
                crc = (crc >> 1) ^ (0xEDB8_8320 & (crc & 1).wrapping_neg());
            }
            crc
        })
    }

    fn zip_of(entries: &[Raw]) -> Vec<u8> {
        let (mut out, mut central) = (Vec::new(), Vec::new());
        for e in entries {
            let offset = out.len() as u32;
            let packed = e.packed.as_ref().unwrap_or(&e.data);
            let mut common = Vec::new();
            for v in [20, e.flags, e.method, e.time, 0x5b21] {
                common.extend_from_slice(&u16::to_le_bytes(v));
            }
            for v in [crc32(&e.data), packed.len() as u32, e.size.unwrap_or(e.data.len() as u32)] {
                common.extend_from_slice(&v.to_le_bytes());
            }
            let local = e.local.as_ref().unwrap_or(&e.name);
            out.extend_from_slice(b"PK\x03\x04");
            out.extend_from_slice(&common);
            out.extend_from_slice(&(local.len() as u16).to_le_bytes());
            out.extend_from_slice(&[0; 2]);
            out.extend_from_slice(local);
            out.extend_from_slice(packed);
            central.extend_from_slice(b"PK\x01\x02");
            central.extend_from_slice(&(3u16 << 8 | 20).to_le_bytes());
            central.extend_from_slice(&common);
            central.extend_from_slice(&(e.name.len() as u16).to_le_bytes());
            central.extend_from_slice(&[0; 8]);
            central.extend_from_slice(&(e.mode << 16).to_le_bytes());
            central.extend_from_slice(&offset.to_le_bytes());
            central.extend_from_slice(&e.name);
        }
        let at = out.len() as u32;
        out.extend_from_slice(&central);
        out.extend_from_slice(b"PK\x05\x06\0\0\0\0");
        for _ in 0..2 {
            out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        }
        out.extend_from_slice(&(central.len() as u32).to_le_bytes());
        out.extend_from_slice(&at.to_le_bytes());
        out.extend_from_slice(&[0; 2]);
        out
    }

    /// A fresh folder per test.
    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join("kladde-tests").join(format!("mdz-{name}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn archive_in(dir: &Path, entries: &[Raw]) -> PathBuf {
        let path = dir.join("note.mdz");
        std::fs::write(&path, zip_of(entries)).unwrap();
        path
    }

    fn try_open(entries: &[Raw]) -> Result<Opened> {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let dir = std::env::temp_dir().join("kladde-tests");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("open-{}-{}.mdz", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        std::fs::write(&path, zip_of(entries)).unwrap();
        let opened = open(&path, None, MAX_DOCUMENT_BYTES);
        std::fs::remove_file(&path).unwrap();
        opened
    }

    fn refusal(entries: &[Raw]) -> String {
        let e = try_open(entries).expect_err("must be refused");
        assert_eq!(e.kind, "refused", "{}", e.message);
        e.message
    }

    fn document(entry: &str, text: &str) -> Document {
        Document { entry: entry.into(), text: text.into(), bom: false, eol: "LF".into() }
    }

    fn entries(path: &Path) -> MdzArchive {
        load(path).unwrap().0
    }

    fn manifest(path: &Path) -> serde_json::Value {
        serde_json::from_slice(&entries(path).read_bytes(MANIFEST_NAME).unwrap()).unwrap()
    }

    /// Name and stored bytes of every entry but `skip`, read from the file with the other ZIP implementation.
    fn stored(path: &Path, skip: &[&str]) -> Vec<(String, u16, Vec<u8>)> {
        let mut zip = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
        let mut all = Vec::new();
        for i in 0..zip.len() {
            let mut file = zip.by_index_raw(i).unwrap();
            let name = String::from_utf8(file.name_raw().to_vec()).unwrap();
            let method = if file.compression() == zip::CompressionMethod::Stored { 0 } else { 8 };
            let mut data = Vec::new();
            std::io::Read::read_to_end(&mut file, &mut data).unwrap();
            if !skip.contains(&name.as_str()) {
                all.push((name, method, data));
            }
        }
        all.sort();
        all
    }

    #[test]
    fn opens_the_main_document() {
        let o = try_open(&[raw("index.md", "# Hi\r\n![](a.png)\r\n"), raw("a.png", "x"), raw("sub/b.SVG", "y"), raw("notes.txt", "")]).unwrap();
        assert_eq!((o.entry.as_str(), o.text.as_str(), o.eol.as_str()), ("index.md", "# Hi\n![](a.png)\n", "CRLF"));
        assert_eq!(o.images, ["a.png", "sub/b.SVG"]);
        assert_eq!(o.others, 3);
        assert!(!o.bom && !o.mixed_eol && !o.project && o.warnings.is_empty());
        let o = try_open(&[deflated("only.markdown", b"\xEF\xBB\xBFone line"), raw("README.md", "")]).unwrap();
        assert_eq!((o.entry.as_str(), o.text.as_str(), o.bom, o.eol.as_str()), ("only.markdown", "one line", true, "LF"));
    }

    #[test]
    fn the_entry_point_follows_the_rules_of_the_spec() {
        let with = |json: &str, more: &[&str]| {
            let mut all = vec![raw(MANIFEST_NAME, json)];
            all.extend(more.iter().map(|n| raw(n, *n)));
            all
        };
        assert_eq!(try_open(&with(r#"{"entryPoint":"./docs/a.md"}"#, &["index.md", "docs/a.md"])).unwrap().entry, "docs/a.md");
        assert_eq!(try_open(&with("{}", &["index.md", "b.md"])).unwrap().entry, "index.md");
        assert_eq!(try_open(&with("{}", &["b.md", "readme.MD", "License.markdown"])).unwrap().entry, "b.md");
        assert_eq!(try_open(&with("{}", &["README.md", "docs/a.md"])).unwrap().entry, "README.md");
        // Never a silent fallback to index.md.
        for bad in ["\"\"", "\"../a.md\"", "\"/index.md\"", "\"a.txt\"", "\"docs/\"", "null", "3"] {
            let message = refusal(&with(&format!(r#"{{"entryPoint":{bad}}}"#), &["index.md", "a.txt"]));
            assert!(message.contains("main document that cannot be used"), "{bad}: {message}");
        }
        let message = refusal(&with(r#"{"entryPoint":"Index.md"}"#, &["index.md"]));
        assert!(message.contains("There is a 'index.md', but upper and lower case matter"), "{message}");
        let message = refusal(&with("{}", &["b.md", "a.md"]));
        assert!(message.contains("a.md, b.md"), "the candidates are named: {message}");
        let message = refusal(&with("{}", &["docs/one.md", "docs/two.md"]));
        assert!(message.contains("docs/one.md, docs/two.md"), "{message}");
    }

    #[test]
    fn refuses_what_the_spec_forbids() {
        let index = raw("index.md", "x");
        for name in ["/a.png", "../a.png", "a/../b.png", "a/./b.png", "a//b.png", "a\\b.png", "c:a.png", "a*.png", "a?.png", "a\".png", "<a.png", "a>.png", "a|.png", "a\n.png", "a\x7f.png", "a/..", ""] {
            let message = refusal(&[index.clone(), raw(name, "x")]);
            assert!(message.contains("file name that MDZip does not allow"), "{name:?}: {message}");
        }
        for pair in [["a.png", "a.png"], ["caf\u{e9}.png", "cafe\u{301}.png"], ["a", "a/b.png"], ["a", "a/"], ["a/", "a/"]] {
            let message = refusal(&[index.clone(), raw(pair[0], ""), raw(pair[1], "")]);
            assert!(message.contains("same name"), "{pair:?}: {message}");
        }
        for flags in [1, 1 << 6] {
            assert!(refusal(&[index.clone(), Raw { flags, ..raw("a.png", "x") }]).contains("encrypted"));
        }
        for method in [1, 9, 12, 14, 93] {
            assert!(refusal(&[index.clone(), Raw { method, ..raw("a.png", "x") }]).contains("compression method"));
        }
        for (json, what) in [
            ("[]", "manifest.json is not valid"),
            ("{", "manifest.json is not valid"),
            (r#"{"spec":{"version":"2.0.0"}}"#, "newer version"),
            (r#"{"spec":{"version":"1.0"}}"#, "manifest.json is not valid"),
            (r#"{"spec":3}"#, "manifest.json is not valid"),
            (r#"{"mode":"slides"}"#, "mode that Kladde does not know"),
            (r#"{"mode":null}"#, "manifest.json is not valid"),
        ] {
            let message = refusal(&[index.clone(), raw(MANIFEST_NAME, json)]);
            assert!(message.contains(what), "{json}: {message}");
        }
        assert!(refusal(&[raw("index.md", b"a\xFFb")]).contains("not UTF-8"));
        assert!(refusal(&[raw("index.md", b"a\0b")]).contains("NUL"));
    }

    #[test]
    fn tells_about_projects_and_symbolic_links() {
        let link = Raw { mode: 0o120777, ..raw("images/link.png", "../../secret.png") };
        let dir = folder("symlink");
        let path = archive_in(&dir, &[raw("index.md", "![](images/link.png)"), raw(MANIFEST_NAME, r#"{"mode":"project"}"#), link]);
        let o = open(&path, None, MAX_DOCUMENT_BYTES).unwrap();
        assert!(o.project);
        assert!(o.warnings[0].contains("symbolic links") && o.warnings[0].contains("images/link.png"));
        assert_eq!(statuses(&path, "index.md", &["images/link.png"]), ["missing"], "never followed");
        // Kept by a save, as the user was told, and still not followed.
        save(&path, &document("index.md", "new"), &[]).unwrap();
        assert_eq!(entries(&path).special_files().collect::<Vec<_>>(), ["images/link.png"]);
        assert_eq!(extract(&path, &dir).unwrap().skipped, ["images/link.png"]);
        assert!(!dir.join("note/images/link.png").exists());
    }

    #[test]
    fn names_come_from_the_central_directory_as_utf8() {
        // No UTF-8 flag, and another name in the local header.
        let image = Raw { local: Some(b"other.png".to_vec()), ..raw("bild-\u{e4}.png", "x") };
        let o = try_open(&[raw("index.md", ""), image]).unwrap();
        assert_eq!(o.images, ["bild-\u{e4}.png"]);
    }

    #[test]
    fn limits_hold_against_what_is_really_there() {
        // An entry that unpacks to more than it says: refused when it is read, and by a save that would copy it.
        let bomb = Raw { size: Some(10), ..deflated("images/a.png", &vec![7u8; 3 * MB as usize]) };
        let dir = folder("limits");
        let path = archive_in(&dir, &[raw("index.md", "![](images/a.png)"), bomb]);
        assert_eq!(statuses(&path, "index.md", &["images/a.png"]), ["unreadable"]);
        let before = std::fs::read(&path).unwrap();
        assert_eq!(save(&path, &document("index.md", "new"), &[]).unwrap_err().kind, "refused");
        assert_eq!(std::fs::read(&path).unwrap(), before, "the original stays");
        let index = Raw { size: Some(3), ..deflated("index.md", &vec![b'a'; MB as usize]) };
        assert!(refusal(&[index]).contains("larger than Kladde opens"));

        // Declared sizes.
        let huge = Raw { size: Some((300 * MB) as u32), ..raw("a.bin", "x") };
        assert!(refusal(&[raw("index.md", ""), huge]).contains("larger than Kladde opens"));
        let ratio = Raw { size: Some((20 * MB) as u32), ..raw("a.bin", "x") };
        assert!(refusal(&[raw("index.md", ""), ratio]).contains("ratio"));
        let sum: Vec<Raw> = (0..5).map(|i| Raw { size: Some((250 * MB) as u32), ..raw(&format!("{i}.bin"), vec![0; 300_000]) }).collect();
        assert!(refusal(&sum).contains("total"));
        let many: Vec<Raw> = (0..10_001).map(|i| raw(&format!("{i}.md"), "")).collect();
        assert!(refusal(&many).contains("10001 entries"));

        // The document has the lower limit of the settings.
        let path = archive_in(&dir, &[raw("index.md", vec![b'a'; 2 * MB as usize])]);
        assert!(open(&path, None, MB).unwrap_err().message.contains("2 MB, more than the 1 MB"));
        assert!(open(&path, None, 3 * MB).is_ok());

        // The file itself, before it is read (a sparse file takes no space).
        let big = dir.join("big.mdz");
        std::fs::File::create(&big).unwrap().set_len(MAX_ARCHIVE_BYTES + 1).unwrap();
        assert_eq!(open(&big, None, MB).unwrap_err().kind, "refused");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn damaged_and_missing_files() {
        let dir = folder("damaged");
        let path = archive_in(&dir, &[raw("index.md", "text")]);
        let whole = std::fs::read(&path).unwrap();
        for cut in [0, 10, whole.len() / 2, whole.len() - 5] {
            std::fs::write(&path, &whole[..cut]).unwrap();
            assert_eq!(open(&path, None, MB).unwrap_err().kind, "refused", "{cut}");
            assert!(save(&path, &document("index.md", "x"), &[]).is_err());
            assert_eq!(std::fs::read(&path).unwrap(), &whole[..cut], "never rewritten");
        }
        assert_eq!(open(&dir.join("none.mdz"), None, MB).unwrap_err().kind, "missing");
        assert_eq!(save(&dir.join("none.mdz"), &document("index.md", "x"), &[]).unwrap_err().kind, "missing");
        assert!(!dir.join("none.mdz").exists());

        // One damaged entry that the user never touched: no save, the file stays, and the message names it.
        let broken = Raw { packed: Some(b"other".to_vec()), ..raw("images/a.png", "bytes") };
        let path = archive_in(&dir, &[raw("index.md", "text"), broken]);
        let before = std::fs::read(&path).unwrap();
        assert_eq!(open(&path, None, MB).unwrap().text, "text");
        assert!(save(&path, &document("index.md", "x"), &[]).unwrap_err().message.contains("images/a.png"));
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    fn rich() -> Vec<Raw> {
        let photo: Vec<u8> = (0..60_000u32).map(|i| (i * i >> 5) as u8).collect();
        vec![
            raw(
                MANIFEST_NAME,
                r#"{"zeta":{"b":[1,2.50,1e3,-0.1,123.456789012345678,18446744073709551615,null,true],"a":"ä"},"spec":{"name":"mdzip-spec","version":"1.1.0","extra":1},"title":"T","producer":{"application":{"name":"Other"},"x":null},"author":{"name":"N","pronouns":"they"},"modified":{"when":"2020-01-01T00:00:00Z","by":{"name":"N"}},"alpha":0.1}"#,
            ),
            deflated("index.md", b"# Title\n"),
            deflated("images/photo.png", &photo),
            Raw { time: 0x1234, ..raw("images/stored.png", "png") },
            raw("other.md", "![](images/photo.png)\r\n"),
            raw("caf\u{e9}/\u{65e5}\u{672c}.css", "a{}"),
            raw("empty/", ""),
            deflated("data.bin", &[0, 159, 146, 150]),
        ]
    }

    #[test]
    fn repeated_saves_change_nothing_but_the_document() {
        let dir = folder("raw-copy");
        let path = archive_in(&dir, &rich());
        let skip = ["index.md", MANIFEST_NAME];
        let before = stored(&path, &skip);
        assert_eq!(before.len(), 6);
        let fields = manifest(&path);
        let mut known = seen(&path).unwrap();
        for i in 0..4 {
            let written = save(&path, &document("index.md", &format!("# Title {i}\nmore\n")), &[known]).unwrap();
            assert_eq!(written.before, Some(known));
            assert_eq!(written.after, seen(&path).unwrap());
            assert_eq!(written.entry_point, "index.md");
            known = written.after;
            assert_eq!(stored(&path, &skip), before, "same stored bytes, same names, nothing twice");
            assert_eq!(open(&path, None, MB).unwrap().text, format!("# Title {i}\nmore\n"));
        }
        let mut now = manifest(&path);
        assert_ne!(now["modified"]["when"], fields["modified"]["when"]);
        assert_eq!(now["modified"]["by"], fields["modified"]["by"]);
        now["modified"] = fields["modified"].clone();
        assert_eq!(now, fields);
        let text = String::from_utf8(entries(&path).read_bytes(MANIFEST_NAME).unwrap()).unwrap();
        assert!(text.contains("18446744073709551615") && text.contains("-0.1"), "{text}");
        assert!(text.find("zeta").unwrap() < text.find("alpha").unwrap(), "the order of the fields stays");
        let raw_file = std::fs::read(&path).unwrap();
        assert!(!raw_file.windows(4).any(|w| w == b"PK\x06\x06" || w == b"PK\x06\x07"), "no ZIP64");
        assert!(!dir.join(".note.mdz.kladde-save").exists() && !dir.join(".note.mdz.kladde-old").exists());
    }

    #[test]
    fn a_manifest_with_a_number_that_would_change_is_not_written() {
        let dir = folder("numbers");
        let path = archive_in(&dir, &[raw("index.md", "x"), raw(MANIFEST_NAME, r#"{"id":123456789012345678901234567890}"#)]);
        let before = std::fs::read(&path).unwrap();
        assert!(open(&path, None, MB).unwrap().warnings[0].contains("number"));
        assert!(save(&path, &document("index.md", "y"), &[]).unwrap_err().message.contains("number"));
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert!(numbers_survive(r#"{"a":"\"99999999999999999999999","b":[1.5,-2,3e9,0]}"#));
    }

    #[test]
    fn an_archive_without_a_manifest_gets_one() {
        let dir = folder("no-manifest");
        let path = archive_in(&dir, &[raw("b.md", "x"), raw("README.md", "")]);
        save(&path, &document("b.md", "y"), &[]).unwrap();
        let m = manifest(&path);
        assert_eq!(m["entryPoint"], "b.md");
        assert!(m["spec"]["version"].as_str().unwrap().starts_with("1."));
        assert_eq!(m["producer"]["application"]["name"], "Kladde");
        assert_eq!(open(&path, None, MB).unwrap().entry, "b.md");
    }

    #[test]
    fn line_endings_and_byte_order_mark_are_written_as_asked() {
        let dir = folder("eol");
        let path = archive_in(&dir, &[raw("index.md", b"\xEF\xBB\xBFa\r\nb\r\n")]);
        let o = open(&path, None, MB).unwrap();
        save(&path, &Document { entry: o.entry, text: o.text + "c\n", bom: o.bom, eol: o.eol }, &[]).unwrap();
        assert_eq!(entries(&path).read_bytes("index.md").unwrap(), b"\xEF\xBB\xBFa\r\nb\r\nc\r\n");
    }

    #[test]
    fn a_change_by_another_program_is_not_overwritten_unasked() {
        let dir = folder("changed");
        let path = archive_in(&dir, &rich());
        let old = Seen { mtime: 5, size: 7 };
        let before = std::fs::read(&path).unwrap();
        assert_eq!(save(&path, &document("index.md", "mine"), &[old]).unwrap_err().kind, "changed");
        assert_eq!(std::fs::read(&path).unwrap(), before);
        // Decided by the user: still only the document is replaced.
        let now = seen(&path).unwrap();
        save(&path, &document("index.md", "mine"), &[old, now]).unwrap();
        assert!(entries(&path).contains("images/photo.png"));
        // A paste goes on top of it, and says which archive it found.
        let found = seen(&path).unwrap();
        assert_eq!(add_image(&path, "index.md", "image-1.png", b"png").unwrap().written.before, Some(found));
    }

    #[test]
    fn a_document_that_is_not_the_main_one_any_more_is_kept_beside_it() {
        let dir = folder("other-main");
        let path = archive_in(&dir, &[raw("index.md", "theirs"), raw("b.md", "x")]);
        assert_eq!(open(&path, Some("b.md"), MB).unwrap().entry, "b.md");
        assert_eq!(open(&path, Some("gone.md"), MB).unwrap().entry, "index.md");
        let written = save(&path, &document("gone.md", "mine"), &[]).unwrap();
        assert_eq!(written.entry_point, "index.md");
        assert_eq!(entries(&path).read_bytes("index.md").unwrap(), b"theirs");
        assert_eq!(entries(&path).read_bytes("gone.md").unwrap(), b"mine");
    }

    #[test]
    fn writes_at_the_same_time_all_arrive() {
        let dir = folder("parallel");
        let path = archive_in(&dir, &rich());
        std::thread::scope(|s| {
            for i in 0..6 {
                let path = &path;
                s.spawn(move || add_image(path, "index.md", "image-1.png", format!("png {i}").as_bytes()).unwrap());
                s.spawn(move || save(path, &document("index.md", &format!("text {i}")), &[]).unwrap());
            }
        });
        let archive = entries(&path);
        let mut added: Vec<String> =
            archive.files().filter(|f| f.starts_with("images/image-1")).map(|f| String::from_utf8(archive.read_bytes(f).unwrap()).unwrap()).collect();
        added.sort();
        assert_eq!(added, ["png 0", "png 1", "png 2", "png 3", "png 4", "png 5"]);
        assert!(archive.read_text("index.md").unwrap().starts_with("text "));
    }

    #[test]
    fn adding_an_image() {
        let dir = folder("add");
        let path = archive_in(&dir, &[raw(MANIFEST_NAME, r#"{"entryPoint":"docs/deep/a.md"}"#), raw("docs/deep/a.md", ""), raw("Images/IMAGE-1.png", "x")]);
        let added = add_image(&path, "docs/deep/a.md", "image-1.png", b"new").unwrap();
        assert_eq!((added.name.as_str(), added.link.as_str()), ("images/image-1-2.png", "../../images/image-1-2.png"));
        assert_eq!(statuses(&path, "docs/deep/a.md", &[&added.link]), ["ok"]);
        assert_eq!(entries(&path).read_bytes("docs/deep/a.md").unwrap(), b"", "the text is not saved by it");
        let before = std::fs::read(&path).unwrap();
        for (name, bytes) in [("a.exe", b"x".as_slice()), ("a/b.png", b"x"), ("a.png", b"")] {
            assert_eq!(add_image(&path, "docs/deep/a.md", name, bytes).unwrap_err().kind, "refused");
        }
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    /// Takes the answer of `assets` apart like the page does.
    fn read_assets(path: &Path, document: &str, links: &[&str]) -> Vec<(serde_json::Value, Vec<u8>)> {
        let links: Vec<String> = links.iter().map(|l| l.to_string()).collect();
        let answer = assets(path, document, &links).unwrap();
        let start = 4 + u32::from_le_bytes(answer[..4].try_into().unwrap()) as usize;
        let list: Vec<serde_json::Value> = serde_json::from_slice(&answer[4..start]).unwrap();
        list.into_iter()
            .map(|a| {
                let at = start + a["offset"].as_u64().unwrap() as usize;
                let bytes = answer[at..at + a["length"].as_u64().unwrap() as usize].to_vec();
                (a, bytes)
            })
            .collect()
    }

    fn statuses(path: &Path, document: &str, links: &[&str]) -> Vec<String> {
        read_assets(path, document, links).iter().map(|(a, _)| a["status"].as_str().unwrap().to_owned()).collect()
    }

    #[test]
    fn links_resolve_inside_the_archive_only() {
        let dir = folder("links");
        // Files with the same names next to the archive must never be used.
        std::fs::write(dir.join("outside.png"), "outside").unwrap();
        let path = archive_in(
            &dir,
            &[
                raw(MANIFEST_NAME, r#"{"entryPoint":"docs/a.md"}"#),
                raw("docs/a.md", ""),
                raw("docs/b c.png", "1"),
                raw("images/\u{fc}ber.png", "2"),
                raw("images/100%.PNG", "3"),
                raw("%2e%2e/x.png", "4"),
                raw("notes.txt", "5"),
            ],
        );
        let found = read_assets(
            &path,
            "docs/a.md",
            &["b%20c.png", "./b c.png?x#y", "../images/%C3%BCber.png", "../images/u\u{308}ber.png", "../images/100%25.PNG", "../%252e%252e/x.png", "b%20c.png"],
        );
        let bytes: Vec<&[u8]> = found.iter().map(|(_, b)| b.as_slice()).collect();
        assert_eq!(bytes, [b"1", b"1", b"2", b"2", b"3", b"4", b"1"]);
        assert_eq!(found[0].0["type"], "image/png");
        assert_eq!(found[0].0["offset"], found[6].0["offset"], "the same image is sent once");
        for link in [
            "../../outside.png", "../outside.png", "../../docs/b%20c.png", "/docs/b%20c.png", "..%2Fimages%2F100%25.PNG", "..\\images\\100%25.PNG",
            "B%20c.png", "b%ZZc.png", "%C3%28.png", "b%20c.png/", "../notes.txt", "a.md", "", "#x", "https://example.com/a.png",
            "C:/Windows/a.png", "file:///C:/a.png", "http://asset.localhost/a.png", "data:image/png;base64,AA", "//server/a.png",
        ] {
            assert_eq!(statuses(&path, "docs/a.md", &[link]), ["missing"], "{link}");
        }
    }

    #[test]
    fn creating_an_archive() {
        let dir = folder("create");
        std::fs::write(dir.join("a.png"), "one").unwrap();
        let image = |name: &str, file: &str| Image { name: name.into(), file: dir.join(file).to_string_lossy().into_owned() };
        let path = dir.join("Meeting notes.mdz");
        let text = document("index.md", "# Hello\n![](images/a.png)\n");
        create(&path, &text, &[image("images/a.png", "a.png"), image("images/\u{e4}.png", "a.png")], false).unwrap();
        let o = open(&path, None, MB).unwrap();
        assert_eq!((o.entry.as_str(), o.text.as_str(), o.eol.as_str()), ("index.md", text.text.as_str(), "LF"));
        assert_eq!(o.images, ["images/a.png", "images/\u{e4}.png"]);
        let m = manifest(&path);
        assert_eq!((&m["title"], &m["mode"], &m["entryPoint"]), (&"Meeting notes".into(), &"document".into(), &"index.md".into()));
        assert_eq!(m["producer"]["application"]["name"], "Kladde");
        assert!(m["spec"]["version"].is_string() && m["created"]["when"].is_string());
        // The other implementation reads the names as UTF-8: the flag is set.
        let mut zip = zip::ZipArchive::new(std::fs::File::open(&path).unwrap()).unwrap();
        assert!(zip.by_name("images/\u{e4}.png").is_ok());

        let before = std::fs::read(&path).unwrap();
        assert_eq!(create(&path, &text, &[], false).unwrap_err().kind, "exists");
        assert!(create(&path, &text, &[image("images/b.png", "gone.png")], true).unwrap_err().message.contains("gone.png"));
        assert_eq!(create(&path, &text, &[image("../a.png", "a.png")], true).unwrap_err().kind, "refused");
        std::fs::write(dir.join("a.txt"), "x").unwrap();
        assert_eq!(create(&path, &text, &[image("a.png", "a.txt")], true).unwrap_err().kind, "refused");
        assert_eq!(std::fs::read(&path).unwrap(), before);
        create(&path, &document("index.md", "new"), &[], true).unwrap();
        assert_eq!(open(&path, None, MB).unwrap().others, 0);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 3, "no temporary file stays");
    }

    #[test]
    fn save_as_takes_everything_along() {
        let dir = folder("save-as");
        let source = archive_in(&dir, &rich());
        let before = std::fs::read(&source).unwrap();
        let target = dir.join("copy.mdz");
        std::fs::write(&target, "something else").unwrap();
        save_as(&source, &target, &document("index.md", "mine")).unwrap();
        assert_eq!(std::fs::read(&source).unwrap(), before, "the source is only read");
        assert_eq!(stored(&target, &["index.md", MANIFEST_NAME]), stored(&source, &["index.md", MANIFEST_NAME]));
        assert_eq!(open(&target, None, MB).unwrap().text, "mine");
    }

    #[test]
    fn unused_images_are_those_nothing_mentions() {
        let dir = folder("unused");
        let path = archive_in(
            &dir,
            &[
                raw(MANIFEST_NAME, r#"{"cover":"images/cover.png"}"#),
                raw("index.md", "![](images/a%20b.png) <img src='x/entity&#45;1.png'> ![r]\n\n[r]: images/under\\_score.png\nbanana.png"),
                raw("docs/other.md", "![](../images/other.png)"),
                raw("style.css", "a{background:url(images/style.png)}"),
                raw("images/a b.png", ""),
                raw("images/entity-1.png", ""),
                raw("images/under_score.png", ""),
                raw("images/other.png", ""),
                raw("images/style.png", ""),
                raw("images/cover.png", ""),
                raw("images/a.png", ""),
                raw("images/pasted.png", ""),
                raw("images/gone.png", ""),
                raw("images/\u{fc}.png", ""),
                raw("data.bin", ""),
            ],
        );
        let editor = ["![](images/pasted.png)".to_string()];
        assert_eq!(unused_images(&path, &editor).unwrap(), ["images/a.png", "images/gone.png", "images/\u{fc}.png"]);
        assert_eq!(unused_images(&path, &["f&uuml;r".to_string()]).unwrap().len(), 3, "an unclear name keeps the image");

        // One of them came into use between the question and the answer: it stays.
        save(&path, &document("index.md", "![](images/gone.png)"), &[]).unwrap();
        let chosen: Vec<String> = ["images/a.png", "images/gone.png", "data.bin", "index.md"].map(String::from).into();
        let (_, removed) = remove_unused(&path, &chosen, &editor).unwrap();
        assert_eq!(removed, ["images/a.png"]);
        let archive = entries(&path);
        assert!(!archive.contains("images/a.png") && archive.contains("images/gone.png") && archive.contains("data.bin"));
        assert!(remove_unused(&path, &chosen, &editor).is_err());
    }

    #[test]
    fn extracting_never_overwrites_anything() {
        let dir = folder("extract");
        let path = archive_in(&dir, &rich());
        std::fs::create_dir(dir.join("note")).unwrap();
        std::fs::write(dir.join("note/index.md"), "mine").unwrap();
        std::fs::write(stream(&path, "Zone.Identifier"), "[ZoneTransfer]\r\nZoneId=3\r\n").unwrap();
        let out = extract(&files::fs_path(&path), &files::fs_path(&dir)).unwrap();
        assert_eq!(PathBuf::from(&out.folder), dir.join("note (2)"));
        assert_eq!((out.files, out.skipped.len()), (7, 0));
        assert_eq!(std::fs::read_to_string(dir.join("note/index.md")).unwrap(), "mine");
        assert_eq!(std::fs::read_to_string(dir.join("note (2)/index.md")).unwrap(), "# Title\n");
        assert_eq!(std::fs::read(dir.join("note (2)/caf\u{e9}/\u{65e5}\u{672c}.css")).unwrap(), b"a{}");
        assert!(dir.join("note (2)/empty").is_dir());
        assert!(std::fs::read_to_string(stream(&dir.join("note (2)/data.bin"), "Zone.Identifier")).unwrap().contains("ZoneId=3"));
    }

    #[test]
    fn extracting_reports_names_that_windows_cannot_keep_apart() {
        let dir = folder("collisions");
        for (names, reported) in [
            (vec!["a.png", "A.PNG"], "A.PNG"),
            (vec!["\u{e4}.png", "\u{c4}.png"], "\u{c4}.png"),
            (vec!["Docs/a.png", "docs/b.png"], "docs/b.png"),
            (vec!["docs", "Docs/a.png"], "Docs/a.png"),
            (vec!["con.png"], "con.png"),
            (vec!["x/NUL"], "x/NUL"),
            (vec!["a./b.png"], "a./b.png"),
            (vec!["b.png "], "b.png "),
        ] {
            let mut all = vec![raw("index.md", "")];
            all.extend(names.iter().map(|n| raw(n, "x")));
            let path = archive_in(&dir, &all);
            let message = extract(&path, &dir).unwrap_err().message;
            assert!(message.starts_with("Nothing was extracted") && message.contains(reported), "{names:?}: {message}");
            assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "{names:?}: nothing was written");
        }
    }

    #[test]
    fn a_failed_write_leaves_the_original() {
        let dir = folder("held");
        let path = archive_in(&dir, &rich());
        let before = std::fs::read(&path).unwrap();
        let mut attributes = std::fs::metadata(&path).unwrap().permissions();
        attributes.set_readonly(true);
        std::fs::set_permissions(&path, attributes.clone()).unwrap();
        assert_eq!(save(&path, &document("index.md", "x"), &[]).unwrap_err().kind, "io");
        assert_eq!(add_image(&path, "index.md", "a.png", b"x").unwrap_err().kind, "io");
        assert_eq!(std::fs::read(&path).unwrap(), before);
        #[allow(clippy::permissions_set_readonly_false)]
        attributes.set_readonly(false);
        std::fs::set_permissions(&path, attributes).unwrap();
    }

    #[test]
    fn plain_text_never_goes_over_an_archive() {
        let dir = folder("guard");
        let path = archive_in(&dir, &[raw("index.md", "")]);
        assert!(is_archive(&path));
        let text = dir.join("text.MDZ");
        std::fs::write(&text, "just text").unwrap();
        assert!(!is_archive(&text) && !is_archive(&dir.join("none.mdz")));
        std::fs::write(&text, zip_of(&[])).unwrap();
        assert!(is_archive(&text));
    }
}
