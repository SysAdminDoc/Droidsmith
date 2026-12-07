import { describe, expect, it } from "vitest";

import { scopedDeviceStore, type DeviceStore } from "./deviceStore";
import type { Device, ListDevicesResult } from "./tauri";
import {
  ALL_DEVICES_WORKSPACE,
  activateWorkspace,
  activeWorkspace,
  closeWorkspace,
  initialWorkspaces,
  openWorkspace,
  reconnectCandidate,
  reconnectWorkspace,
  scopeListResult,
  setWorkspaceRoute,
  syncWorkspaces,
  type DeviceScope,
} from "./workspaces";

function device(
  serial: string,
  transportId: number,
  generation: number,
  overrides: Partial<Device> = {},
): Device {
  return {
    serial,
    transport_id: transportId,
    connection_generation: generation,
    transport_kind: "usb",
    state: "device",
    model: `Model ${serial}`,
    product: null,
    device: null,
    marketing_name: null,
    bus_address: null,
    connection_type: null,
    negotiated_speed: null,
    max_speed: null,
    build_fingerprint: `brand/${serial}/build:17/A`,
    wireless: false,
    ...overrides,
  };
}

function list(...devices: Device[]): ListDevicesResult {
  return { adb_resolved: true, adb_path: "adb", devices };
}

const phoneA = device("A1", 7, 8);
const phoneB = device("B2", 21, 22);

function twoTabs() {
  let state = initialWorkspaces("devices");
  state = openWorkspace(state, phoneA, "apps");
  state = openWorkspace(state, phoneB, "logcat");
  return state;
}

describe("device workspaces (IMP-52)", () => {
  it("opens a pinned tab on the route in view and shows it", () => {
    const state = openWorkspace(
      initialWorkspaces("console"),
      phoneB,
      "console",
    );
    const opened = activeWorkspace(state);
    expect(opened.device).toBe(phoneB);
    expect(opened.route).toBe("console");
    expect(state.workspaces[0]!.device).toBeNull();
  });

  it("keeps each tab's route its own", () => {
    let state = twoTabs();
    const [, tabA, tabB] = state.workspaces;
    state = setWorkspaceRoute(state, tabB!.id, "tuning");
    expect(state.workspaces[1]!.route).toBe("apps");
    expect(state.workspaces[2]!.route).toBe("tuning");
    state = activateWorkspace(state, tabA!.id);
    expect(activeWorkspace(state).route).toBe("apps");
  });

  it("returns the same state when the device list changes nothing", () => {
    const state = twoTabs();
    const fresh = [{ ...phoneA }, { ...phoneB }];
    expect(syncWorkspaces(state, fresh, "t1")).toBe(state);
  });

  it("turns a tab into a snapshot stamped with the time its phone left", () => {
    const state = syncWorkspaces(twoTabs(), [phoneA], "2026-12-07T20:15:00Z");
    expect(state.workspaces[1]!.disconnectedAt).toBeNull();
    expect(state.workspaces[2]!.disconnectedAt).toBe("2026-12-07T20:15:00Z");
    // A later list keeps the first timestamp.
    expect(syncWorkspaces(state, [phoneA], "2026-12-07T20:16:00Z")).toBe(state);
  });

  it("treats an unauthorized or offline connection as gone", () => {
    const state = syncWorkspaces(
      twoTabs(),
      [phoneA, { ...phoneB, state: "unauthorized" }],
      "t2",
    );
    expect(state.workspaces[2]!.disconnectedAt).toBe("t2");
  });

  it("never moves a snapshot onto a new connection by itself", () => {
    let state = syncWorkspaces(twoTabs(), [phoneA], "t1");
    const back = device("B2", 23, 24);
    state = syncWorkspaces(state, [phoneA, back], "t2");
    const tab = state.workspaces[2]!;
    expect(tab.disconnectedAt).toBe("t1");
    expect(tab.device).toBe(phoneB);
    expect(reconnectCandidate(tab, [phoneA, back])).toBe(back);
  });

  it("resumes when the same connection comes back after a blip", () => {
    let state = syncWorkspaces(
      twoTabs(),
      [phoneA, { ...phoneB, state: "offline" }],
      "t1",
    );
    state = syncWorkspaces(state, [phoneA, { ...phoneB }], "t2");
    expect(state.workspaces[2]!.disconnectedAt).toBeNull();
    expect(state.workspaces[2]!.epoch).toBe(0);
  });

  it("offers a reconnect only for one matching phone", () => {
    const tab = syncWorkspaces(twoTabs(), [phoneA], "t1").workspaces[2]!;
    const back = device("B2", 23, 24);
    expect(reconnectCandidate(tab, [back, device("B2", 25, 26)])).toBeNull();
    expect(
      reconnectCandidate(tab, [{ ...back, model: "Other phone" }]),
    ).toBeNull();
    expect(
      reconnectCandidate(tab, [{ ...back, build_fingerprint: "x/y/z:17/B" }]),
    ).toBeNull();
    expect(reconnectCandidate(tab, [{ ...back, state: "unauthorized" }])).toBe(
      null,
    );
    const live = twoTabs().workspaces[2]!;
    expect(reconnectCandidate(live, [back])).toBeNull();
  });

  it("moves a tab to the new connection and restarts its route on reconnect", () => {
    let state = syncWorkspaces(twoTabs(), [phoneA], "t1");
    const back = device("B2", 23, 24);
    state = reconnectWorkspace(state, state.workspaces[2]!.id, back);
    const tab = state.workspaces[2]!;
    expect(tab.device).toBe(back);
    expect(tab.disconnectedAt).toBeNull();
    expect(tab.epoch).toBe(1);
    expect(state.workspaces[1]!.epoch).toBe(0);
  });

  it("keeps the all-devices tab and shows a neighbor when a tab closes", () => {
    let state = twoTabs();
    expect(closeWorkspace(state, ALL_DEVICES_WORKSPACE)).toBe(state);
    state = closeWorkspace(state, state.activeId);
    expect(state.workspaces).toHaveLength(2);
    expect(activeWorkspace(state).device).toBe(phoneA);
  });
});

describe("what a pinned tab's routes see", () => {
  it("lists only the pinned connection, never another phone", () => {
    const scoped = scopeListResult(list(phoneA, phoneB), {
      device: phoneB,
      frozen: false,
    });
    expect(scoped.devices).toEqual([phoneB]);
  });

  it("keeps the last copy while the phone is missing or frozen", () => {
    const missing = scopeListResult(list(phoneA), {
      device: phoneB,
      frozen: false,
    });
    expect(missing.devices).toEqual([phoneB]);
    const updated = { ...phoneB, model: "Renamed" };
    const frozen = scopeListResult(list(phoneA, updated), {
      device: phoneB,
      frozen: true,
    });
    expect(frozen.devices).toEqual([phoneB]);
  });

  it("gives selectors a stable view and stays ok through watcher errors", () => {
    const scope: DeviceScope = { device: phoneB, frozen: false };
    const ok: DeviceStore = {
      devicesState: { kind: "ok", value: list(phoneA, phoneB) },
      health: null,
      observedAt: null,
      watching: true,
    };
    const first = scopedDeviceStore(ok, scope);
    expect(scopedDeviceStore(ok, scope)).toBe(first);
    expect(first.devicesState).toEqual({ kind: "ok", value: list(phoneB) });

    const failing: DeviceStore = {
      ...ok,
      devicesState: { kind: "error", message: "adb restarted" },
    };
    const view = scopedDeviceStore(failing, scope, list(phoneA, phoneB));
    expect(view.devicesState).toEqual({ kind: "ok", value: list(phoneB) });
  });
});
