//! The device side of the PC home service (`web_access.rs` on the PC): a tablet or phone pairs
//! with LoopStudio on the user's PC by its device code and keeps the device token it gets in
//! `home-link.json` in the app data.
//!
//! Stage 2: the device lets the PC separate tracks and detect notes (`home_analyze`). It uploads
//! the recording in pieces (continued after a broken connection), queues the job, follows its
//! progress and fetches the tracks into its own analysis cache, so the result is used exactly like
//! one computed here. Sent jobs are remembered in `home-jobs.json`; when the app is opened again
//! the interface continues them (iOS does not run apps in the background). While the PC cannot be
//! reached, the device tries again every 30 seconds.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Seek, SeekFrom, Write},
    net::IpAddr,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{Emitter, Manager};

const DEFAULT_PORT: u16 = crate::web_access::DEFAULT_PORT;
const FILE: &str = "home-link.json";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Link {
    address: String,
    port: u16,
    token: String,
    /// The PC's name as it reported it when pairing.
    name: String,
}

/// The link as the interface sees it: without the token.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkInfo {
    address: String,
    port: u16,
    name: String,
}

impl From<&Link> for LinkInfo {
    fn from(link: &Link) -> Self {
        LinkInfo {
            address: link.address.clone(),
            port: link.port,
            name: link.name.clone(),
        }
    }
}

/// What the PC reports about itself.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeHello {
    /// "ok", "unreachable" (PC off or not in this network) or "unknown" (the PC removed this
    /// device or forgot it; pair again).
    state: &'static str,
    name: Option<String>,
    version: Option<String>,
    analysis_ready: bool,
    /// Whether the PC lets devices sync projects (older PCs: no).
    syncs: bool,
    message: Option<String>,
}

fn store(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(FILE))
}

fn load(app: &tauri::AppHandle) -> Option<Link> {
    let bytes = fs::read(store(app).ok()?).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// The paired PC for the project sync: base URL, token and name.
pub(crate) fn paired(app: &tauri::AppHandle) -> Option<(String, String, String)> {
    load(app).map(|l| (base_url(&l.address, l.port), l.token, l.name))
}

fn save(app: &tauri::AppHandle, link: &Link) -> Result<(), String> {
    let path = store(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let data = serde_json::to_vec_pretty(link).map_err(|e| e.to_string())?;
    fs::write(&path, data).map_err(|e| e.to_string())
}

/// Splits what the user typed ("192.168.1.20", "192.168.1.20:47810", "http://pc:47810/",
/// "[fe80::1]:47810") into host and port.
fn parse_address(text: &str, port: Option<u16>) -> Result<(String, u16), String> {
    let text = text.trim();
    let text = text
        .strip_prefix("http://")
        .or_else(|| text.strip_prefix("https://"))
        .unwrap_or(text)
        .trim_end_matches('/');
    let invalid = || {
        crate::tr!(
            "Enter the PC's address.",
            "Bitte die Adresse des PCs eingeben."
        )
        .to_owned()
    };
    if text.is_empty() || text.contains('/') || text.contains(char::is_whitespace) {
        return Err(invalid());
    }
    if text.parse::<IpAddr>().is_ok() {
        return Ok((text.to_owned(), port.unwrap_or(DEFAULT_PORT)));
    }
    if let Some(rest) = text.strip_prefix('[') {
        let (host, after) = rest.split_once(']').ok_or_else(invalid)?;
        let port = match after.strip_prefix(':') {
            Some(p) => p.parse().map_err(|_| invalid())?,
            None if after.is_empty() => port.unwrap_or(DEFAULT_PORT),
            None => return Err(invalid()),
        };
        return Ok((host.to_owned(), port));
    }
    match text.rsplit_once(':') {
        Some((host, p)) if !host.is_empty() => {
            Ok((host.to_owned(), p.parse().map_err(|_| invalid())?))
        }
        Some(_) => Err(invalid()),
        None => Ok((text.to_owned(), port.unwrap_or(DEFAULT_PORT))),
    }
}

fn base_url(address: &str, port: u16) -> String {
    if address.contains(':') {
        format!("http://[{address}]:{port}")
    } else {
        format!("http://{address}:{port}")
    }
}

fn client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())
}

/// The PC's own error text, if it sent one.
fn error_of(response: reqwest::blocking::Response) -> String {
    let status = response.status();
    json_of(response)
        .ok()
        .and_then(|v| v["error"].as_str().map(str::to_owned))
        .unwrap_or_else(|| status.to_string())
}

/// The response body as JSON (reqwest is built without its `json` feature).
fn json_of(response: reqwest::blocking::Response) -> Result<Value, String> {
    let bytes = response.bytes().map_err(|e| e.to_string())?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

fn unreachable(e: reqwest::Error) -> String {
    crate::trf!(
        "The PC cannot be reached. Is LoopStudio running there with the home service switched on, in the same network? ({})",
        "Der PC ist nicht erreichbar. Läuft LoopStudio dort mit eingeschaltetem Heimdienst, im selben Netz? ({})",
        e
    )
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn home_link_status(app: tauri::AppHandle) -> Option<LinkInfo> {
    load(&app).as_ref().map(LinkInfo::from)
}

/// Pairs this device with the PC at `address` by its device code.
#[tauri::command]
pub async fn home_link_pair(
    app: tauri::AppHandle,
    address: String,
    port: Option<u16>,
    code: String,
    name: String,
    platform: String,
) -> Result<LinkInfo, String> {
    let (address, port) = parse_address(&address, port)?;
    let link = blocking(move || {
        let response = client()?
            .post(format!("{}/api/device/pair", base_url(&address, port)))
            .header("Content-Type", "application/json")
            .body(
                json!({ "code": code.trim(), "name": name.trim(), "platform": platform })
                    .to_string(),
            )
            .send()
            .map_err(unreachable)?;
        if !response.status().is_success() {
            return Err(error_of(response));
        }
        let reply = json_of(response)?;
        let token = reply["token"]
            .as_str()
            .filter(|t| !t.is_empty())
            .ok_or_else(|| {
                crate::tr!("The PC sent no token.", "Der PC hat kein Token geschickt.").to_owned()
            })?;
        Ok(Link {
            name: reply["name"].as_str().unwrap_or(&address).to_owned(),
            address,
            port,
            token: token.to_owned(),
        })
    })
    .await?;
    save(&app, &link)?;
    Ok(LinkInfo::from(&link))
}

/// Asks the paired PC whether it is there and what it offers.
#[tauri::command]
pub async fn home_link_check(app: tauri::AppHandle) -> Result<HomeHello, String> {
    let link = load(&app).ok_or_else(|| {
        crate::tr!(
            "This device is not paired with a PC.",
            "Dieses Gerät ist mit keinem PC gekoppelt."
        )
        .to_owned()
    })?;
    blocking(move || {
        let response = match client()?
            .get(format!(
                "{}/api/device/hello",
                base_url(&link.address, link.port)
            ))
            .header("X-LoopStudio-Token", &link.token)
            .send()
        {
            Ok(response) => response,
            Err(e) => {
                return Ok(HomeHello {
                    state: "unreachable",
                    name: None,
                    version: None,
                    analysis_ready: false,
                    syncs: false,
                    message: Some(unreachable(e)),
                })
            }
        };
        let status = response.status().as_u16();
        if status == 401 || status == 403 {
            return Ok(HomeHello {
                state: "unknown",
                name: None,
                version: None,
                analysis_ready: false,
                syncs: false,
                message: Some(error_of(response)),
            });
        }
        if !response.status().is_success() {
            return Err(error_of(response));
        }
        let reply = json_of(response)?;
        Ok(HomeHello {
            state: "ok",
            name: reply["name"].as_str().map(str::to_owned),
            version: reply["version"].as_str().map(str::to_owned),
            analysis_ready: reply["analysisReady"].as_bool().unwrap_or(false),
            syncs: reply["syncs"].as_bool().unwrap_or(false),
            message: None,
        })
    })
    .await
}

/// Forgets the PC here and, if it can be reached, there too.
#[tauri::command]
pub async fn home_link_unpair(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(link) = load(&app) {
        // Best effort: the PC also lets the user remove the device there.
        let _ = blocking(move || {
            client()?
                .delete(format!("{}/api/device", base_url(&link.address, link.port)))
                .header("X-LoopStudio-Token", &link.token)
                .send()
                .map_err(|e| e.to_string())?;
            Ok(())
        })
        .await;
    }
    // What was synced with this PC says nothing about the next one.
    crate::home_sync::forget(&app);
    match fs::remove_file(store(&app)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

// ---------------------------------------------------------------------------------------------
// Stage 2: analysis jobs on the PC

const JOBS_FILE: &str = "home-jobs.json";
/// Size of one uploaded piece of a recording.
const CHUNK: u64 = 4 * 1024 * 1024;
/// While the PC cannot be reached, the device tries again this often.
const RETRY: Duration = Duration::from_secs(30);
const POLL: Duration = Duration::from_secs(2);

/// The jobs this device follows right now, by the interface's job ID: their cancel flag (also
/// cancels on the PC) and their detach flag (stops following; the PC keeps working and the job is
/// continued later).
type Flags = (String, Arc<AtomicBool>, Arc<AtomicBool>);
static RUNNING: Mutex<Vec<Flags>> = Mutex::new(Vec::new());

/// A job that was sent to the PC and is not fetched yet.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pending {
    source: String,
    start: f64,
    end: f64,
    instruments: String,
    recording: String,
    /// The job's ID on the PC once it was queued there.
    remote: Option<String>,
}

/// A sent job as the interface sees it, to continue it after the app was closed.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingInfo {
    source: String,
    start: f64,
    end: f64,
    instruments: String,
}

fn jobs_store(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(JOBS_FILE))
}

fn load_pending(app: &tauri::AppHandle) -> Vec<Pending> {
    jobs_store(app)
        .ok()
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save_pending(app: &tauri::AppHandle, pending: &[Pending]) {
    if let (Ok(path), Ok(data)) = (jobs_store(app), serde_json::to_vec_pretty(pending)) {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::write(path, data);
    }
}

fn same_job(a: &Pending, b: &Pending) -> bool {
    a.source == b.source
        && a.instruments == b.instruments
        && (a.start - b.start).abs() < 0.01
        && (a.end - b.end).abs() < 0.01
}

/// Remembers (or with `None` forgets) the job like `job`.
fn remember(app: &tauri::AppHandle, job: &Pending, keep: bool) {
    let mut pending = load_pending(app);
    pending.retain(|p| !same_job(p, job));
    if keep {
        pending.push(job.clone());
    }
    save_pending(app, &pending);
}

fn sha256_file(path: &Path, cancel: &AtomicBool) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(cancelled());
        }
        let n = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn cancelled() -> String {
    crate::tr!("Analysis cancelled.", "Analyse abgebrochen.").into()
}

/// Why a step on the PC did not work: the PC is away (try again later) or it said no.
enum Trouble {
    Away,
    Refused(String),
}

impl From<reqwest::Error> for Trouble {
    fn from(_: reqwest::Error) -> Self {
        Trouble::Away
    }
}

struct Remote<'a> {
    app: &'a tauri::AppHandle,
    link: Link,
    job_id: String,
    cancel: Arc<AtomicBool>,
    detach: Arc<AtomicBool>,
    quick: reqwest::blocking::Client,
    slow: reqwest::blocking::Client,
}

impl Remote<'_> {
    fn url(&self, path: &str) -> String {
        format!("{}{path}", base_url(&self.link.address, self.link.port))
    }

    /// Progress for the interface, like the PC's own analysis reports it. `stage` is "upload",
    /// "queue", "run", "fetch" or "wait".
    fn progress(&self, stage: &str, message: String, percent: f64) {
        let _ = self.app.emit(
            "analysis-progress",
            json!({ "jobId": self.job_id, "message": message, "percent": percent, "stage": stage }),
        );
    }

    fn check(&self) -> Result<(), String> {
        if self.cancel.load(Ordering::SeqCst) || self.detach.load(Ordering::SeqCst) {
            Err(cancelled())
        } else {
            Ok(())
        }
    }

    /// Waits `time`, but stops early when the job is cancelled.
    fn sleep(&self, time: Duration) -> Result<(), String> {
        let steps = (time.as_millis() / 200).max(1);
        for _ in 0..steps {
            self.check()?;
            std::thread::sleep(Duration::from_millis(200));
        }
        self.check()
    }

    fn get_json(&self, path: &str) -> Result<(u16, Value), Trouble> {
        let response = self
            .quick
            .get(self.url(path))
            .header("X-LoopStudio-Token", &self.link.token)
            .send()?;
        let status = response.status().as_u16();
        let value = json_of(response).unwrap_or(Value::Null);
        Ok((status, value))
    }

    fn refused(status: u16, value: &Value) -> Trouble {
        let message = value["error"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| format!("HTTP {status}"));
        if status == 401 || status == 403 {
            Trouble::Refused(crate::trf!(
                "The PC does not know this device any more. Please pair again. ({})",
                "Der PC kennt dieses Gerät nicht mehr. Bitte neu koppeln. ({})",
                message
            ))
        } else {
            Trouble::Refused(message)
        }
    }

    /// Uploads the recording, as far as the PC does not have it yet.
    fn upload(&self, source: &Path, sha256: &str) -> Result<(), Trouble> {
        let total = fs::metadata(source)
            .map_err(|e| Trouble::Refused(e.to_string()))?
            .len();
        let (status, value) = self.get_json(&format!("/api/blobs/{sha256}"))?;
        if status != 200 {
            return Err(Self::refused(status, &value));
        }
        if value["complete"].as_bool() == Some(true) {
            return Ok(());
        }
        let mut have = value["have"].as_u64().unwrap_or(0).min(total);
        let mut file = fs::File::open(source).map_err(|e| Trouble::Refused(e.to_string()))?;
        loop {
            self.check().map_err(Trouble::Refused)?;
            self.progress(
                "upload",
                crate::trf!(
                    "Sending the recording to {} …",
                    "Aufnahme wird an {} gesendet …",
                    self.link.name
                ),
                have as f64 * 100. / total.max(1) as f64,
            );
            let length = CHUNK.min(total - have);
            let mut piece = vec![0u8; length as usize];
            file.seek(SeekFrom::Start(have))
                .and_then(|_| file.read_exact(&mut piece))
                .map_err(|e| Trouble::Refused(e.to_string()))?;
            let response = self
                .slow
                .put(self.url(&format!("/api/blobs/{sha256}?offset={have}&total={total}")))
                .header("X-LoopStudio-Token", &self.link.token)
                .header("Content-Type", "application/octet-stream")
                .body(piece)
                .send()?;
            let status = response.status().as_u16();
            let value = json_of(response).unwrap_or(Value::Null);
            match status {
                200 if value["complete"].as_bool() == Some(true) => return Ok(()),
                200 | 409 => have = value["have"].as_u64().unwrap_or(0).min(total),
                _ => return Err(Self::refused(status, &value)),
            }
        }
    }

    /// Queues the job on the PC and returns its ID there.
    fn queue(&self, job: &Pending, title: &str) -> Result<String, Trouble> {
        let response = self
            .quick
            .post(self.url("/api/jobs"))
            .header("X-LoopStudio-Token", &self.link.token)
            .header("Content-Type", "application/json")
            .body(
                json!({
                    "recording": job.recording,
                    "start": job.start,
                    "end": job.end,
                    "instruments": job.instruments,
                    "title": title,
                })
                .to_string(),
            )
            .send()?;
        let status = response.status().as_u16();
        let value = json_of(response).unwrap_or(Value::Null);
        // The ID names a folder here: only letters, digits and dashes.
        match value["id"].as_str().filter(|id| {
            !id.is_empty()
                && id.len() <= 64
                && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        }) {
            Some(id) if status == 200 => Ok(id.to_owned()),
            _ => Err(Self::refused(status, &value)),
        }
    }

    /// Downloads one track of the result into `target`, continuing an interrupted download and
    /// checking it against its SHA-256.
    #[allow(clippy::too_many_arguments)]
    fn fetch(
        &self,
        remote: &str,
        index: usize,
        target: &Path,
        sha256: &str,
        size: u64,
        done: u64,
        total: u64,
    ) -> Result<(), Trouble> {
        let ok = |path: &Path| {
            fs::metadata(path).is_ok_and(|m| m.len() == size)
                && crate::home_jobs::sha256_file(path).is_ok_and(|sum| sum == sha256)
        };
        if ok(target) {
            return Ok(());
        }
        let part = target.with_extension("part");
        let mut have = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
        if have > size {
            let _ = fs::remove_file(&part);
            have = 0;
        }
        let local = |e: std::io::Error| Trouble::Refused(e.to_string());
        if have < size {
            let mut request = self
                .slow
                .get(self.url(&format!("/api/jobs/{remote}/files/{index}")))
                .header("X-LoopStudio-Token", &self.link.token);
            if have > 0 {
                request = request.header("Range", format!("bytes={have}-"));
            }
            let mut response = request.send()?;
            let status = response.status().as_u16();
            if status == 200 {
                have = 0;
            } else if status != 206 {
                let value = json_of(response).unwrap_or(Value::Null);
                return Err(Self::refused(status, &value));
            }
            let mut file = fs::OpenOptions::new()
                .create(true)
                .append(have > 0)
                .write(true)
                .truncate(have == 0)
                .open(&part)
                .map_err(local)?;
            let mut buffer = vec![0u8; 256 * 1024];
            loop {
                self.check().map_err(Trouble::Refused)?;
                let n = response.read(&mut buffer).map_err(|_| Trouble::Away)?;
                if n == 0 {
                    break;
                }
                file.write_all(&buffer[..n]).map_err(local)?;
                have += n as u64;
                self.progress(
                    "fetch",
                    crate::trf!(
                        "Fetching the tracks from {} …",
                        "Spuren werden von {} geholt …",
                        self.link.name
                    ),
                    (done + have) as f64 * 100. / total.max(1) as f64,
                );
            }
            file.flush().map_err(local)?;
        }
        if !ok(&part) {
            let _ = fs::remove_file(&part);
            // A track arrived damaged: it is fetched again.
            return Err(Trouble::Away);
        }
        fs::rename(&part, target).map_err(local)
    }

    /// Fetches the tracks of a finished job and stores the result in the analysis cache.
    fn collect(&self, remote: &str, job: &Value) -> Result<Value, Trouble> {
        let local = Trouble::Refused;
        let mut result = job["result"].clone();
        let files = job["files"].as_array().cloned().unwrap_or_default();
        let folder = self
            .app
            .path()
            .app_cache_dir()
            .map_err(|e| local(e.to_string()))?
            .join("analysis")
            .join(remote);
        fs::create_dir_all(&folder).map_err(|e| local(e.to_string()))?;
        let total: u64 = files.iter().filter_map(|f| f["size"].as_u64()).sum();
        let mut done = 0;
        let stems = result["stems"].as_array_mut().ok_or_else(|| {
            local(crate::tr!("Analysis output missing", "Analyseausgabe fehlt").into())
        })?;
        for stem in stems.iter_mut() {
            let index = stem["path"].as_u64().unwrap_or(u64::MAX) as usize;
            let file = files.get(index).ok_or_else(|| {
                local(crate::tr!("Analysis output missing", "Analyseausgabe fehlt").into())
            })?;
            let sha256 = file["sha256"].as_str().unwrap_or("");
            let size = file["size"].as_u64().unwrap_or(0);
            // Only the track's name from the PC: never a path.
            let name: String = stem["source"]
                .as_str()
                .unwrap_or("track")
                .chars()
                .filter(char::is_ascii_alphanumeric)
                .take(20)
                .collect();
            let target = folder.join(format!("{index}-{name}.ogg"));
            self.fetch(remote, index, &target, sha256, size, done, total)?;
            done += size;
            let target = fs::canonicalize(&target).map_err(|e| local(e.to_string()))?;
            stem["path"] = json!(target.to_string_lossy());
        }
        fs::write(
            folder.join("result.json"),
            serde_json::to_vec(&result).map_err(|e| local(e.to_string()))?,
        )
        .map_err(|e| local(e.to_string()))?;
        crate::loop_material::authorize_analysis(self.app, &result).map_err(local)?;
        Ok(result)
    }

    /// Sends the job (or continues one sent before) and returns the result once it is fetched.
    fn run(&self, mut job: Pending, title: &str) -> Result<Value, String> {
        loop {
            match self.attempt(&mut job, title) {
                Ok(result) => return Ok(result),
                Err(Trouble::Refused(message)) => {
                    if self.detach.load(Ordering::SeqCst) && !self.cancel.load(Ordering::SeqCst) {
                        // The PC keeps working; the job is continued when the recording is open again.
                        return Err(message);
                    }
                    if self.cancel.load(Ordering::SeqCst) {
                        if let Some(remote) = &job.remote {
                            let _ = self
                                .quick
                                .delete(self.url(&format!("/api/jobs/{remote}")))
                                .header("X-LoopStudio-Token", &self.link.token)
                                .send();
                        }
                    }
                    remember(self.app, &job, false);
                    return Err(message);
                }
                Err(Trouble::Away) => {
                    self.progress(
                        "wait",
                        crate::trf!(
                            "Waiting for {}. It is sent as soon as the PC can be reached.",
                            "Wartet auf {}. Wird gesendet, sobald der PC erreichbar ist.",
                            self.link.name
                        ),
                        0.,
                    );
                    if let Err(message) = self.sleep(RETRY) {
                        if !self.detach.load(Ordering::SeqCst) {
                            remember(self.app, &job, false);
                        }
                        return Err(message);
                    }
                }
            }
        }
    }

    fn attempt(&self, job: &mut Pending, title: &str) -> Result<Value, Trouble> {
        let source = PathBuf::from(&job.source);
        loop {
            self.check().map_err(Trouble::Refused)?;
            let Some(remote) = job.remote.clone() else {
                self.upload(&source, &job.recording)?;
                job.remote = Some(self.queue(job, title)?);
                remember(self.app, job, true);
                continue;
            };
            let (status, value) = self.get_json(&format!("/api/jobs/{remote}"))?;
            if status == 404 {
                // The PC was restarted and forgot its jobs: send it again.
                job.remote = None;
                remember(self.app, job, true);
                continue;
            }
            if status != 200 {
                return Err(Self::refused(status, &value));
            }
            let percent = value["percent"].as_f64().unwrap_or(0.);
            match value["state"].as_str().unwrap_or("") {
                "queued" => self.progress(
                    "queue",
                    match value["position"].as_u64() {
                        Some(n) if n > 1 => crate::trf!(
                            "Waiting on {} (place {} in the queue) …",
                            "Wartet auf {} (Platz {} in der Warteschlange) …",
                            self.link.name,
                            n
                        ),
                        _ => value["message"]
                            .as_str()
                            .filter(|m| !m.is_empty())
                            .map(str::to_owned)
                            .unwrap_or_else(|| {
                                crate::trf!("Waiting on {} …", "Wartet auf {} …", self.link.name)
                            }),
                    },
                    0.,
                ),
                "running" => self.progress(
                    "run",
                    value["message"].as_str().unwrap_or("").to_owned(),
                    percent,
                ),
                "done" => {
                    let result = self.collect(&remote, &value)?;
                    // Best effort: the PC forgets the job and its tracks are no longer offered.
                    let _ = self
                        .quick
                        .delete(self.url(&format!("/api/jobs/{remote}")))
                        .header("X-LoopStudio-Token", &self.link.token)
                        .send();
                    remember(self.app, job, false);
                    return Ok(result);
                }
                "cancelled" => return Err(Trouble::Refused(cancelled())),
                _ => {
                    return Err(Trouble::Refused(
                        value["error"]
                            .as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| {
                                crate::tr!("Analysis failed.", "Analyse fehlgeschlagen.").into()
                            }),
                    ))
                }
            }
            self.sleep(POLL).map_err(Trouble::Refused)?;
        }
    }
}

/// Lets the paired PC separate the tracks (`instruments` "none") or detect notes in a passage of
/// the recording at `source`, and returns the result like `analyze_passage` does. Progress comes
/// as `analysis-progress` events with this `job_id` and a `stage`.
#[tauri::command]
pub async fn home_analyze(
    app: tauri::AppHandle,
    source: String,
    start: f64,
    end: f64,
    job_id: String,
    instruments: String,
    title: Option<String>,
) -> Result<Value, String> {
    let link = load(&app).ok_or_else(|| {
        crate::tr!(
            "This device is not paired with a PC.",
            "Dieses Gerät ist mit keinem PC gekoppelt."
        )
        .to_owned()
    })?;
    let max_seconds = if instruments == "none" {
        crate::analysis::SEPARATE_MAX_SECONDS
    } else {
        crate::analysis::DETECT_MAX_SECONDS
    };
    crate::analysis::validate_range(start, end, max_seconds)?;
    let cancel = Arc::new(AtomicBool::new(false));
    let detach = Arc::new(AtomicBool::new(false));
    if let Ok(mut running) = RUNNING.lock() {
        running.push((job_id.clone(), cancel.clone(), detach.clone()));
    }
    let id = job_id.clone();
    let result = blocking(move || {
        let remote = Remote {
            app: &app,
            link,
            job_id,
            cancel: cancel.clone(),
            detach,
            quick: client()?,
            slow: reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(4))
                .timeout(None::<Duration>)
                .build()
                .map_err(|e| e.to_string())?,
        };
        remote.progress(
            "upload",
            crate::tr!("Preparing the recording …", "Aufnahme wird vorbereitet …").into(),
            0.,
        );
        let path = fs::canonicalize(&source).map_err(|_| {
            crate::tr!(
                "The original file can no longer be reached.",
                "Die Originaldatei ist nicht mehr erreichbar."
            )
            .to_owned()
        })?;
        let mut job = Pending {
            source: path.to_string_lossy().into_owned(),
            start,
            end,
            instruments,
            recording: String::new(),
            remote: None,
        };
        // A job sent before (the app was closed meanwhile) continues where it was.
        if let Some(sent) = load_pending(&app).into_iter().find(|p| same_job(p, &job)) {
            job = sent;
        }
        if job.recording.is_empty() {
            job.recording = sha256_file(&path, &cancel)?;
        }
        remember(&app, &job, true);
        remote.run(job, title.as_deref().unwrap_or(""))
    })
    .await;
    if let Ok(mut running) = RUNNING.lock() {
        running.retain(|(job, _, _)| job != &id);
    }
    result
}

/// Cancels a job sent with `home_analyze`, also on the PC. With `keep`, this device only stops
/// following it (the recording was closed): the PC keeps working, and the job continues the next
/// time `home_analyze` is called for it.
#[tauri::command]
pub fn home_analysis_cancel(job_id: String, keep: Option<bool>) {
    if let Ok(running) = RUNNING.lock() {
        for (id, cancel, detach) in running.iter() {
            if id == &job_id {
                if keep == Some(true) {
                    detach.store(true, Ordering::SeqCst);
                } else {
                    cancel.store(true, Ordering::SeqCst);
                }
            }
        }
    }
}

/// Jobs for the recording at `source` that were sent to the PC and are not fetched yet, to
/// continue them.
#[tauri::command]
pub fn home_analysis_pending(app: tauri::AppHandle, source: String) -> Vec<PendingInfo> {
    let Ok(source) = fs::canonicalize(source) else {
        return vec![];
    };
    let source = source.to_string_lossy();
    load_pending(&app)
        .into_iter()
        .filter(|p| p.source == source)
        .map(|p| PendingInfo {
            source: p.source,
            start: p.start,
            end: p.end,
            instruments: p.instruments,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_read_as_typed() {
        assert_eq!(
            parse_address("192.168.1.20", None).unwrap(),
            ("192.168.1.20".into(), 47810)
        );
        assert_eq!(
            parse_address(" 192.168.1.20:5000 ", None).unwrap(),
            ("192.168.1.20".into(), 5000)
        );
        assert_eq!(
            parse_address("http://desktop-rock:47810/", None).unwrap(),
            ("desktop-rock".into(), 47810)
        );
        assert_eq!(
            parse_address("fe80::1", Some(47811)).unwrap(),
            ("fe80::1".into(), 47811)
        );
        assert_eq!(
            parse_address("[fe80::1]:47812", None).unwrap(),
            ("fe80::1".into(), 47812)
        );
        assert!(parse_address("", None).is_err());
        assert!(parse_address("pc:abc", None).is_err());
        assert!(parse_address("pc/x", None).is_err());
    }

    #[test]
    fn sent_jobs_match_by_recording_passage_and_kind() {
        let job = Pending {
            source: "/a/song.mp4".into(),
            start: 0.,
            end: 200.,
            instruments: "none".into(),
            recording: "x".into(),
            remote: Some("home-1".into()),
        };
        let mut other = job.clone();
        other.end = 200.004;
        assert!(same_job(&job, &other));
        other.instruments = "guitar".into();
        assert!(!same_job(&job, &other));
        other = job.clone();
        other.source = "/a/other.mp4".into();
        assert!(!same_job(&job, &other));
    }

    #[test]
    fn ipv6_addresses_get_brackets() {
        assert_eq!(base_url("192.168.1.20", 47810), "http://192.168.1.20:47810");
        assert_eq!(base_url("fe80::1", 47810), "http://[fe80::1]:47810");
    }
}
