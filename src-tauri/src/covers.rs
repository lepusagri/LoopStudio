//! Album covers from the internet, only when the user searches for one: MusicBrainz finds the
//! releases of a song, the Cover Art Archive has their pictures. Both are free and need no key.
//! The requests are made here because a web view may not name the app in `User-Agent`, which
//! MusicBrainz requires.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    io::Read,
    sync::Mutex,
    time::{Duration, Instant},
};

const SEARCH: &str = "https://musicbrainz.org/ws/2/recording";
const PICTURES: &str = "https://coverartarchive.org/release-group";
/// MusicBrainz allows one request a second.
const PAUSE: Duration = Duration::from_millis(1100);
/// Hits handed to the page; not every one of them has a picture.
const MAX_HITS: usize = 24;
const MAX_PICTURE: u64 = 8 * 1024 * 1024;

static LAST_SEARCH: Mutex<Option<Instant>> = Mutex::new(None);

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CoverHit {
    /// Release group in MusicBrainz: an album or single with all its editions.
    id: String,
    title: String,
    artist: String,
    year: Option<String>,
}

fn client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .user_agent(concat!("LoopStudio/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|e| e.to_string())
}

fn unreachable(_: impl std::fmt::Display) -> String {
    crate::tr!(
        "The cover search could not be reached. Check the internet connection.",
        "Die Cover-Suche ist nicht erreichbar. Prüfe die Internetverbindung."
    )
    .into()
}

/// The words of a text without what has a meaning in the search syntax.
fn words(text: &str) -> String {
    text.split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// The search for a song: as a phrase, or with `loose` for any of its words.
fn query(title: &str, artist: &str, loose: bool) -> String {
    let field = |name: &str, text: &str| {
        let text = words(text);
        if loose {
            format!("{name}:({})", text.to_lowercase())
        } else {
            format!("{name}:\"{text}\"")
        }
    };
    let title = field("recording", title);
    if words(artist).is_empty() {
        title
    } else {
        format!("{title} AND {}", field("artist", artist))
    }
}

/// The albums and singles in an answer, the likeliest first: official ones of the artist before
/// live albums and collections, then those that many of the found recordings are on.
fn hits(answer: &Value) -> Vec<CoverHit> {
    struct Found {
        hit: CoverHit,
        plain: bool,
        count: usize,
        order: usize,
    }
    let list = |value: &Value| value.as_array().cloned().unwrap_or_default();
    let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
    let mut found: HashMap<String, Found> = HashMap::new();
    for recording in list(&answer["recordings"]) {
        let artist: String = list(&recording["artist-credit"])
            .iter()
            .map(|credit| {
                let name = credit["name"]
                    .as_str()
                    .or(credit["artist"]["name"].as_str());
                format!(
                    "{}{}",
                    name.unwrap_or_default(),
                    text(&credit["joinphrase"])
                )
            })
            .collect();
        for release in list(&recording["releases"]) {
            let group = &release["release-group"];
            let id = text(&group["id"]);
            if !is_id(&id) {
                continue;
            }
            let year = release["date"]
                .as_str()
                .and_then(|date| date.get(..4))
                .map(String::from);
            let official = release["status"].as_str().is_none_or(|s| s == "Official");
            let plain = official && list(&group["secondary-types"]).is_empty();
            let order = found.len();
            let entry = found.entry(id.clone()).or_insert_with(|| Found {
                hit: CoverHit {
                    id,
                    title: text(&release["title"]),
                    artist: artist.clone(),
                    year: None,
                },
                plain: false,
                count: 0,
                order,
            });
            entry.plain |= plain;
            entry.count += 1;
            // The year it first came out, not that of a later edition.
            if let Some(year) = year {
                if entry.hit.year.as_ref().is_none_or(|known| year < *known) {
                    entry.hit.year = Some(year);
                }
            }
        }
    }
    let mut found: Vec<Found> = found.into_values().collect();
    found.sort_by_key(|f| (!f.plain, std::cmp::Reverse(f.count), f.order));
    found.into_iter().take(MAX_HITS).map(|f| f.hit).collect()
}

/// An id of MusicBrainz (a UUID); it becomes part of an address.
fn is_id(id: &str) -> bool {
    id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

fn search(client: &reqwest::blocking::Client, query: &str) -> Result<Vec<CoverHit>, String> {
    let response = {
        let mut last = LAST_SEARCH.lock().map_err(|e| e.to_string())?;
        if let Some(wait) = last.and_then(|at| PAUSE.checked_sub(at.elapsed())) {
            std::thread::sleep(wait);
        }
        let response = client
            .get(SEARCH)
            .query(&[("query", query), ("fmt", "json"), ("limit", "100")])
            .send();
        *last = Some(Instant::now());
        response.map_err(unreachable)?
    };
    if matches!(response.status().as_u16(), 429 | 503) {
        return Err(crate::tr!(
            "The cover search is busy right now. Try again in a minute.",
            "Die Cover-Suche ist gerade überlastet. Versuche es in einer Minute noch einmal."
        )
        .into());
    }
    let body = response
        .error_for_status()
        .and_then(|r| r.text())
        .map_err(unreachable)?;
    Ok(hits(&serde_json::from_str(&body).map_err(unreachable)?))
}

/// Albums and singles a song is on.
#[tauri::command]
pub async fn search_covers(title: String, artist: String) -> Result<Vec<CoverHit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if words(&title).is_empty() {
            return Ok(Vec::new());
        }
        let client = client()?;
        let exact = search(&client, &query(&title, &artist, false))?;
        if !exact.is_empty() {
            return Ok(exact);
        }
        search(&client, &query(&title, &artist, true))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The front cover of a hit, base64: small for the list or `large` to keep. None without one.
#[tauri::command]
pub async fn cover_picture(id: String, large: bool) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !is_id(&id) {
            return Err("id".to_string());
        }
        let size = if large { 500 } else { 250 };
        let response = client()?
            .get(format!("{PICTURES}/{id}/front-{size}"))
            .send()
            .map_err(unreachable)?;
        if response.status().as_u16() == 404 {
            return Ok(None);
        }
        let mut data = Vec::new();
        response
            .error_for_status()
            .map_err(unreachable)?
            .take(MAX_PICTURE)
            .read_to_end(&mut data)
            .map_err(unreachable)?;
        Ok(crate::project_look::is_picture(&data).then(|| STANDARD.encode(&data)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn id(n: u8) -> String {
        format!("00000000-0000-0000-0000-0000000000{n:02}")
    }

    #[test]
    fn puts_the_song_into_the_search_syntax() {
        assert_eq!(
            query("Say \"It\" (AND) Don't", "AC/DC", false),
            "recording:\"Say It AND Don't\" AND artist:\"AC DC\""
        );
        // Upper-case words such as OR would be commands outside a phrase.
        assert_eq!(query("Now OR Never", " ", true), "recording:(now or never)");
    }

    #[test]
    fn lists_official_albums_first_and_each_once() {
        let release = |n: u8, title: &str, date: &str, status: &str, second: Value| {
            json!({"title": title, "date": date, "status": status,
                "release-group": {"id": id(n), "primary-type": "Album", "secondary-types": second}})
        };
        let answer = json!({"recordings": [
            {"artist-credit": [{"name": "A", "joinphrase": " & "}, {"artist": {"name": "B"}}],
             "releases": [
                release(1, "Best of", "1999", "Official", json!(["Compilation"])),
                release(2, "Single", "1980-02", "Official", Value::Null),
                release(3, "Album", "2010-05-01", "Official", Value::Null),
                release(4, "Bootleg", "1981", "Bootleg", Value::Null),
             ]},
            {"artist-credit": [{"name": "A"}],
             "releases": [
                release(3, "Album", "1980", "Official", Value::Null),
                {"title": "No group"},
             ]},
            {"title": "on no release"},
        ]});
        let found = hits(&answer);
        let titles: Vec<&str> = found.iter().map(|h| h.title.as_str()).collect();
        assert_eq!(titles, ["Album", "Single", "Best of", "Bootleg"]);
        assert_eq!(found[0].artist, "A & B");
        assert_eq!(found[0].year.as_deref(), Some("1980"));
        assert!(hits(&json!({})).is_empty());
    }

    #[test]
    fn takes_only_ids_into_an_address() {
        assert!(is_id(&id(1)));
        assert!(!is_id("../../etc"));
        assert!(!is_id("00000000-0000-0000-0000-00000000000/"));
    }
}
