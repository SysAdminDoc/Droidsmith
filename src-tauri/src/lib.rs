/// `adb` is `pub` so the `droidsmith-cli` binary (which links against
/// this crate as `droidsmith_lib`) can reach the transport and action
/// types. The Tauri runtime still goes through `crate::adb`.
pub mod adb;
mod apk_analysis;
mod apk_metadata;
mod apk_signing;
mod backup;
mod bugreport;
mod captured_tail;
mod command_registry;
mod commands;
pub mod contribution_schema;
pub mod device_identity;
mod diagnostics;
pub mod fleet;
/// Public for the `droidsmith-cli` binary: it both writes fleet run reports
/// and resumes from them via `run --retry-from`.
pub mod fleet_report;
mod fs_util;
mod gnirehtet;
mod host_diagnostics;
mod host_path;
mod install;
pub mod journal;
pub mod mcp;
pub mod operations;
/// `packs` is `pub` so the `droidsmith-pack-lint` binary (which links
/// against this crate as `droidsmith_lib`) can reach the loader + lint
/// types. Tauri-internal callers go through `crate::packs` as usual.
pub mod packs;
mod perfetto;
mod process_capture;
mod process_tree;
pub mod profile;
/// Public for the CLI, which lints and resolves schema-v3 filter predicates.
pub mod profile_filter;
/// Public for the read-only schema-lint binary; runtime callers still use the
/// same bounded loader and validation path.
pub mod quirks;
pub mod recovery_baseline;
mod remote_files;
mod scrcpy;
mod scrcpy_policy;
pub mod settings;
mod support_bundle;
pub mod time;
pub mod upgrade;

use commands::{
    analyze_apk, apply_action, apply_action_batch, apply_device_control,
    apply_remote_file_mutation, apply_settings_import, assess_uninstall_recovery, backup_package,
    cancel_operation, capture_bugreport, capture_layout, capture_perfetto_trace, connect_wireless,
    disconnect_device, explain_failure, explain_package_hazards, export_device_pack,
    export_package_apks, export_recovery_baseline, export_settings, extract_apk, fastboot_getvar,
    find_gnirehtet_session, forget_wireless_endpoint, get_app_memory_limit, get_device_info,
    get_package_action_capabilities, get_package_metadata, get_settings_mirror_preset,
    gnirehtet_session_status, grant_dropped_path, has_settings_import_backup, heartbeat,
    import_pack, initialize_settings, inspect_fleet_report, inspect_profile,
    inspect_recovery_baseline, install_apk, journal_list, journal_undo, journal_undo_batch,
    launch_scrcpy, list_device_settings, list_devices, list_dropbox_entries, list_fastboot_devices,
    list_logcat_queries, list_network_connections, list_packages, list_packs, list_permissions,
    list_process_exit_history, list_processes, list_remote_files, list_running_services,
    list_users, list_wireless_debugging_risks, list_wireless_history, list_wireless_services,
    locate_fastboot, locate_gnirehtet, locate_scrcpy, observe_device_fingerprint,
    open_artifact_with, open_repository, pair_wireless, perfetto_capabilities, plan_action,
    plan_action_batch, plan_pack, plan_remote_file_mutation, plan_shell_action,
    preflight_package_backup, preview_diagnostics, preview_settings_import, pull_file, push_file,
    put_device_setting, read_dropbox_entry, recover_adb, remove_imported_pack, reset_settings,
    reset_settings_mirror_preset, restore_settings_import_backup, reveal_diagnostics_directory,
    reveal_in_folder, run_host_doctor, run_profile_fleet, save_diagnostics, save_layout_export,
    save_logcat_export, save_logcat_queries, save_profile, scrcpy_capabilities,
    scrcpy_session_status, select_host_path, set_permission, set_settings_language,
    set_settings_mirror_preset, set_wireless_auto_reconnect, shell_run, start_gnirehtet,
    stop_gnirehtet, stop_scrcpy, stream_logcat, switch_adb_usb_backend, take_screenshot,
    watch_devices, wipe_diagnostics,
};

// The CLI links the same validated pack planner as the GUI command. Keep the
// AppHandle-bound resource loader private while exposing only this device-side
// planning boundary and its data types.
pub use commands::{
    plan_pack_for_device, CommandError, PackActionOverride, PackPlanOptions, PlannedPack,
};

fn ipc_builder() -> tauri_specta::Builder<tauri::Wry> {
    macro_rules! collect_registered_commands {
        ($($command:ident),* $(,)?) => {
            tauri_specta::collect_commands![$($command),*]
        };
    }

    tauri_specta::Builder::<tauri::Wry>::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(command_registry::droidsmith_commands!(
            collect_registered_commands
        ))
}

fn typescript_exporter() -> specta_typescript::Typescript {
    // Droidsmith's u64 wire values are bounded counters, timestamps, and
    // artifact sizes well below JavaScript's safe-integer ceiling. Preserve
    // the existing JSON/TypeScript number contract explicitly.
    specta_typescript::Typescript::default().bigint(specta_typescript::BigIntExportBehavior::Number)
}

pub fn export_typescript_bindings(path: &std::path::Path) -> Result<(), String> {
    let raw = ipc_builder()
        .export_str(typescript_exporter())
        .map_err(|error| error.to_string())?;
    let bindings = normalize_compatible_specta_output(raw)?;
    std::fs::write(path, bindings).map_err(|error| error.to_string())
}

fn normalize_compatible_specta_output(raw: String) -> Result<String, String> {
    // Normalize two exporter bugs on the pinned tauri-specta rc.21 line:
    // reserved command parameters and unused event scaffolding for zero events.
    // The pin is a bindings-stability decision, not an MSRV one - see the
    // rationale on the specta dependencies in Cargo.toml.
    let types_marker = "/** user-defined types **/";
    let globals_marker = "/** tauri-specta globals **/";
    let types_at = raw
        .find(types_marker)
        .ok_or_else(|| "generated bindings are missing the types marker".to_string())?;
    let globals_at = raw
        .find(globals_marker)
        .ok_or_else(|| "generated bindings are missing the globals marker".to_string())?;
    // Tauri reads every command argument by its lowerCamelCase name (the
    // `#[tauri::command]` default), and that is the key tauri-specta already
    // emits. Leave those keys alone: sending the Rust identifier instead
    // (`operation_id`) makes the desktop runtime refuse the call with
    // "missing required key operationId". The one rewrite is `package`, a
    // reserved word in strict-mode TypeScript, which keeps its wire key and
    // gets a legal parameter name.
    let commands = raw[..types_at]
        .replace(" package: string", " packageName: string")
        .replace(", package, ", ", package: packageName, ")
        .replace(", package }", ", package: packageName }");
    let types = raw[types_at..globals_at].replace("export type TAURI_CHANNEL<TSend> = null\n", "");
    Ok(format!(
        "{commands}{types}{globals_marker}\n\nimport {{ invoke as TAURI_INVOKE, Channel as TAURI_CHANNEL }} from \"@tauri-apps/api/core\";\n"
    ))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Hook panics into a file log before we touch the Tauri runtime, so a
    // panic during Tauri init still leaves a forensic trail.
    let log_dir = diagnostics::fallback_log_dir();
    diagnostics::install_panic_hook(log_dir.clone());

    let ipc = ipc_builder();
    let builder = tauri::Builder::default()
        .manage(host_path::PathGrantStore::default())
        // Single-instance must be the FIRST plugin registered (Tauri
        // requirement). A second launch focuses the existing window and
        // exits instead of spawning a rival adb server.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            use tauri::Manager;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        // Remembers the main window's size, position and maximized state
        // between launches. Visibility is left out so a window saved while
        // hidden can't come back invisible; positions on a monitor that's
        // gone are dropped by the plugin.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .setup(|app| {
            // Load the saved USB backend override (R-093) before the renderer
            // can start any adb call, so a server started later uses it.
            use tauri::Manager;
            if let Ok(dir) = app.path().app_data_dir() {
                adb::usb_backend::set_active(adb::usb_backend::load(
                    &dir.join(adb::usb_backend::PREFERENCE_FILE),
                ));
            }
            Ok(())
        })
        .invoke_handler(ipc.invoke_handler());

    let context = tauri::generate_context!();
    match builder.build(context) {
        Ok(app) => app.run(|_app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                // process_tree::configure detaches supervised children from
                // the app's lifetime, so a plain window close would orphan a
                // live scrcpy mirror or gnirehtet relay (the latter keeps the
                // device reverse-tethered and blocks the relay port, so the
                // next launch fails with RelayFailed and no way to recover).
                scrcpy::terminate_all();
                gnirehtet::terminate_all();
            }
        }),
        Err(e) => {
            // Builder errors do NOT trigger the panic hook (it returns Err
            // not panics), so we must explicitly record them — otherwise the
            // dialog's "a crash log was written" claim is a lie.
            let message = format!("{e}");
            diagnostics::log_fatal(&log_dir, "tauri-builder", &message);
            diagnostics::fatal_dialog(
                "Droidsmith failed to start",
                &format!(
                    "{message}\n\nA crash log was written to:\n{}",
                    log_dir.display()
                ),
            );
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod binding_tests {
    use super::*;

    #[test]
    fn compatible_export_normalization_keeps_tauri_argument_keys() {
        let raw = r#"export const commands = {
  async getPackageMetadata(target: DeviceTarget, package: string, operationId: string) {
    return await TAURI_INVOKE("get_package_metadata", { target, package, operationId });
  },
  async cancelOperation(operationId: string) {
    return await TAURI_INVOKE("cancel_operation", { operationId });
  }
};
/** user-defined types **/
export type TAURI_CHANNEL<TSend> = null
/** tauri-specta globals **/
unused
"#
        .to_string();
        let actual = normalize_compatible_specta_output(raw).unwrap();
        assert!(!actual.contains("package: string"));
        assert!(actual.contains("packageName: string"));
        assert!(actual.contains("{ target, package: packageName, operationId }"));
        assert!(actual.contains("{ operationId }"));
        assert!(!actual.contains("operation_id"));
        assert!(!actual.contains("export type TAURI_CHANNEL"));
    }
}
