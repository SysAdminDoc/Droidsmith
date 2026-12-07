//! Droidsmith-managed USB backend override for the adb server (R-093).
//!
//! Platform-tools 37.0.1 changed the default USB backend (libadbusb on
//! Windows, legacy on macOS and Linux), and one environment variable switches
//! it back (`version_policy::usb_backend_expectation`). The server reads that
//! variable only when it starts, so the override goes on every child process
//! Droidsmith spawns (`process_tree::configure`): whichever adb call starts
//! the server next, scrcpy's and gnirehtet's included, starts it on the same
//! backend. The choice persists per host in [`PREFERENCE_FILE`] under the app
//! data directory, not in the exportable settings store.

use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::process::Command;
use std::sync::RwLock;

use serde::{Deserialize, Serialize};

/// File in the app data directory holding the override.
pub const PREFERENCE_FILE: &str = "adb-usb-backend.json";

const PREFERENCE_SCHEMA: u32 = 1;

/// The only assignments the override may make. A tampered preference file
/// can't use it to inject any other variable into adb's environment.
const ALLOWED: [(&str, &str); 2] = [("ADB_USB_LEGACY", "1"), ("ADB_LIBUSB", "1")];

#[derive(specta::Type, Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsbBackendOverride {
    pub variable: String,
    pub value: String,
}

impl UsbBackendOverride {
    pub fn new(variable: &str, value: &str) -> Option<Self> {
        Self {
            variable: variable.to_string(),
            value: value.to_string(),
        }
        .validated()
    }

    fn validated(self) -> Option<Self> {
        ALLOWED
            .iter()
            .any(|(variable, value)| *variable == self.variable && *value == self.value)
            .then_some(self)
    }

    /// `VARIABLE=value`, as shown in the review and the operation record.
    pub fn assignment(&self) -> String {
        format!("{}={}", self.variable, self.value)
    }
}

static ACTIVE: RwLock<Option<UsbBackendOverride>> = RwLock::new(None);

/// The override every spawned child currently gets, if any.
pub fn active() -> Option<UsbBackendOverride> {
    match ACTIVE.read() {
        Ok(guard) => guard.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    }
}

pub fn set_active(value: Option<UsbBackendOverride>) {
    match ACTIVE.write() {
        Ok(mut guard) => *guard = value,
        Err(poisoned) => *poisoned.into_inner() = value,
    }
}

/// Put the active override on a child about to be spawned.
pub fn apply(command: &mut Command) {
    apply_override(command, active().as_ref());
}

fn apply_override(command: &mut Command, value: Option<&UsbBackendOverride>) {
    if let Some(value) = value {
        command.env(&value.variable, &value.value);
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct Preference {
    schema_version: u32,
    usb_override: Option<UsbBackendOverride>,
}

/// Read the saved override. A missing, unreadable, newer-schema or tampered
/// file means no override: adb then runs on its own default.
pub fn load(path: &Path) -> Option<UsbBackendOverride> {
    let text = fs::read_to_string(path).ok()?;
    let preference: Preference = serde_json::from_str(&text).ok()?;
    if preference.schema_version != PREFERENCE_SCHEMA {
        return None;
    }
    preference.usb_override?.validated()
}

/// Save the override (or its removal) through a temp file and a rename, so a
/// crash mid-write leaves the previous choice in place.
pub fn save(path: &Path, value: Option<&UsbBackendOverride>) -> io::Result<()> {
    let preference = Preference {
        schema_version: PREFERENCE_SCHEMA,
        usb_override: value.cloned(),
    };
    let text = serde_json::to_string_pretty(&preference).map_err(io::Error::other)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temp = path.with_extension("json.tmp");
    {
        let mut file = fs::File::create(&temp)?;
        file.write_all(text.as_bytes())?;
        file.write_all(b"\n")?;
        file.sync_all()?;
    }
    fs::rename(&temp, path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;
    use std::path::PathBuf;

    fn scratch() -> PathBuf {
        std::env::temp_dir().join(format!("usb-backend-{}", uuid::Uuid::new_v4()))
    }

    fn env_of<'a>(command: &'a Command, name: &str) -> Option<Option<&'a OsStr>> {
        command
            .get_envs()
            .find(|(key, _)| *key == OsStr::new(name))
            .map(|(_, value)| value)
    }

    #[test]
    fn only_the_two_backend_switches_are_accepted() {
        assert!(UsbBackendOverride::new("ADB_USB_LEGACY", "1").is_some());
        assert!(UsbBackendOverride::new("ADB_LIBUSB", "1").is_some());
        assert!(UsbBackendOverride::new("ADB_LIBUSB", "0").is_none());
        assert!(UsbBackendOverride::new("PATH", "C:/evil").is_none());
        assert!(UsbBackendOverride::new("ADB_USB_LEGACY", "1 && calc").is_none());
    }

    #[test]
    fn the_override_lands_in_the_child_environment() {
        let value = UsbBackendOverride::new("ADB_USB_LEGACY", "1").unwrap();
        let mut command = Command::new("adb");
        apply_override(&mut command, Some(&value));
        assert_eq!(
            env_of(&command, "ADB_USB_LEGACY"),
            Some(Some(OsStr::new("1")))
        );
        assert_eq!(value.assignment(), "ADB_USB_LEGACY=1");

        let mut untouched = Command::new("adb");
        apply_override(&mut untouched, None);
        assert_eq!(untouched.get_envs().count(), 0);
    }

    #[test]
    fn a_saved_override_survives_a_restart_and_can_be_cleared() {
        let dir = scratch();
        let path = dir.join(PREFERENCE_FILE);
        assert_eq!(load(&path), None);

        let value = UsbBackendOverride::new("ADB_LIBUSB", "1").unwrap();
        save(&path, Some(&value)).unwrap();
        assert_eq!(load(&path), Some(value));
        assert!(!path.with_extension("json.tmp").exists());

        save(&path, None).unwrap();
        assert_eq!(load(&path), None);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn tampered_or_unknown_files_mean_no_override() {
        let dir = scratch();
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(PREFERENCE_FILE);
        for text in [
            "not json",
            r#"{"schema_version":1,"usb_override":{"variable":"PATH","value":"x"}}"#,
            r#"{"schema_version":2,"usb_override":{"variable":"ADB_LIBUSB","value":"1"}}"#,
            r#"{"schema_version":1,"usb_override":null}"#,
        ] {
            fs::write(&path, text).unwrap();
            assert_eq!(load(&path), None, "{text}");
        }
        let _ = fs::remove_dir_all(dir);
    }
}
