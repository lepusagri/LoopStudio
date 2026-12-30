//! Setlists in the project sync. They follow the rules of the presets (see `sound`): the device
//! remembers per setlist the version of the last sync; the PC's version wins where both sides
//! changed, and the device keeps its own as a copy "Name (iPhone)". Which setlist is running
//! stays with each device.
//!
//! PC: `GET /api/sync/setlists`, `PUT /api/sync/setlists/<id>` (`{base, setlist}`),
//! `DELETE /api/sync/setlists/<id>?hash=…`. An older PC answers 404: then nothing happens.

use super::sound::{step, Step};
use super::*;
use crate::setlists::{self, Setlist};

fn label(setlist: &Setlist) -> String {
    crate::trf!("Setlist “{}”", "Setlist „{}“", setlist.name)
}

/// The version `id` has now, to notice an edit made while the sync was talking to the PC.
fn hash_in(setlists: &[Setlist], id: &str) -> Option<String> {
    setlists.iter().find(|s| s.id == id).map(Setlist::hash)
}

// ---------------------------------------------------------------------------------------------
// PC side

impl PcSync {
    /// `GET /api/sync/setlists`: every setlist, or null before the PC's interface handed them
    /// over.
    pub(crate) fn setlists(&self) -> Result<Value, Refusal> {
        if let Some(refusal) = self.off() {
            return Err(refusal);
        }
        let setlists = setlists::dir(&self.app)
            .and_then(|dir| setlists::read(&dir))
            .map_err(conflict)?
            .map(|all| all.iter().map(Setlist::portable).collect::<Vec<_>>());
        Ok(json!({ "setlists": setlists }))
    }

    /// `PUT /api/sync/setlists/<id>`: a device's version of a setlist becomes the PC's.
    pub(crate) fn put_setlist(&self, id: &str, body: &Value, device: &str) -> Result<(), Refusal> {
        if let Some(refusal) = self.off() {
            return Err(refusal);
        }
        let setlist = serde_json::from_value::<Setlist>(body["setlist"].clone())
            .ok()
            .and_then(Setlist::checked)
            .filter(|s| s.id == id)
            .ok_or_else(|| ("400 Bad Request", "invalid setlist".to_owned()))?
            .portable();
        let name = label(&setlist);
        let projects = projects_by_id(&self.app);
        let created = setlists::dir(&self.app)
            .and_then(|dir| {
                setlists::edit(&dir, |all| {
                    let current = hash_in(all, id);
                    if current.is_some()
                        && current.as_deref() != body["base"].as_str()
                        && current != Some(setlist.hash())
                    {
                        return Err(changed_meanwhile());
                    }
                    setlists::put(all, setlist)?;
                    setlists::locate(all, &projects);
                    Ok(current.is_none())
                })
            })
            .map_err(conflict)?;
        self.note(device, &name, if created { "created" } else { "changed" });
        let _ = self.app.emit("setlists-changed", ());
        Ok(())
    }

    /// `DELETE /api/sync/setlists/<id>?hash=…`: deleted on a device, unchanged here.
    pub(crate) fn delete_setlist(&self, id: &str, hash: &str, device: &str) -> Result<(), Refusal> {
        if let Some(refusal) = self.off() {
            return Err(refusal);
        }
        let gone = setlists::dir(&self.app)
            .and_then(|dir| {
                setlists::edit(&dir, |all| {
                    let Some(at) = all.iter().position(|s| s.id == id) else {
                        return Ok(None);
                    };
                    if all[at].hash() != hash {
                        return Err(changed_meanwhile());
                    }
                    Ok(Some(all.remove(at)))
                })
            })
            .map_err(conflict)?;
        if let Some(setlist) = gone {
            self.note(device, &label(&setlist), "deleted");
            let _ = self.app.emit("setlists-changed", ());
        }
        Ok(())
    }
}

fn changed_meanwhile() -> String {
    crate::tr!(
        "The setlist changed meanwhile. Please sync again.",
        "Die Setlist wurde inzwischen geändert. Bitte erneut abgleichen."
    )
    .into()
}

// ---------------------------------------------------------------------------------------------
// Device side

/// What to do with one setlist. Never synced under this ID, but different on both sides (paired
/// anew): both are kept, unlike presets.
fn setlist_step(base: Option<&str>, local: Option<&str>, remote: Option<&str>) -> Step {
    match step(base, local, remote) {
        Step::Take if base.is_none() && local.is_some() => Step::CopyAndTake,
        other => other,
    }
}

/// Setlists of this device that the PC has under another ID with the same name and songs, made on
/// both before the first sync: they take over the PC's ID. Empty ones are left alone.
fn adopt_twins(all: &mut [Setlist], remote: &[Setlist], synced: &BTreeMap<String, String>) {
    for at in 0..all.len() {
        let mine = &all[at];
        if mine.songs.is_empty()
            || synced.contains_key(&mine.id)
            || remote.iter().any(|r| r.id == mine.id)
        {
            continue;
        }
        let hash = mine.hash();
        let twin = remote.iter().find(|r| {
            r.hash() == hash && !synced.contains_key(&r.id) && !all.iter().any(|s| s.id == r.id)
        });
        if let Some(twin) = twin {
            all[at].id = twin.id.clone();
        }
    }
}

/// This device's version as a new setlist "Name (iPhone)".
fn copy_of(mine: &Setlist, device: &str) -> Setlist {
    let ending = format!(" ({device})");
    let name: String = mine
        .name
        .chars()
        .take(80usize.saturating_sub(ending.chars().count()))
        .collect();
    Setlist {
        id: new_id(),
        name: name + &ending,
        songs: mine.songs.clone(),
    }
}

impl Run<'_> {
    /// Syncs the setlists with the PC, after the projects, which have their IDs then. Problems
    /// end up in the report.
    pub(super) fn sync_setlists(&mut self) {
        if let Err(e) = self.setlist_steps() {
            self.report.errors.push(format!("Setlists: {e}"));
        }
        save_state(self.app, &self.state);
    }

    fn setlist_steps(&mut self) -> Result<(), String> {
        let dir = setlists::dir(self.app)?;
        if setlists::read(&dir)?.is_none() {
            return Ok(());
        }
        let response = self
            .pc
            .request(reqwest::Method::GET, "/api/sync/setlists")
            .send()
            .map_err(|e| self.pc.away(e))?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(());
        }
        let remote: Option<Vec<Setlist>> =
            serde_json::from_value(Pc::answer(response)?["setlists"].clone())
                .map_err(|e| e.to_string())?;
        let Some(remote) = remote else {
            return Ok(());
        };
        let remote: Vec<Setlist> = remote.into_iter().filter_map(Setlist::checked).collect();
        let local = setlists::edit(&dir, |all| {
            adopt_twins(all, &remote, &self.state.setlists);
            Ok(all.clone())
        })?;
        let mut ids: Vec<String> = Vec::new();
        for id in remote
            .iter()
            .chain(&local)
            .map(|s| &s.id)
            .chain(self.state.setlists.keys())
        {
            if !ids.contains(id) {
                ids.push(id.clone());
            }
        }
        for id in ids {
            let mine = local.iter().find(|s| s.id == id);
            let theirs = remote.iter().find(|s| s.id == id);
            if let Err(e) = self.setlist(&dir, &id, mine, theirs) {
                let name = mine.or(theirs).map(label).unwrap_or_default();
                self.report.errors.push(format!("{name}: {e}"));
            }
        }
        Ok(())
    }

    fn setlist(
        &mut self,
        dir: &Path,
        id: &str,
        mine: Option<&Setlist>,
        theirs: Option<&Setlist>,
    ) -> Result<(), String> {
        let base = self.state.setlists.get(id).cloned();
        let local = mine.map(Setlist::hash);
        let hash = theirs.map(Setlist::hash);
        let todo = setlist_step(base.as_deref(), local.as_deref(), hash.as_deref());
        // Changes here only when nobody edited the setlist since it was read.
        let unchanged = |all: &[Setlist]| {
            if hash_in(all, id) == local {
                Ok(())
            } else {
                Err(changed_meanwhile())
            }
        };
        let synced = match todo {
            Step::Nothing => return Ok(()),
            Step::Same => local,
            Step::Take | Step::CopyAndTake => {
                let theirs = theirs.ok_or("no setlist")?;
                let copy = mine
                    .filter(|_| todo == Step::CopyAndTake)
                    .map(|mine| copy_of(mine, &self.label));
                setlists::edit(dir, |all| {
                    unchanged(all)?;
                    setlists::put(all, theirs.clone())?;
                    copy.iter()
                        .try_for_each(|copy| setlists::put(all, copy.clone()))
                })?;
                if let Some(copy) = copy {
                    self.change(&label(&copy), "copy");
                }
                self.change(
                    &label(theirs),
                    if mine.is_some() { "updated" } else { "fetched" },
                );
                hash
            }
            Step::Send => {
                let mine = mine.ok_or("no setlist")?;
                Pc::answer(
                    self.pc
                        .request(reqwest::Method::PUT, &format!("/api/sync/setlists/{id}"))
                        .header("Content-Type", "application/json")
                        .body(json!({ "base": base, "setlist": mine.portable() }).to_string())
                        .send()
                        .map_err(|e| self.pc.away(e))?,
                )?;
                self.change(&label(mine), "sent");
                local
            }
            Step::DeleteHere => {
                setlists::edit(dir, |all| {
                    unchanged(all)?;
                    all.retain(|s| s.id != id);
                    Ok(())
                })?;
                if let Some(mine) = mine {
                    self.change(&label(mine), "deletedHere");
                }
                None
            }
            Step::DeleteOnPc => {
                Pc::answer(
                    self.pc
                        .request(
                            reqwest::Method::DELETE,
                            &format!("/api/sync/setlists/{id}?hash={}", hash.unwrap_or_default()),
                        )
                        .send()
                        .map_err(|e| self.pc.away(e))?,
                )?;
                if let Some(theirs) = theirs {
                    self.change(&label(theirs), "removedOnPc");
                }
                None
            }
            Step::Forget => None,
        };
        match synced {
            Some(hash) => self.state.setlists.insert(id.to_owned(), hash),
            None => self.state.setlists.remove(id),
        };
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::setlists::Song;

    fn setlist(id: &str, name: &str, songs: &[&str]) -> Setlist {
        Setlist {
            id: id.into(),
            name: name.into(),
            songs: songs
                .iter()
                .map(|id| Song {
                    id: (*id).into(),
                    name: (*id).into(),
                    ..Song::default()
                })
                .collect(),
        }
    }

    #[test]
    fn a_setlist_never_synced_is_not_overwritten() {
        assert_eq!(setlist_step(None, Some("x"), Some("y")), Step::CopyAndTake);
        assert_eq!(setlist_step(None, None, Some("y")), Step::Take);
        assert_eq!(setlist_step(Some("x"), Some("x"), Some("y")), Step::Take);
    }

    #[test]
    fn the_same_setlist_on_both_sides_becomes_one() {
        let remote = [
            setlist("pc-1", "Probe", &["a", "b"]),
            setlist("pc-2", "Gig", &["a"]),
            setlist("pc-3", "Leer", &[]),
        ];
        let mut mine = [
            setlist("mine-1", "Probe", &["a", "b"]),
            setlist("mine-2", "Probe", &["a", "b"]),
            setlist("mine-3", "Gig", &["b"]),
            setlist("mine-4", "Leer", &[]),
        ];
        adopt_twins(&mut mine, &remote, &BTreeMap::new());
        let ids: Vec<&str> = mine.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, ["pc-1", "mine-2", "mine-3", "mine-4"]);
        // One that was synced before and is gone on one side is no twin.
        let mut mine = [setlist("mine-1", "Probe", &["a", "b"])];
        let synced = BTreeMap::from([("pc-1".to_owned(), "hash".to_owned())]);
        adopt_twins(&mut mine, &remote, &synced);
        assert_eq!(mine[0].id, "mine-1");
    }

    #[test]
    fn a_copy_names_the_device_and_stays_within_the_length() {
        let mine = setlist("mine-1", &"n".repeat(80), &["a"]);
        let copy = copy_of(&mine, "iPhone");
        assert!(copy.name.ends_with("n (iPhone)"));
        assert_eq!(copy.name.chars().count(), 80);
        assert_ne!(copy.id, mine.id);
        assert!(copy.checked().is_some());
    }
}
