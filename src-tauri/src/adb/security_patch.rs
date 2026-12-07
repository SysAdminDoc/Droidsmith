//! Wireless-debugging risk classification from the device security patch level.
//!
//! CVE-2026-0073 (AOSP bulletin 2026-05-01, rated Critical) is a mutual-auth
//! bypass in `adbd`: `adbd_tls_verify_cert` treated the `-1` "different key
//! types" return of `EVP_PKEY_cmp` as truthy, so a client certificate of the
//! wrong key type against a stored host key authorised the connection. It is
//! reachable by an adjacent attacker once wireless debugging is exposed, needs
//! no user interaction, and yields code execution as the shell user.
//!
//! Droidsmith's own pairing flow plants a host key in the device trust store,
//! so it must not offer a wireless handoff for an unpatched device without
//! saying so first. This module owns the classification only; the decision to
//! warn lives in the renderer.
//!
//! The classification never guesses. A patch string that is absent, malformed,
//! or outside the advisory's stated Android range reports
//! [`WirelessDebuggingRisk::Unknown`] rather than implying either verdict.
//!
//! `adbd` is also a Project Mainline module. The May 2026 bulletin lists
//! CVE-2026-0073 under Google Play system updates (subcomponent adbd), so a
//! device with an older security patch can still carry the fix. When Google's
//! `com.google.android.adbd` APEX is installed and the Play system update date
//! (the `versionName` of `com.google.android.modulemetadata`, the same value
//! Settings shows) is at or after the floor, an unpatched verdict is lifted.
//! Without both signals the patch-level verdict stands.

use serde::Serialize;

/// First Android security patch level carrying the CVE-2026-0073 fix.
pub const WIRELESS_AUTH_BYPASS_PATCH_FLOOR: &str = "2026-05-01";

/// APEX name of `adbd` when Google ships it through Play system updates.
pub const ADBD_MAINLINE_MODULE: &str = "com.google.android.adbd";

/// Package whose `versionName` is the Google Play system update date.
pub const MODULE_METADATA_PACKAGE: &str = "com.google.android.modulemetadata";

/// Lowest SDK level the AOSP bulletin lists as affected (Android 14).
const AFFECTED_SDK_MIN: u32 = 34;

/// Highest SDK level the AOSP bulletin lists as affected (Android 16).
const AFFECTED_SDK_MAX: u32 = 36;

#[derive(specta::Type, Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WirelessDebuggingRisk {
    /// The patch level is missing, malformed, or the build sits outside the
    /// advisory's stated Android range. Neither verdict is claimed.
    Unknown,
    /// Android 14-16 build whose patch level predates the fix and whose Play
    /// system update doesn't carry it either.
    AuthBypassUnpatched,
    /// Patch level is at or after the fix, or Google's adbd module arrived
    /// with a Play system update at or after it.
    Patched,
}

/// Whether `pm list packages --apex-only` lists Google's adbd module.
pub fn lists_adbd_mainline_module(pm_output: &str) -> bool {
    pm_output.lines().any(|line| {
        line.trim()
            .strip_prefix("package:")
            .and_then(|rest| rest.split_whitespace().next())
            == Some(ADBD_MAINLINE_MODULE)
    })
}

/// The Google Play system update date from
/// `dumpsys package com.google.android.modulemetadata`, as `YYYY-MM-DD`.
///
/// Only the installed package counts. The factory copy listed under
/// `Hidden system packages:` carries an older date and is never read.
pub fn play_system_update_date(dumpsys: &str) -> Option<String> {
    for line in dumpsys.lines() {
        let line = line.trim();
        if line.starts_with("Hidden system packages:") {
            return None;
        }
        if let Some(value) = line.strip_prefix("versionName=") {
            let date = value.get(..10)?;
            return parse_patch_date(date).map(|_| date.to_string());
        }
    }
    None
}

/// Lift an [`WirelessDebuggingRisk::AuthBypassUnpatched`] verdict when adbd
/// ships as Google's Mainline module and the Play system update is at or after
/// the fix. Every other verdict passes through untouched.
pub fn account_for_play_system_update(
    risk: WirelessDebuggingRisk,
    adbd_module_listed: bool,
    play_system_update: Option<&str>,
) -> WirelessDebuggingRisk {
    if risk != WirelessDebuggingRisk::AuthBypassUnpatched || !adbd_module_listed {
        return risk;
    }
    let floor = parse_patch_date(WIRELESS_AUTH_BYPASS_PATCH_FLOOR)
        .expect("the compiled-in patch floor is a valid YYYY-MM-DD date");
    match play_system_update.and_then(parse_patch_date) {
        Some(update) if update >= floor => WirelessDebuggingRisk::Patched,
        _ => risk,
    }
}

/// Classify a device from its `ro.build.version.security_patch` and
/// `ro.build.version.sdk` values.
pub fn classify_wireless_debugging_risk(
    security_patch: Option<&str>,
    sdk_level: Option<&str>,
) -> WirelessDebuggingRisk {
    let Some(patch) = security_patch.and_then(parse_patch_date) else {
        return WirelessDebuggingRisk::Unknown;
    };
    let floor = parse_patch_date(WIRELESS_AUTH_BYPASS_PATCH_FLOOR)
        .expect("the compiled-in patch floor is a valid YYYY-MM-DD date");
    if patch >= floor {
        return WirelessDebuggingRisk::Patched;
    }
    // Below the floor, but only Android 14-16 are listed as affected. An older
    // or newer build reports Unknown instead of a fabricated verdict.
    match sdk_level.and_then(|value| value.trim().parse::<u32>().ok()) {
        Some(sdk) if (AFFECTED_SDK_MIN..=AFFECTED_SDK_MAX).contains(&sdk) => {
            WirelessDebuggingRisk::AuthBypassUnpatched
        }
        _ => WirelessDebuggingRisk::Unknown,
    }
}

/// Parse a strict `YYYY-MM-DD` patch level into a comparable tuple.
///
/// OEMs ship malformed values here (empty strings, `unknown`, bare years), so
/// anything that is not an exact, in-range calendar date is rejected.
fn parse_patch_date(value: &str) -> Option<(u32, u32, u32)> {
    let trimmed = value.trim();
    let mut parts = trimmed.split('-');
    let year = parts.next()?;
    let month = parts.next()?;
    let day = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    if year.len() != 4 || month.len() != 2 || day.len() != 2 {
        return None;
    }
    let year: u32 = year.parse().ok()?;
    let month: u32 = month.parse().ok()?;
    let day: u32 = day.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    Some((year, month, day))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patch_levels_at_or_after_the_floor_are_patched() {
        for patch in ["2026-05-01", "2026-05-05", "2026-06-01", "2027-01-01"] {
            assert_eq!(
                classify_wireless_debugging_risk(Some(patch), Some("35")),
                WirelessDebuggingRisk::Patched,
                "{patch} should be patched",
            );
        }
    }

    #[test]
    fn affected_android_versions_below_the_floor_are_unpatched() {
        for sdk in ["34", "35", "36"] {
            assert_eq!(
                classify_wireless_debugging_risk(Some("2026-04-01"), Some(sdk)),
                WirelessDebuggingRisk::AuthBypassUnpatched,
                "sdk {sdk} should be flagged",
            );
        }
        assert_eq!(
            classify_wireless_debugging_risk(Some("2025-12-05"), Some("34")),
            WirelessDebuggingRisk::AuthBypassUnpatched,
        );
    }

    #[test]
    fn builds_outside_the_advisory_range_report_unknown() {
        // Android 13 and Android 17 are not listed as affected; an old patch
        // level on them must not be reported as this CVE.
        for sdk in ["33", "30", "37"] {
            assert_eq!(
                classify_wireless_debugging_risk(Some("2026-04-01"), Some(sdk)),
                WirelessDebuggingRisk::Unknown,
                "sdk {sdk} is outside the bulletin range",
            );
        }
    }

    #[test]
    fn absent_or_malformed_values_never_fabricate_a_verdict() {
        for patch in [
            None,
            Some(""),
            Some("   "),
            Some("unknown"),
            Some("2026"),
            Some("2026-05"),
            Some("2026-5-1"),
            Some("2026-13-01"),
            Some("2026-05-32"),
            Some("2026-05-01-1"),
            Some("not-a-date"),
        ] {
            assert_eq!(
                classify_wireless_debugging_risk(patch, Some("35")),
                WirelessDebuggingRisk::Unknown,
                "{patch:?} must be unknown",
            );
        }
        // A valid pre-floor patch with an unusable SDK is still unknown.
        assert_eq!(
            classify_wireless_debugging_risk(Some("2026-04-01"), None),
            WirelessDebuggingRisk::Unknown,
        );
        assert_eq!(
            classify_wireless_debugging_risk(Some("2026-04-01"), Some("banana")),
            WirelessDebuggingRisk::Unknown,
        );
    }

    /// Shape of a real `dumpsys package com.google.android.modulemetadata`
    /// (Galaxy S22, Android 16): the installed update first, the factory copy
    /// under `Hidden system packages:` after it.
    const MODULE_METADATA_DUMPSYS: &str = "\
Domain verification status:

Key Set Manager:
  [com.google.android.modulemetadata]
      Signing KeySets: 41

Packages:
  Package [com.google.android.modulemetadata] (91515f7):
    appId=10284
    codePath=/data/app/~~x==/com.google.android.modulemetadata-y==
    versionCode=371559000 minSdk=31 targetSdk=37
    minExtensionVersions=[]
    versionName=2026-07-01S+
    hiddenApiEnforcementPolicy=2

Hidden system packages:
  Package [com.google.android.modulemetadata] (942a9b3):
    appId=10284
    codePath=/product/app/com.google.android.modulemetadata
    versionCode=360768084 minSdk=31 targetSdk=36
    versionName=2025-07-01S+
";

    #[test]
    fn reads_the_installed_play_system_update_date() {
        assert_eq!(
            play_system_update_date(MODULE_METADATA_DUMPSYS).as_deref(),
            Some("2026-07-01"),
        );
        assert_eq!(
            play_system_update_date("Unable to find package: com.google.android.modulemetadata\n"),
            None,
        );
        assert_eq!(play_system_update_date("    versionName=S+\n"), None);
        // Only a factory copy left (no installed update block) is not read.
        let hidden_only =
            "Hidden system packages:\n  Package [x] (1):\n    versionName=2026-07-01S+\n";
        assert_eq!(play_system_update_date(hidden_only), None);
    }

    #[test]
    fn finds_googles_adbd_module_by_exact_name() {
        let listing = "\
package:com.google.android.adservices versionCode:370501000
package:com.google.android.adbd versionCode:370547060
package:com.google.android.art versionCode:370546020
";
        assert!(lists_adbd_mainline_module(listing));
        assert!(lists_adbd_mainline_module(
            "package:com.google.android.adbd\r\n"
        ));
        assert!(!lists_adbd_mainline_module("package:com.android.adbd\n"));
        assert!(!lists_adbd_mainline_module(
            "package:com.google.android.adbdx\n"
        ));
        assert!(!lists_adbd_mainline_module(""));
    }

    #[test]
    fn a_play_system_update_at_or_after_the_floor_lifts_the_warning() {
        let unpatched = classify_wireless_debugging_risk(Some("2026-04-01"), Some("35"));
        assert_eq!(unpatched, WirelessDebuggingRisk::AuthBypassUnpatched);
        for update in ["2026-05-01", "2026-07-01"] {
            assert_eq!(
                account_for_play_system_update(unpatched, true, Some(update)),
                WirelessDebuggingRisk::Patched,
                "{update} carries the adbd fix",
            );
        }
    }

    #[test]
    fn the_warning_stays_without_both_mainline_signals() {
        let unpatched = WirelessDebuggingRisk::AuthBypassUnpatched;
        // Older update, unreadable update, or no Google adbd module.
        assert_eq!(
            account_for_play_system_update(unpatched, true, Some("2026-04-01")),
            unpatched
        );
        assert_eq!(
            account_for_play_system_update(unpatched, true, None),
            unpatched
        );
        assert_eq!(
            account_for_play_system_update(unpatched, true, Some("2026-05")),
            unpatched
        );
        assert_eq!(
            account_for_play_system_update(unpatched, false, Some("2026-07-01")),
            unpatched
        );
        // Other verdicts pass through untouched.
        for risk in [
            WirelessDebuggingRisk::Unknown,
            WirelessDebuggingRisk::Patched,
        ] {
            assert_eq!(
                account_for_play_system_update(risk, true, Some("2026-07-01")),
                risk
            );
        }
    }

    #[test]
    fn surrounding_whitespace_is_tolerated() {
        assert_eq!(
            classify_wireless_debugging_risk(Some(" 2026-06-01 "), Some(" 35 ")),
            WirelessDebuggingRisk::Patched,
        );
    }
}
