//! Jellyfin as a media source: sign in, browse the libraries and fetch a video or song into the
//! app cache, where it is opened like a local file (waveform, analysis and projects need a file).
//! Only the access token is stored, never the password.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};

const CLIENT: &str = "LoopStudio";
/// Media types that can be practised with; folders are browsed.
const PLAYABLE: &[&str] = &[
    "Movie",
    "Episode",
    "Video",
    "MusicVideo",
    "Audio",
    "Trailer",
];
/// Containers the app's player plays directly.
const SUPPORTED: &[&str] = &[
    "mp4", "m4v", "mov", "webm", "mkv", "mp3", "m4a", "aac", "flac", "wav", "ogg", "oga", "opus",
];

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    server: String,
    server_id: String,
    user_id: String,
    user_name: String,
    token: String,
    device_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    server: String,
    user_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    id: String,
    name: String,
    /// Jellyfin item type, e.g. CollectionFolder, Folder, Series, Season, Movie, Audio.
    kind: String,
    folder: bool,
    playable: bool,
    /// Audio-only items open in audio mode.
    audio: bool,
    seconds: Option<f64>,
    /// Episode/album context for display.
    detail: Option<String>,
    container: Option<String>,
    size: Option<u64>,
    /// False when the original format will probably not play in the app.
    supported: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fetched {
    path: String,
    name: String,
    key: String,
    audio: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    job_id: String,
    received: u64,
    total: Option<u64>,
}

#[derive(Default)]
pub struct JellyfinState(Mutex<HashMap<String, Arc<AtomicBool>>>);

fn account_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("jellyfin.json"))
}

fn cache_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("jellyfin"))
}

fn load_account(app: &tauri::AppHandle) -> Result<Option<Account>, String> {
    let path = account_path(app)?;
    if !path.exists() {
        return Ok(None);
    }
    let data = fs::read(path).map_err(|e| e.to_string())?;
    Ok(serde_json::from_slice(&data).ok())
}

fn not_signed_in() -> String {
    crate::tr!(
        "Not signed in to Jellyfin.",
        "Nicht bei Jellyfin angemeldet."
    )
    .into()
}

/// Accepts "host:8096", "http://host:8096/" or "https://host/jellyfin"; returns it without trailing slash.
pub(crate) fn normalize_server(input: &str) -> Result<String, String> {
    let mut trimmed = input.trim();
    while trimmed.ends_with('/') && !trimmed.ends_with("://") {
        trimmed = &trimmed[..trimmed.len() - 1];
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    let valid = (with_scheme.starts_with("http://") || with_scheme.starts_with("https://"))
        && with_scheme.len() <= 2048
        && !with_scheme.contains(char::is_whitespace)
        && with_scheme
            .split("://")
            .nth(1)
            .is_some_and(|rest| !rest.is_empty() && !rest.starts_with('/'));
    if !valid {
        return Err(crate::tr!(
            "Please enter the server address, e.g. http://192.168.1.10:8096.",
            "Bitte die Serveradresse eingeben, z. B. http://192.168.1.10:8096."
        )
        .into());
    }
    Ok(with_scheme)
}

/// Jellyfin item and folder ids are hex GUIDs, with or without dashes.
pub(crate) fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

fn quote(value: &str) -> String {
    value.replace(['"', ','], "")
}

fn authorization(device_id: &str, token: Option<&str>) -> String {
    let device = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "PC".into());
    let mut header = format!(
        "MediaBrowser Client=\"{CLIENT}\", Device=\"{}\", DeviceId=\"{}\", Version=\"{}\"",
        quote(&device),
        quote(device_id),
        env!("CARGO_PKG_VERSION")
    );
    if let Some(token) = token {
        header.push_str(&format!(", Token=\"{}\"", quote(token)));
    }
    header
}

fn new_device_id() -> String {
    let mut hash = Sha256::new();
    hash.update(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
            .to_le_bytes(),
    );
    hash.update(std::process::id().to_le_bytes());
    hash.update(format!("{:?}", std::thread::current().id()));
    format!("{:x}", hash.finalize())[..32].to_string()
}

fn client(timeout: Duration) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(timeout)
        .build()
        .map_err(|e| e.to_string())
}

fn server_error(error: reqwest::Error) -> String {
    if error.status().is_some_and(|s| s.as_u16() == 401) {
        return crate::tr!(
            "Jellyfin rejected the sign-in. Please sign in again.",
            "Jellyfin hat die Anmeldung abgelehnt. Bitte erneut anmelden."
        )
        .into();
    }
    crate::trf!(
        "Jellyfin is not reachable: {error}",
        "Jellyfin ist nicht erreichbar: {error}"
    )
}

fn get_json(account: &Account, path: &str, query: &[(&str, String)]) -> Result<Value, String> {
    client(Duration::from_secs(30))?
        .get(format!("{}{path}", account.server))
        .header(
            "Authorization",
            authorization(&account.device_id, Some(&account.token)),
        )
        .query(query)
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.text())
        .map_err(server_error)
        .and_then(|text| parse(&text))
}

fn parse(text: &str) -> Result<Value, String> {
    serde_json::from_str(text).map_err(|_| {
        crate::tr!(
            "The server did not answer like a Jellyfin server.",
            "Der Server hat nicht wie ein Jellyfin-Server geantwortet."
        )
        .into()
    })
}

/// GET with the current route, falling back to the per-user route of servers before 10.9.
fn get_with_fallback(
    account: &Account,
    path: &str,
    legacy: &str,
    query: &[(&str, String)],
) -> Result<Value, String> {
    let mut current = query.to_vec();
    current.push(("userId", account.user_id.clone()));
    match get_json(account, path, &current) {
        Ok(value) => Ok(value),
        Err(_) => get_json(account, legacy, query),
    }
}

fn str_field(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

pub(crate) fn item_from(value: &Value) -> Option<Item> {
    let id = str_field(value, "Id").filter(|id| valid_id(id))?;
    let kind = str_field(value, "Type").unwrap_or_default();
    let folder = value
        .get("IsFolder")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let audio = kind == "Audio" || str_field(value, "MediaType").as_deref() == Some("Audio");
    let playable = !folder && (PLAYABLE.contains(&kind.as_str()) || audio);
    let source = value
        .get("MediaSources")
        .and_then(Value::as_array)
        .and_then(|sources| sources.first());
    let container = source
        .and_then(|s| str_field(s, "Container"))
        .or_else(|| str_field(value, "Container"))
        .map(|c| c.to_lowercase());
    let supported = container.as_deref().is_none_or(|c| {
        // Jellyfin reports e.g. "mov,mp4,m4a,3gp,3g2,mj2" for MP4 files.
        c.split(',').any(|part| SUPPORTED.contains(&part.trim()))
    });
    let detail = match kind.as_str() {
        "Episode" => {
            let series = str_field(value, "SeriesName");
            let season = value.get("ParentIndexNumber").and_then(Value::as_u64);
            let episode = value.get("IndexNumber").and_then(Value::as_u64);
            series.map(|s| match (season, episode) {
                (Some(se), Some(ep)) => format!("{s} · S{se:02}E{ep:02}"),
                _ => s,
            })
        }
        "Audio" => value
            .get("Artists")
            .and_then(Value::as_array)
            .and_then(|a| a.first())
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| str_field(value, "Album")),
        _ => value
            .get("ProductionYear")
            .and_then(Value::as_u64)
            .map(|y| y.to_string()),
    };
    Some(Item {
        name: str_field(value, "Name").unwrap_or_else(|| id.clone()),
        id,
        kind,
        folder,
        playable,
        audio,
        seconds: value
            .get("RunTimeTicks")
            .and_then(Value::as_f64)
            .map(|t| t / 10_000_000.0),
        detail,
        container,
        size: source.and_then(|s| s.get("Size")).and_then(Value::as_u64),
        supported,
    })
}

#[tauri::command]
pub fn jellyfin_status(app: tauri::AppHandle) -> Result<Option<Status>, String> {
    Ok(load_account(&app)?.map(|a| Status {
        server: a.server,
        user_name: a.user_name,
    }))
}

#[tauri::command]
pub async fn jellyfin_login(
    app: tauri::AppHandle,
    server: String,
    user: String,
    password: String,
) -> Result<Status, String> {
    let server = normalize_server(&server)?;
    if user.trim().is_empty() || user.len() > 256 || password.len() > 1024 {
        return Err(crate::tr!(
            "Please enter user name and password.",
            "Bitte Benutzername und Passwort eingeben."
        )
        .into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let device_id = load_account(&app)?
            .map(|a| a.device_id)
            .unwrap_or_else(new_device_id);
        let response = client(Duration::from_secs(30))?
            .post(format!("{server}/Users/AuthenticateByName"))
            .header("Authorization", authorization(&device_id, None))
            .header("Content-Type", "application/json")
            .body(serde_json::json!({ "Username": user.trim(), "Pw": password }).to_string())
            .send()
            .and_then(|r| r.error_for_status())
            .and_then(|r| r.text())
            .map_err(|e| {
                if e.status().is_some_and(|s| s.as_u16() == 401) {
                    crate::tr!(
                        "User name or password is wrong.",
                        "Benutzername oder Passwort ist falsch."
                    )
                    .into()
                } else {
                    server_error(e)
                }
            })
            .and_then(|text| parse(&text))?;
        let token = str_field(&response, "AccessToken");
        let user_value = response.get("User");
        let user_id = user_value.and_then(|u| str_field(u, "Id"));
        let (Some(token), Some(user_id)) = (token, user_id) else {
            return Err(crate::tr!(
                "The server did not answer like a Jellyfin server.",
                "Der Server hat nicht wie ein Jellyfin-Server geantwortet."
            )
            .into());
        };
        let account = Account {
            server,
            server_id: str_field(&response, "ServerId").unwrap_or_default(),
            user_id,
            user_name: user_value
                .and_then(|u| str_field(u, "Name"))
                .unwrap_or_else(|| user.trim().into()),
            token,
            device_id,
        };
        let path = account_path(&app)?;
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        fs::write(
            &path,
            serde_json::to_vec_pretty(&account).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        Ok(Status {
            server: account.server,
            user_name: account.user_name,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn jellyfin_logout(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(account) = load_account(&app)? {
            // Ending the session on the server is best effort; the token is forgotten locally anyway.
            let _ = client(Duration::from_secs(10)).map(|c| {
                c.post(format!("{}/Sessions/Logout", account.server))
                    .header(
                        "Authorization",
                        authorization(&account.device_id, Some(&account.token)),
                    )
                    .send()
            });
        }
        let path = account_path(&app)?;
        if path.exists() {
            fs::remove_file(path).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Libraries (no parent, no search), the content of a folder, or a search across all libraries.
#[tauri::command]
pub async fn jellyfin_items(
    app: tauri::AppHandle,
    parent_id: Option<String>,
    search: Option<String>,
    start: Option<u32>,
) -> Result<Value, String> {
    if parent_id.as_deref().is_some_and(|id| !valid_id(id))
        || search.as_deref().is_some_and(|s| s.len() > 200)
    {
        return Err(crate::tr!("Invalid request", "Ungültige Anfrage").into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let account = load_account(&app)?.ok_or_else(not_signed_in)?;
        let fields = "MediaSources,RunTimeTicks,ProductionYear".to_string();
        let start = start.unwrap_or(0).min(100_000).to_string();
        let result = match (parent_id, search.filter(|s| !s.trim().is_empty())) {
            (_, Some(term)) => get_with_fallback(
                &account,
                "/Items",
                &format!("/Users/{}/Items", account.user_id),
                &[
                    ("searchTerm", term.trim().to_string()),
                    ("recursive", "true".into()),
                    (
                        "includeItemTypes",
                        "Movie,Episode,Video,MusicVideo,Audio".into(),
                    ),
                    ("fields", fields),
                    ("limit", "100".into()),
                    ("startIndex", start),
                ],
            )?,
            (Some(parent), None) => get_with_fallback(
                &account,
                "/Items",
                &format!("/Users/{}/Items", account.user_id),
                &[
                    ("parentId", parent),
                    ("sortBy", "IsFolder,SortName".into()),
                    ("sortOrder", "Ascending".into()),
                    ("fields", fields),
                    ("limit", "200".into()),
                    ("startIndex", start),
                ],
            )?,
            (None, None) => get_with_fallback(
                &account,
                "/UserViews",
                &format!("/Users/{}/Views", account.user_id),
                &[],
            )?,
        };
        let items: Vec<Item> = result
            .get("Items")
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(item_from).collect())
            .unwrap_or_default();
        Ok(serde_json::json!({
            "items": items,
            "total": result.get("TotalRecordCount").and_then(Value::as_u64).unwrap_or(items.len() as u64),
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// File extension from a Content-Disposition header or the container name.
pub(crate) fn extension(disposition: Option<&str>, container: Option<&str>) -> String {
    let from_header = disposition
        .and_then(|d| d.rsplit("filename").next())
        .map(|f| {
            f.trim_matches(|c: char| {
                c == '=' || c == '"' || c == '*' || c == '\'' || c.is_whitespace()
            })
        })
        .and_then(|f| f.rsplit('.').next())
        .map(|e| e.trim_end_matches(['"', ';']).to_lowercase());
    // Prefer the app's own order (MP4 before MOV) when Jellyfin lists several names.
    let from_container = container.and_then(|c| {
        let parts: Vec<String> = c.split(',').map(|p| p.trim().to_lowercase()).collect();
        SUPPORTED
            .iter()
            .find(|known| parts.iter().any(|p| p == *known))
            .map(|known| known.to_string())
    });
    from_header
        .filter(|e| SUPPORTED.contains(&e.as_str()))
        .or(from_container)
        .unwrap_or_else(|| "mp4".into())
}

fn allow(app: &tauri::AppHandle, path: &Path) -> Result<(), String> {
    app.asset_protocol_scope()
        .allow_file(path)
        .map_err(|e| e.to_string())
}

/// Fetches the original file into the cache (reused when already complete) and allows playback.
#[tauri::command]
pub async fn jellyfin_fetch(
    app: tauri::AppHandle,
    state: tauri::State<'_, JellyfinState>,
    item_id: String,
    job_id: String,
) -> Result<Fetched, String> {
    if !valid_id(&item_id) || job_id.len() > 100 {
        return Err(crate::tr!("Invalid request", "Ungültige Anfrage").into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    state
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .insert(job_id.clone(), cancel.clone());
    let result = {
        let app = app.clone();
        let job = job_id.clone();
        tauri::async_runtime::spawn_blocking(move || fetch(&app, &item_id, &job, &cancel))
            .await
            .map_err(|e| e.to_string())?
    };
    state.0.lock().map_err(|e| e.to_string())?.remove(&job_id);
    result
}

fn fetch(
    app: &tauri::AppHandle,
    item_id: &str,
    job_id: &str,
    cancel: &AtomicBool,
) -> Result<Fetched, String> {
    let account = load_account(app)?.ok_or_else(not_signed_in)?;
    let info = get_with_fallback(
        &account,
        &format!("/Items/{item_id}"),
        &format!("/Users/{}/Items/{item_id}", account.user_id),
        &[("fields", "MediaSources".into())],
    )?;
    let item = item_from(&info).ok_or_else(|| {
        crate::tr!(
            "This Jellyfin entry cannot be opened.",
            "Dieser Jellyfin-Eintrag lässt sich nicht öffnen."
        )
        .to_string()
    })?;
    if !item.playable {
        return Err(crate::tr!(
            "Please choose a video or a song.",
            "Bitte ein Video oder einen Song wählen."
        )
        .into());
    }
    let dir = cache_dir(app)?.join(item_id);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // A complete earlier download is reused if its size still matches.
    if let Some(existing) = fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .find(|p| p.file_stem().is_some_and(|s| s == "media"))
    {
        let size = existing.metadata().map(|m| m.len()).unwrap_or(0);
        if size > 0 && item.size.is_none_or(|expected| expected == size) {
            allow(app, &existing)?;
            return Ok(fetched(&account, &item, existing));
        }
        let _ = fs::remove_file(&existing);
    }
    let http = client(Duration::from_secs(60 * 60 * 6))?;
    let auth = authorization(&account.device_id, Some(&account.token));
    let stream_path = if item.audio {
        format!("/Audio/{item_id}/stream")
    } else {
        format!("/Videos/{item_id}/stream")
    };
    // The download route needs the download permission; the static stream is the same original file.
    let mut response = http
        .get(format!("{}/Items/{item_id}/Download", account.server))
        .header("Authorization", &auth)
        .send()
        .ok()
        .filter(|r| r.status().is_success());
    if response.is_none() {
        response = Some(
            http.get(format!("{}{stream_path}", account.server))
                .header("Authorization", &auth)
                .query(&[("static", "true")])
                .send()
                .and_then(|r| r.error_for_status())
                .map_err(server_error)?,
        );
    }
    let mut response = response.expect("response");
    let total = response.content_length().or(item.size);
    let ext = extension(
        response
            .headers()
            .get("content-disposition")
            .and_then(|v| v.to_str().ok()),
        item.container.as_deref(),
    );
    let mut temporary = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
    let mut buffer = vec![0; 1 << 17];
    let mut received = 0u64;
    let mut last = 0u64;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(crate::tr!("Cancelled", "Abgebrochen").into());
        }
        let read = response.read(&mut buffer).map_err(|e| {
            crate::trf!(
                "The transfer was interrupted: {e}",
                "Die Übertragung wurde unterbrochen: {e}"
            )
        })?;
        if read == 0 {
            break;
        }
        std::io::Write::write_all(&mut temporary, &buffer[..read]).map_err(|e| e.to_string())?;
        received += read as u64;
        if received - last >= 1 << 20 {
            last = received;
            let _ = app.emit(
                "jellyfin-progress",
                Progress {
                    job_id: job_id.into(),
                    received,
                    total,
                },
            );
        }
    }
    if received == 0 || total.is_some_and(|t| t != received) {
        return Err(crate::tr!(
            "The file arrived incomplete. Please try again.",
            "Die Datei ist unvollständig angekommen. Bitte erneut versuchen."
        )
        .into());
    }
    let path = dir.join(format!("media.{ext}"));
    temporary.persist(&path).map_err(|e| e.error.to_string())?;
    allow(app, &path)?;
    Ok(fetched(&account, &item, path))
}

/// The picture of a Jellyfin item (a song without its own: its album's) as a JPEG, by the key its
/// project was created with; none when the server has none.
pub(crate) fn picture(app: &tauri::AppHandle, key: &str) -> Result<Option<Vec<u8>>, String> {
    let Some((server, item_id)) = key
        .strip_prefix("jellyfin:")
        .and_then(|rest| rest.rsplit_once('/'))
        .filter(|(_, id)| valid_id(id))
    else {
        return Ok(None);
    };
    let account = load_account(app)?.ok_or_else(not_signed_in)?;
    if server != account.server_id && server != account.server {
        return Ok(None);
    }
    let info = get_with_fallback(
        &account,
        &format!("/Items/{item_id}"),
        &format!("/Users/{}/Items/{item_id}", account.user_id),
        &[],
    )?;
    let Some(source) = picture_item(&info) else {
        return Ok(None);
    };
    let response = client(Duration::from_secs(20))?
        .get(format!("{}/Items/{source}/Images/Primary", account.server))
        .header(
            "Authorization",
            authorization(&account.device_id, Some(&account.token)),
        )
        .query(&[("maxWidth", "640"), ("quality", "88"), ("format", "Jpg")])
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(server_error)?;
    let mut data = Vec::new();
    response
        .take(8 * 1024 * 1024)
        .read_to_end(&mut data)
        .map_err(|e| e.to_string())?;
    Ok(Some(data))
}

/// Which item has the picture for this one: itself, or the album of a song.
fn picture_item(info: &Value) -> Option<String> {
    if info["ImageTags"]["Primary"].is_string() {
        return str_field(info, "Id").filter(|id| valid_id(id));
    }
    info["AlbumPrimaryImageTag"].as_str()?;
    str_field(info, "AlbumId").filter(|id| valid_id(id))
}

fn fetched(account: &Account, item: &Item, path: PathBuf) -> Fetched {
    Fetched {
        path: path.to_string_lossy().into_owned(),
        name: item.name.clone(),
        // Loops stay with the Jellyfin item, not with the cache path.
        key: format!(
            "jellyfin:{}/{}",
            if account.server_id.is_empty() {
                &account.server
            } else {
                &account.server_id
            },
            item.id
        ),
        audio: item.audio,
    }
}

#[tauri::command]
pub fn jellyfin_cancel(state: tauri::State<JellyfinState>, job_id: String) -> Result<(), String> {
    if let Some(cancel) = state.0.lock().map_err(|e| e.to_string())?.get(&job_id) {
        cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

fn folder_size(path: &Path) -> u64 {
    fs::read_dir(path)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .map(|e| {
                    let p = e.path();
                    if p.is_dir() {
                        folder_size(&p)
                    } else {
                        e.metadata().map(|m| m.len()).unwrap_or(0)
                    }
                })
                .sum()
        })
        .unwrap_or(0)
}

/// Bytes of fetched Jellyfin media in the cache.
#[tauri::command]
pub fn jellyfin_cache_size(app: tauri::AppHandle) -> Result<u64, String> {
    Ok(folder_size(&cache_dir(&app)?))
}

/// Deletes fetched Jellyfin media; projects keep their own copies.
#[tauri::command]
pub fn jellyfin_clear_cache(
    app: tauri::AppHandle,
    state: tauri::State<JellyfinState>,
) -> Result<(), String> {
    if !state.0.lock().map_err(|e| e.to_string())?.is_empty() {
        return Err(crate::tr!(
            "Please wait until the transfer is finished.",
            "Bitte warten, bis die Übertragung fertig ist."
        )
        .into());
    }
    let dir = cache_dir(&app)?;
    if dir.exists() {
        fs::remove_dir_all(dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_addresses_are_normalized() {
        assert_eq!(
            normalize_server("192.168.1.10:8096/").unwrap(),
            "http://192.168.1.10:8096"
        );
        assert_eq!(
            normalize_server(" https://media.example.org/jellyfin ").unwrap(),
            "https://media.example.org/jellyfin"
        );
        assert!(normalize_server("ftp://host").is_err());
        assert!(normalize_server("http://").is_err());
        assert!(normalize_server("http://a b").is_err());
    }

    #[test]
    fn a_song_without_a_picture_takes_its_albums() {
        let own =
            serde_json::json!({"Id": "ab12", "ImageTags": {"Primary": "x"}, "AlbumId": "cd34"});
        assert_eq!(picture_item(&own).as_deref(), Some("ab12"));
        let album = serde_json::json!({"Id": "ab12", "ImageTags": {}, "AlbumId": "cd34", "AlbumPrimaryImageTag": "y"});
        assert_eq!(picture_item(&album).as_deref(), Some("cd34"));
        let none = serde_json::json!({"Id": "ab12", "AlbumId": "cd34"});
        assert_eq!(picture_item(&none), None);
    }

    #[test]
    fn ids_are_checked() {
        assert!(valid_id("a1b2c3d4e5f60718293a4b5c6d7e8f90"));
        assert!(valid_id("6eec632a-ff0d-4d09-aad0-bf9e90b14bc6"));
        assert!(!valid_id("../etc"));
        assert!(!valid_id(""));
    }

    #[test]
    fn items_describe_folders_and_media() {
        let movie = serde_json::json!({
            "Id": "abc123", "Name": "Lesson 1", "Type": "Movie", "IsFolder": false,
            "RunTimeTicks": 1_234_000_000u64, "ProductionYear": 2021,
            "MediaSources": [{ "Container": "mov,mp4,m4a,3gp,3g2,mj2", "Size": 1000 }]
        });
        let item = item_from(&movie).unwrap();
        assert!(item.playable && !item.folder && !item.audio && item.supported);
        assert_eq!(item.seconds, Some(123.4));
        assert_eq!(item.size, Some(1000));
        assert_eq!(item.detail.as_deref(), Some("2021"));

        let episode = serde_json::json!({
            "Id": "def456", "Name": "Riffs", "Type": "Episode", "SeriesName": "Guitar Course",
            "ParentIndexNumber": 1, "IndexNumber": 3,
            "MediaSources": [{ "Container": "avi" }]
        });
        let item = item_from(&episode).unwrap();
        assert_eq!(item.detail.as_deref(), Some("Guitar Course · S01E03"));
        assert!(!item.supported);

        let song =
            serde_json::json!({ "Id": "aa", "Name": "Song", "Type": "Audio", "Artists": ["Band"] });
        let item = item_from(&song).unwrap();
        assert!(item.audio && item.playable);
        assert_eq!(item.detail.as_deref(), Some("Band"));

        let library = serde_json::json!({ "Id": "bb", "Name": "Movies", "Type": "CollectionFolder", "IsFolder": true });
        let item = item_from(&library).unwrap();
        assert!(item.folder && !item.playable);

        assert!(item_from(&serde_json::json!({ "Id": "../x", "Name": "x" })).is_none());
    }

    #[test]
    fn file_extensions_come_from_the_header_or_container() {
        assert_eq!(
            extension(Some("attachment; filename=\"Lesson 1.mkv\""), Some("mkv")),
            "mkv"
        );
        assert_eq!(
            extension(Some("attachment; filename*=UTF-8''Lesson.MP4"), None),
            "mp4"
        );
        assert_eq!(extension(None, Some("mov,mp4,m4a,3gp,3g2,mj2")), "mp4");
        assert_eq!(
            extension(Some("attachment; filename=x.exe"), Some("webm")),
            "webm"
        );
        assert_eq!(extension(None, None), "mp4");
    }

    #[test]
    fn the_authorization_header_has_no_stray_quotes() {
        let header = authorization("dev\"ice", Some("tok,en"));
        assert!(header.starts_with("MediaBrowser Client=\"LoopStudio\""));
        assert!(header.contains("DeviceId=\"device\""));
        assert!(header.ends_with("Token=\"token\""));
    }
}
