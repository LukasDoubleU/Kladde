//! Reading and writing text files: encoding detection, BOMs and line endings.
//!
//! The editor always works with `\n` line breaks. Files are normalized on read and
//! converted back to their original line ending on write.

use encoding_rs::{Encoding, UTF_16BE, UTF_16LE, UTF_8};
use serde::Serialize;
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

/// How many bytes are inspected to guess encoding and line endings (and, for the large file viewer, whether
/// the file is text at all).
pub const SNIFF_LEN: usize = 1 << 20;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub text: String,
    pub encoding: String,
    pub bom: bool,
    pub eol: String,
    pub mtime: u64,
    pub size: u64,
    /// The file contains NUL bytes (outside UTF-16) and is probably not text.
    pub binary: bool,
    /// Decoding hit malformed sequences that were replaced with U+FFFD.
    pub lossy: bool,
    /// The file has more than one kind of line ending; the editor has `\n` only, so a save of edits writes `eol`
    /// everywhere.
    pub mixed_eol: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    pub exists: bool,
    pub is_file: bool,
    pub mtime: u64,
    pub size: u64,
}

pub fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn stat(path: &Path) -> FileStat {
    match fs::metadata(path) {
        Ok(meta) => FileStat {
            exists: true,
            is_file: meta.is_file(),
            mtime: mtime_ms(&meta),
            size: meta.len(),
        },
        Err(_) => FileStat { exists: false, is_file: false, mtime: 0, size: 0 },
    }
}

/// The largest document (Word file) the viewer reads: the page holds the bytes and the rendered DOM, so an
/// unbounded read could exhaust the WebView's memory.
pub const MAX_DOCUMENT_BYTES: u64 = 50 * 1024 * 1024;

/// Why a document could not be read for the viewer. `kind` lets the page tell a file that is too large (no retry,
/// offers other ways to open it) and one that another program holds (Word while saving: retry) from the rest.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentReadError {
    pub kind: &'static str,
    pub message: String,
    pub size: u64,
}

impl DocumentReadError {
    fn io(e: &std::io::Error) -> Self {
        // ERROR_SHARING_VIOLATION and ERROR_LOCK_VIOLATION: the writer has the file open for the moment.
        let kind = match e.raw_os_error() {
            Some(32) | Some(33) => "busy",
            _ if e.kind() == std::io::ErrorKind::NotFound => "notFound",
            _ => "io",
        };
        DocumentReadError { kind, message: e.to_string(), size: 0 }
    }

    fn too_large(size: u64, limit: u64) -> Self {
        DocumentReadError {
            kind: "tooLarge",
            message: format!("The file is larger than {} MB.", limit / 1024 / 1024),
            size,
        }
    }
}

/// Reads a whole file as bytes, refusing files above `limit` (also when it grew after the size was checked).
pub fn read_limited(path: &Path, limit: u64) -> Result<Vec<u8>, DocumentReadError> {
    use std::io::Read;
    let file = fs::File::open(path).map_err(|e| DocumentReadError::io(&e))?;
    let meta = file.metadata().map_err(|e| DocumentReadError::io(&e))?;
    if !meta.is_file() {
        return Err(DocumentReadError { kind: "io", message: "This is not a file.".into(), size: 0 });
    }
    if meta.len() > limit {
        return Err(DocumentReadError::too_large(meta.len(), limit));
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(limit + 1).read_to_end(&mut bytes).map_err(|e| DocumentReadError::io(&e))?;
    if bytes.len() as u64 > limit {
        return Err(DocumentReadError::too_large(bytes.len() as u64, limit));
    }
    Ok(bytes)
}

/// The document types the viewer shows (and the only files "Open in default app" will launch from the page).
pub fn is_document_path(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("docx"))
}

/// Returns the encoding signalled by a byte order mark and the BOM length.
pub fn sniff_bom(bytes: &[u8]) -> Option<(&'static Encoding, usize)> {
    Encoding::for_bom(bytes)
}

/// Guesses the encoding of BOM-less bytes: UTF-16 if the bytes look like it (`utf16_without_bom`), UTF-8 if
/// valid, otherwise chardetng's best guess.
pub fn guess_encoding(sample: &[u8], is_complete: bool) -> &'static Encoding {
    if let Some(utf16) = utf16_without_bom(sample, is_complete) {
        return utf16;
    }
    match std::str::from_utf8(sample) {
        Ok(_) => UTF_8,
        // A sample cut in the middle of a multi-byte sequence is still UTF-8.
        Err(e) if !is_complete && e.error_len().is_none() => UTF_8,
        Err(_) => {
            let mut detector = chardetng::EncodingDetector::new();
            detector.feed(sample, is_complete);
            detector.guess(None, true)
        }
    }
}

/// UTF-16 without a byte order mark, as some Windows tools write it. Mostly Latin text then has a zero byte in
/// every other place (the odd ones for little endian), which as UTF-8 would be NUL characters, and the file
/// would open as binary. Taken as UTF-16 only when the zeros are in one column almost exclusively, the sample
/// decodes without a single error and the text has no control characters but tab, line breaks, form feed and
/// escape: binary data with many zeros does not get that far, and text in a script without zero bytes (most of
/// CJK) stays undetected, where the binary and lossy protection applies as before.
fn utf16_without_bom(sample: &[u8], is_complete: bool) -> Option<&'static Encoding> {
    let pairs = sample.len() / 2;
    if pairs < 2 || (is_complete && sample.len() % 2 != 0) {
        return None;
    }
    let (mut even, mut odd) = (0usize, 0usize);
    for pair in sample.chunks_exact(2) {
        even += usize::from(pair[0] == 0);
        odd += usize::from(pair[1] == 0);
    }
    let encoding = if odd * 10 >= pairs * 4 && even * 50 <= pairs {
        UTF_16LE
    } else if even * 10 >= pairs * 4 && odd * 50 <= pairs {
        UTF_16BE
    } else {
        return None;
    };
    let mut decoder = encoding.new_decoder_without_bom_handling();
    let mut text = String::with_capacity(decoder.max_utf8_buffer_length_without_replacement(sample.len())?);
    let (result, _) = decoder.decode_to_string_without_replacement(&sample[..pairs * 2], &mut text, is_complete);
    if matches!(result, encoding_rs::DecoderResult::Malformed(..)) {
        return None;
    }
    let controls = text.chars().any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r' | '\x0C' | '\x1B' | '\u{85}'));
    (!controls).then_some(encoding)
}

/// Whether saving the decoded text of a legacy (single- or multi-byte) encoding gives back the same bytes. Some
/// do not: Shift_JIS, Big5 and others decode several byte sequences to the same character, and encoding writes
/// one of them, so a save would change bytes the user never touched. Such a file is treated like a lossy one.
fn round_trips(body: &[u8], decoded: &str, encoding: &'static Encoding) -> bool {
    if encoding == UTF_8 || encoding == UTF_16LE || encoding == UTF_16BE {
        return true;
    }
    let (encoded, _, unmappable) = encoding.encode(decoded);
    !unmappable && encoded.as_ref() == body
}

pub fn encoding_by_label(label: &str) -> Result<&'static Encoding, String> {
    Encoding::for_label(label.trim().as_bytes()).ok_or_else(|| format!("Unknown encoding: {label}"))
}

pub fn detect_eol(text: &str) -> &'static str {
    eol_counts(text).0
}

/// The dominant line ending of the start of `text` and whether there is more than one kind.
pub fn eol_counts(text: &str) -> (&'static str, bool) {
    let sample = &text.as_bytes()[..text.len().min(SNIFF_LEN)];
    let (mut crlf, mut lf, mut cr) = (0usize, 0usize, 0usize);
    let mut i = 0;
    while i < sample.len() {
        match sample[i] {
            b'\r' if sample.get(i + 1) == Some(&b'\n') => {
                crlf += 1;
                i += 1;
            }
            b'\r' => cr += 1,
            b'\n' => lf += 1,
            _ => {}
        }
        i += 1;
    }
    let mixed = [crlf, lf, cr].iter().filter(|&&n| n > 0).count() > 1;
    let eol = if crlf == 0 && lf == 0 && cr == 0 {
        // No line breaks at all: use the platform default for new lines.
        "CRLF"
    } else if crlf >= lf && crlf >= cr {
        "CRLF"
    } else if lf >= cr {
        "LF"
    } else {
        "CR"
    };
    (eol, mixed)
}

pub fn read(path: &Path, forced_encoding: Option<&str>) -> Result<FileContent, String> {
    let bytes = fs::read(path).map_err(|e| describe_read_error(&e))?;
    let meta = fs::metadata(path).map_err(|e| describe_read_error(&e))?;

    let bom = sniff_bom(&bytes);
    let (encoding, bom_len) = match forced_encoding {
        Some(label) => {
            let enc = encoding_by_label(label)?;
            let bom_len = bom.filter(|(b, _)| *b == enc).map_or(0, |(_, len)| len);
            (enc, bom_len)
        }
        None => match bom {
            Some(found) => found,
            None => {
                let sample = &bytes[..bytes.len().min(SNIFF_LEN)];
                (guess_encoding(sample, sample.len() == bytes.len()), 0)
            }
        },
    };

    let body = &bytes[bom_len..];
    let is_utf16 = encoding == UTF_16LE || encoding == UTF_16BE;
    // The whole file, not just the sniffed start: the text is in memory anyway, and a NUL byte anywhere means
    // that saving the decoded text could change bytes.
    let binary = !is_utf16 && memchr::memchr(0, body).is_some();
    let (decoded, lossy) = encoding.decode_without_bom_handling(body);
    let lossy = lossy || !round_trips(body, &decoded, encoding);

    let (eol, mixed_eol) = eol_counts(&decoded);
    let text = if decoded.contains('\r') {
        decoded.replace("\r\n", "\n").replace('\r', "\n")
    } else {
        decoded.into_owned()
    };

    Ok(FileContent {
        text,
        encoding: encoding.name().to_string(),
        bom: bom_len > 0,
        eol: eol.to_string(),
        mtime: mtime_ms(&meta),
        size: meta.len(),
        binary,
        lossy,
        mixed_eol,
    })
}

/// Whether the start of a file (`body`, after the BOM) is not text: `(binary, lossy)` like `FileContent`.
/// `complete` says that `body` is the whole file; otherwise a multi-byte sequence cut off at its end is
/// not counted as malformed. Used by the large file viewer, which only reads the start.
pub fn sniff_flags(body: &[u8], encoding: &'static Encoding, complete: bool) -> (bool, bool) {
    let is_utf16 = encoding == UTF_16LE || encoding == UTF_16BE;
    let binary = !is_utf16 && memchr::memchr(0, body).is_some();
    let mut decoder = encoding.new_decoder_without_bom_handling();
    let Some(capacity) = decoder.max_utf8_buffer_length_without_replacement(body.len()) else {
        return (binary, false);
    };
    let mut out = String::with_capacity(capacity);
    let (result, _) = decoder.decode_to_string_without_replacement(body, &mut out, complete);
    (binary, matches!(result, encoding_rs::DecoderResult::Malformed(..)))
}

/// Encodes `text` (with `\n` line breaks) with the given line ending, without a BOM.
pub fn encode_text(text: &str, enc: &'static Encoding, eol: &str) -> Result<Vec<u8>, String> {
    let text = match eol {
        "CRLF" => text.replace('\n', "\r\n"),
        "CR" => text.replace('\n', "\r"),
        _ => text.to_string(),
    };
    if enc == UTF_8 {
        Ok(text.into_bytes())
    } else if enc == UTF_16LE || enc == UTF_16BE {
        // encoding_rs only decodes UTF-16 (per the WHATWG spec), so encode by hand.
        let le = enc == UTF_16LE;
        let mut out = Vec::with_capacity(text.len() * 2);
        for unit in text.encode_utf16() {
            out.extend_from_slice(&if le { unit.to_le_bytes() } else { unit.to_be_bytes() });
        }
        Ok(out)
    } else {
        let (encoded, _, unmappable) = enc.encode(&text);
        if unmappable {
            return Err(format!(
                "The text contains characters that cannot be saved as {}. Save it as UTF-8 instead.",
                enc.name()
            ));
        }
        Ok(encoded.into_owned())
    }
}

/// The byte order mark of an encoding (empty for encodings without one).
pub fn bom_of(enc: &'static Encoding) -> &'static [u8] {
    if enc == UTF_8 {
        b"\xEF\xBB\xBF"
    } else if enc == UTF_16LE {
        b"\xFF\xFE"
    } else if enc == UTF_16BE {
        b"\xFE\xFF"
    } else {
        b""
    }
}

/// Encodes `text` (with `\n` line breaks) and writes it. Returns the new modification time.
pub fn write(path: &Path, text: &str, encoding: &str, bom: bool, eol: &str) -> Result<u64, String> {
    let enc = encoding_by_label(encoding)?;
    let body = encode_text(text, enc, eol)?;
    let out = if bom { [bom_of(enc), &body].concat() } else { body };

    write_safely(path, &out).map_err(|e| describe_write_error(&e, path))?;
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    Ok(mtime_ms(&meta))
}

/// Windows error codes that get a message of their own (`describe_write_error`, `describe_read_error`).
const ERROR_FILE_NOT_FOUND: i32 = 2;
const ERROR_PATH_NOT_FOUND: i32 = 3;
const ERROR_ACCESS_DENIED: i32 = 5;
const ERROR_WRITE_PROTECT: i32 = 19;
const ERROR_FILE_EXISTS: i32 = 80;
const ERROR_ALREADY_EXISTS: i32 = 183;
const ERROR_SHARING_VIOLATION: i32 = 32;
const ERROR_LOCK_VIOLATION: i32 = 33;
const ERROR_HANDLE_DISK_FULL: i32 = 39;
const ERROR_DISK_FULL: i32 = 112;
const ERROR_DISK_QUOTA_EXCEEDED: i32 = 1295;
const ERROR_NOT_ENOUGH_QUOTA: i32 = 1816;
const NETWORK_ERRORS: [i32; 7] = [
    51,   // ERROR_REM_NOT_LIST
    53,   // ERROR_BAD_NETPATH
    59,   // ERROR_UNEXP_NET_ERR
    64,   // ERROR_NETNAME_DELETED
    67,   // ERROR_BAD_NET_NAME
    121,  // ERROR_SEM_TIMEOUT
    1231, // ERROR_NETWORK_UNREACHABLE
];

/// What the user reads when a save failed: what happened and what to do, followed by the system's own words.
/// Every way `write_safely` fails leaves the file as it was, except a failure in the middle of its last resort
/// (writing in place, see there), so the message does not promise more than that the text is still in the tab.
pub fn describe_write_error(e: &std::io::Error, path: &Path) -> String {
    let code = e.raw_os_error().unwrap_or(0);
    let what = match code {
        ERROR_ACCESS_DENIED if fs::metadata(path).is_ok_and(|m| m.permissions().readonly()) => {
            "The file is read-only (its read-only attribute is set). Use Save As to save it under another name, \
             or clear the attribute in the file's properties and save again."
        }
        ERROR_ACCESS_DENIED => access_denied_message(controlled_folder_access()),
        ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION => {
            "Another program has the file open and does not allow changes. Close it there and save again, or use \
             Save As."
        }
        ERROR_DISK_FULL | ERROR_HANDLE_DISK_FULL | ERROR_DISK_QUOTA_EXCEEDED | ERROR_NOT_ENOUGH_QUOTA => {
            "There is not enough space on the drive. The file was not changed; free some space and save again, \
             or use Save As to save it on another drive."
        }
        ERROR_WRITE_PROTECT => "The drive is write-protected. Use Save As to save the file somewhere else.",
        c if NETWORK_ERRORS.contains(&c) => {
            "The network location cannot be reached. Save again once it is back, or use Save As."
        }
        _ => return format!("{e}. Your text is still in the tab."),
    };
    format!("{what} ({e})")
}

/// Controlled folder access reports a blocked write as a plain "access denied", although the user's permissions are
/// fine. Whether it was the cause this time cannot be told from the error, so the message only says that it may be.
fn access_denied_message(controlled_folder_access: bool) -> &'static str {
    if controlled_folder_access {
        "Windows did not allow the change. The ransomware protection (Controlled folder access) is on and may be \
         blocking Kladde in this folder: allow Kladde in Windows Security under Virus & threat protection > \
         Ransomware protection, then restart Kladde. Or use Save As to save it somewhere else."
    } else {
        "You have no permission to change this file or its folder. Use Save As to save it somewhere else."
    }
}

/// Whether Microsoft Defender's Controlled folder access blocks programs it does not trust from writing to
/// protected folders (Documents, Pictures, Desktop and others). Only read after a save was denied.
#[cfg(windows)]
fn controlled_folder_access() -> bool {
    use winreg::{enums::HKEY_LOCAL_MACHINE, RegKey};
    const FEATURE: &str = r"Windows Defender Exploit Guard\Controlled Folder Access";
    let mode = |root: &str| -> Option<u32> {
        let key = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(format!(r"{root}\{FEATURE}")).ok()?;
        key.get_value("EnableControlledFolderAccess").ok()
    };
    // A group policy wins over the user's own setting. 1 is "block"; the other modes only audit or guard disk sectors.
    mode(r"SOFTWARE\Policies\Microsoft\Windows Defender").or_else(|| mode(r"SOFTWARE\Microsoft\Windows Defender")) == Some(1)
}

#[cfg(not(windows))]
fn controlled_folder_access() -> bool {
    false
}

/// Like `describe_write_error`, for opening and reading a file.
pub fn describe_read_error(e: &std::io::Error) -> String {
    let what = match e.raw_os_error().unwrap_or(0) {
        ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION => {
            "Another program has the file open and does not allow reading it. Close it there and try again."
        }
        ERROR_ACCESS_DENIED => "You have no permission to read this file.",
        c if NETWORK_ERRORS.contains(&c) => "The network location cannot be reached.",
        _ => return e.to_string(),
    };
    format!("{what} ({e})")
}

/// The path Kladde hands to the file system for a path from the page or the command line: on Windows the
/// `\\?\` form of an absolute path, with `.` and `..` resolved by hand, the way the path reads.
///
/// Win32 path parsing changes some names before the file system sees them: a trailing dot or space is dropped
/// (`notes.` opened `notes`, and a save wrote that other file) and a name like `nul` means the device (a save
/// "succeeded" into nothing). The `\\?\` form skips that parsing, so the file whose name the path spells is the
/// one read and written. It also lifts the 260-character limit for the calls that do not do this themselves
/// (`ReplaceFileW` in `replace_file`). Paths of other shapes (relative, drive-relative, already `\\?\`, devices)
/// are left as they are.
#[cfg(windows)]
pub fn fs_path(path: &Path) -> std::path::PathBuf {
    use std::ffi::OsString;
    use std::path::{Component, Prefix};
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else { return path.to_path_buf() };
    let mut out = OsString::from(r"\\?\");
    match prefix.kind() {
        Prefix::Disk(drive) => out.push(format!("{}:", drive as char)),
        Prefix::UNC(server, share) => {
            out.push(r"UNC\");
            out.push(server);
            out.push(r"\");
            out.push(share);
        }
        _ => return path.to_path_buf(),
    }
    if components.next() != Some(Component::RootDir) {
        return path.to_path_buf();
    }
    let mut names = Vec::new();
    for component in components {
        match component {
            Component::Normal(name) => names.push(name),
            Component::ParentDir => {
                names.pop();
            }
            Component::CurDir => {}
            _ => return path.to_path_buf(),
        }
    }
    for name in names {
        out.push(r"\");
        out.push(name);
    }
    if out.to_string_lossy().ends_with(':') {
        out.push(r"\");
    }
    out.into()
}

/// An absolute path with its `.` and `..` resolved by hand, the way the path reads, without asking Windows
/// (`GetFullPathNameW` would also drop a trailing dot or space of a name). Other paths (relative, drive-relative,
/// `\\?\` paths, where `.` is a name) are returned as they are.
pub fn normalize_lexically(path: &Path) -> std::path::PathBuf {
    use std::path::{Component, Prefix};
    let mut components = path.components();
    let mut out = std::path::PathBuf::new();
    match components.next() {
        Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::UNC(..)) => {
            out.push(prefix.as_os_str());
            if components.next() != Some(Component::RootDir) {
                return path.to_path_buf();
            }
            out.push(std::path::MAIN_SEPARATOR_STR);
        }
        Some(Component::RootDir) if cfg!(not(windows)) => out.push("/"),
        _ => return path.to_path_buf(),
    }
    let mut names = Vec::new();
    for component in components {
        match component {
            Component::Normal(name) => names.push(name),
            Component::ParentDir => {
                names.pop();
            }
            _ => {}
        }
    }
    for name in names {
        out.push(name);
    }
    out
}

/// Whether Win32 path parsing reads `path` as another file than its names spell: a name with a trailing dot or
/// space (dropped), or a DOS device name (`nul`, `con.txt`: the device, on Windows 10 also with an extension).
/// Kladde's own file I/O avoids that with `fs_path`; APIs that parse paths themselves (the shell) cannot.
pub fn win32_renames(path: &Path) -> bool {
    const DEVICES: [&str; 6] = ["con", "prn", "aux", "nul", "com", "lpt"];
    path.components().any(|component| {
        let std::path::Component::Normal(name) = component else { return false };
        let name = name.to_string_lossy().to_ascii_lowercase();
        let stem = name.split('.').next().unwrap_or("").trim_end();
        let device = match stem.len() {
            3 => DEVICES[..4].contains(&stem),
            4 => DEVICES[4..].contains(&&stem[..3]) && stem.as_bytes()[3].is_ascii_digit(),
            _ => false,
        };
        device || name.ends_with('.') || name.ends_with(' ')
    })
}

#[cfg(not(windows))]
pub fn fs_path(path: &Path) -> std::path::PathBuf {
    path.to_path_buf()
}

/// Writes a file so that a crash or power loss never leaves it half-written: the bytes go to a
/// temporary file next to it, which then replaces the original (`swap_in`). On Windows, ReplaceFileW keeps the
/// original's attributes, permissions and creation time.
///
/// Refused up front, with the original untouched: a file this user may not write (the read-only attribute, an
/// ACL) and one that another program holds without sharing write access. The swap alone would get around the
/// first (replacing a file only needs the right to delete it) and fail late on the second.
///
/// A temporary file that cannot be written completely (a full disk, a quota, a network error) fails the save
/// and leaves the original alone: writing in place then would most likely fail the same way, half way through
/// the user's file. Only where no temporary file can be created at all (a folder that only allows writing
/// existing files) or the swap fails (a file system without `ReplaceFileW`, a program that shares writing but
/// not deleting) does it write in place (`write_in_place`), giving up atomicity and metadata for the text.
pub fn write_safely(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    write_safely_with(path, bytes, test_free_space())
}

/// `write_safely` on a drive with `free` bytes of space left (`None`: as much as the drive has). A test hook:
/// a real full disk cannot be made without administrator rights.
fn write_safely_with(path: &Path, bytes: &[u8], free: Option<u64>) -> std::io::Result<()> {
    // Follow symlinks, so the link stays a link and its target gets the new content.
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    check_writable(&target)?;
    let Some(tmp) = sibling(&target, SAVE_SUFFIX) else {
        return write_in_place(&target, bytes, free);
    };
    let Ok(mut file) = fs::File::create(&tmp) else {
        return write_in_place(&target, bytes, free);
    };
    if let Err(e) = write_limited(&mut file, bytes, free).and_then(|()| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    drop(file);
    if let Err(e) = swap_in(&target, &tmp) {
        if !target.exists() {
            // The old file could not even be put back (it waits under `.kladde-old` for the next start): the
            // finished new one takes its name, or stays where it is for `finish_interrupted_save`.
            return fs::rename(&tmp, &target).map_err(|_| e);
        }
        let _ = fs::remove_file(&tmp);
        return write_in_place(&target, bytes, free);
    }
    Ok(())
}

/// Writes a file that must not exist yet, complete or not at all: the temporary file gets its name in one step that
/// fails (`AlreadyExists`) when something has that name by then.
pub fn write_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if path.exists() {
        return Err(std::io::ErrorKind::AlreadyExists.into());
    }
    let Some(tmp) = sibling(path, SAVE_SUFFIX) else {
        return Err(std::io::ErrorKind::InvalidInput.into());
    };
    let written = fs::File::create(&tmp)
        .and_then(|mut file| write_limited(&mut file, bytes, test_free_space()).and_then(|()| file.sync_all()))
        .and_then(|()| move_no_replace(&tmp, path));
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

/// Fails like the save would when `target` may not be written: no permission (ACL or read-only attribute,
/// `ERROR_ACCESS_DENIED`) or another program holds it without sharing write access (`ERROR_SHARING_VIOLATION`).
/// Opening for writing changes nothing; a file that is not there yet passes.
pub fn check_writable(target: &Path) -> std::io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Share everything: only the other program's sharing decides, not this handle's.
        options.share_mode(0x1 | 0x2 | 0x4);
    }
    match options.open(target) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

/// The last resort of `write_safely`: the bytes go into the existing file. It is opened without truncating
/// (which also works for hidden and system files), grown to the new size before the first byte is written, so a
/// full disk fails before anything of the old content is overwritten, then written and cut to its length. A write
/// that fails after that (an I/O or network error half way) puts the old bytes back, read before anything
/// changed; when even that fails, the error says that the file may be incomplete.
fn write_in_place(target: &Path, bytes: &[u8], free: Option<u64>) -> std::io::Result<()> {
    write_in_place_with(target, bytes, free, |file, bytes| write_limited(file, bytes, None))
}

/// `write_in_place` with the write of the new bytes passed in, so a test can make it fail half way.
fn write_in_place_with(
    target: &Path,
    bytes: &[u8],
    free: Option<u64>,
    write: impl Fn(&mut fs::File, &[u8]) -> std::io::Result<()>,
) -> std::io::Result<()> {
    use std::io::{Read, Seek, SeekFrom, Write};
    let mut file = match fs::OpenOptions::new().read(true).write(true).open(target) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let mut file = fs::OpenOptions::new().write(true).create_new(true).open(target)?;
            if let Err(e) = write_limited(&mut file, bytes, free).and_then(|()| file.sync_all()) {
                drop(file);
                let _ = fs::remove_file(target);
                return Err(e);
            }
            return Ok(());
        }
        Err(e) => return Err(e),
    };
    // The last resort only runs for files a text editor holds in memory anyway.
    let mut old = Vec::new();
    file.read_to_end(&mut old)?;
    let old_len = old.len() as u64;
    let new_len = bytes.len() as u64;
    if new_len > old_len {
        if free.is_some_and(|free| new_len - old_len > free) {
            return Err(std::io::Error::from_raw_os_error(ERROR_DISK_FULL));
        }
        // Fails without changing anything.
        file.set_len(new_len)?;
    }
    // The space is claimed: overwriting it uses none.
    let written = file
        .seek(SeekFrom::Start(0))
        .and_then(|_| write(&mut file, bytes))
        .and_then(|()| file.set_len(new_len))
        .and_then(|()| file.sync_all());
    let Err(e) = written else { return Ok(()) };
    let restored = file
        .seek(SeekFrom::Start(0))
        .and_then(|_| file.write_all(&old))
        .and_then(|()| file.set_len(old_len))
        .and_then(|()| file.sync_all());
    match restored {
        Ok(()) => Err(e),
        // Not the system error any more, so `describe_write_error` does not say that the file was not changed.
        Err(again) => Err(std::io::Error::other(format!(
            "{e} Putting the old content back failed as well ({again}), so the file may be incomplete"
        ))),
    }
}

/// `write_all`, failing like a full disk after `free` bytes.
fn write_limited(file: &mut fs::File, bytes: &[u8], free: Option<u64>) -> std::io::Result<()> {
    use std::io::Write;
    match free {
        Some(free) if (bytes.len() as u64) > free => {
            file.write_all(&bytes[..free as usize])?;
            Err(std::io::Error::from_raw_os_error(ERROR_DISK_FULL))
        }
        _ => file.write_all(bytes),
    }
}

/// Test hook (isolated profile only): the free space in bytes that saving a user's file sees, so an end-to-end
/// test can fill the disk without filling it.
pub const DISK_FREE_ENV: &str = "KLADDE_TEST_DISK_FREE";

fn test_free_space() -> Option<u64> {
    crate::session::isolated_profile()?;
    std::env::var(DISK_FREE_ENV).ok()?.trim().parse().ok()
}

/// The suffixes of the two files that a save of a user's file leaves next to it while it runs (see `swap_in`).
const SAVE_SUFFIX: &str = ".kladde-save";
const OLD_SUFFIX: &str = ".kladde-old";

/// `.<name><suffix>` in the folder of `path`.
fn sibling(path: &Path, suffix: &str) -> Option<std::path::PathBuf> {
    Some(path.parent()?.join(format!(".{}{suffix}", path.file_name()?.to_string_lossy())))
}

/// Puts the finished temporary file `tmp` (`.<name>.kladde-save`, flushed) in the place of `target`. A file
/// that is not there yet gets a plain rename; an existing one goes through `replace_file`, which keeps its
/// attributes, ACL and creation time, with the old file moved to `.<name>.kladde-old` first.
///
/// `ReplaceFileW` is not one step: it moves the old file away and then renames the new one in, so a process
/// killed in between leaves nothing under the name (issue #28; `write_atomic` has one rename, but loses the
/// metadata that a user's file should keep). With a backup name of Kladde's own, the old content sits under a
/// name that `finish_interrupted_save` knows during the swap, and the next start puts the file back together.
///
/// On success the backup is deleted (when that fails, the leftover is harmless and removed by the next start).
/// An error leaves the user with their content: `ReplaceFileW` reports `ERROR_UNABLE_TO_REMOVE_REPLACED` (1175,
/// nothing moved) and `ERROR_UNABLE_TO_MOVE_REPLACEMENT` (1176, with a backup name both files keep their names)
/// without touching the target. `ERROR_UNABLE_TO_MOVE_REPLACEMENT_2` (1177) means that the old file already moved
/// to the backup name and the new one stays under its temporary name, so the old file is renamed back here.
/// The temporary file is left for the caller, who decides what to do (`write_safely` writes in place, the large
/// save renames it over the target).
pub fn swap_in(target: &Path, tmp: &Path) -> std::io::Result<()> {
    if !target.exists() {
        return fs::rename(tmp, target);
    }
    let Some(old) = sibling(target, OLD_SUFFIX) else {
        return replace_file(target, tmp, None);
    };
    // The target exists, so a backup that is still there belongs to a save that completed.
    let _ = fs::remove_file(&old);
    match replace_file(target, tmp, Some(&old)) {
        Ok(()) => {
            let _ = fs::remove_file(&old);
            Ok(())
        }
        Err(e) => {
            if !target.exists() && old.exists() {
                let _ = fs::rename(&old, target);
            }
            Err(e)
        }
    }
}

/// Follows a symlink (also in the folders of the path) to the file that a save writes: `write_safely` and the
/// large save put their temporary files next to the link's target, so that is where a killed save left them.
/// `canonicalize` fails when the target is missing (killed inside the swap), so the links are followed by hand.
fn save_target(path: &Path) -> std::path::PathBuf {
    if let Ok(real) = fs::canonicalize(path) {
        return real;
    }
    let mut at = path.to_path_buf();
    for _ in 0..8 {
        if !fs::symlink_metadata(&at).is_ok_and(|m| m.file_type().is_symlink()) {
            break;
        }
        let Ok(link) = fs::read_link(&at) else { break };
        at = if link.is_absolute() { link } else { at.parent().map_or(link.clone(), |dir| dir.join(&link)) };
    }
    match (at.parent().and_then(|dir| fs::canonicalize(dir).ok()), at.file_name()) {
        (Some(dir), Some(name)) => dir.join(name),
        _ => at,
    }
}

/// Resolves what a killed save of `path` left behind, so that the user's file is back under its name before a
/// tab opens it. A save leaves `.<name>.kladde-save` (the new content, complete once it was flushed) and, during
/// the swap, `.<name>.kladde-old` (the old content), see `swap_in`:
///
/// - the file is there and `.kladde-old` too: the save completed and only the delete was missed, the backup goes;
///   `.kladde-save` too: killed before the swap, the temporary file may be partial, it goes;
/// - the file is missing, `.kladde-old` and `.kladde-save` are there: killed inside the swap. The old file is put
///   back and the save is finished with the new content (the same swap, so attributes and ACL are kept; when that
///   fails, a plain rename of the new file; when that fails as well, the old file stays and the new content
///   under `.kladde-save`);
/// - the file is missing, only `.kladde-old` is there: it is put back;
/// - the file is missing and there is no `.kladde-old`: nothing is touched (a lone `.kladde-save` may be partial,
///   or the start of a file that never existed).
///
/// A symlink is followed to its target. Not found: a link whose target is missing as well as the leftovers of a
/// Save as under another name than the path asked for. Best effort: an error stops the recovery of this path;
/// what is left is found by the next start.
pub fn finish_interrupted_save(path: &Path) -> std::io::Result<()> {
    // Runs for every file of the session before the first tab opens: a path that cannot be looked up (a network
    // share that does not answer, no permission) or whose folder is not there is left alone after one or two
    // lookups, instead of waiting for the same timeout in every check below.
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) if !path.parent().is_some_and(|dir| dir.is_dir()) => return Ok(()),
        _ => {}
    }
    let target = save_target(path);
    let (Some(old), Some(tmp)) = (sibling(&target, OLD_SUFFIX), sibling(&target, SAVE_SUFFIX)) else {
        return Ok(());
    };
    let remove = |p: &Path| match fs::remove_file(p) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    };
    if target.exists() {
        remove(&old)?;
        return remove(&tmp);
    }
    if !old.exists() {
        return Ok(());
    }
    fs::rename(&old, &target)?;
    if tmp.exists() {
        if let Err(e) = swap_in(&target, &tmp) {
            // The new content is what the user saved: keep it even without the old file's metadata.
            fs::rename(&tmp, &target).map_err(|_| e)?;
        }
    }
    Ok(())
}

/// Writes one of Kladde's own files (the session, a backup, a journal) so that a crash at any moment leaves
/// either the old or the new content under its name: the bytes go to a temporary file next to it, which is
/// flushed and then renamed over it in one step.
///
/// Not `ReplaceFileW` (`write_safely`): it first moves the old file away (to `<name>~RF<hex>.TMP`) and only then
/// renames the new one in, so a process killed in between leaves no file under the name at all. A session that
/// vanished like this restored nothing, and the next save pruned every backup it no longer named (issue #26).
/// Kladde's own files have no attributes, permissions or creation time worth keeping, and there is no fallback
/// to writing in place: an error is reported instead (the caller keeps the old file and tries again later).
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "not a file path"));
    };
    let tmp = dir.join(format!(".{}.kladde-save", name.to_string_lossy()));
    let written = fs::File::create(&tmp).and_then(|mut file| {
        file.write_all(bytes)?;
        file.sync_all()
    });
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    // A virus scanner or indexer may hold the old file for a moment: try the rename a few times.
    let mut attempt = 0;
    loop {
        match fs::rename(&tmp, path) {
            Ok(()) => return Ok(()),
            Err(_) if attempt < 5 => {
                attempt += 1;
                std::thread::sleep(std::time::Duration::from_millis(20 * attempt));
            }
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                return Err(e);
            }
        }
    }
}

/// Why a new file name is refused (empty, a character Windows does not allow in a name, a trailing dot or space, a
/// device name, longer than a name may be), or `Ok` when it can be a name in the folder of a file.
pub fn check_file_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("The name is empty.".into());
    }
    if let Some(c) = name.chars().find(|c| c.is_control() || r#"\/:*?"<>|"#.contains(*c)) {
        let shown = if c.is_control() { "a control character".to_string() } else { format!("\"{c}\"") };
        return Err(format!(
            "A name cannot contain {shown}. These characters are not allowed: \\ / : * ? \" < > |"
        ));
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return Err("A name cannot end with a dot or a space.".into());
    }
    if win32_renames(Path::new(name)) {
        return Err(format!("\"{name}\" is a reserved name in Windows (a device such as NUL or CON)."));
    }
    if name.encode_utf16().count() > 255 {
        return Err("The name is too long (255 characters at most).".into());
    }
    Ok(())
}

/// What the user reads when renaming a file failed, like `describe_write_error` for saving: what happened and what to
/// do, followed by the system's own words. A rename that fails changes nothing.
pub fn describe_rename_error(e: &std::io::Error, new_name: &str) -> String {
    let code = e.raw_os_error().unwrap_or(0);
    let what = match code {
        ERROR_FILE_EXISTS | ERROR_ALREADY_EXISTS => {
            return format!("A file or folder named \"{new_name}\" already exists in this folder.");
        }
        ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => "The file is not there any more (it was moved, renamed or deleted).",
        ERROR_ACCESS_DENIED => "You have no permission to rename this file or to change its folder.",
        ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION => {
            "Another program has the file open and does not allow renaming it. Close it there and try again."
        }
        ERROR_WRITE_PROTECT => "The drive is write-protected.",
        c if NETWORK_ERRORS.contains(&c) => "The network location cannot be reached.",
        _ => return e.to_string(),
    };
    format!("{what} ({e})")
}

/// Renames the file `path` inside its own folder and returns the new path. `path` is what reaches the file system
/// (`fs_path`, so a file whose name Win32 would change can still be renamed); `new_name` is a bare name
/// (`check_file_name`). It never replaces anything: where `new_name` is taken (a file, a folder, a link) it fails and
/// both stay as they were. The same name as before is a no-op, a change of letter case only is a rename.
///
/// The refusal is the file system's own (`move_no_replace`), not a look at the folder first, so a file that appears
/// between the look and the rename cannot be overwritten either.
pub fn rename_in_folder(path: &Path, new_name: &str) -> Result<std::path::PathBuf, String> {
    check_file_name(new_name)?;
    let (Some(dir), Some(old_name)) = (path.parent(), path.file_name()) else {
        return Err("This path has no file name.".into());
    };
    if old_name.to_string_lossy() == new_name {
        return Ok(path.to_path_buf());
    }
    let target = dir.join(new_name);
    move_no_replace(path, &target).map_err(|e| describe_rename_error(&e, new_name))?;
    Ok(target)
}

/// Moves `from` to `to` and fails with `ERROR_ALREADY_EXISTS` when `to` exists: `MoveFileExW` without
/// `MOVEFILE_REPLACE_EXISTING`, which the file system decides in one step. (`std::fs::rename` replaces on Windows.)
/// The rename is written through to the disk before it returns.
#[cfg(windows)]
fn move_no_replace(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    let wide = |p: &Path| p.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<u16>>();
    let (from, to) = (wide(from), wide(to));
    // SAFETY: both paths are NUL-terminated UTF-16 strings that outlive the call.
    let ok = unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) };
    if ok == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

/// Only Windows is supported; this keeps the other platforms compiling (a look first, no guarantee).
#[cfg(not(windows))]
fn move_no_replace(from: &Path, to: &Path) -> std::io::Result<()> {
    if to.exists() {
        return Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, "exists"));
    }
    fs::rename(from, to)
}

/// ReplaceFileW: `replacement` takes the place of `target` and keeps its attributes, ACL, streams and creation
/// time. With `backup`, the old file ends up under that name instead of in a `<name>~RF<hex>.TMP` that nobody
/// owns.
#[cfg(windows)]
fn replace_file(target: &Path, replacement: &Path, backup: Option<&Path>) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        ReplaceFileW, REPLACEFILE_IGNORE_ACL_ERRORS, REPLACEFILE_IGNORE_MERGE_ERRORS,
    };
    let wide = |p: &Path| p.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<u16>>();
    let (target, replacement) = (wide(target), wide(replacement));
    let backup = backup.map(wide);
    let flags = REPLACEFILE_IGNORE_MERGE_ERRORS | REPLACEFILE_IGNORE_ACL_ERRORS;
    // SAFETY: all paths are NUL-terminated UTF-16 strings that outlive the call.
    let ok = unsafe {
        ReplaceFileW(
            target.as_ptr(),
            replacement.as_ptr(),
            backup.as_ref().map_or(std::ptr::null(), |b| b.as_ptr()),
            flags,
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    if ok == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn replace_file(target: &Path, replacement: &Path, _backup: Option<&Path>) -> std::io::Result<()> {
    fs::rename(replacement, target)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join("kladde-tests");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn utf8_crlf_roundtrip() {
        let path = temp_file("crlf.txt", b"a\r\nb\r\nc");
        let content = read(&path, None).unwrap();
        assert_eq!(content.text, "a\nb\nc");
        assert_eq!(content.encoding, "UTF-8");
        assert_eq!(content.eol, "CRLF");
        write(&path, &content.text, &content.encoding, content.bom, &content.eol).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"a\r\nb\r\nc");
    }

    #[test]
    fn utf16le_bom_roundtrip() {
        let mut bytes = vec![0xFF, 0xFE];
        for unit in "hä\nx".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let path = temp_file("utf16.txt", &bytes);
        let content = read(&path, None).unwrap();
        assert_eq!(content.text, "hä\nx");
        assert_eq!(content.encoding, "UTF-16LE");
        assert!(content.bom);
        assert!(!content.binary);
        write(&path, &content.text, &content.encoding, content.bom, &content.eol).unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }

    fn utf16(text: &str, little_endian: bool) -> Vec<u8> {
        text.encode_utf16().flat_map(|u| if little_endian { u.to_le_bytes() } else { u.to_be_bytes() }).collect()
    }

    #[test]
    fn utf16_without_bom_is_detected_and_saved_without_one() {
        for (le, name) in [(true, "UTF-16LE"), (false, "UTF-16BE")] {
            let bytes = utf16("Hello\r\nWörld, ça va? €\r\n\tend", le);
            let path = temp_file(&format!("utf16-no-bom-{name}.txt"), &bytes);
            let content = read(&path, None).unwrap();
            assert_eq!(content.encoding, name);
            assert!(!content.bom && !content.binary && !content.lossy);
            assert_eq!(content.text, "Hello\nWörld, ça va? €\n\tend");
            assert_eq!(content.eol, "CRLF");
            write(&path, &content.text, &content.encoding, content.bom, &content.eol).unwrap();
            assert_eq!(fs::read(&path).unwrap(), bytes);
        }
    }

    #[test]
    fn binary_data_with_zero_columns_is_not_taken_for_utf16() {
        // Little-endian 16-bit numbers: a zero in every other byte, but control characters as text.
        let numbers: Vec<u8> = (0u16..400).flat_map(|n| (n % 200).to_le_bytes()).collect();
        let path = temp_file("u16-numbers.bin", &numbers);
        let content = read(&path, None).unwrap();
        assert!(!content.encoding.starts_with("UTF-16"), "{}", content.encoding);
        assert!(content.binary);
        // An odd length is not UTF-16 either.
        let mut odd = utf16("plain text", true);
        odd.push(b'x');
        assert!(read(&temp_file("utf16-odd.txt", &odd), None).unwrap().binary);
    }

    #[test]
    fn a_utf8_bom_is_kept() {
        let bytes = b"\xEF\xBB\xBFline one\r\nline two\r\n";
        let path = temp_file("utf8-bom.txt", bytes);
        let content = read(&path, None).unwrap();
        assert_eq!((content.encoding.as_str(), content.bom, content.text.as_str()), ("UTF-8", true, "line one\nline two\n"));
        write(&path, &content.text, &content.encoding, content.bom, &content.eol).unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
        // UTF-16 big endian with its BOM, too.
        let mut be = vec![0xFE, 0xFF];
        be.extend(utf16("ä\nb", false));
        let path = temp_file("utf16be-bom.txt", &be);
        let content = read(&path, None).unwrap();
        assert_eq!((content.encoding.as_str(), content.bom), ("UTF-16BE", true));
        write(&path, &content.text, &content.encoding, content.bom, &content.eol).unwrap();
        assert_eq!(fs::read(&path).unwrap(), be);
    }

    #[test]
    fn mixed_line_endings_are_detected_by_the_most_common_one() {
        let path = temp_file("mixed-eol.txt", b"a\r\nb\r\nc\nd\re");
        let content = read(&path, None).unwrap();
        assert_eq!((content.text.as_str(), content.eol.as_str()), ("a\nb\nc\nd\ne", "CRLF"));
        assert!(content.mixed_eol);
        assert!(!read(&temp_file("one-eol.txt", b"a\r\nb\r\n"), None).unwrap().mixed_eol);
    }

    /// Shift_JIS decodes the NEC-selected IBM extensions (lead bytes 0xED/0xEE) to the same characters as the IBM
    /// extensions (0xFA–0xFC), and encodes them as the latter: an edited save would change bytes nobody touched.
    #[test]
    fn a_legacy_encoding_that_does_not_round_trip_is_lossy() {
        let path = temp_file("sjis-dup.txt", b"\x82\xA0 \xED\x40");
        let content = read(&path, Some("Shift_JIS")).unwrap();
        assert!(content.lossy && !content.binary);
        let path = temp_file("sjis-plain.txt", b"\x82\xA0 \xFA\x5C");
        assert!(!read(&path, Some("Shift_JIS")).unwrap().lossy);
        // Every byte of windows-1252 comes back as it was.
        let all: Vec<u8> = (0x20..=0xFF).collect();
        let path = temp_file("cp1252-all.txt", &all);
        let content = read(&path, Some("windows-1252")).unwrap();
        assert!(!content.lossy);
        write(&path, &content.text, &content.encoding, content.bom, &content.eol).unwrap();
        assert_eq!(fs::read(&path).unwrap(), all);
    }

    /// Bytes that are valid in no encoding Kladde knows: whatever is guessed, a file that opens editable (neither
    /// binary nor lossy) is saved with the bytes it had. Line breaks are left out: mixed ones are normalized
    /// (a known limit, see docs/roadmap.md).
    #[test]
    fn a_file_that_opens_editable_saves_its_bytes_unchanged() {
        let mut seed = 0x2545_F491_4F6C_DD1Du64;
        let mut editable = 0;
        for round in 0..300 {
            let len = 1 + (round * 7) % 200;
            let bytes: Vec<u8> = (0..len)
                .map(|_| {
                    seed ^= seed << 13;
                    seed ^= seed >> 7;
                    seed ^= seed << 17;
                    let b = (seed >> 24) as u8;
                    if b == b'\r' || b == b'\n' { b'x' } else { b }
                })
                .collect();
            let path = temp_file("random-bytes.txt", &bytes);
            let content = read(&path, None).unwrap();
            if content.binary || content.lossy {
                continue;
            }
            editable += 1;
            write(&path, &content.text, &content.encoding, content.bom, &content.eol).unwrap();
            assert_eq!(fs::read(&path).unwrap(), bytes, "round {round}: {} changed the bytes", content.encoding);
        }
        assert!(editable > 10, "only {editable} files were editable");
    }

    #[test]
    fn legacy_8bit_roundtrip() {
        // "Größe" in windows-1252
        let bytes = b"Gr\xF6\xDFe\n";
        let path = temp_file("ansi.txt", bytes);
        let content = read(&path, None).unwrap();
        assert_eq!(content.text, "Größe\n");
        assert_eq!(content.encoding, "windows-1252");
        assert_eq!(content.eol, "LF");
        write(&path, &content.text, &content.encoding, content.bom, &content.eol).unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }

    #[test]
    fn unmappable_characters_are_rejected() {
        let path = temp_file("unmappable.txt", b"x");
        assert!(write(&path, "日本", "windows-1252", false, "LF").is_err());
    }

    #[test]
    fn safe_write_replaces_content_and_leaves_no_temp_file() {
        let path = temp_file("safe.txt", b"old content that is longer");
        write_safely(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        let dir = path.parent().unwrap();
        assert!(!dir.join(".safe.txt.kladde-save").exists());
        // A file that does not exist yet is created.
        let fresh = dir.join("fresh-safe.txt");
        let _ = fs::remove_file(&fresh);
        write_safely(&fresh, b"x").unwrap();
        assert_eq!(fs::read(&fresh).unwrap(), b"x");
    }

    /// The files in a folder, to say what a test found.
    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    fn save_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("kladde-tests-save-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_normal_save_leaves_no_leftovers() {
        let dir = save_dir("normal");
        let path = dir.join("doc.txt");
        fs::write(&path, b"old").unwrap();
        write_safely(&path, b"new").unwrap();
        write_safely(&path, b"newer").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"newer");
        assert_eq!(names(&dir), ["doc.txt"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_save_that_completed_loses_its_old_file() {
        // The file is there and so is the backup: only the delete was missed.
        let dir = save_dir("completed");
        let path = dir.join("doc.txt");
        fs::write(&path, b"new").unwrap();
        fs::write(dir.join(".doc.txt.kladde-old"), b"old").unwrap();
        finish_interrupted_save(&path).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(names(&dir), ["doc.txt"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_save_killed_before_the_swap_loses_its_partial_temp_file() {
        let dir = save_dir("before");
        let path = dir.join("doc.txt");
        fs::write(&path, b"old").unwrap();
        fs::write(dir.join(".doc.txt.kladde-save"), b"ne").unwrap();
        finish_interrupted_save(&path).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert_eq!(names(&dir), ["doc.txt"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_save_killed_inside_the_swap_is_finished() {
        let dir = save_dir("inside");
        let path = dir.join("doc.txt");
        fs::write(dir.join(".doc.txt.kladde-old"), b"old").unwrap();
        fs::write(dir.join(".doc.txt.kladde-save"), b"new").unwrap();
        finish_interrupted_save(&path).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(names(&dir), ["doc.txt"]);
        // Asking again changes nothing.
        finish_interrupted_save(&path).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_with_only_its_backup_is_put_back() {
        let dir = save_dir("only-old");
        let path = dir.join("doc.txt");
        fs::write(dir.join(".doc.txt.kladde-old"), b"old").unwrap();
        finish_interrupted_save(&path).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert_eq!(names(&dir), ["doc.txt"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_file_without_a_backup_is_left_alone() {
        // A lone temporary file may be partial or the start of a file that never existed.
        let dir = save_dir("lone-save");
        let path = dir.join("doc.txt");
        fs::write(dir.join(".doc.txt.kladde-save"), b"maybe partial").unwrap();
        finish_interrupted_save(&path).unwrap();
        assert!(!path.exists());
        assert_eq!(names(&dir), [".doc.txt.kladde-save"]);
        // Nothing at all is fine too.
        finish_interrupted_save(&dir.join("other.txt")).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn finishing_a_save_keeps_the_attributes() {
        use std::os::windows::fs::MetadataExt;
        let dir = save_dir("inside-hidden");
        let path = dir.join("doc.txt");
        fs::write(dir.join(".doc.txt.kladde-old"), b"old").unwrap();
        std::process::Command::new("attrib").arg("+h").arg(dir.join(".doc.txt.kladde-old")).status().unwrap();
        fs::write(dir.join(".doc.txt.kladde-save"), b"new").unwrap();
        finish_interrupted_save(&path).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        // The old file's attributes moved to the new one with the swap.
        assert_ne!(fs::metadata(&path).unwrap().file_attributes() & 0x2, 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_symlink_is_followed_to_its_target() {
        let dir = save_dir("link");
        let real = dir.join("real");
        fs::create_dir_all(&real).unwrap();
        let link = dir.join("doc.txt");
        let target = real.join("target.txt");
        fs::write(&target, b"x").unwrap();
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(&target, &link);
        #[cfg(not(windows))]
        let linked = std::os::unix::fs::symlink(&target, &link);
        if linked.is_err() {
            // Windows only allows symlinks with the developer mode or as an administrator.
            eprintln!("symlinks are not allowed here, the test checked nothing");
            let _ = fs::remove_dir_all(&dir);
            return;
        }
        // Killed inside the swap of the target: it is missing, the link dangles.
        fs::remove_file(&target).unwrap();
        fs::write(real.join(".target.txt.kladde-old"), b"old").unwrap();
        fs::write(real.join(".target.txt.kladde-save"), b"new").unwrap();
        finish_interrupted_save(&link).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"new");
        assert_eq!(fs::read(&link).unwrap(), b"new");
        assert_eq!(names(&real), ["target.txt"]);
        let _ = fs::remove_dir_all(&dir);
    }

    /// A swap that cannot happen leaves the user with their content and reports an error; `write_safely` then has
    /// nothing better to do than the same in place, which fails as well while another program holds the file.
    #[cfg(windows)]
    #[test]
    fn a_failed_swap_keeps_the_old_content() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = save_dir("locked");
        let path = dir.join("doc.txt");
        fs::write(&path, b"old").unwrap();
        // Another program holds the file without sharing.
        let held = fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
        fs::write(dir.join(".doc.txt.kladde-save"), b"new").unwrap();
        assert!(swap_in(&path, &dir.join(".doc.txt.kladde-save")).is_err());
        assert!(write_safely(&path, b"new").is_err());
        drop(held);
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert!(!dir.join(".doc.txt.kladde-old").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    /// The writer half of `a_save_survives_a_kill`: saves a user's file again and again until it is killed.
    #[test]
    #[ignore]
    fn safe_write_loop() {
        let Some(path) = std::env::var_os("KLADDE_TEST_SAFE_LOOP") else { return };
        for n in 0u64.. {
            write_safely(Path::new(&path), format!("version {n} {}", "x".repeat(4096)).as_bytes()).unwrap();
        }
    }

    /// A process killed while it saves a user's file leaves nothing under the name for about every fifth kill with
    /// a plain `ReplaceFileW` (issue #28); with the backup name and `finish_interrupted_save` the file is there
    /// afterwards, complete (the old or the new version), and no `.kladde-old` is left.
    #[test]
    fn a_save_survives_a_kill() {
        use std::time::{Duration, Instant};
        let dir = save_dir("kill");
        let path = dir.join("doc.txt");
        let mut missing = 0;
        for round in 0..60u64 {
            let _ = fs::remove_file(dir.join(".doc.txt.kladde-save"));
            fs::write(&path, b"start").unwrap();
            let mut child = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["files::tests::safe_write_loop", "--exact", "--ignored", "--test-threads=1"])
                .env("KLADDE_TEST_SAFE_LOOP", &path)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .unwrap();
            let started = Instant::now();
            while fs::read(&path).map_or(true, |bytes| bytes == b"start") {
                assert!(started.elapsed() < Duration::from_secs(30), "the writer did not start");
                std::thread::sleep(Duration::from_millis(1));
            }
            std::thread::sleep(Duration::from_millis(5 + round * 7 % 60));
            let _ = child.kill();
            child.wait().unwrap();
            if !path.exists() {
                missing += 1;
            }
            let before = names(&dir);
            finish_interrupted_save(&path).unwrap();
            let bytes = fs::read(&path).unwrap_or_else(|e| panic!("round {round}: no file after the recovery ({e}), the folder had {before:?}"));
            assert!(bytes.starts_with(b"version ") && bytes.ends_with(b"x") && bytes.len() > 4000, "round {round}: a partial file");
            assert!(!dir.join(".doc.txt.kladde-old").exists(), "round {round}: the backup is left, the folder had {before:?}");
        }
        eprintln!("the file was missing after {missing} of 60 kills, before the recovery");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_write_replaces_content_and_leaves_no_temp_file() {
        let path = temp_file("atomic.json", b"old content that is longer");
        write_atomic(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert!(!path.parent().unwrap().join(".atomic.json.kladde-save").exists());
    }

    /// The writer half of `atomic_write_survives_a_kill`: rewrites the file until it is killed.
    #[test]
    #[ignore]
    fn atomic_write_loop() {
        let Some(path) = std::env::var_os("KLADDE_TEST_ATOMIC_LOOP") else { return };
        for n in 0u64.. {
            write_atomic(Path::new(&path), format!("version {n} {}", "x".repeat(4096)).as_bytes()).unwrap();
        }
    }

    /// A process killed while it replaces one of Kladde's files leaves the old or the new content under the
    /// name, never nothing. `ReplaceFileW` fails this about every fifth kill: it moves the old file away
    /// before it renames the new one in (issue #26).
    #[test]
    fn atomic_write_survives_a_kill() {
        use std::time::{Duration, Instant};
        let dir = std::env::temp_dir().join(format!("kladde-tests-atomic-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("session.json");
        for round in 0..30u64 {
            fs::write(&path, b"start").unwrap();
            let mut child = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["files::tests::atomic_write_loop", "--exact", "--ignored", "--test-threads=1"])
                .env("KLADDE_TEST_ATOMIC_LOOP", &path)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .unwrap();
            // Kill the writer once it runs, at a different point of its loop each round.
            let started = Instant::now();
            while fs::read(&path).map_or(true, |bytes| bytes == b"start") {
                assert!(started.elapsed() < Duration::from_secs(30), "the writer did not start");
                std::thread::sleep(Duration::from_millis(1));
            }
            std::thread::sleep(Duration::from_millis(5 + round * 7 % 60));
            let _ = child.kill();
            child.wait().unwrap();
            let left: Vec<_> = fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name()).collect();
            let bytes = fs::read(&path).unwrap_or_else(|e| panic!("round {round}: no file after the kill ({e}), the folder has {left:?}"));
            assert!(bytes.starts_with(b"version ") && bytes.ends_with(b"x"), "round {round}: a partial file");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn safe_write_keeps_file_attributes() {
        use std::os::windows::fs::MetadataExt;
        const HIDDEN: u32 = 0x2;
        let path = temp_file("hidden.txt", b"secret");
        std::process::Command::new("attrib").arg("+h").arg(&path).status().unwrap();
        write_safely(&path, b"still hidden").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"still hidden");
        assert_ne!(fs::metadata(&path).unwrap().file_attributes() & HIDDEN, 0);
        std::process::Command::new("attrib").arg("-h").arg(&path).status().unwrap();
    }

    /// Runs `icacls <path> <args>` (SIDs only, so no account name is involved); false when it failed.
    #[cfg(windows)]
    fn icacls(path: &Path, args: &[&str]) -> bool {
        std::process::Command::new("icacls").arg(path).args(args).output().is_ok_and(|o| o.status.success())
    }

    #[cfg(windows)]
    #[test]
    fn a_read_only_file_is_not_saved_and_says_why() {
        let dir = save_dir("read-only");
        let path = dir.join("doc.txt");
        fs::write(&path, b"old").unwrap();
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&path, permissions.clone()).unwrap();
        let err = write(&path, "new", "UTF-8", false, "LF").unwrap_err();
        assert!(err.contains("read-only"), "{err}");
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert!(fs::metadata(&path).unwrap().permissions().readonly());
        assert_eq!(names(&dir), ["doc.txt"]);
        #[allow(clippy::permissions_set_readonly_false)]
        permissions.set_readonly(false);
        fs::set_permissions(&path, permissions).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// Replacing a file only needs the right to delete it, so without the check the swap would save a file whose
    /// ACL denies writing.
    #[cfg(windows)]
    #[test]
    fn a_file_without_write_permission_is_not_saved() {
        let dir = save_dir("no-write");
        let path = dir.join("doc.txt");
        fs::write(&path, b"old").unwrap();
        // Everyone (S-1-1-0) may not write the data; the owner can still change the ACL back.
        assert!(icacls(&path, &["/deny", "*S-1-1-0:(WD,AD)"]));
        let err = write(&path, "new", "UTF-8", false, "LF").unwrap_err();
        // The wording depends on whether this machine has Controlled folder access on.
        assert!(err.contains(access_denied_message(controlled_folder_access())), "{err}");
        assert!(icacls(&path, &["/remove:d", "*S-1-1-0"]));
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert_eq!(names(&dir), ["doc.txt"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_denied_save_names_controlled_folder_access_only_when_it_is_on() {
        assert!(access_denied_message(true).contains("Controlled folder access"));
        assert!(access_denied_message(true).contains("restart Kladde"));
        assert!(access_denied_message(false).contains("no permission"));
        assert!(!access_denied_message(false).contains("Controlled folder access"));
    }

    /// A folder that lets the user change its files but not create new ones: no temporary file, the save writes
    /// in place, and a hidden system file stays one.
    #[cfg(windows)]
    #[test]
    fn a_folder_without_create_permission_is_saved_in_place() {
        use std::os::windows::fs::MetadataExt;
        let dir = save_dir("no-create");
        let path = dir.join("doc.txt");
        fs::write(&path, b"old content, longer").unwrap();
        std::process::Command::new("attrib").args(["+h", "+s"]).arg(&path).status().unwrap();
        assert!(icacls(&dir, &["/deny", "*S-1-1-0:(WD)"]));
        let result = write_safely(&path, b"new");
        let grown = write_safely(&path, b"new content that is longer than before");
        assert!(icacls(&dir, &["/remove:d", "*S-1-1-0"]));
        result.unwrap();
        grown.unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new content that is longer than before");
        assert_eq!(fs::metadata(&path).unwrap().file_attributes() & 0x6, 0x6);
        std::process::Command::new("attrib").args(["-h", "-s"]).arg(&path).status().unwrap();
        assert_eq!(names(&dir), ["doc.txt"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn a_hidden_system_file_stays_hidden_and_system() {
        use std::os::windows::fs::MetadataExt;
        let dir = save_dir("hidden-system");
        let path = dir.join("doc.txt");
        fs::write(&path, b"old").unwrap();
        std::process::Command::new("attrib").args(["+h", "+s"]).arg(&path).status().unwrap();
        write_safely(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(fs::metadata(&path).unwrap().file_attributes() & 0x6, 0x6);
        // The last resort keeps them too.
        write_in_place(&path, b"in place", None).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"in place");
        assert_eq!(fs::metadata(&path).unwrap().file_attributes() & 0x6, 0x6);
        std::process::Command::new("attrib").args(["-h", "-s"]).arg(&path).status().unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// Word and Excel keep a document open with reading shared and writing denied.
    #[cfg(windows)]
    #[test]
    fn a_file_held_by_another_program_is_not_saved_and_says_why() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = save_dir("held");
        let path = dir.join("doc.txt");
        fs::write(&path, b"old").unwrap();
        for share in [0, 0x1 /* FILE_SHARE_READ */] {
            let held = fs::OpenOptions::new().read(true).share_mode(share).open(&path).unwrap();
            let err = write(&path, "new", "UTF-8", false, "LF").unwrap_err();
            assert!(err.contains("Another program"), "{err}");
            drop(held);
            assert_eq!(fs::read(&path).unwrap(), b"old");
            assert_eq!(names(&dir), ["doc.txt"]);
        }
        // Held without any sharing, it cannot be read either, and the message says why.
        let held = fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
        let err = read(&path, None).err().unwrap();
        assert!(err.contains("Another program"), "{err}");
        drop(held);
        let _ = fs::remove_dir_all(&dir);
    }

    /// A full disk while the temporary file is written: the save fails and the original stays as it was. It used to
    /// fall back to writing in place, which truncated the original and then ran out of space as well.
    #[test]
    fn a_full_disk_leaves_the_original_intact() {
        let dir = save_dir("full");
        let path = dir.join("doc.txt");
        fs::write(&path, b"the original content").unwrap();
        let err = write_safely_with(&path, b"a new content that does not fit", Some(8)).unwrap_err();
        assert_eq!(err.raw_os_error(), Some(ERROR_DISK_FULL));
        assert!(describe_write_error(&err, &path).contains("not enough space"));
        assert_eq!(fs::read(&path).unwrap(), b"the original content");
        assert_eq!(names(&dir), ["doc.txt"]);
        // Nothing free at all, and a new file: nothing is left behind.
        let fresh = dir.join("fresh.txt");
        assert!(write_safely_with(&fresh, b"x", Some(0)).is_err());
        assert_eq!(names(&dir), ["doc.txt"]);
        // Writing in place claims the space first: growing fails before a byte changed, shrinking needs none.
        assert!(write_in_place(&path, b"the original content, grown", Some(3)).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"the original content");
        write_in_place(&path, b"shorter", Some(0)).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"shorter");
        let _ = fs::remove_dir_all(&dir);
    }

    /// A write in place that fails half way (after the file was grown) puts the old bytes back, so "not changed"
    /// stays true.
    #[test]
    fn a_write_in_place_that_fails_half_way_puts_the_old_content_back() {
        use std::io::Write;
        let dir = save_dir("in-place-fails");
        let path = dir.join("doc.txt");
        fs::write(&path, b"the old content").unwrap();
        let half_then_fail = |file: &mut fs::File, bytes: &[u8]| {
            file.write_all(&bytes[..bytes.len() / 2])?;
            Err(std::io::Error::from_raw_os_error(ERROR_DISK_FULL))
        };
        for new in [&b"a longer new content that grows the file"[..], b"short"] {
            let err = write_in_place_with(&path, new, None, half_then_fail).unwrap_err();
            assert_eq!(err.raw_os_error(), Some(ERROR_DISK_FULL));
            assert_eq!(fs::read(&path).unwrap(), b"the old content");
        }
        assert_eq!(names(&dir), ["doc.txt"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_free_space_hook_needs_an_isolated_profile() {
        if crate::session::isolated_profile().is_none() {
            assert_eq!(test_free_space(), None);
        }
    }

    #[cfg(windows)]
    #[test]
    fn paths_reach_the_file_system_as_they_read() {
        let p = |s: &str| fs_path(Path::new(s)).to_string_lossy().into_owned();
        assert_eq!(p(r"C:\a\b.txt"), r"\\?\C:\a\b.txt");
        assert_eq!(p("C:/a/./x/../b.txt"), r"\\?\C:\a\b.txt");
        assert_eq!(p(r"C:\a\notes."), r"\\?\C:\a\notes.");
        assert_eq!(p(r"C:\a\notes "), r"\\?\C:\a\notes ");
        assert_eq!(p(r"C:\"), r"\\?\C:\");
        assert_eq!(p(r"\\server\share\dir\nul"), r"\\?\UNC\server\share\dir\nul");
        // Already verbatim, relative or drive-relative paths stay as they are.
        assert_eq!(p(r"\\?\C:\a\b"), r"\\?\C:\a\b");
        assert_eq!(p(r"a\b.txt"), r"a\b.txt");
        assert_eq!(p(r"C:a.txt"), r"C:a.txt");
    }

    #[test]
    fn names_win32_would_change_are_recognized() {
        for renamed in [r"C:\a\notes.", r"C:\a\notes ", r"C:\a\NUL", r"C:\a\con.txt", r"C:\dir.\b.txt", r"C:\a\com1.log", r"C:\a\lpt9"] {
            assert!(win32_renames(Path::new(renamed)), "{renamed}");
        }
        for plain in [r"C:\a\notes.txt", r"C:\a\console.txt", r"C:\a\nullable", r"C:\a\com.txt", r"C:\a\.gitignore", r"C:\a\com10"] {
            assert!(!win32_renames(Path::new(plain)), "{plain}");
        }
    }

    /// Names that Win32 path parsing changes: a trailing dot or space is dropped, `nul` is a device. Opened and
    /// saved through `fs_path`, each is the file it names, and its neighbour without the dot is left alone.
    #[cfg(windows)]
    #[test]
    fn names_windows_treats_specially_are_the_files_they_name() {
        let dir = fs_path(&save_dir("special-names"));
        fs::write(dir.join("notes"), b"the other file").unwrap();
        for name in ["notes.", "notes ", "nul", "con.txt", "aux", "com1.log"] {
            let real = dir.join(name);
            fs::write(&real, b"own content").unwrap();
            let plain = std::path::PathBuf::from(real.to_string_lossy().trim_start_matches(r"\\?\"));
            let path = fs_path(&plain);
            assert_eq!(read(&path, None).unwrap().text, "own content", "{name:?}");
            assert!(stat(&path).exists, "{name:?}");
            write(&path, &format!("saved {name}"), "UTF-8", false, "LF").unwrap();
            assert_eq!(fs::read(&real).unwrap(), format!("saved {name}").as_bytes(), "{name:?}");
            finish_interrupted_save(&path).unwrap();
        }
        assert_eq!(fs::read(dir.join("notes")).unwrap(), b"the other file");
        assert_eq!(names(&dir), ["aux", "com1.log", "con.txt", "notes", "notes ", "notes.", "nul"]);
        let _ = fs::remove_dir_all(&dir);
    }

    /// A path longer than MAX_PATH with Unicode and emoji in its names is read, saved and recovered.
    #[test]
    fn long_paths_with_unicode_names_work() {
        let dir = save_dir("long");
        let mut folder = dir.clone();
        for i in 0..6 {
            folder = folder.join(format!("Ordner mit Umlauten äöü und Emoji 😀 Nummer {i}"));
        }
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("Notiz 📝 — 日本語.txt");
        assert!(path.as_os_str().len() > 300);
        fs::write(&path, b"old").unwrap();
        for path in [path.clone(), fs_path(&path)] {
            write(&path, "new 😀", "UTF-8", false, "LF").unwrap();
            assert_eq!(read(&path, None).unwrap().text, "new 😀");
            assert_eq!(names(&folder), ["Notiz 📝 — 日本語.txt"]);
        }
        fs::write(fs_path(&folder.join(".Notiz 📝 — 日本語.txt.kladde-old")), b"old").unwrap();
        fs::remove_file(&path).unwrap();
        finish_interrupted_save(&path).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"old");
        let _ = fs::remove_dir_all(&dir);
    }

    /// A file on a network share, reached through the administrative share of this machine. Skipped where that
    /// share is not available (it needs an administrator account).
    #[cfg(windows)]
    #[test]
    fn a_file_on_a_unc_path_is_saved_with_its_attributes() {
        use std::os::windows::fs::MetadataExt;
        let dir = save_dir("unc");
        let local = dir.join("doc.txt");
        fs::write(&local, b"old").unwrap();
        std::process::Command::new("attrib").arg("+h").arg(&local).status().unwrap();
        let text = local.to_string_lossy().into_owned();
        let unc = std::path::PathBuf::from(format!(r"\\localhost\{}${}", &text[..1], &text[2..]));
        if !unc.exists() {
            eprintln!("the administrative share is not available here, the test checked nothing");
            let _ = fs::remove_dir_all(&dir);
            return;
        }
        for path in [unc.clone(), fs_path(&unc)] {
            write(&path, "new", "UTF-8", false, "LF").unwrap();
            assert_eq!(read(&path, None).unwrap().text, "new");
            assert_ne!(fs::metadata(&local).unwrap().file_attributes() & 0x2, 0);
            assert_eq!(names(&dir), ["doc.txt"]);
        }
        std::process::Command::new("attrib").arg("-h").arg(&local).status().unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn binary_is_flagged() {
        let path = temp_file("bin.dat", b"ab\x00cd");
        assert!(read(&path, None).unwrap().binary);
    }

    #[test]
    fn a_nul_byte_after_the_sniffed_start_still_flags_binary() {
        let mut bytes = vec![b'a'; SNIFF_LEN + 100];
        bytes[SNIFF_LEN + 50] = 0;
        let path = temp_file("late-nul.dat", &bytes);
        assert!(read(&path, None).unwrap().binary);
    }

    #[test]
    fn sniff_flags_tell_binary_and_lossy_apart() {
        assert_eq!(sniff_flags(b"plain text\n", UTF_8, true), (false, false));
        assert_eq!(sniff_flags(b"ab\x00cd", UTF_8, true), (true, false));
        // Invalid UTF-8 without any NUL: lossy, not binary.
        assert_eq!(sniff_flags(b"caf\xE9\xFF", UTF_8, true), (false, true));
        // A sequence cut at the end of a partial read is not malformed; in a complete file it is.
        let cut = &"é".as_bytes()[..1];
        assert_eq!(sniff_flags(cut, UTF_8, false), (false, false));
        assert_eq!(sniff_flags(cut, UTF_8, true), (false, true));
        // NUL is part of UTF-16 text.
        assert_eq!(sniff_flags(b"a\x00b\x00", UTF_16LE, true), (false, false));
    }

    #[test]
    fn lossy_is_flagged() {
        let path = temp_file("lossy.txt", b"caf\xE9 \xC3(");
        // Forced to UTF-8: the invalid bytes are replaced when decoding.
        let content = read(&path, Some("UTF-8")).unwrap();
        assert!(content.lossy);
        assert!(!content.binary);
    }

    #[test]
    fn document_read_has_a_limit() {
        let path = temp_file("limit.docx", &[7u8; 100]);
        assert_eq!(read_limited(&path, 100).unwrap().len(), 100);
        let err = read_limited(&path, 99).unwrap_err();
        assert_eq!((err.kind, err.size), ("tooLarge", 100));
        assert_eq!(read_limited(&path.with_file_name("missing.docx"), 100).unwrap_err().kind, "notFound");
        assert_eq!(read_limited(path.parent().unwrap(), 100).unwrap_err().kind, "io");
    }

    #[test]
    fn document_paths_are_recognized_by_extension() {
        assert!(is_document_path(Path::new("Folder/Report.DOCX")));
        assert!(is_document_path(Path::new("a.docx")));
        assert!(!is_document_path(Path::new("a.docm")));
        assert!(!is_document_path(Path::new("a.exe")));
        assert!(!is_document_path(Path::new("docx")));
    }

    // ------------------------------------------------------------ renaming a file (issue #43)

    fn rename_dir(name: &str) -> std::path::PathBuf {
        save_dir(&format!("rename-{name}"))
    }

    #[test]
    fn a_rename_moves_the_file_inside_its_folder() {
        let dir = rename_dir("moves");
        let old = dir.join("notes.txt");
        fs::write(&old, b"content").unwrap();
        let new = rename_in_folder(&old, "journal.md").unwrap();
        assert_eq!(new, dir.join("journal.md"));
        assert!(!old.exists());
        assert_eq!(fs::read(&new).unwrap(), b"content");
        // Names with spaces, Unicode and several dots are fine.
        let odd = rename_in_folder(&new, "Notiz 📝 — v1.2.final.txt").unwrap();
        assert_eq!(fs::read(&odd).unwrap(), b"content");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_rename_never_replaces_a_name_that_is_taken() {
        let dir = rename_dir("taken");
        let (a, b) = (dir.join("a.txt"), dir.join("b.txt"));
        fs::write(&a, b"alpha").unwrap();
        fs::write(&b, b"beta").unwrap();
        let err = rename_in_folder(&a, "b.txt").unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        // The same name in another letter case is taken as well, and a folder takes a name like a file does.
        assert!(rename_in_folder(&a, "B.TXT").unwrap_err().contains("already exists"));
        fs::create_dir(dir.join("sub")).unwrap();
        assert!(rename_in_folder(&a, "sub").unwrap_err().contains("already exists"));
        assert_eq!((fs::read(&a).unwrap(), fs::read(&b).unwrap()), (b"alpha".to_vec(), b"beta".to_vec()));
        assert_eq!(names(&dir), ["a.txt", "b.txt", "sub"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_change_of_letter_case_only_is_a_rename() {
        let dir = rename_dir("case");
        let old = dir.join("notes.txt");
        fs::write(&old, b"content").unwrap();
        let new = rename_in_folder(&old, "Notes.txt").unwrap();
        assert_eq!(new, dir.join("Notes.txt"));
        assert_eq!(names(&dir), ["Notes.txt"]);
        assert_eq!(fs::read(&new).unwrap(), b"content");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_same_name_is_not_a_rename() {
        let dir = rename_dir("same");
        let old = dir.join("notes.txt");
        fs::write(&old, b"content").unwrap();
        assert_eq!(rename_in_folder(&old, "notes.txt").unwrap(), old);
        assert_eq!(fs::read(&old).unwrap(), b"content");
        assert_eq!(names(&dir), ["notes.txt"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn names_that_windows_does_not_allow_are_refused_and_nothing_changes() {
        let dir = rename_dir("invalid");
        let old = dir.join("notes.txt");
        fs::write(&old, b"content").unwrap();
        for name in [
            "", "a\\b", "a/b", "a:b", "a*b", "a?b", "a\"b", "a<b", "a>b", "a|b", "..\\x", "../x", "a\nb", "a\tb", "a\u{1}b",
            "x.", "x ", " ", ".", "..", "nul", "NUL.txt", "con", "Prn.md", "aux.log", "com1", "LPT9.txt", "stream:name",
            &"x".repeat(256),
        ] {
            let err = rename_in_folder(&old, name).unwrap_err();
            assert!(!err.is_empty(), "{name:?}");
        }
        assert_eq!(names(&dir), ["notes.txt"]);
        assert_eq!(fs::read(&old).unwrap(), b"content");
        // Names that only look odd are fine.
        for ok in [".gitignore", "console.txt", "com.txt", "com10", "a b", "a.b.c", "x.TXT", &"x".repeat(255)] {
            assert_eq!(check_file_name(ok), Ok(()), "{ok:?}");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_messages_say_what_is_wrong() {
        assert_eq!(check_file_name(""), Err("The name is empty.".to_string()));
        assert!(check_file_name("a/b").unwrap_err().contains("\"/\""));
        assert!(check_file_name("a\tb").unwrap_err().contains("control character"));
        assert!(check_file_name("x.").unwrap_err().contains("end with a dot or a space"));
        assert!(check_file_name("nul").unwrap_err().contains("reserved"));
    }

    #[test]
    fn renaming_a_file_that_is_gone_fails_and_creates_nothing() {
        let dir = rename_dir("gone");
        let err = rename_in_folder(&dir.join("missing.txt"), "other.txt").unwrap_err();
        assert!(err.contains("not there any more"), "{err}");
        assert!(names(&dir).is_empty());
        // A folder that is gone as well.
        let err = rename_in_folder(&dir.join("nowhere").join("missing.txt"), "other.txt").unwrap_err();
        assert!(err.contains("not there any more"), "{err}");
        let _ = fs::remove_dir_all(&dir);
    }

    /// A file held by another program without sharing delete cannot be renamed: the error says why, and the file
    /// is where it was.
    #[cfg(windows)]
    #[test]
    fn a_file_another_program_holds_is_not_renamed() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = rename_dir("held");
        let old = dir.join("held.txt");
        fs::write(&old, b"content").unwrap();
        let holder = fs::OpenOptions::new().read(true).share_mode(1 /* FILE_SHARE_READ */).open(&old).unwrap();
        let err = rename_in_folder(&old, "free.txt").unwrap_err();
        assert!(err.contains("Another program has the file open"), "{err}");
        assert_eq!(names(&dir), ["held.txt"]);
        drop(holder);
        assert!(rename_in_folder(&old, "free.txt").is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    /// A file with a name Win32 would change (trailing dot, a device name) is renamed to a normal one through the
    /// `\\?\` form, and its neighbour that Win32 would read it as is left alone.
    #[cfg(windows)]
    #[test]
    fn a_file_with_an_odd_name_can_be_renamed_to_a_normal_one() {
        let dir = fs_path(&rename_dir("odd"));
        fs::write(dir.join("notes"), b"the other file").unwrap();
        for (odd, normal) in [("notes.", "notes-1.txt"), ("notes ", "notes-2.txt"), ("nul", "nul-3.txt"), ("con.txt", "con-4.txt")] {
            fs::write(dir.join(odd), format!("own {odd}")).unwrap();
            let shown = std::path::PathBuf::from(dir.join(odd).to_string_lossy().trim_start_matches(r"\\?\"));
            let new = rename_in_folder(&fs_path(&shown), normal).unwrap();
            assert_eq!(fs::read(&new).unwrap(), format!("own {odd}").as_bytes(), "{odd:?}");
        }
        assert_eq!(fs::read(dir.join("notes")).unwrap(), b"the other file");
        assert_eq!(names(&dir), ["con-4.txt", "notes", "notes-1.txt", "notes-2.txt", "nul-3.txt"]);
        let _ = fs::remove_dir_all(&dir);
    }

    /// The rename leaves the file's content, modification time and size alone (the change check of a tab, a large
    /// file's journal and its fingerprint rely on that), and an open handle with the sharing Kladde uses follows it.
    #[cfg(windows)]
    #[test]
    fn a_rename_keeps_time_and_size_and_does_not_wait_for_open_handles() {
        let dir = rename_dir("keeps");
        let old = dir.join("big.log");
        fs::write(&old, b"line one\nline two\n").unwrap();
        let before = stat(&old);
        // The way the large viewer holds a file (std's default sharing includes delete).
        let handle = fs::File::open(&old).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        let new = rename_in_folder(&old, "renamed.log").unwrap();
        let after = stat(&new);
        assert_eq!((before.mtime, before.size), (after.mtime, after.size));
        let mut text = String::new();
        std::io::Read::read_to_string(&mut &handle, &mut text).unwrap();
        assert_eq!(text, "line one\nline two\n");
        let _ = fs::remove_dir_all(&dir);
    }
}
