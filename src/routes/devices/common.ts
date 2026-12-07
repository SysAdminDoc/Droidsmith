// Shared local types for the Devices route and its extracted sub-panels
// (IMP-67, IMP-72). Kept separate so the god-file split does not duplicate them.

import {
  summarizeState,
  type AdbRecoveryResult,
  type DeviceInfo,
  type DeviceTarget,
  type SerializedDeviceState,
} from "../../lib/tauri";

export type StatusTone = "neutral" | "success" | "danger";
export type StatusMessage = { text: string; tone: StatusTone } | null;

/** Selected-device detail lifecycle (device info query). */
export type DetailState =
  | { kind: "idle" }
  | { kind: "loading"; target: DeviceTarget }
  | { kind: "ok"; info: DeviceInfo; target: DeviceTarget }
  | { kind: "error"; target: DeviceTarget; message: string };

/** ADB server recovery lifecycle for the recovery dialog. */
export type RecoveryState =
  | { kind: "idle" }
  | { kind: "running"; status: string }
  | { kind: "done"; result: AdbRecoveryResult }
  | { kind: "error"; message: string };

/** What the restart dialog reviews: a plain recovery, or a USB backend
 * switch (R-093) to the override (`enabled`) or back to adb's default. */
export type RecoveryMode =
  | { kind: "recover" }
  | { kind: "usb_backend"; enabled: boolean };

export function statusToneClass(tone: StatusTone): string {
  if (tone === "success") return "text-emerald-200";
  if (tone === "danger") return "text-red-200";
  return "text-anvil-300";
}

export function formatKb(kb: number): string {
  if (kb >= 1048576) return `${(kb / 1048576).toFixed(1)} GB`;
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB`;
  return `${kb} KB`;
}

/** Title-cased device state label for the connected-device table. */
export function formatStateLabel(state: SerializedDeviceState): string {
  const label = summarizeState(state);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Badge tone for a device state (used by the connected-device table). */
export function deviceStateTone(
  state: SerializedDeviceState,
): "neutral" | "info" | "success" | "warning" | "danger" {
  if (typeof state !== "string") {
    return "neutral";
  }

  if (state === "device") {
    return "success";
  }

  if (
    state === "bootloader" ||
    state === "recovery" ||
    state === "rescue" ||
    state === "sideload"
  ) {
    return "info";
  }

  if (
    state === "authorizing" ||
    state === "connecting" ||
    state === "detached" ||
    state === "offline" ||
    state === "unauthorized"
  ) {
    return "warning";
  }

  if (state === "no_permissions") {
    return "danger";
  }

  return "neutral";
}

/** Localized explanation key for each non-actionable structured ADB state. */
export function deviceStateHelpKey(
  state: SerializedDeviceState,
): `devices.stateHelp.${string}` | null {
  if (state === "device") return null;
  if (typeof state !== "string") return "devices.stateHelp.other";
  return `devices.stateHelp.${state}`;
}

/**
 * Human-readable link speed for ADB's megabits-per-second proto fields.
 * Zero is what adb sends when it could not measure the link, so it has no
 * label.
 */
export function formatLinkSpeed(megabitsPerSecond: number): string | null {
  if (!(megabitsPerSecond > 0)) return null;
  if (megabitsPerSecond >= 1_000) {
    const gigabits = megabitsPerSecond / 1_000;
    return `${Number.isInteger(gigabits) ? gigabits : gigabits.toFixed(1)} Gbps`;
  }
  return `${megabitsPerSecond} Mbps`;
}

export function formatBytes(bytes: number | null, unknown: string): string {
  if (bytes == null) return unknown;
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(1)} GB`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/**
 * Resolve an app package to force-stop from a process name, or null when the
 * row is a native/kernel process that `am force-stop` cannot target (R-090).
 * App processes report their package (optionally with a `:private` suffix);
 * native binaries, kernel threads, and daemons (paths, no dot, or a slash) are
 * skipped.
 */
export function appProcessPackage(name: string): string | null {
  const base = name.split(":")[0]?.trim() ?? "";
  const isPackage = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(
    base,
  );
  return isPackage ? base : null;
}
