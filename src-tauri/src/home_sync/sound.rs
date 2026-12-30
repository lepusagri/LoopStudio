//! The sound in the project sync: effect presets and the library of amp models and impulse
//! responses. Presets belong to the app, not to a project, and projects name them by ID; so every
//! device keeps the same presets under the same IDs as the PC.
//!
//! Like projects, the PC is authoritative: the device remembers per preset the version of the
//! last sync (a hash of the preset with library files by file name, see `project_exchange`).
//! Changed on one side → copied over; changed on both → the PC's version, and the device keeps
//! its own as a copy "Name (Tablet)"; deleted on one side and unchanged on the other → deleted.
//! MIDI places follow the PC. Library files (named by their SHA-256) are only ever added.
//!
//! PC: `GET /api/sync/sound`, `GET /api/sync/library/<file>`, `POST /api/sync/library`
//! (`{file, name, kind}` after uploading the file to `/api/blobs/<sha256>`),
//! `PUT /api/sync/presets/<id>` (`{base, preset}`), `DELETE /api/sync/presets/<id>?hash=…`.

use super::*;
use crate::native_audio::fx::{
    commands::{library_dir, presets_dir},
    store::{self, Category, FileKind, Preset},
    tone::Tone,
};
use crate::project_exchange::{library_file_name, portable};

/// The version of a preset: name, role, chain, MIDI place and scenes, library files by name.
pub(super) fn preset_hash(preset: &Preset) -> String {
    let value = serde_json::to_value(portable(preset)).unwrap_or(Value::Null);
    let text = serde_json::to_vec(&canonical(&value)).unwrap_or_default();
    format!("{:x}", Sha256::digest(text))
}

/// The preset with its files in the library at `library`.
fn placed(preset: &Preset, library: &Path) -> Preset {
    let mut preset = preset.clone();
    for link in &mut preset.chain.links {
        for path in link.files.values_mut() {
            if let Some(name) = library_file_name(path) {
                *path = library.join(name).display().to_string();
            }
        }
    }
    preset
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LibraryFile {
    /// `<sha256>.nam` or `<sha256>.wav`.
    file: String,
    name: String,
    kind: FileKind,
    size: u64,
    #[serde(default)]
    category: Option<Category>,
    /// When the category was chosen; none from a version that knows no categories.
    #[serde(default)]
    sorted_at: Option<u64>,
    /// The tone the user chose for an amp model, and when; what is measured stays on each device.
    #[serde(default)]
    tone: Option<Tone>,
    #[serde(default)]
    told_at: Option<u64>,
}

impl LibraryFile {
    /// Takes this file's category and tone over in the library in `dir`, unless later ones are
    /// kept there.
    fn sort_in(&self, dir: &Path) -> Result<(), String> {
        let id = &self.file[..64];
        if let Some(at) = self.sorted_at.filter(|&at| at > 0) {
            store::sort(dir, id, self.category, at)?;
        }
        if let Some(at) = self.told_at.filter(|&at| at > 0) {
            store::tell(dir, id, self.tone, at)?;
        }
        Ok(())
    }

    /// Whether this side's category or tone was chosen later than `other`'s. A side that does not
    /// know one of them (an older version) has nothing to take over or to be told.
    fn later_than(&self, other: &LibraryFile) -> bool {
        let later = |a: Option<u64>, b: Option<u64>| matches!((a, b), (Some(a), Some(b)) if a > b);
        later(self.sorted_at, other.sorted_at) || later(self.told_at, other.told_at)
    }
}

fn library(dir: &Path) -> Vec<LibraryFile> {
    store::list_library(dir)
        .into_iter()
        .filter_map(|item| {
            Some(LibraryFile {
                file: library_file_name(&item.file)?,
                size: fs::metadata(&item.file).map(|m| m.len()).unwrap_or(0),
                name: item.name,
                kind: item.kind,
                category: item.category,
                sorted_at: Some(item.sorted_at),
                tone: item.tone,
                told_at: Some(item.told_at),
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// PC side

impl PcSync {
    fn sound_dirs(&self) -> Result<(PathBuf, PathBuf), Refusal> {
        Ok((
            presets_dir(&self.app).map_err(conflict)?,
            library_dir(&self.app).map_err(conflict)?,
        ))
    }

    /// `GET /api/sync/sound`: every preset (portable) and the library.
    pub(crate) fn sound(&self) -> Result<Value, Refusal> {
        if let Some(refusal) = self.off() {
            return Err(refusal);
        }
        let (presets, library_dir) = self.sound_dirs()?;
        let presets: Vec<Preset> = store::list_presets(&presets).iter().map(portable).collect();
        Ok(json!({ "presets": presets, "library": library(&library_dir) }))
    }

    /// `GET /api/sync/library/<file>`.
    pub(crate) fn library_file(&self, file: &str) -> Option<PathBuf> {
        if self.off().is_some() || library_file_name(file).as_deref() != Some(file) {
            return None;
        }
        let path = library_dir(&self.app).ok()?.join(file);
        path.is_file().then_some(path)
    }

    /// `POST /api/sync/library`: takes an uploaded file into the library.
    pub(crate) fn add_library(
        &self,
        body: &Value,
        blobs: &crate::home_jobs::Jobs,
    ) -> Result<(), Refusal> {
        if let Some(refusal) = self.off() {
            return Err(refusal);
        }
        let invalid = |m: &str| ("400 Bad Request", m.to_owned());
        let file: LibraryFile =
            serde_json::from_value(body.clone()).map_err(|_| invalid("file expected"))?;
        let name = library_file_name(&file.file)
            .filter(|n| n == &file.file)
            .ok_or_else(|| invalid("invalid file"))?;
        let (_, dir) = self.sound_dirs()?;
        if dir.join(&name).is_file() {
            return file.sort_in(&dir).map_err(conflict);
        }
        let sha = &name[..64];
        let blob = blobs.blob_file(sha).ok_or_else(|| {
            conflict(crate::trf!(
                "A file did not arrive on the PC: {}",
                "Eine Datei ist nicht am PC angekommen: {}",
                file.name
            ))
        })?;
        store::import(&dir, &blob, file.kind, Some(&file.name)).map_err(conflict)?;
        file.sort_in(&dir).map_err(conflict)
    }

    /// `PUT /api/sync/presets/<id>`: a device's version of a preset becomes the PC's. Answers
    /// with the preset as the PC keeps it (its MIDI place may have been taken here).
    pub(crate) fn put_preset(
        &self,
        id: &str,
        body: &Value,
        device: &str,
    ) -> Result<Value, Refusal> {
        if let Some(refusal) = self.off() {
            return Err(refusal);
        }
        let invalid = |m: &str| ("400 Bad Request", m.to_owned());
        let mut preset: Preset = serde_json::from_value(body["preset"].clone())
            .map_err(|_| invalid("preset expected"))?;
        if preset.id != id || !store::valid_id(id) {
            return Err(invalid("invalid preset"));
        }
        let _guard = self.lock.lock().map_err(|e| conflict(e.to_string()))?;
        let (dir, library_dir) = self.sound_dirs()?;
        let presets = store::list_presets(&dir);
        let current = presets.iter().find(|p| p.id == id);
        let base = body["base"].as_str();
        if let Some(current) = current {
            let hash = preset_hash(current);
            if base != Some(hash.as_str()) && hash != preset_hash(&preset) {
                return Err(conflict(
                    crate::tr!(
                        "The preset changed on the PC meanwhile. Please sync again.",
                        "Das Preset wurde am PC inzwischen geändert. Bitte erneut abgleichen."
                    )
                    .into(),
                ));
            }
        }
        for name in preset.chain.links.iter().flat_map(|l| l.files.values()) {
            if library_file_name(name).is_some_and(|n| !library_dir.join(n).is_file()) {
                return Err(conflict(crate::trf!(
                    "A file did not arrive on the PC: {}",
                    "Eine Datei ist nicht am PC angekommen: {}",
                    name
                )));
            }
        }
        // The MIDI place only when no other preset has it here.
        if preset
            .number
            .is_some_and(|n| presets.iter().any(|p| p.id != id && p.number == Some(n)))
        {
            preset.number = None;
        }
        let created = current.is_none();
        let saved = store::save_preset(&dir, placed(&preset, &library_dir)).map_err(conflict)?;
        self.note(
            device,
            &crate::trf!("Preset “{}”", "Preset „{}“", saved.name),
            if created { "created" } else { "changed" },
        );
        Ok(json!({ "preset": portable(&saved) }))
    }

    /// `DELETE /api/sync/presets/<id>?hash=…`: deleted on a device, unchanged here.
    pub(crate) fn delete_preset(&self, id: &str, hash: &str, device: &str) -> Result<(), Refusal> {
        if let Some(refusal) = self.off() {
            return Err(refusal);
        }
        let _guard = self.lock.lock().map_err(|e| conflict(e.to_string()))?;
        let (dir, _) = self.sound_dirs()?;
        let Some(current) = store::list_presets(&dir).into_iter().find(|p| p.id == id) else {
            return Ok(());
        };
        if preset_hash(&current) != hash {
            return Err(conflict(
                crate::tr!(
                    "The preset changed on the PC meanwhile and stays.",
                    "Das Preset wurde am PC inzwischen geändert und bleibt erhalten."
                )
                .into(),
            ));
        }
        store::delete_preset(&dir, id).map_err(conflict)?;
        self.note(
            device,
            &crate::trf!("Preset “{}”", "Preset „{}“", current.name),
            "deleted",
        );
        Ok(())
    }
}

// ---------------------------------------------------------------------------------------------
// Device side

#[derive(Deserialize)]
struct RemoteSound {
    presets: Vec<Preset>,
    library: Vec<LibraryFile>,
}

/// What to do with one preset, from the three versions (`None` = not there).
#[derive(Debug, PartialEq)]
pub(super) enum Step {
    Nothing,
    /// Remember the shared version as the base.
    Same,
    Take,
    Send,
    /// Both changed: keep this device's as a copy, then take the PC's.
    CopyAndTake,
    DeleteHere,
    DeleteOnPc,
    /// Only the base is left: forget it.
    Forget,
}

pub(super) fn step(base: Option<&str>, local: Option<&str>, remote: Option<&str>) -> Step {
    match (local, remote) {
        (Some(l), Some(r)) if l == r => {
            if base == Some(l) {
                Step::Nothing
            } else {
                Step::Same
            }
        }
        (Some(l), Some(_)) if base == Some(l) => Step::Take,
        (Some(_), Some(r)) if base == Some(r) => Step::Send,
        // Never synced before: the PC's version, without a copy.
        (Some(_), Some(_)) if base.is_none() => Step::Take,
        (Some(_), Some(_)) => Step::CopyAndTake,
        (Some(l), None) if base == Some(l) => Step::DeleteHere,
        (Some(_), None) => Step::Send,
        (None, Some(r)) if base == Some(r) => Step::DeleteOnPc,
        (None, Some(_)) => Step::Take,
        (None, None) => Step::Forget,
    }
}

impl Run<'_> {
    /// Syncs presets and library with the PC. Problems end up in the report.
    pub(super) fn sync_sound(&mut self) {
        if let Err(e) = self.sound_steps() {
            self.report
                .errors
                .push(crate::trf!("Effect presets: {}", "Effekt-Presets: {}", e));
        }
    }

    /// Names a library file to the PC, which takes it from what was uploaded or, when it has the
    /// file, takes over the category.
    fn send_library_file(&self, file: &LibraryFile) -> Result<(), String> {
        Pc::answer(
            self.pc
                .request(reqwest::Method::POST, "/api/sync/library")
                .header("Content-Type", "application/json")
                .body(serde_json::to_string(file).map_err(|e| e.to_string())?)
                .send()
                .map_err(|e| self.pc.away(e))?,
        )?;
        Ok(())
    }

    fn sound_steps(&mut self) -> Result<(), String> {
        let presets_dir = presets_dir(self.app)?;
        let library_dir = library_dir(self.app)?;
        let remote: RemoteSound = serde_json::from_value(Pc::answer(
            self.pc
                .request(reqwest::Method::GET, "/api/sync/sound")
                .send()
                .map_err(|e| self.pc.away(e))?,
        )?)
        .map_err(|e| e.to_string())?;

        // The library: what one side lacks comes over (nothing is removed).
        let here = library(&library_dir);
        for file in remote
            .library
            .iter()
            .filter(|f| !here.iter().any(|h| h.file == f.file))
        {
            self.pc.progress(
                crate::trf!(
                    "Fetching “{}” from {} …",
                    "„{}“ wird von {} geholt …",
                    file.name,
                    self.pc.name
                ),
                None,
            );
            let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
            let target = temp.path().join(&file.file);
            let sync_file = SyncFile {
                path: file.file.clone(),
                sha256: file.file[..64].to_owned(),
                size: file.size,
            };
            self.pc.fetch_url(
                &format!("/api/sync/library/{}", file.file),
                &sync_file,
                &target,
                &|_| {},
            )?;
            store::import(&library_dir, &target, file.kind, Some(&file.name))?;
            file.sort_in(&library_dir)?;
        }
        for file in here
            .iter()
            .filter(|h| !remote.library.iter().any(|f| f.file == h.file))
        {
            self.pc.progress(
                crate::trf!(
                    "Sending “{}” to {} …",
                    "„{}“ wird an {} gesendet …",
                    file.name,
                    self.pc.name
                ),
                None,
            );
            self.pc
                .upload(&library_dir.join(&file.file), &file.file[..64])?;
            self.send_library_file(file)?;
        }
        // Files both have: the category and the tone chosen last hold on both.
        for file in &here {
            let Some(theirs) = remote.library.iter().find(|f| f.file == file.file) else {
                continue;
            };
            if file.later_than(theirs) {
                self.send_library_file(file)?;
            }
            if theirs.later_than(file) {
                theirs.sort_in(&library_dir)?;
            }
        }

        // The presets.
        let local: Vec<Preset> = store::list_presets(&presets_dir);
        let mut ids: Vec<String> = remote.presets.iter().map(|p| p.id.clone()).collect();
        for p in &local {
            if !ids.contains(&p.id) {
                ids.push(p.id.clone());
            }
        }
        for id in self.state.presets.keys() {
            if !ids.contains(id) {
                ids.push(id.clone());
            }
        }
        for id in ids {
            let mine = local.iter().find(|p| p.id == id);
            let theirs = remote.presets.iter().find(|p| p.id == id);
            let name = mine.or(theirs).map(|p| p.name.clone()).unwrap_or_default();
            if let Err(e) = self.preset(&id, mine, theirs, &presets_dir, &library_dir) {
                self.report
                    .errors
                    .push(crate::trf!("Preset “{}”: {}", "Preset „{}“: {}", name, e));
            }
        }
        save_state(self.app, &self.state);
        Ok(())
    }

    fn preset(
        &mut self,
        id: &str,
        mine: Option<&Preset>,
        theirs: Option<&Preset>,
        dir: &Path,
        library_dir: &Path,
    ) -> Result<(), String> {
        let base = self.state.presets.get(id).cloned();
        let local_hash = mine.map(preset_hash);
        let remote_hash = theirs.map(preset_hash);
        let label = |p: &Preset| crate::trf!("Preset “{}”", "Preset „{}“", p.name);
        match step(
            base.as_deref(),
            local_hash.as_deref(),
            remote_hash.as_deref(),
        ) {
            Step::Nothing => {}
            Step::Same => {
                self.state
                    .presets
                    .insert(id.to_owned(), local_hash.unwrap_or_default());
            }
            Step::Take | Step::CopyAndTake => {
                let theirs = theirs.ok_or("no preset")?;
                if let (Step::CopyAndTake, Some(mine)) = (
                    step(
                        base.as_deref(),
                        local_hash.as_deref(),
                        remote_hash.as_deref(),
                    ),
                    mine,
                ) {
                    let mut copy = mine.clone();
                    copy.id = String::new();
                    copy.number = None;
                    let name: String = mine.name.chars().take(85).collect();
                    copy.name = format!("{name} ({})", self.label);
                    let saved = store::save_preset(dir, copy)?;
                    self.change(&label(&saved), "copy");
                }
                self.take_preset(theirs, dir, library_dir)?;
                self.change(
                    &label(theirs),
                    if mine.is_some() { "updated" } else { "fetched" },
                );
            }
            Step::Send => {
                let mine = mine.ok_or("no preset")?;
                let answer = Pc::answer(
                    self.pc
                        .request(reqwest::Method::PUT, &format!("/api/sync/presets/{id}"))
                        .header("Content-Type", "application/json")
                        .body(json!({ "base": base, "preset": portable(mine) }).to_string())
                        .send()
                        .map_err(|e| self.pc.away(e))?,
                )?;
                let saved: Preset =
                    serde_json::from_value(answer["preset"].clone()).map_err(|e| e.to_string())?;
                // The PC may have kept it without its MIDI place.
                if preset_hash(&saved) != preset_hash(mine) {
                    store::save_preset(dir, placed(&saved, library_dir))?;
                }
                self.state
                    .presets
                    .insert(id.to_owned(), preset_hash(&saved));
                self.change(&label(mine), "sent");
            }
            Step::DeleteHere => {
                store::delete_preset(dir, id)?;
                self.state.presets.remove(id);
                if let Some(mine) = mine {
                    self.change(&label(mine), "deletedHere");
                }
            }
            Step::DeleteOnPc => {
                let theirs = theirs.ok_or("no preset")?;
                Pc::answer(
                    self.pc
                        .request(
                            reqwest::Method::DELETE,
                            &format!(
                                "/api/sync/presets/{id}?hash={}",
                                remote_hash.unwrap_or_default()
                            ),
                        )
                        .send()
                        .map_err(|e| self.pc.away(e))?,
                )?;
                self.state.presets.remove(id);
                self.change(&label(theirs), "deletedOnPc");
            }
            Step::Forget => {
                self.state.presets.remove(id);
            }
        }
        Ok(())
    }

    /// Saves the PC's version of a preset here. Its MIDI place goes to it: another preset here
    /// on that place gives it up (and sends that change with the next sync).
    fn take_preset(
        &mut self,
        theirs: &Preset,
        dir: &Path,
        library_dir: &Path,
    ) -> Result<(), String> {
        if let Some(n) = theirs.number {
            for mut other in store::list_presets(dir)
                .into_iter()
                .filter(|p| p.id != theirs.id && p.number == Some(n))
            {
                other.number = None;
                store::save_preset(dir, other)?;
            }
        }
        store::save_preset(dir, placed(theirs, library_dir))?;
        self.state
            .presets
            .insert(theirs.id.clone(), preset_hash(theirs));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_later_choice_goes_over_and_unknown_ones_do_not() {
        let file = |sorted_at, told_at| LibraryFile {
            file: String::new(),
            name: String::new(),
            kind: FileKind::Model,
            size: 0,
            category: None,
            sorted_at,
            tone: None,
            told_at,
        };
        let (a, b) = (file(Some(5), Some(1)), file(Some(2), Some(9)));
        assert!(a.later_than(&b) && b.later_than(&a), "one choice each");
        assert!(!a.later_than(&a));
        let old = file(Some(5), None);
        assert!(!b.later_than(&file(Some(2), None)) && !old.later_than(&a));
    }

    #[test]
    fn preset_steps_follow_the_last_sync() {
        use Step::*;
        let (b, x, y) = (Some("b"), Some("x"), Some("y"));
        assert_eq!(step(b, b, b), Nothing);
        assert_eq!(step(None, x, x), Same);
        assert_eq!(step(b, b, y), Take);
        assert_eq!(step(b, x, b), Send);
        assert_eq!(step(b, x, y), CopyAndTake);
        assert_eq!(step(None, x, y), Take);
        assert_eq!(step(b, b, None), DeleteHere);
        assert_eq!(step(b, x, None), Send);
        assert_eq!(step(None, x, None), Send);
        assert_eq!(step(b, None, b), DeleteOnPc);
        assert_eq!(step(b, None, y), Take);
        assert_eq!(step(None, None, y), Take);
        assert_eq!(step(b, None, None), Forget);
    }

    #[test]
    fn the_hash_does_not_depend_on_where_the_library_is() {
        let file = format!("{}.wav", "a".repeat(64));
        let preset = |dir: &str| -> Preset {
            serde_json::from_value(json!({
                "id": "lead",
                "name": "Lead",
                "role": "guitar",
                "number": 5,
                "chain": { "links": [ { "plugin": "cab", "files": { "ir": format!("{dir}/fx-library/{file}") } } ] },
            }))
            .unwrap()
        };
        assert_eq!(
            preset_hash(&preset("C:\\Users\\tom\\AppData")),
            preset_hash(&preset("/data/user/0/app"))
        );
        let moved = placed(&preset("/old"), Path::new("/new/fx-library"));
        assert_eq!(preset_hash(&moved), preset_hash(&preset("/old")));
    }
}
