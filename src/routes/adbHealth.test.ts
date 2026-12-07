import { describe, expect, it } from "vitest";

import type { AdbHealth, AdbRecoveryResult } from "../lib/tauri";
import { formatAdbDiagnostics, usbBackendSwitchCommands } from "./adbHealth";

const health: AdbHealth = {
  server_status_supported: true,
  client_version: "37.0.0",
  server_version: "37.0.0",
  server_build: "123456",
  kill_server_blame_supported: false,
  usb_backend: "NATIVE",
  usb_backend_expectation: null,
  usb_backend_override: null,
  mdns_backend: "LIBADBMDNS",
  // server_version is 37.0.0, where the field stops tracking the live backend.
  mdns_backend_reliable: false,
  mdns_enabled: true,
  mdns_check: "mdns daemon version [Openscreen discovery 0.0.0]",
  burst_mode: true,
  recommended_for_wifi_v2: true,
  wifi_v2_state: "supported",
  wifi_v2_devices: ["Pixel 10"],
  warning: null,
  platform_tools: {
    status: "supported",
    reason: "recommended",
    rationale: "Current supported release.",
    recommended_version: "37.0.0",
    warning_below_version: "36.0.2",
    policy_reviewed_on: "2026-07-15",
    source_url: "https://developer.android.com/tools/releases/platform-tools",
  },
};

describe("formatAdbDiagnostics", () => {
  it("renders shareable health and a durable recovery reference", () => {
    const recovery: AdbRecoveryResult = {
      record_path: "C:\\AppData\\Droidsmith\\host-operations.jsonl",
      record: {
        schema_version: 1,
        operation_id: "adb-recovery-test",
        operation: "adb_server_recovery",
        confirmation_source: "devices_health_review",
        outcome: "succeeded",
        started_at: "2026-07-14T18:00:00Z",
        completed_at: "2026-07-14T18:00:02Z",
        commands: [["kill-server"], ["start-server"], ["reconnect", "offline"]],
        health_before: health,
        health_after: health,
        kill_server_blame: null,
        failure: null,
        environment: [],
      },
    };

    const output = formatAdbDiagnostics({
      health,
      observedAt: "2026-07-14T18:00:02Z",
      recovery,
    });
    expect(output).toContain("mDNS backend: LIBADBMDNS");
    expect(output).toContain("Platform Tools status: supported");
    expect(output).toContain("Wi-Fi 2.0 devices: Pixel 10");
    expect(output).toContain("Recovery outcome: succeeded");
    expect(output).toContain("adb reconnect offline");
    expect(output).toContain("kill-server blame: unavailable");
    expect(output).toContain("USB backend override: none (adb default)");
    expect(output).toContain("Environment: adb defaults");
    expect(output).not.toContain("undefined");
  });

  it("includes a bounded requester chain when the server reports one", () => {
    const output = formatAdbDiagnostics({
      health: {
        ...health,
        kill_server_blame_supported: true,
      },
      observedAt: null,
      recovery: {
        record_path: "C:\\AppData\\Droidsmith\\host-operations.jsonl",
        record: {
          schema_version: 1,
          operation_id: "adb-recovery-chain",
          operation: "adb_server_recovery",
          confirmation_source: "devices_health_review",
          outcome: "succeeded",
          started_at: "2026-07-14T18:00:00Z",
          completed_at: "2026-07-14T18:00:02Z",
          commands: [["kill-server"]],
          health_before: health,
          health_after: health,
          kill_server_blame: ["Android Studio", "adb.exe start-server"],
          failure: null,
          environment: [],
        },
      },
    });
    expect(output).toContain("kill-server blame:");
    expect(output).toContain("  Android Studio");
  });
});

describe("mDNS backend reporting", () => {
  it("marks the backend unreliable on platform-tools 37.x", () => {
    expect(formatAdbDiagnostics({ health, observedAt: null })).toContain(
      "mDNS backend: LIBADBMDNS (not reliably reported by this platform-tools version)",
    );
  });

  it("reports the plain value where it still tracks the live backend", () => {
    const older: AdbHealth = {
      ...health,
      server_version: "36.0.2",
      mdns_backend: "OPENSCREEN",
      mdns_backend_reliable: true,
    };
    const text = formatAdbDiagnostics({ health: older, observedAt: null });
    expect(text).toContain("mDNS backend: OPENSCREEN");
    expect(text).not.toContain("not reliably reported");
  });
});

describe("USB backend switch (R-093)", () => {
  it("shows the variable the restarted server starts under", () => {
    expect(usbBackendSwitchCommands("ADB_USB_LEGACY=1")).toEqual([
      "adb kill-server",
      "ADB_USB_LEGACY=1 adb start-server",
      "adb reconnect offline",
    ]);
    expect(usbBackendSwitchCommands(null)[1]).toBe("adb start-server");
  });

  it("records the override in the copyable diagnostics", () => {
    const text = formatAdbDiagnostics({
      health: { ...health, usb_backend_override: "ADB_USB_LEGACY=1" },
      observedAt: null,
      recovery: {
        record_path: "C:\\AppData\\Droidsmith\\host-operations.jsonl",
        record: {
          schema_version: 1,
          operation_id: "adb-usb-backend-test",
          operation: "adb_usb_backend_switch",
          confirmation_source: "devices_usb_backend_review",
          outcome: "succeeded",
          started_at: "2026-12-07T18:00:00Z",
          completed_at: "2026-12-07T18:00:02Z",
          commands: [
            ["kill-server"],
            ["start-server"],
            ["reconnect", "offline"],
          ],
          health_before: health,
          health_after: health,
          kill_server_blame: null,
          failure: null,
          environment: ["ADB_USB_LEGACY=1"],
        },
      },
    });
    expect(text).toContain("USB backend override: ADB_USB_LEGACY=1");
    expect(text).toContain("Environment: ADB_USB_LEGACY=1");
  });
});
