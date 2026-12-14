//! The PC side of the home service's analysis jobs (stage 2): a paired tablet or phone uploads a
//! recording and lets this PC separate the tracks or detect notes, then fetches the result.
//!
//! Recordings arrive as blobs named by their SHA-256 in `<app cache>/home-blobs/`. An upload comes
//! in pieces (`PUT /api/blobs/<sha256>?offset=…&total=…`) that go straight to disk, so it can
//! continue after a broken connection; the finished file is checked against its SHA-256.
//! Jobs wait in a queue and run one after the other with the same analysis program as on the PC
//! itself, and only while the PC runs no analysis of its own. Jobs live in memory: they are gone
//! when LoopStudio on the PC closes, and the device then sends them again. Finished results stay
//! for a week, uploaded recordings as long.

use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Condvar, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime},
};
use tauri::Manager;

/// Largest recording a device may upload (a long video).
const MAX_BLOB: u64 = 4 * 1024 * 1024 * 1024;
/// Finished jobs and uploaded recordings are kept this long.
const KEEP: Duration = Duration::from_secs(7 * 24 * 3600);
/// At most this many jobs wait or run; more are refused.
const MAX_OPEN_JOBS: usize = 20;

pub(crate) fn is_sha256(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum JobState {
    Queued,
    Running,
    Done,
    Failed,
    Cancelled,
}

impl JobState {
    fn open(self) -> bool {
        matches!(self, JobState::Queued | JobState::Running)
    }
}

/// One file of a finished job's result: a separated track.
struct ResultFile {
    path: PathBuf,
    sha256: String,
    size: u64,
}

struct Job {
    id: String,
    /// The paired device that sent it; only that device sees it.
    device: u64,
    device_name: String,
    title: String,
    recording: String,
    start: f64,
    end: f64,
    /// "none" separates the tracks only; otherwise the instruments to detect notes for.
    instruments: String,
    state: JobState,
    message: String,
    percent: f64,
    error: Option<String>,
    /// The analysis result, with the tracks' paths replaced by their index in `files`.
    result: Option<Value>,
    files: Vec<ResultFile>,
    cancel: Option<Arc<AtomicBool>>,
    finished: Option<Instant>,
}

impl Job {
    fn kind(&self) -> &'static str {
        if self.instruments == "none" {
            "separate"
        } else {
            "detect"
        }
    }
}

/// A job as the PC's own settings list it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobSummary {
    id: String,
    title: String,
    device: String,
    kind: &'static str,
    state: JobState,
    percent: f64,
    /// Place in the queue (1 = next), for waiting jobs.
    position: Option<usize>,
    error: Option<String>,
}

/// What a device asks for in `POST /api/jobs`.
pub(crate) struct NewJob {
    pub recording: String,
    pub start: f64,
    pub end: f64,
    pub instruments: String,
    pub title: String,
}

pub(crate) enum BlobWrite {
    Stored {
        have: u64,
        complete: bool,
    },
    /// The piece does not continue the upload: the device starts again at `have`.
    Conflict {
        have: u64,
    },
    Invalid(String),
    Io(std::io::Error),
}

pub(crate) struct Jobs {
    app: tauri::AppHandle,
    blobs: PathBuf,
    jobs: Mutex<Vec<Job>>,
    wake: Condvar,
    next_id: AtomicU64,
    stop: Arc<AtomicBool>,
    /// Whether devices may send new jobs (a switch in the PC's settings).
    pub accept: AtomicBool,
}

impl Jobs {
    /// Starts the queue's worker; it ends when `stop` is set.
    pub(crate) fn start(
        app: tauri::AppHandle,
        stop: Arc<AtomicBool>,
        accept: bool,
    ) -> Result<Arc<Jobs>, String> {
        let blobs = app
            .path()
            .app_cache_dir()
            .map_err(|e| e.to_string())?
            .join("home-blobs");
        fs::create_dir_all(&blobs).map_err(|e| e.to_string())?;
        remove_old_blobs(&blobs);
        let jobs = Arc::new(Jobs {
            app,
            blobs,
            jobs: Mutex::new(Vec::new()),
            wake: Condvar::new(),
            next_id: AtomicU64::new(1),
            stop,
            accept: AtomicBool::new(accept),
        });
        {
            let jobs = jobs.clone();
            thread::spawn(move || jobs.work());
        }
        Ok(jobs)
    }

    /// Cancels every open job, when the server stops.
    pub(crate) fn halt(&self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Ok(mut jobs) = self.jobs.lock() {
            for job in jobs.iter_mut() {
                if let Some(cancel) = &job.cancel {
                    cancel.store(true, Ordering::SeqCst);
                }
                if job.state == JobState::Queued {
                    job.state = JobState::Cancelled;
                }
            }
        }
        self.wake.notify_all();
    }

    fn blob_path(&self, sha256: &str) -> PathBuf {
        self.blobs.join(format!("{sha256}.media"))
    }

    fn part_path(&self, sha256: &str) -> PathBuf {
        self.blobs.join(format!("{sha256}.part"))
    }

    /// A completely uploaded file, for the project sync.
    pub(crate) fn blob_file(&self, sha256: &str) -> Option<PathBuf> {
        let path = self.blob_path(sha256);
        (is_sha256(sha256) && path.is_file()).then_some(path)
    }

    /// `(complete, bytes there)` of an upload.
    pub(crate) fn blob_status(&self, sha256: &str) -> (bool, u64) {
        if let Ok(meta) = fs::metadata(self.blob_path(sha256)) {
            return (true, meta.len());
        }
        (
            false,
            fs::metadata(self.part_path(sha256))
                .map(|m| m.len())
                .unwrap_or(0),
        )
    }

    /// Writes one piece of an upload, `length` bytes from `early` and then `stream`, at `offset`
    /// of a recording of `total` bytes. The last piece checks the whole file's SHA-256.
    pub(crate) fn write_blob(
        &self,
        sha256: &str,
        offset: u64,
        total: u64,
        early: &[u8],
        stream: &mut dyn Read,
        length: u64,
    ) -> BlobWrite {
        if total == 0 || total > MAX_BLOB || offset.saturating_add(length) > total {
            return BlobWrite::Invalid(
                crate::tr!("The recording is too large.", "Die Aufnahme ist zu groß.").into(),
            );
        }
        let (complete, have) = self.blob_status(sha256);
        if complete {
            return BlobWrite::Stored {
                have: total,
                complete: true,
            };
        }
        if offset != have {
            return BlobWrite::Conflict { have };
        }
        let part = self.part_path(sha256);
        let written = (|| -> std::io::Result<()> {
            let mut file = fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&part)?;
            let first = early.len().min(length as usize);
            file.write_all(&early[..first])?;
            let rest = length - first as u64;
            let copied = std::io::copy(&mut Read::take(&mut *stream, rest), &mut file)?;
            file.flush()?;
            if copied < rest {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "upload interrupted",
                ));
            }
            Ok(())
        })();
        if let Err(e) = written {
            // What arrived stays; the device continues from there.
            return BlobWrite::Io(e);
        }
        let have = offset + length;
        if have < total {
            return BlobWrite::Stored {
                have,
                complete: false,
            };
        }
        match sha256_file(&part) {
            Ok(sum) if sum == sha256 => match fs::rename(&part, self.blob_path(sha256)) {
                Ok(()) => BlobWrite::Stored {
                    have,
                    complete: true,
                },
                Err(e) => BlobWrite::Io(e),
            },
            Ok(_) => {
                let _ = fs::remove_file(&part);
                BlobWrite::Invalid(
                    crate::tr!(
                        "The recording arrived damaged. Please send it again.",
                        "Die Aufnahme ist beschädigt angekommen. Bitte erneut senden."
                    )
                    .into(),
                )
            }
            Err(e) => BlobWrite::Invalid(e),
        }
    }

    /// Queues a job for a recording that was uploaded completely.
    pub(crate) fn add(
        &self,
        device: u64,
        device_name: String,
        new: NewJob,
    ) -> Result<Value, String> {
        if !self.accept.load(Ordering::SeqCst) {
            return Err(crate::tr!(
                "This PC does not take jobs from devices at the moment.",
                "Dieser PC nimmt gerade keine Aufträge von Geräten an."
            )
            .into());
        }
        if !is_sha256(&new.recording) || !self.blob_status(&new.recording).0 {
            return Err(crate::tr!(
                "The recording has not arrived on the PC yet.",
                "Die Aufnahme ist noch nicht auf dem PC angekommen."
            )
            .into());
        }
        if !["none", "all", "guitar", "piano"].contains(&new.instruments.as_str()) {
            return Err(crate::tr!("Invalid model choice", "Ungültige Modellauswahl").into());
        }
        let max_seconds = if new.instruments == "none" {
            crate::analysis::SEPARATE_MAX_SECONDS
        } else {
            crate::analysis::DETECT_MAX_SECONDS
        };
        crate::analysis::validate_range(new.start, new.end, max_seconds)?;
        let mut jobs = self.jobs.lock().map_err(|e| e.to_string())?;
        let finished_long_ago = |job: &Job| job.finished.is_some_and(|at| at.elapsed() > KEEP);
        jobs.retain(|job| !finished_long_ago(job));
        if jobs.iter().filter(|job| job.state.open()).count() >= MAX_OPEN_JOBS {
            return Err(crate::tr!(
                "Too many jobs are waiting on the PC.",
                "Auf dem PC warten zu viele Aufträge."
            )
            .into());
        }
        let id = format!(
            "home-{}-{}",
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0),
            self.next_id.fetch_add(1, Ordering::SeqCst)
        );
        jobs.push(Job {
            id: id.clone(),
            device,
            device_name,
            title: new.title,
            recording: new.recording,
            start: new.start,
            end: new.end,
            instruments: new.instruments,
            state: JobState::Queued,
            message: String::new(),
            percent: 0.,
            error: None,
            result: None,
            files: vec![],
            cancel: None,
            finished: None,
        });
        let value = describe(&jobs, jobs.len() - 1);
        drop(jobs);
        self.wake.notify_all();
        Ok(value)
    }

    /// The job as its device sees it; None when it is unknown or another device's.
    pub(crate) fn get(&self, device: u64, id: &str) -> Option<Value> {
        let jobs = self.jobs.lock().ok()?;
        let index = jobs.iter().position(|j| j.id == id && j.device == device)?;
        Some(describe(&jobs, index))
    }

    /// A track of a finished job, for downloading.
    pub(crate) fn file(&self, device: u64, id: &str, index: usize) -> Option<PathBuf> {
        let jobs = self.jobs.lock().ok()?;
        let job = jobs.iter().find(|j| j.id == id && j.device == device)?;
        job.files.get(index).map(|f| f.path.clone())
    }

    /// Cancels an open job or forgets a finished one. `device` None: the PC's own settings.
    pub(crate) fn cancel(&self, device: Option<u64>, id: &str) -> bool {
        let Ok(mut jobs) = self.jobs.lock() else {
            return false;
        };
        let Some(index) = jobs
            .iter()
            .position(|j| j.id == id && !device.is_some_and(|d| j.device != d))
        else {
            return false;
        };
        let job = &mut jobs[index];
        match job.state {
            JobState::Running => {
                if let Some(cancel) = &job.cancel {
                    cancel.store(true, Ordering::SeqCst);
                }
            }
            JobState::Queued => {
                job.state = JobState::Cancelled;
                job.finished = Some(Instant::now());
            }
            _ => {
                jobs.remove(index);
            }
        }
        true
    }

    pub(crate) fn list(&self) -> Vec<JobSummary> {
        let Ok(jobs) = self.jobs.lock() else {
            return vec![];
        };
        jobs.iter()
            .enumerate()
            .rev()
            .map(|(index, job)| JobSummary {
                id: job.id.clone(),
                title: job.title.clone(),
                device: job.device_name.clone(),
                kind: job.kind(),
                state: job.state,
                percent: job.percent,
                position: queue_position(&jobs, index),
                error: job.error.clone(),
            })
            .collect()
    }

    /// The worker: runs the queued jobs one after the other.
    fn work(self: Arc<Self>) {
        while !self.stop.load(Ordering::SeqCst) {
            let next = {
                let Ok(jobs) = self.jobs.lock() else {
                    return;
                };
                let jobs = match self.wake.wait_timeout(jobs, Duration::from_secs(1)) {
                    Ok((jobs, _)) => jobs,
                    Err(_) => return,
                };
                jobs.iter()
                    .find(|j| j.state == JobState::Queued)
                    .map(|j| j.id.clone())
            };
            let Some(id) = next else {
                continue;
            };
            // The PC's own analysis goes first; the job waits until it has finished.
            let Some(cancel) = crate::analysis::claim(&self.app, &id) else {
                self.update(&id, |job| {
                    job.message = crate::tr!(
                        "Waiting until the analysis on the PC has finished …",
                        "Wartet, bis die Analyse am PC fertig ist …"
                    )
                    .into();
                });
                thread::sleep(Duration::from_secs(2));
                continue;
            };
            self.run(&id, cancel);
            crate::analysis::release(&self.app, &id);
        }
    }

    fn update(&self, id: &str, change: impl FnOnce(&mut Job)) {
        if let Ok(mut jobs) = self.jobs.lock() {
            if let Some(job) = jobs.iter_mut().find(|j| j.id == id) {
                change(job);
            }
        }
    }

    fn run(self: &Arc<Self>, id: &str, cancel: Arc<AtomicBool>) {
        let mut task = None;
        self.update(id, |job| {
            if job.state != JobState::Queued {
                return;
            }
            job.state = JobState::Running;
            job.cancel = Some(cancel.clone());
            job.message =
                crate::tr!("Preparing the analysis …", "Analyse wird vorbereitet …").into();
            task = Some((
                job.recording.clone(),
                job.start,
                job.end,
                job.instruments.clone(),
            ));
        });
        let Some((recording, start, end, instruments)) = task else {
            return;
        };
        let source = self.blob_path(&recording);
        let options = crate::global_settings::analysis_options(&self.app, &instruments);
        let progress: crate::analysis::Progress = {
            let jobs = Arc::downgrade(self);
            let id = id.to_owned();
            Arc::new(move |message: Value, percent: Value| {
                if let Some(jobs) = jobs.upgrade() {
                    jobs.update(&id, |job| {
                        if let Some(message) = message.as_str() {
                            job.message = message.to_owned();
                        }
                        if let Some(percent) = percent.as_f64() {
                            job.percent = percent;
                        }
                    });
                }
            })
        };
        let outcome = options.validate().and_then(|()| {
            crate::analysis::run_job(
                &self.app,
                &source.to_string_lossy(),
                start,
                end,
                id,
                cancel.clone(),
                options,
                false,
                progress,
            )
        });
        let outcome = outcome.and_then(prepare_result);
        let cancelled = cancel.load(Ordering::SeqCst);
        self.update(id, |job| {
            job.cancel = None;
            job.finished = Some(Instant::now());
            match outcome {
                _ if cancelled => job.state = JobState::Cancelled,
                Ok((result, files)) => {
                    job.state = JobState::Done;
                    job.percent = 100.;
                    job.result = Some(result);
                    job.files = files;
                }
                Err(e) => {
                    job.state = JobState::Failed;
                    job.error = Some(e);
                }
            }
        });
    }
}

/// The job for its device: state, place in the queue, progress, and when done the result with
/// its tracks' SHA-256 and size.
fn describe(jobs: &[Job], index: usize) -> Value {
    let job = &jobs[index];
    json!({
        "id": job.id,
        "state": job.state,
        "position": queue_position(jobs, index),
        "message": job.message,
        "percent": job.percent,
        "error": job.error,
        "result": job.result,
        "files": job.files.iter().map(|f| json!({ "sha256": f.sha256, "size": f.size })).collect::<Vec<_>>(),
    })
}

fn queue_position(jobs: &[Job], index: usize) -> Option<usize> {
    (jobs[index].state == JobState::Queued)
        .then(|| jobs[..index].iter().filter(|j| j.state.open()).count() + 1)
}

/// Replaces each track's path in the result by its index in the file list and hashes the files.
fn prepare_result(mut result: Value) -> Result<(Value, Vec<ResultFile>), String> {
    let mut files = vec![];
    let stems = result["stems"]
        .as_array_mut()
        .ok_or_else(|| crate::tr!("Analysis output missing", "Analyseausgabe fehlt").to_owned())?;
    for stem in stems.iter_mut() {
        let path = PathBuf::from(stem["path"].as_str().unwrap_or(""));
        let size = fs::metadata(&path).map_err(|e| e.to_string())?.len();
        let sha256 = sha256_file(&path)?;
        stem["path"] = json!(files.len());
        files.push(ResultFile { path, sha256, size });
    }
    Ok((result, files))
}

pub(crate) fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).map_err(|e| e.to_string())?;
    Ok(format!("{:x}", hasher.finalize()))
}

/// Uploads that were not touched for a week go (finished or not).
fn remove_old_blobs(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > KEEP);
        if old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_are_lower_hex() {
        assert!(is_sha256(&"a".repeat(64)));
        assert!(!is_sha256(&"A".repeat(64)));
        assert!(!is_sha256("abc"));
        assert!(!is_sha256(&format!("{}/", "a".repeat(63))));
    }

    #[test]
    fn results_name_their_tracks_by_index() {
        let dir = tempfile::tempdir().unwrap();
        let guitar = dir.path().join("guitar.ogg");
        fs::write(&guitar, b"OggS").unwrap();
        let result = json!({"start": 0, "end": 1, "stems": [{"id": 4, "path": guitar}]});
        let (result, files) = prepare_result(result).unwrap();
        assert_eq!(result["stems"][0]["path"], 0);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].size, 4);
        assert_eq!(files[0].sha256, format!("{:x}", Sha256::digest(b"OggS")));
    }
}
