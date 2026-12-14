//! Finding the band master in the local network by mDNS (DNS-SD): a master announces the service
//! `_loopstudio._tcp`, devices that want to join look for it. Joining by address keeps working
//! when a network blocks multicast. Android needs a multicast lock for this, which the app's main
//! activity holds while the band settings are open.
use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use serde::Serialize;
use std::{
    collections::HashMap,
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const SERVICE: &str = "_loopstudio._tcp.local.";
/// The PC home service (`web_access.rs`): own tablets and phones look for it to pair.
const HOME_SERVICE: &str = "_loopstudio-home._tcp.local.";
const PROTOCOL: &str = "1";

#[derive(Default)]
pub struct DiscoveryState {
    daemon: Mutex<Option<ServiceDaemon>>,
    /// Full name of this device's announcement while it is master.
    announced: Mutex<Option<String>>,
    /// Full name of this PC's home service announcement while it is on.
    home_announced: Mutex<Option<String>>,
}

impl DiscoveryState {
    fn daemon(&self) -> Result<ServiceDaemon, String> {
        let mut daemon = self.daemon.lock().map_err(|e| e.to_string())?;
        if daemon.is_none() {
            *daemon = Some(ServiceDaemon::new().map_err(|e| e.to_string())?);
        }
        Ok(daemon.as_ref().expect("created above").clone())
    }
}

/// A master found in the local network.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundMaster {
    name: String,
    /// IPv4 addresses first; what a device can type into "Address of the master" as well.
    addresses: Vec<String>,
    port: u16,
}

/// The device name as an instance name: printable, at most 40 characters, never empty.
fn instance_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .filter(|c| !c.is_control())
        .take(40)
        .collect::<String>()
        .trim()
        .to_owned();
    if clean.is_empty() {
        "LoopStudio".into()
    } else {
        clean
    }
}

/// Addresses as a joining device should try them: IPv4 before IPv6, link-local IPv6 left out.
fn usable_addresses(addresses: impl IntoIterator<Item = IpAddr>) -> Vec<String> {
    let mut list: Vec<IpAddr> = addresses
        .into_iter()
        .filter(|ip| match ip {
            IpAddr::V4(v4) => !v4.is_loopback() && !v4.is_unspecified(),
            IpAddr::V6(v6) => !v6.is_loopback() && (v6.segments()[0] & 0xffc0) != 0xfe80,
        })
        .collect();
    list.sort_by_key(|ip| (ip.is_ipv6(), *ip));
    list.dedup();
    list.into_iter().map(|ip| ip.to_string()).collect()
}

/// Master: announce the band session under the device name until `band_announce_stop`.
#[tauri::command]
pub fn band_announce(
    state: tauri::State<DiscoveryState>,
    name: String,
    port: u16,
) -> Result<(), String> {
    let daemon = state.daemon()?;
    let mut announced = state.announced.lock().map_err(|e| e.to_string())?;
    if let Some(previous) = announced.take() {
        let _ = daemon.unregister(&previous);
    }
    *announced = Some(announce(&daemon, SERVICE, &name, port)?);
    Ok(())
}

/// Announces the PC home service under `name` until `home_announce_stop`.
pub fn home_announce(state: &DiscoveryState, name: &str, port: u16) -> Result<(), String> {
    let daemon = state.daemon()?;
    let mut announced = state.home_announced.lock().map_err(|e| e.to_string())?;
    if let Some(previous) = announced.take() {
        let _ = daemon.unregister(&previous);
    }
    *announced = Some(announce(&daemon, HOME_SERVICE, name, port)?);
    Ok(())
}

pub fn home_announce_stop(state: &DiscoveryState) {
    let previous = state.home_announced.lock().ok().and_then(|mut a| a.take());
    if let (Some(previous), Ok(daemon)) = (previous, state.daemon()) {
        let _ = daemon.unregister(&previous);
    }
}

/// Registers the announcement and returns its full name.
fn announce(
    daemon: &ServiceDaemon,
    service: &str,
    name: &str,
    port: u16,
) -> Result<String, String> {
    let instance = instance_name(name);
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let host = format!("loopstudio-{:x}.local.", unique & 0xffff_ffff);
    let properties = [("v", PROTOCOL), ("name", instance.as_str())];
    let info = ServiceInfo::new(service, &instance, &host, (), port, &properties[..])
        .map_err(|e| e.to_string())?
        .enable_addr_auto();
    let fullname = info.get_fullname().to_owned();
    daemon.register(info).map_err(|e| e.to_string())?;
    Ok(fullname)
}

#[tauri::command]
pub fn band_announce_stop(state: tauri::State<DiscoveryState>) -> Result<(), String> {
    let previous = state.announced.lock().map_err(|e| e.to_string())?.take();
    if let Some(previous) = previous {
        state
            .daemon()?
            .unregister(&previous)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Looks for masters for about `wait_ms` (at most 5 s) and returns those that answered.
#[tauri::command]
pub async fn band_discover(
    state: tauri::State<'_, DiscoveryState>,
    wait_ms: Option<u64>,
) -> Result<Vec<FoundMaster>, String> {
    let daemon = state.daemon()?;
    let own = state.announced.lock().map_err(|e| e.to_string())?.clone();
    let wait = Duration::from_millis(wait_ms.unwrap_or(1500).clamp(200, 5000));
    tauri::async_runtime::spawn_blocking(move || discover(&daemon, SERVICE, own.as_deref(), wait))
        .await
        .map_err(|e| e.to_string())?
}

/// Looks for PCs with the home service for about `wait_ms` (at most 5 s).
#[tauri::command]
pub async fn home_discover(
    state: tauri::State<'_, DiscoveryState>,
    wait_ms: Option<u64>,
) -> Result<Vec<FoundMaster>, String> {
    let daemon = state.daemon()?;
    let own = state
        .home_announced
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let wait = Duration::from_millis(wait_ms.unwrap_or(1500).clamp(200, 5000));
    tauri::async_runtime::spawn_blocking(move || {
        discover(&daemon, HOME_SERVICE, own.as_deref(), wait)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Browses for about `wait` and returns the masters that answered, without this device's own.
fn discover(
    daemon: &ServiceDaemon,
    service_type: &str,
    own: Option<&str>,
    wait: Duration,
) -> Result<Vec<FoundMaster>, String> {
    let events = daemon.browse(service_type).map_err(|e| e.to_string())?;
    let until = Instant::now() + wait;
    let mut found: HashMap<String, FoundMaster> = HashMap::new();
    while let Some(left) = until.checked_duration_since(Instant::now()) {
        let Ok(event) = events.recv_timeout(left) else {
            break;
        };
        if let ServiceEvent::ServiceResolved(service) = event {
            if own == Some(service.fullname.as_str())
                || service.txt_properties.get_property_val_str("v") != Some(PROTOCOL)
            {
                continue;
            }
            let addresses =
                usable_addresses(service.addresses.iter().map(|scoped| scoped.to_ip_addr()));
            if addresses.is_empty() {
                continue;
            }
            let name = service
                .txt_properties
                .get_property_val_str("name")
                .map(str::to_owned)
                .unwrap_or_else(|| service.fullname.clone());
            found.insert(
                service.fullname.clone(),
                FoundMaster {
                    name: instance_name(&name),
                    addresses,
                    port: service.port,
                },
            );
        }
    }
    let _ = daemon.stop_browse(service_type);
    let mut list: Vec<FoundMaster> = found.into_values().collect();
    list.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(list)
}

pub fn stop(state: tauri::State<DiscoveryState>) {
    if let Ok(mut daemon) = state.daemon.lock() {
        if let Some(daemon) = daemon.take() {
            let _ = daemon.shutdown();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instance_names_are_printable_and_never_empty() {
        assert_eq!(instance_name("  Proberaum-PC \n"), "Proberaum-PC");
        assert_eq!(instance_name("\u{7}"), "LoopStudio");
        assert_eq!(instance_name(&"x".repeat(80)).len(), 40);
    }

    /// Needs a network interface that passes multicast; run with `--ignored`.
    #[test]
    #[ignore]
    fn a_master_is_found_by_its_name() {
        let daemon = ServiceDaemon::new().unwrap();
        let fullname = announce(&daemon, SERVICE, "Proberaum-PC", 47801).unwrap();
        let found = discover(&daemon, SERVICE, None, Duration::from_secs(3)).unwrap();
        let master = found
            .iter()
            .find(|m| m.name == "Proberaum-PC")
            .expect("announced master");
        assert_eq!(master.port, 47801);
        assert!(!master.addresses.is_empty());
        let without_own =
            discover(&daemon, SERVICE, Some(&fullname), Duration::from_secs(2)).unwrap();
        assert!(without_own.iter().all(|m| m.name != "Proberaum-PC"));
        let _ = daemon.shutdown();
    }

    #[test]
    fn ipv4_comes_first_and_link_local_is_left_out() {
        let addresses = [
            "fe80::1",
            "192.168.1.67",
            "2001:db8::5",
            "127.0.0.1",
            "192.168.1.67",
        ]
        .map(|a| a.parse::<IpAddr>().unwrap());
        assert_eq!(
            usable_addresses(addresses),
            vec!["192.168.1.67".to_owned(), "2001:db8::5".to_owned()]
        );
    }
}
