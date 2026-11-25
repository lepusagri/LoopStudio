//! Runtime folders that build-local.ps1 leaves inside this checkout, so `npm run tauri dev`
//! finds them without LOOPSTUDIO_RUNTIME / LOOPSTUDIO_TOOLS_RUNTIME.
use std::{
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

/// `target/release/<name>` first, then `target/LoopStudio-<version>/<name>`, newest first.
pub fn build_outputs(name: &str) -> Vec<PathBuf> {
    build_outputs_in(&Path::new(env!("CARGO_MANIFEST_DIR")).join("target"), name)
}

fn build_outputs_in(target: &Path, name: &str) -> Vec<PathBuf> {
    let mut packaged: Vec<(SystemTime, PathBuf)> = fs::read_dir(target)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("LoopStudio-")
                && entry.file_type().is_ok_and(|t| t.is_dir())
        })
        .map(|entry| {
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            (modified, entry.path().join(name))
        })
        .collect();
    packaged.sort_by_key(|(modified, _)| std::cmp::Reverse(*modified));
    std::iter::once(target.join("release").join(name))
        .chain(packaged.into_iter().map(|(_, path)| path))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_first_then_packaged_builds() {
        let target = tempfile::tempdir().unwrap();
        fs::create_dir_all(target.path().join("LoopStudio-0.8.0/LoopStudio-runtime")).unwrap();
        fs::write(target.path().join("LoopStudio-notes.txt"), b"not a folder").unwrap();
        let found = build_outputs_in(target.path(), "LoopStudio-runtime");
        assert_eq!(found[0], target.path().join("release/LoopStudio-runtime"));
        assert_eq!(
            found[1],
            target.path().join("LoopStudio-0.8.0/LoopStudio-runtime")
        );
        assert_eq!(found.len(), 2);
    }
}
