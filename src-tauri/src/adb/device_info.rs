//! Device property queries via `adb shell getprop` and `dumpsys`.
//!
//! Used by the R-013 device dashboard to show model, Android version,
//! battery, storage, and network details for a selected device.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::OnceLock;

use crate::adb::device::DeviceTarget;
use crate::adb::security_patch::{
    account_for_play_system_update, classify_wireless_debugging_risk, lists_adbd_mainline_module,
    play_system_update_date, WirelessDebuggingRisk, MODULE_METADATA_PACKAGE,
};
use crate::adb::transport::{AdbTransport, TransportError};

#[derive(Debug, Deserialize)]
struct DeviceNameMap {
    schema_version: u32,
    source: String,
    revision_date: String,
    devices: HashMap<String, String>,
}

fn device_name_map() -> &'static DeviceNameMap {
    static MAP: OnceLock<DeviceNameMap> = OnceLock::new();
    MAP.get_or_init(|| {
        let map: DeviceNameMap =
            serde_json::from_str(include_str!("../../../resources/device-names.json"))
                .expect("bundled device name map must be valid JSON");
        debug_assert_eq!(map.schema_version, 1);
        debug_assert!(!map.source.is_empty() && !map.revision_date.is_empty());
        map
    })
}

/// Resolve an Android device codename without network access or guessing.
/// Unknown names intentionally return `None` so callers can continue to show
/// the raw codename alongside the serial.
pub fn marketing_name(codename: &str) -> Option<String> {
    device_name_map()
        .devices
        .get(&codename.trim().to_ascii_lowercase())
        .cloned()
}

#[derive(specta::Type, Debug, Clone, Serialize)]
pub struct DeviceInfo {
    pub serial: String,
    pub model: Option<String>,
    pub manufacturer: Option<String>,
    pub android_version: Option<String>,
    pub sdk_level: Option<String>,
    pub build_fingerprint: Option<String>,
    pub security_patch: Option<String>,
    /// CVE-2026-0073 wireless-debugging exposure derived from the patch level
    /// and SDK. Advisory only — it never blocks an operation.
    pub wireless_debugging_risk: WirelessDebuggingRisk,
    /// Android 16+ Advanced Protection (`cmd advanced_protection
    /// is-protection-enabled`). `None` before Android 16 or when the device
    /// does not answer with a plain `true`/`false`.
    pub advanced_protection: Option<bool>,
    /// Android 17+ USB data protection under Advanced Protection
    /// (`is-usb-data-protection-enabled`), read only while Advanced
    /// Protection is on. When on, a locked phone refuses new USB data
    /// connections, adb included.
    pub usb_data_protection: Option<bool>,
    pub hardware_serial: Option<String>,
    pub battery: Option<BatteryInfo>,
    pub storage: Option<StorageInfo>,
    /// R-079 health dashboard: per-partition breakdown (system/data/cache/...).
    pub storage_partitions: Vec<StoragePartition>,
    /// R-079 health dashboard: thermal-zone temperatures from the HAL.
    pub thermal_zones: Vec<ThermalZone>,
    pub wifi_ip: Option<String>,
}

#[derive(specta::Type, Debug, Clone, Serialize)]
pub struct BatteryInfo {
    pub level: Option<u8>,
    pub status: Option<String>,
    pub temperature: Option<f32>,
    /// Battery health label decoded from the `health:` code (Good, Overheat, ...).
    pub health: Option<String>,
    /// Instantaneous voltage in millivolts.
    pub voltage_mv: Option<u32>,
    /// Cell chemistry, e.g. `Li-ion`.
    pub technology: Option<String>,
    /// Charge cycle count (Android 14+ exposes this via `dumpsys battery`).
    pub cycle_count: Option<u32>,
    /// Remaining charge in microampere-hours (`Charge counter:`).
    pub charge_counter_uah: Option<i64>,
}

#[derive(specta::Type, Debug, Clone, Serialize)]
pub struct StorageInfo {
    pub total_kb: Option<u64>,
    pub used_kb: Option<u64>,
    pub available_kb: Option<u64>,
}

#[derive(specta::Type, Debug, Clone, Serialize)]
pub struct StoragePartition {
    /// Mount point, e.g. `/data`, `/system`, `/cache`.
    pub mount: String,
    pub total_kb: Option<u64>,
    pub used_kb: Option<u64>,
    pub available_kb: Option<u64>,
}

#[derive(specta::Type, Debug, Clone, Serialize)]
pub struct ThermalZone {
    /// HAL zone name, e.g. `CPU`, `battery`, `skin`.
    pub name: String,
    pub temperature_c: f32,
    /// Throttling status label from `mStatus` (`None`, `Light`, `Severe`, ...).
    pub status: Option<String>,
}

/// CVE-2026-0073 exposure for one device, using a single `getprop` call.
///
/// Deliberately narrower than [`get_device_info`]: the wireless workspace needs
/// this for every connected device, and the full dashboard query also runs
/// `dumpsys battery`, `df`, and thermal probes per device.
#[derive(specta::Type, Debug, Clone, Serialize)]
pub struct WirelessDeviceRisk {
    pub serial: String,
    pub model: Option<String>,
    pub security_patch: Option<String>,
    pub risk: WirelessDebuggingRisk,
}

/// Read-only Android 17 memory-limiter status. Older SDKs are explicitly
/// marked unsupported; a missing OEM probe is unknown rather than an error.
#[derive(specta::Type, Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AppMemoryLimit {
    pub sdk_level: Option<u32>,
    pub status: String,
    pub limit_kb: Option<u64>,
    pub detail: Option<String>,
}

pub fn probe_app_memory_limit(
    transport: &dyn AdbTransport,
    target: &DeviceTarget,
) -> Result<AppMemoryLimit, TransportError> {
    let props = fetch_properties(transport, target)?;
    let sdk_level = get_prop(&props, "ro.build.version.sdk").and_then(|value| value.parse().ok());
    if sdk_level.is_none_or(|sdk| sdk < 37) {
        return Ok(AppMemoryLimit {
            sdk_level,
            status: "unsupported".to_string(),
            limit_kb: None,
            detail: None,
        });
    }

    let output = transport
        .shell_target(target, &["am", "memory-limiter", "status"])
        .unwrap_or_default();
    let trimmed = output.trim();
    let lower = trimmed.to_ascii_lowercase();
    let status = if trimmed.is_empty()
        || lower.contains("unknown command")
        || lower.contains("not found")
        || lower.contains("error")
    {
        "unknown"
    } else {
        "available"
    };
    Ok(AppMemoryLimit {
        sdk_level,
        status: status.to_string(),
        limit_kb: parse_memory_limit_kb(trimmed),
        detail: (!trimmed.is_empty())
            .then(|| trimmed.lines().next().unwrap_or(trimmed).to_string()),
    })
}

fn parse_memory_limit_kb(output: &str) -> Option<u64> {
    output.split_whitespace().find_map(|token| {
        let normalized = token.trim_matches(|character: char| !character.is_ascii_alphanumeric());
        let (number, multiplier) = if let Some(value) = normalized.strip_suffix("KB") {
            (value, 1u64)
        } else if let Some(value) = normalized.strip_suffix("MB") {
            (value, 1024u64)
        } else {
            let value = normalized.strip_suffix("GB")?;
            (value, 1024u64 * 1024)
        };
        number.parse::<u64>().ok()?.checked_mul(multiplier)
    })
}

pub fn get_wireless_debugging_risk(
    transport: &dyn AdbTransport,
    target: &DeviceTarget,
) -> Result<WirelessDeviceRisk, TransportError> {
    let props = fetch_properties(transport, target)?;
    let security_patch = get_prop(&props, "ro.build.version.security_patch");
    let sdk_level = get_prop(&props, "ro.build.version.sdk");
    Ok(WirelessDeviceRisk {
        serial: target.serial.clone(),
        model: get_prop(&props, "ro.product.model"),
        risk: wireless_debugging_risk(
            transport,
            target,
            security_patch.as_deref(),
            sdk_level.as_deref(),
        ),
        security_patch,
    })
}

/// CVE-2026-0073 verdict that also counts a Google Play system update carrying
/// the adbd fix. The two package queries only run for a device whose patch
/// level alone says it's exposed; a failed query leaves that verdict standing.
fn wireless_debugging_risk(
    transport: &dyn AdbTransport,
    target: &DeviceTarget,
    security_patch: Option<&str>,
    sdk_level: Option<&str>,
) -> WirelessDebuggingRisk {
    let risk = classify_wireless_debugging_risk(security_patch, sdk_level);
    if risk != WirelessDebuggingRisk::AuthBypassUnpatched {
        return risk;
    }
    let adbd_module_listed = transport
        .shell_target(target, &["pm", "list", "packages", "--apex-only"])
        .is_ok_and(|listing| lists_adbd_mainline_module(&listing));
    if !adbd_module_listed {
        return risk;
    }
    let play_system_update = transport
        .shell_target(target, &["dumpsys", "package", MODULE_METADATA_PACKAGE])
        .ok()
        .and_then(|dumpsys| play_system_update_date(&dumpsys));
    account_for_play_system_update(risk, adbd_module_listed, play_system_update.as_deref())
}

pub fn get_device_info(
    transport: &dyn AdbTransport,
    target: &DeviceTarget,
) -> Result<DeviceInfo, TransportError> {
    let props = fetch_properties(transport, target)?;
    let battery = parse_battery(
        &transport
            .shell_target(target, &["dumpsys", "battery"])
            .unwrap_or_default(),
    );
    // `-k` pins 1K-block units so the KB interpretation is deterministic
    // regardless of the busybox/toybox default block size. One `df` call
    // yields every mount; we keep `/data` as the headline `storage` figure
    // and surface the curated partition set for the health dashboard.
    let df_output = transport
        .shell_target(target, &["df", "-k"])
        .unwrap_or_default();
    let storage_partitions = parse_df_partitions(&df_output);
    let storage = storage_partitions
        .iter()
        .find(|p| p.mount == "/data")
        .map(StoragePartition::to_storage_info)
        .or_else(|| {
            parse_df(
                &transport
                    .shell_target(target, &["df", "-k", "/data"])
                    .unwrap_or_default(),
            )
        });
    let thermal_zones = parse_thermal(
        &transport
            .shell_target(target, &["dumpsys", "thermalservice"])
            .unwrap_or_default(),
    );
    let wifi_ip = get_prop(&props, "dhcp.wlan0.ipaddress")
        .or_else(|| get_prop(&props, "wifi.interface.ip"))
        .filter(|ip| !ip.is_empty());

    let sdk_level = get_prop(&props, "ro.build.version.sdk");
    let security_patch = get_prop(&props, "ro.build.version.security_patch");
    let wireless_debugging_risk = wireless_debugging_risk(
        transport,
        target,
        security_patch.as_deref(),
        sdk_level.as_deref(),
    );
    let (advanced_protection, usb_data_protection) =
        advanced_protection_state(transport, target, sdk_level.as_deref());

    Ok(DeviceInfo {
        serial: target.serial.clone(),
        model: get_prop(&props, "ro.product.model"),
        manufacturer: get_prop(&props, "ro.product.manufacturer"),
        android_version: get_prop(&props, "ro.build.version.release"),
        sdk_level,
        build_fingerprint: get_prop(&props, "ro.build.fingerprint"),
        security_patch,
        wireless_debugging_risk,
        advanced_protection,
        usb_data_protection,
        hardware_serial: get_prop(&props, "ro.serialno"),
        battery,
        storage,
        storage_partitions,
        thermal_zones,
        wifi_ip,
    })
}

/// Read Advanced Protection (R-092). `cmd advanced_protection` exists from
/// Android 16 (API 36); its `is-usb-data-protection-enabled` subcommand from
/// Android 17 (API 37). Both print exactly `true` or `false`; anything else,
/// or a failed call, reads as unknown rather than guessed.
fn advanced_protection_state(
    transport: &dyn AdbTransport,
    target: &DeviceTarget,
    sdk_level: Option<&str>,
) -> (Option<bool>, Option<bool>) {
    let sdk = sdk_level.and_then(|level| level.trim().parse::<u32>().ok());
    if !sdk.is_some_and(|level| level >= 36) {
        return (None, None);
    }
    let read = |subcommand: &str| {
        transport
            .shell_target(target, &["cmd", "advanced_protection", subcommand])
            .ok()
            .and_then(|output| parse_cmd_bool(&output))
    };
    let enabled = read("is-protection-enabled");
    let usb = if enabled == Some(true) && sdk.is_some_and(|level| level >= 37) {
        read("is-usb-data-protection-enabled")
    } else {
        None
    };
    (enabled, usb)
}

fn parse_cmd_bool(output: &str) -> Option<bool> {
    match output.trim() {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

fn fetch_properties(
    transport: &dyn AdbTransport,
    target: &DeviceTarget,
) -> Result<Vec<(String, String)>, TransportError> {
    let stdout = transport.shell_target(target, &["getprop"])?;
    Ok(parse_getprop(&stdout))
}

fn parse_getprop(stdout: &str) -> Vec<(String, String)> {
    let mut out = Vec::with_capacity(128);
    for line in stdout.lines() {
        let line = line.trim();
        if !line.starts_with('[') {
            continue;
        }
        // Format: [key]: [value]
        let Some((key_part, val_part)) = line.split_once("]: [") else {
            continue;
        };
        let key = key_part.trim_start_matches('[');
        // Strip exactly the one closing bracket of the `[value]` wrapper.
        // `trim_end_matches` would also eat a ']' that belongs to the value
        // itself (e.g. a property whose value is "[1,2,3]").
        let val = val_part.strip_suffix(']').unwrap_or(val_part);
        out.push((key.to_string(), val.to_string()));
    }
    out
}

fn get_prop(props: &[(String, String)], key: &str) -> Option<String> {
    props
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.clone())
        .filter(|v| !v.is_empty())
}

fn parse_battery(stdout: &str) -> Option<BatteryInfo> {
    if stdout.is_empty() {
        return None;
    }
    let mut level: Option<u8> = None;
    let mut status: Option<String> = None;
    let mut temperature: Option<f32> = None;
    let mut health: Option<String> = None;
    let mut voltage_mv: Option<u32> = None;
    let mut technology: Option<String> = None;
    let mut cycle_count: Option<u32> = None;
    let mut charge_counter_uah: Option<i64> = None;

    for line in stdout.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("level:") {
            level = rest.trim().parse().ok();
        } else if let Some(rest) = line.strip_prefix("status:") {
            status = Some(battery_status_label(rest.trim()));
        } else if let Some(rest) = line.strip_prefix("health:") {
            health = Some(battery_health_label(rest.trim()));
        } else if let Some(rest) = line.strip_prefix("voltage:") {
            voltage_mv = rest.trim().parse().ok();
        } else if let Some(rest) = line.strip_prefix("technology:") {
            let tech = rest.trim();
            technology = (!tech.is_empty()).then(|| tech.to_string());
        } else if let Some(rest) = line.strip_prefix("temperature:") {
            if let Ok(raw) = rest.trim().parse::<i32>() {
                temperature = Some(raw as f32 / 10.0);
            }
        } else if let Some(rest) = line
            .strip_prefix("Charge cycle count:")
            .or_else(|| line.strip_prefix("Cycle count:"))
        {
            cycle_count = rest.trim().parse().ok();
        } else if let Some(rest) = line.strip_prefix("Charge counter:") {
            charge_counter_uah = rest.trim().parse().ok();
        }
    }

    if level.is_none() && status.is_none() {
        return None;
    }

    Some(BatteryInfo {
        level,
        status,
        temperature,
        health,
        voltage_mv,
        technology,
        cycle_count,
        charge_counter_uah,
    })
}

fn battery_health_label(code: &str) -> String {
    match code {
        "1" => "Unknown".to_string(),
        "2" => "Good".to_string(),
        "3" => "Overheat".to_string(),
        "4" => "Dead".to_string(),
        "5" => "Over voltage".to_string(),
        "6" => "Failure".to_string(),
        "7" => "Cold".to_string(),
        other => format!("Health {other}"),
    }
}

fn battery_status_label(code: &str) -> String {
    match code {
        "1" => "Unknown".to_string(),
        "2" => "Charging".to_string(),
        "3" => "Discharging".to_string(),
        "4" => "Not charging".to_string(),
        "5" => "Full".to_string(),
        other => format!("Status {other}"),
    }
}

/// Tokenize the data rows of `df -k` output, rejoining wrapped rows. When a
/// device name is too long, `df` wraps it onto its own line and the numeric
/// columns land on the next line; tokenizing the lines independently would
/// transpose every field (total=used, used=available, available="78%").
fn df_rows(stdout: &str) -> Vec<Vec<&str>> {
    let mut rows: Vec<Vec<&str>> = Vec::new();
    let mut lines = stdout.lines().skip(1).peekable();
    while let Some(line) = lines.next() {
        let mut tokens: Vec<&str> = line.split_whitespace().collect();
        if tokens.len() == 1 && tokens[0].parse::<u64>().is_err() {
            // A lone non-numeric token is a wrapped device name; its numeric
            // columns are on the following line.
            if let Some(continuation) = lines.peek() {
                tokens.extend(continuation.split_whitespace());
                lines.next();
            }
        }
        rows.push(tokens);
    }
    rows
}

fn parse_df(stdout: &str) -> Option<StorageInfo> {
    // `df -k /data` reports 1K-block units on every Android variant. Format:
    //   Filesystem  1K-blocks  Used  Available  Use%  Mounted on
    //   /dev/...    123456     78900  44556      64%   /data
    for tokens in df_rows(stdout) {
        if tokens.len() >= 4 {
            let total_kb = tokens[1].parse().ok();
            let used_kb = tokens[2].parse().ok();
            let available_kb = tokens[3].parse().ok();
            if total_kb.is_some() || available_kb.is_some() {
                return Some(StorageInfo {
                    total_kb,
                    used_kb,
                    available_kb,
                });
            }
        }
    }
    None
}

impl StoragePartition {
    fn to_storage_info(&self) -> StorageInfo {
        StorageInfo {
            total_kb: self.total_kb,
            used_kb: self.used_kb,
            available_kb: self.available_kb,
        }
    }
}

/// Mounts surfaced in the health dashboard, in display order. `df -k` reports
/// many pseudo-filesystems; we keep the user-meaningful ones.
const PARTITION_MOUNTS: &[&str] = &["/system", "/vendor", "/data", "/cache"];

fn parse_df_partitions(stdout: &str) -> Vec<StoragePartition> {
    let mut found: Vec<StoragePartition> = Vec::new();
    for tokens in df_rows(stdout) {
        // Filesystem 1K-blocks Used Available Use% Mounted-on
        if tokens.len() < 6 {
            continue;
        }
        let mount = *tokens.last().unwrap();
        if !PARTITION_MOUNTS.contains(&mount) {
            continue;
        }
        if found.iter().any(|p| p.mount == mount) {
            continue;
        }
        let total_kb = tokens[1].parse().ok();
        let used_kb = tokens[2].parse().ok();
        let available_kb = tokens[3].parse().ok();
        if total_kb.is_none() && available_kb.is_none() {
            continue;
        }
        found.push(StoragePartition {
            mount: mount.to_string(),
            total_kb,
            used_kb,
            available_kb,
        });
    }
    // Present partitions in the curated order rather than df's discovery order.
    found.sort_by_key(|p| {
        PARTITION_MOUNTS
            .iter()
            .position(|m| *m == p.mount)
            .unwrap_or(usize::MAX)
    });
    found
}

fn parse_thermal(stdout: &str) -> Vec<ThermalZone> {
    let mut zones = Vec::new();
    // `dumpsys thermalservice` emits lines like:
    //   Temperature{mValue=30.0, mType=3, mName=CPU, mStatus=0}
    // We only ingest the current-HAL block; cached/pending readings repeat
    // names, so de-dupe on first sighting.
    for line in stdout.lines() {
        let line = line.trim();
        let Some(rest) = line.strip_prefix("Temperature{") else {
            continue;
        };
        let body = rest.trim_end_matches('}');
        let mut name: Option<String> = None;
        let mut value: Option<f32> = None;
        let mut status: Option<String> = None;
        for field in body.split(',') {
            let Some((key, val)) = field.trim().split_once('=') else {
                continue;
            };
            match key.trim() {
                "mName" => name = Some(val.trim().to_string()),
                "mValue" => value = val.trim().parse().ok(),
                "mStatus" => status = Some(thermal_status_label(val.trim())),
                _ => {}
            }
        }
        if let (Some(name), Some(temperature_c)) = (name, value) {
            if temperature_c.is_finite()
                && !name.is_empty()
                && !zones.iter().any(|z: &ThermalZone| z.name == name)
            {
                zones.push(ThermalZone {
                    name,
                    temperature_c,
                    status,
                });
            }
        }
    }
    zones
}

fn thermal_status_label(code: &str) -> String {
    match code {
        "0" => "None".to_string(),
        "1" => "Light".to_string(),
        "2" => "Moderate".to_string(),
        "3" => "Severe".to_string(),
        "4" => "Critical".to_string(),
        "5" => "Emergency".to_string(),
        "6" => "Shutdown".to_string(),
        other => format!("Status {other}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adb::device::DeviceTransportKind;
    use crate::adb::transport::MockTransport;

    fn risk_target() -> DeviceTarget {
        DeviceTarget {
            serial: "risk-test".to_string(),
            transport_id: Some(3),
            connection_generation: 1,
            model: Some("Pixel".to_string()),
            product: Some("pixel".to_string()),
            device: Some("husky".to_string()),
            build_fingerprint: Some("google/husky/test".to_string()),
            transport_kind: DeviceTransportKind::Usb,
            untrusted_transport_override: false,
        }
    }

    fn mock_with_patch(patch: &str, sdk: &str) -> MockTransport {
        let mock = MockTransport::new();
        mock.expect_shell(
            "risk-test",
            &["getprop"],
            Ok(format!(
                "[ro.build.version.security_patch]: [{patch}]\n[ro.build.version.sdk]: [{sdk}]\n[ro.product.model]: [Pixel 8]\n"
            )),
        );
        mock
    }

    #[test]
    fn an_old_patch_level_with_a_current_play_system_update_is_patched() {
        let mock = mock_with_patch("2026-04-05", "35");
        mock.expect_shell(
            "risk-test",
            &["pm", "list", "packages", "--apex-only"],
            Ok("package:com.google.android.art\npackage:com.google.android.adbd\n".to_string()),
        );
        mock.expect_shell(
            "risk-test",
            &["dumpsys", "package", "com.google.android.modulemetadata"],
            Ok("Packages:\n  Package [com.google.android.modulemetadata] (1):\n    versionName=2026-06-01S+\n".to_string()),
        );
        let risk = get_wireless_debugging_risk(&mock, &risk_target()).unwrap();
        assert_eq!(risk.risk, WirelessDebuggingRisk::Patched);
        assert_eq!(risk.security_patch.as_deref(), Some("2026-04-05"));
    }

    #[test]
    fn an_old_play_system_update_keeps_the_warning() {
        let mock = mock_with_patch("2026-04-05", "35");
        mock.expect_shell(
            "risk-test",
            &["pm", "list", "packages", "--apex-only"],
            Ok("package:com.google.android.adbd\n".to_string()),
        );
        mock.expect_shell(
            "risk-test",
            &["dumpsys", "package", "com.google.android.modulemetadata"],
            Ok("Packages:\n  Package [com.google.android.modulemetadata] (1):\n    versionName=2026-03-01S+\n".to_string()),
        );
        let risk = get_wireless_debugging_risk(&mock, &risk_target()).unwrap();
        assert_eq!(risk.risk, WirelessDebuggingRisk::AuthBypassUnpatched);
    }

    fn expect_advanced_protection(mock: &MockTransport, subcommand: &str, output: &str) {
        mock.expect_shell(
            "risk-test",
            &["cmd", "advanced_protection", subcommand],
            Ok(output.to_string()),
        );
    }

    #[test]
    fn advanced_protection_and_usb_protection_are_read_on_android_17() {
        let mock = mock_with_patch("2026-11-01", "37");
        expect_advanced_protection(&mock, "is-protection-enabled", "true\r\n");
        expect_advanced_protection(&mock, "is-usb-data-protection-enabled", "false\r\n");
        let info = get_device_info(&mock, &risk_target()).unwrap();
        assert_eq!(info.advanced_protection, Some(true));
        assert_eq!(info.usb_data_protection, Some(false));
    }

    #[test]
    fn usb_protection_is_only_read_while_advanced_protection_is_on() {
        let mock = mock_with_patch("2026-11-01", "37");
        expect_advanced_protection(&mock, "is-protection-enabled", "false\n");
        expect_advanced_protection(&mock, "is-usb-data-protection-enabled", "true\n");
        let info = get_device_info(&mock, &risk_target()).unwrap();
        assert_eq!(info.advanced_protection, Some(false));
        assert_eq!(info.usb_data_protection, None);

        // Android 16 has no USB subcommand, so it stays unknown.
        let mock = mock_with_patch("2026-11-01", "36");
        expect_advanced_protection(&mock, "is-protection-enabled", "true\n");
        expect_advanced_protection(&mock, "is-usb-data-protection-enabled", "true\n");
        let info = get_device_info(&mock, &risk_target()).unwrap();
        assert_eq!(info.advanced_protection, Some(true));
        assert_eq!(info.usb_data_protection, None);
    }

    #[test]
    fn advanced_protection_is_unknown_before_android_16_or_on_odd_output() {
        let mock = mock_with_patch("2026-11-01", "35");
        expect_advanced_protection(&mock, "is-protection-enabled", "true\n");
        let info = get_device_info(&mock, &risk_target()).unwrap();
        assert_eq!(info.advanced_protection, None);

        let mock = mock_with_patch("2026-11-01", "36");
        expect_advanced_protection(
            &mock,
            "is-protection-enabled",
            "cmd: Can't find service: advanced_protection\n",
        );
        let info = get_device_info(&mock, &risk_target()).unwrap();
        assert_eq!(info.advanced_protection, None);

        // No scripted response: the call fails and the state stays unknown.
        let info = get_device_info(&mock_with_patch("2026-11-01", "37"), &risk_target()).unwrap();
        assert_eq!(info.advanced_protection, None);
        assert_eq!(info.usb_data_protection, None);
    }

    #[test]
    fn unreadable_module_queries_keep_the_warning() {
        // No scripted pm/dumpsys responses: both queries fail.
        let mock = mock_with_patch("2026-04-05", "35");
        let risk = get_wireless_debugging_risk(&mock, &risk_target()).unwrap();
        assert_eq!(risk.risk, WirelessDebuggingRisk::AuthBypassUnpatched);
    }

    #[test]
    fn marketing_name_map_is_offline_and_conservative() {
        assert_eq!(marketing_name("husky"), Some("Pixel 8 Pro".to_string()));
        assert_eq!(marketing_name("future_codename"), None);
    }

    #[test]
    fn memory_limit_parser_accepts_reported_units() {
        assert_eq!(parse_memory_limit_kb("limit: 512MB"), Some(512 * 1024));
        assert_eq!(parse_memory_limit_kb("max 2048KB"), Some(2048));
        assert_eq!(parse_memory_limit_kb("enabled"), None);
    }

    #[test]
    fn parse_getprop_extracts_key_value_pairs() {
        let stdout = "\
[ro.product.model]: [Pixel 8]
[ro.product.manufacturer]: [Google]
[ro.build.version.release]: [14]
[ro.build.version.sdk]: [34]
garbage line
";
        let props = parse_getprop(stdout);
        assert_eq!(props.len(), 4);
        assert_eq!(
            get_prop(&props, "ro.product.model").as_deref(),
            Some("Pixel 8")
        );
        assert_eq!(
            get_prop(&props, "ro.build.version.sdk").as_deref(),
            Some("34")
        );
        assert_eq!(get_prop(&props, "missing"), None);
    }

    #[test]
    fn parse_getprop_keeps_a_trailing_bracket_inside_the_value() {
        let stdout = "[persist.vendor.channels]: [[1,2,3]]\n[ro.empty]: []\n";
        let props = parse_getprop(stdout);
        assert_eq!(
            get_prop(&props, "persist.vendor.channels").as_deref(),
            Some("[1,2,3]")
        );
        // An empty value stays empty (and get_prop filters it out).
        assert_eq!(get_prop(&props, "ro.empty"), None);
    }

    #[test]
    fn parse_battery_extracts_level_and_status() {
        let stdout = "\
Current Battery Service state:
  AC powered: false
  USB powered: true
  status: 2
  health: 2
  present: true
  level: 78
  voltage: 4301
  temperature: 295
  technology: Li-ion
  Charge counter: 3520000
  Charge cycle count: 145
";
        let info = parse_battery(stdout).unwrap();
        assert_eq!(info.level, Some(78));
        assert_eq!(info.status.as_deref(), Some("Charging"));
        assert_eq!(info.temperature, Some(29.5));
        assert_eq!(info.health.as_deref(), Some("Good"));
        assert_eq!(info.voltage_mv, Some(4301));
        assert_eq!(info.technology.as_deref(), Some("Li-ion"));
        assert_eq!(info.cycle_count, Some(145));
        assert_eq!(info.charge_counter_uah, Some(3_520_000));
    }

    #[test]
    fn parse_df_partitions_keeps_curated_mounts_in_order() {
        let stdout = "\
Filesystem     1K-blocks    Used Available Use% Mounted on
/dev/block/dm-9 113021876 87654320  25367556  78% /data
tmpfs             4096000       0   4096000   0% /dev
/dev/block/dm-0   2500000 2400000    100000  96% /system
/dev/block/dm-2    900000  120000    780000  14% /cache
";
        let parts = parse_df_partitions(stdout);
        let mounts: Vec<&str> = parts.iter().map(|p| p.mount.as_str()).collect();
        assert_eq!(mounts, vec!["/system", "/data", "/cache"]);
        assert_eq!(parts[0].total_kb, Some(2_500_000));
        assert_eq!(parts[1].available_kb, Some(25_367_556));
    }

    #[test]
    fn parse_thermal_extracts_named_zones() {
        let stdout = "\
Current temperatures from HAL:
	Temperature{mValue=30.0, mType=3, mName=CPU, mStatus=0}
	Temperature{mValue=28.5, mType=2, mName=battery, mStatus=1}
Cached temperatures:
	Temperature{mValue=99.0, mType=3, mName=CPU, mStatus=0}
";
        let zones = parse_thermal(stdout);
        assert_eq!(zones.len(), 2);
        assert_eq!(zones[0].name, "CPU");
        assert_eq!(zones[0].temperature_c, 30.0);
        assert_eq!(zones[0].status.as_deref(), Some("None"));
        assert_eq!(zones[1].name, "battery");
        assert_eq!(zones[1].status.as_deref(), Some("Light"));
    }

    #[test]
    fn parse_thermal_returns_empty_on_garbage() {
        assert!(parse_thermal("no temperatures here").is_empty());
    }

    #[test]
    fn parse_battery_returns_none_on_empty() {
        assert!(parse_battery("").is_none());
    }

    #[test]
    fn parse_df_extracts_data_partition() {
        let stdout = "\
Filesystem     1K-blocks    Used Available Use% Mounted on
/dev/block/dm-9 113021876 87654320  25367556  78% /data
";
        let info = parse_df(stdout).unwrap();
        assert_eq!(info.total_kb, Some(113021876));
        assert_eq!(info.used_kb, Some(87654320));
        assert_eq!(info.available_kb, Some(25367556));
    }

    #[test]
    fn parse_df_returns_none_on_garbage() {
        assert!(parse_df("nothing useful").is_none());
    }

    #[test]
    fn parse_df_rejoins_a_wrapped_device_name_row() {
        // A long device name wraps onto its own line; the numeric columns land
        // on the next line. The row must not be parsed transposed.
        let stdout = "\
Filesystem     1K-blocks    Used Available Use% Mounted on
/dev/block/bootdevice/by-name/userdata-with-a-very-long-mapper-name
                113021876 87654320  25367556  78% /data
";
        let info = parse_df(stdout).unwrap();
        assert_eq!(info.total_kb, Some(113_021_876));
        assert_eq!(info.used_kb, Some(87_654_320));
        assert_eq!(info.available_kb, Some(25_367_556));
    }

    #[test]
    fn parse_df_partitions_rejoins_wrapped_rows() {
        let stdout = "\
Filesystem     1K-blocks    Used Available Use% Mounted on
/dev/block/bootdevice/by-name/userdata-with-a-very-long-mapper-name
                113021876 87654320  25367556  78% /data
/dev/block/dm-0   2500000 2400000    100000  96% /system
";
        let parts = parse_df_partitions(stdout);
        let mounts: Vec<&str> = parts.iter().map(|p| p.mount.as_str()).collect();
        assert_eq!(mounts, vec!["/system", "/data"]);
        let data = parts.iter().find(|p| p.mount == "/data").unwrap();
        assert_eq!(data.total_kb, Some(113_021_876));
        assert_eq!(data.used_kb, Some(87_654_320));
        assert_eq!(data.available_kb, Some(25_367_556));
    }
}
