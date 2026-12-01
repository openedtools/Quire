//! The app's log file (the owner's report, 2026-12-01: words heard but missing, on Windows, where
//! an installed app has no console). Logs hold counts, timings and errors only, never meeting
//! content (`scripts/lint/logs.mjs`). The file is kept small: past 5 MB it starts again, keeping
//! the previous one as `quire.log.1`.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::PathBuf;

const MAX_BYTES: u64 = 5 * 1024 * 1024;

/// Where the log is: `%LOCALAPPDATA%\com.openedtools.notes\logs\quire.log` on Windows,
/// `~/Library/Logs/com.openedtools.notes/quire.log` on a Mac.
pub fn path() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    let dir = dirs::home_dir()?.join("Library/Logs/com.openedtools.notes");
    #[cfg(not(target_os = "macos"))]
    let dir = dirs::data_local_dir()?.join("com.openedtools.notes").join("logs");
    Some(dir.join("quire.log"))
}

/// Writes each line to the file and to the console (when there is one).
pub struct Tee(File);

impl Write for Tee {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let _ = io::stderr().write_all(buf);
        self.0.write(buf)
    }
    fn flush(&mut self) -> io::Result<()> {
        let _ = io::stderr().flush();
        self.0.flush()
    }
}

/// Opens the log for appending, starting a new one past the size limit. None when it cannot be
/// opened; the app then logs to the console only.
pub fn open() -> Option<Tee> {
    let path = path()?;
    fs::create_dir_all(path.parent()?).ok()?;
    if fs::metadata(&path).map(|m| m.len() > MAX_BYTES).unwrap_or(false) {
        let _ = fs::rename(&path, path.with_extension("log.1"));
    }
    OpenOptions::new().create(true).append(true).open(&path).ok().map(Tee)
}
