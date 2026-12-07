//! Find the `adb` binary on this machine and probe its version.
//!
//! The resolver is intentionally I/O-light and side-effect-free apart from
//! the version probe (a single child process with a hard 2s wall clock).
//! The result is cached so a `heartbeat` storm doesn't spawn a fresh
//! `adb version` every call. Only a probe that reported nothing is tried
//! again, a few times, because a slow first start must not leave the app
//! saying "version not reported" for the rest of the session.
//!
//! Module boundary: this file owns _only_ resolution and probing. Actual
//! ADB operations (device listing, shell, install/uninstall) land with
//! R-011 in a `transport::` submodule; the trait will accept a resolved
//! `AdbResolution` so we can stub it for tests without spawning real
//! children.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;

/// Result of resolving the `adb` binary on this machine.
#[derive(specta::Type, Debug, Serialize, Clone)]
pub struct AdbResolution {
    pub path: Option<String>,
    pub source: ResolveSource,
    pub version: Option<String>,
    pub compatibility: super::version_policy::PlatformToolsAssessment,
}

#[derive(specta::Type, Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[allow(dead_code)] // `Bundled` is reserved for R-010 once bundle wiring lands.
pub enum ResolveSource {
    /// Found on the user's `PATH`.
    Path,
    /// Found via the `ANDROID_HOME` or `ANDROID_SDK_ROOT` env var.
    AndroidHome,
    /// Found at a platform-default Android Studio install location.
    AndroidStudio,
    /// Found at a Homebrew prefix on macOS.
    Homebrew,
    /// Found at a common Linux distro install location.
    DistroPackage,
    /// Bundled with Droidsmith. Reserved for the release pipeline once
    /// `bundle.externalBin` and resolver wiring are in place.
    Bundled,
    /// Not found anywhere we know to look.
    NotFound,
}

/// Inputs to `candidate_paths`. Pulling these out of `locate_adb` lets us
/// unit-test the path-building rules without mutating process-global env
/// state — which previously broke `cargo test` parallelism.
#[derive(Debug, Default, Clone)]
pub struct ResolverEnv {
    pub android_home: Option<PathBuf>,
    pub android_sdk_root: Option<PathBuf>,
    pub home: Option<PathBuf>,
}

impl ResolverEnv {
    /// Snapshot the real environment.
    pub fn from_os() -> Self {
        Self {
            android_home: read_env_path("ANDROID_HOME"),
            android_sdk_root: read_env_path("ANDROID_SDK_ROOT"),
            home: std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(PathBuf::from),
        }
    }
}

/// Read an env var, returning `None` if unset _or_ empty (Windows happily
/// returns `Some("")` for `set X=`).
fn read_env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).and_then(|s| {
        if s.is_empty() {
            None
        } else {
            Some(PathBuf::from(s))
        }
    })
}

/// A version probe that reported nothing is tried again this often.
const VERSION_RETRY_INTERVAL: Duration = Duration::from_secs(5);
/// Retries stop here, so an adb that never answers costs a bounded wait.
const VERSION_RETRY_LIMIT: u8 = 5;

struct ResolutionCache {
    resolution: AdbResolution,
    version_retries: u8,
    version_probed_at: Instant,
}

static CACHE: Mutex<Option<ResolutionCache>> = Mutex::new(None);

/// Search for `adb` on this machine. Order:
/// 1. `$PATH` (most specific to the user)
/// 2. `$ANDROID_HOME/platform-tools/adb[.exe]`
/// 3. `$ANDROID_SDK_ROOT/platform-tools/adb[.exe]`
/// 4. Platform-default Android Studio install paths
/// 5. Homebrew prefix on macOS
/// 6. Common Linux distro packages
///
/// Bundled platform-tools resolution is intentionally not active yet;
/// `bundle.externalBin` and resolver wiring land together in R-010.
///
/// The path is cached for the process lifetime. A version probe that came
/// back empty is repeated on later calls (see `VERSION_RETRY_INTERVAL`).
pub fn locate_adb() -> AdbResolution {
    let mut cache = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    cached_resolution(
        &mut cache,
        Instant::now(),
        || resolve(&ResolverEnv::from_os()),
        probe_version,
    )
}

/// The caching rule behind `locate_adb`, with the clock, the resolver and the
/// version probe passed in so tests never spawn a child process.
fn cached_resolution(
    cache: &mut Option<ResolutionCache>,
    now: Instant,
    resolve: impl FnOnce() -> AdbResolution,
    probe: impl FnOnce(&Path) -> Option<String>,
) -> AdbResolution {
    let entry = cache.get_or_insert_with(|| ResolutionCache {
        resolution: resolve(),
        version_retries: 0,
        version_probed_at: now,
    });
    let retry_due = entry.resolution.version.is_none()
        && entry.version_retries < VERSION_RETRY_LIMIT
        && now.saturating_duration_since(entry.version_probed_at) >= VERSION_RETRY_INTERVAL;
    if retry_due {
        if let Some(path) = entry.resolution.path.clone() {
            entry.version_retries += 1;
            entry.version_probed_at = now;
            if let Some(version) = probe(Path::new(&path)) {
                entry.resolution.compatibility = super::version_policy::assess(Some(&version));
                entry.resolution.version = Some(version);
            }
        }
    }
    entry.resolution.clone()
}

// Note: tests bypass the cache and call `resolve` or `cached_resolution`
// directly, so they're process-local and parallel-safe.

/// Resolve in terms of an explicit `ResolverEnv`. Pure, no global state.
/// Public for tests and for any future caller (e.g. CLI) that wants to
/// supply its own env without touching `OnceLock`.
pub fn resolve(env: &ResolverEnv) -> AdbResolution {
    // 1. PATH
    if let Ok(p) = which::which("adb") {
        return finalize(p, ResolveSource::Path);
    }

    // 2..6. candidate paths
    for (path, source) in candidate_paths(env) {
        if path.is_file() {
            return finalize(path, source);
        }
    }

    AdbResolution {
        path: None,
        source: ResolveSource::NotFound,
        version: None,
        compatibility: super::version_policy::assess(None),
    }
}

fn finalize(path: PathBuf, source: ResolveSource) -> AdbResolution {
    let version = probe_version(&path);
    let compatibility = super::version_policy::assess(version.as_deref());
    AdbResolution {
        path: Some(path.display().to_string()),
        source,
        version,
        compatibility,
    }
}

/// Pure path-building. No I/O. Order matches the doc comment on
/// `locate_adb` minus the `$PATH` step which is handled separately.
fn candidate_paths(env: &ResolverEnv) -> Vec<(PathBuf, ResolveSource)> {
    let mut out = Vec::new();
    let exe = if cfg!(windows) { "adb.exe" } else { "adb" };

    for root in [env.android_home.as_ref(), env.android_sdk_root.as_ref()]
        .into_iter()
        .flatten()
    {
        out.push((
            root.join("platform-tools").join(exe),
            ResolveSource::AndroidHome,
        ));
    }

    if let Some(home) = env.home.as_ref() {
        // Android Studio default install locations
        let studio_subpath = if cfg!(windows) {
            "AppData/Local/Android/Sdk/platform-tools/adb.exe"
        } else if cfg!(target_os = "macos") {
            "Library/Android/sdk/platform-tools/adb"
        } else {
            "Android/Sdk/platform-tools/adb"
        };
        out.push((home.join(studio_subpath), ResolveSource::AndroidStudio));
    }

    // macOS Homebrew (both Intel and Apple Silicon prefixes)
    if cfg!(target_os = "macos") {
        out.push((
            PathBuf::from("/opt/homebrew/bin/adb"),
            ResolveSource::Homebrew,
        ));
        out.push((PathBuf::from("/usr/local/bin/adb"), ResolveSource::Homebrew));
    }

    // Distro packages (Linux only)
    if cfg!(target_os = "linux") {
        for p in [
            "/usr/lib/android-sdk/platform-tools/adb",
            "/usr/local/bin/adb",
            "/usr/bin/adb",
            "/opt/android-sdk/platform-tools/adb",
        ] {
            out.push((PathBuf::from(p), ResolveSource::DistroPackage));
        }
    }

    out
}

/// Run `<adb> version` with a 2s wall-clock timeout. Returns the first
/// line of stdout trimmed, or `None` on any failure.
///
/// Output is drained concurrently under the shared subprocess byte budget.
fn probe_version(path: &Path) -> Option<String> {
    let mut command = Command::new(path);
    command.arg("version");
    let timeout = Duration::from_secs(2);
    let output = crate::process_capture::run(
        &mut command,
        timeout,
        crate::process_capture::CaptureLimits::default(),
    )
    .ok()?;
    match output.termination {
        crate::process_capture::CaptureTermination::Exited(status) if status.success() => {}
        _ => return None,
    }
    let text = String::from_utf8_lossy(&output.stdout);
    // `adb version` starts with the stable protocol version (`1.0.41`) and
    // reports the actionable Platform Tools release on the following
    // `Version 37.0.0-...` line. Prefer that release for health guidance.
    let line = text
        .lines()
        .map(str::trim)
        .find_map(|line| line.strip_prefix("Version "))
        .or_else(|| text.lines().next().map(str::trim))?;
    if line.is_empty() {
        None
    } else {
        Some(line.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locate_returns_a_resolution_regardless_of_environment() {
        let env = ResolverEnv::default();
        let r = resolve(&env);
        match r.source {
            ResolveSource::NotFound => assert!(r.path.is_none()),
            _ => assert!(r.path.is_some()),
        }
    }

    fn found_without_a_version() -> AdbResolution {
        AdbResolution {
            path: Some("/fake/adb".to_string()),
            source: ResolveSource::Path,
            version: None,
            compatibility: crate::adb::version_policy::assess(None),
        }
    }

    #[test]
    fn a_missed_version_probe_is_retried_instead_of_cached_for_the_session() {
        use crate::adb::version_policy::PlatformToolsReason;

        let start = Instant::now();
        let mut cache = None;
        let first = cached_resolution(&mut cache, start, found_without_a_version, |_| {
            panic!("the first call resolves, it does not probe again")
        });
        assert_eq!(first.version, None);
        assert_eq!(first.compatibility.reason, PlatformToolsReason::NoVersion);

        let early = cached_resolution(
            &mut cache,
            start + Duration::from_secs(1),
            || panic!("resolved twice"),
            |_| panic!("probed again before the retry interval"),
        );
        assert_eq!(early.version, None);

        // Second line of a real `adb version` from Platform Tools 37.0.1.
        let later = cached_resolution(
            &mut cache,
            start + VERSION_RETRY_INTERVAL,
            || panic!("resolved twice"),
            |path| {
                assert_eq!(path, Path::new("/fake/adb"));
                Some("37.0.1-15733141".to_string())
            },
        );
        assert_eq!(later.version.as_deref(), Some("37.0.1-15733141"));
        assert_ne!(later.compatibility.reason, PlatformToolsReason::NoVersion);

        let settled = cached_resolution(
            &mut cache,
            start + Duration::from_secs(3600),
            || panic!("resolved twice"),
            |_| panic!("probed a version that is already known"),
        );
        assert_eq!(settled.version.as_deref(), Some("37.0.1-15733141"));
    }

    #[test]
    fn version_retries_stop_at_the_limit() {
        let start = Instant::now();
        let mut cache = None;
        cached_resolution(&mut cache, start, found_without_a_version, |_| None);
        let mut probes = 0_u32;
        for step in 1..=20_u32 {
            let resolution = cached_resolution(
                &mut cache,
                start + VERSION_RETRY_INTERVAL * step,
                || panic!("resolved twice"),
                |_| {
                    probes += 1;
                    None
                },
            );
            assert_eq!(resolution.version, None);
        }
        assert_eq!(probes, u32::from(VERSION_RETRY_LIMIT));
    }

    #[test]
    fn a_missing_adb_is_never_probed_for_a_version() {
        let start = Instant::now();
        let mut cache = None;
        let missing = || AdbResolution {
            path: None,
            source: ResolveSource::NotFound,
            version: None,
            compatibility: crate::adb::version_policy::assess(None),
        };
        cached_resolution(&mut cache, start, missing, |_| None);
        let later = cached_resolution(
            &mut cache,
            start + VERSION_RETRY_INTERVAL * 3,
            || panic!("resolved twice"),
            |_| panic!("there is no adb to ask"),
        );
        assert!(later.path.is_none());
    }

    #[test]
    fn candidate_paths_honours_android_home() {
        let env = ResolverEnv {
            android_home: Some(PathBuf::from("/fake/sdk")),
            ..ResolverEnv::default()
        };
        let cs = candidate_paths(&env);
        assert!(cs.iter().any(|(p, src)| {
            p.to_string_lossy()
                .replace('\\', "/")
                .contains("/fake/sdk/platform-tools/")
                && *src == ResolveSource::AndroidHome
        }));
    }

    #[test]
    fn candidate_paths_honours_android_sdk_root() {
        let env = ResolverEnv {
            android_sdk_root: Some(PathBuf::from("/sdk-root")),
            ..ResolverEnv::default()
        };
        let cs = candidate_paths(&env);
        assert!(cs.iter().any(|(p, src)| {
            p.to_string_lossy()
                .replace('\\', "/")
                .contains("/sdk-root/platform-tools/")
                && *src == ResolveSource::AndroidHome
        }));
    }

    #[test]
    fn candidate_paths_skips_empty_env_vars() {
        // `read_env_path` returns None for empty strings; if it ever
        // changed to return Some(""), we'd push "/platform-tools/adb"
        // here. This test guards the public contract.
        let env = ResolverEnv {
            android_home: None,
            android_sdk_root: None,
            home: None,
        };
        let cs = candidate_paths(&env);
        for (p, _) in &cs {
            let s = p.to_string_lossy();
            assert!(
                !s.starts_with("/platform-tools"),
                "expected no bare /platform-tools entry, got {s}"
            );
        }
    }

    #[test]
    fn read_env_path_returns_none_for_empty() {
        // SAFETY: this test mutates process-global env. We restore
        // immediately. cargo test runs tests in parallel within a
        // binary, but only ONE test touches DROIDSMITH_TEST_ENV — so
        // there's no race.
        std::env::set_var("DROIDSMITH_TEST_ENV", "");
        assert!(read_env_path("DROIDSMITH_TEST_ENV").is_none());
        std::env::remove_var("DROIDSMITH_TEST_ENV");

        std::env::set_var("DROIDSMITH_TEST_ENV", "/x");
        assert_eq!(
            read_env_path("DROIDSMITH_TEST_ENV"),
            Some(PathBuf::from("/x"))
        );
        std::env::remove_var("DROIDSMITH_TEST_ENV");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_candidates_include_homebrew_prefixes() {
        let env = ResolverEnv::default();
        let cs = candidate_paths(&env);
        let has_apple_silicon = cs.iter().any(|(p, src)| {
            p == &PathBuf::from("/opt/homebrew/bin/adb") && *src == ResolveSource::Homebrew
        });
        let has_intel = cs.iter().any(|(p, src)| {
            p == &PathBuf::from("/usr/local/bin/adb") && *src == ResolveSource::Homebrew
        });
        assert!(has_apple_silicon, "Homebrew apple-silicon path missing");
        assert!(has_intel, "Homebrew intel path missing");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_candidates_include_distro_paths() {
        let env = ResolverEnv::default();
        let cs = candidate_paths(&env);
        assert!(cs
            .iter()
            .any(|(p, src)| p == &PathBuf::from("/usr/bin/adb")
                && *src == ResolveSource::DistroPackage));
    }
}
