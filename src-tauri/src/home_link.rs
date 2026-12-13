//! The device side of the PC home service (`web_access.rs` on the PC): a tablet or phone pairs
//! with LoopStudio on the user's PC by its device code and keeps the device token it gets in
//! `home-link.json` in the app data. Later stages send analysis jobs and sync projects through
//! this link; for now it pairs, checks and unpairs.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, net::IpAddr, path::PathBuf, time::Duration};
use tauri::Manager;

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
    match fs::remove_file(store(&app)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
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
    fn ipv6_addresses_get_brackets() {
        assert_eq!(base_url("192.168.1.20", 47810), "http://192.168.1.20:47810");
        assert_eq!(base_url("fe80::1", 47810), "http://[fe80::1]:47810");
    }
}
