//! Looking for VST3 effects on the PC, each file in a process of its own, and the list of what
//! was found (`fx-plugins.json`). On the Mac the Audio Units come first, as one entry; on the
//! iPhone and iPad they are all there is (Audio Unit extensions of installed apps).

use super::{FoundPlugin, SCAN_MARK};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, UNIX_EPOCH};

/// How long one file may take before it counts as broken.
const TIMEOUT: Duration = Duration::from_secs(30);

/// One plugin file as last looked at.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ScannedFile {
    pub path: String,
    /// Changed time in seconds; a file changed since is looked at again.
    pub modified: u64,
    pub found: Vec<FoundPlugin>,
    /// Why it could not be read (empty: fine).
    pub error: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PluginList {
    /// Plugins can run on this device.
    pub supported: bool,
    pub files: Vec<ScannedFile>,
    /// Where we looked.
    pub folders: Vec<String>,
}

/// The usual VST3 folders of this system, and `extra` ones of the user.
pub fn folders(extra: &[String]) -> Vec<PathBuf> {
    // iPhone and iPad: no plugin files, only the system's Audio Unit extensions.
    #[cfg(target_os = "ios")]
    {
        let _ = extra;
        return Vec::new();
    }
    #[allow(unreachable_code)]
    let mut out: Vec<PathBuf> = Vec::new();
    #[cfg(windows)]
    {
        if let Some(common) = std::env::var_os("CommonProgramFiles") {
            out.push(PathBuf::from(common).join("VST3"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            out.push(
                PathBuf::from(local)
                    .join("Programs")
                    .join("Common")
                    .join("VST3"),
            );
        }
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(home) = std::env::var_os("HOME") {
            out.push(PathBuf::from(home).join(".vst3"));
        }
        out.push(PathBuf::from("/usr/lib/vst3"));
        out.push(PathBuf::from("/usr/local/lib/vst3"));
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = std::env::var_os("HOME") {
            out.push(PathBuf::from(home).join("Library/Audio/Plug-Ins/VST3"));
        }
        out.push(PathBuf::from("/Library/Audio/Plug-Ins/VST3"));
    }
    out.extend(extra.iter().map(PathBuf::from));
    out
}

/// Every `.vst3` bundle or file below `dir` (bundles are not entered).
pub fn bundles(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![(dir.to_path_buf(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let is_vst3 = path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("vst3"));
            if is_vst3 {
                out.push(path);
            } else if path.is_dir() && depth < 6 {
                stack.push((path, depth + 1));
            }
        }
    }
    out.sort();
    out
}

fn modified(path: &Path) -> u64 {
    #[cfg(not(target_os = "ios"))]
    let binary = super::vst3::binary_of(path);
    // No VST3 there: whatever lies in an extra folder is only listed.
    #[cfg(target_os = "ios")]
    let binary = path.to_path_buf();
    std::fs::metadata(&binary)
        .or_else(|_| std::fs::metadata(path))
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs())
}

/// Looks at one file in a process of its own (`exe --vst3-scan <path>`).
pub fn scan_file(exe: &Path, path: &Path) -> ScannedFile {
    let mut file = ScannedFile {
        path: path.to_string_lossy().to_string(),
        modified: modified(path),
        ..Default::default()
    };
    let mut command = Command::new(exe);
    command
        .arg("--vst3-scan")
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = match command.spawn() {
        Ok(c) => c,
        Err(e) => {
            file.error = e.to_string();
            return file;
        }
    };
    let mut stdout = child.stdout.take();
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(out) = stdout.as_mut() {
            use std::io::Read;
            let _ = out.read_to_string(&mut text);
        }
        text
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if started.elapsed() < TIMEOUT => {
                std::thread::sleep(Duration::from_millis(50))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let text = reader.join().unwrap_or_default();
    let Some(status) = status else {
        file.error = crate::tr!("took too long", "brauchte zu lange").to_string();
        return file;
    };
    let result = text
        .lines()
        .find_map(|l| l.strip_prefix(SCAN_MARK))
        .and_then(|json| serde_json::from_str::<serde_json::Value>(json).ok());
    match result {
        Some(v) if v.get("found").is_some() => {
            file.found = serde_json::from_value(v["found"].clone()).unwrap_or_default();
        }
        Some(v) => {
            file.error = v["error"].as_str().unwrap_or("?").to_string();
        }
        None => {
            file.error = crate::trf!("crashed ({})", "abgestürzt ({})", status).to_string();
        }
    }
    file
}

pub fn read_list(file: &Path) -> PluginList {
    let mut list: PluginList = std::fs::read(file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    list.supported = super::SUPPORTED;
    list
}

/// Looks for plugins in `folders`; files unchanged since `before` are not opened again (unless
/// `again`). Slow: run it on a thread of its own.
pub fn scan_all(exe: &Path, folders: &[PathBuf], before: &PluginList, again: bool) -> PluginList {
    let mut files = Vec::new();
    for dir in folders {
        for path in bundles(dir) {
            let key = path.to_string_lossy().to_string();
            let known = before
                .files
                .iter()
                .find(|f| f.path == key && f.modified == modified(&path));
            match known {
                Some(f) if !again => files.push(f.clone()),
                _ => files.push(scan_file(exe, &path)),
            }
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    files.dedup_by(|a, b| a.path == b.path);
    // Audio Units are registered with the system: listed afresh each time, without loading.
    #[cfg(target_vendor = "apple")]
    files.insert(
        0,
        ScannedFile {
            path: super::au::LIST_PATH.into(),
            modified: 0,
            found: super::au::list(),
            error: String::new(),
        },
    );
    PluginList {
        supported: super::SUPPORTED,
        files,
        folders: folders
            .iter()
            .map(|f| f.to_string_lossy().to_string())
            .collect(),
    }
}

pub fn write_list(file: &Path, list: &PluginList) -> Result<(), String> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_vec_pretty(list).map_err(|e| e.to_string())?;
    let tmp = file.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, file).map_err(|e| e.to_string())
}
