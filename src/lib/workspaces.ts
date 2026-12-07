import { createContext, useContext } from "react";

import type { Device, ListDevicesResult } from "./tauri";

/**
 * IMP-52: side-by-side device workspaces. The first workspace sees every
 * device, as Droidsmith always has. Each further workspace is pinned to one
 * adb connection, keeps its own route mounted, and only ever offers that
 * connection to its routes, so an action there can't reach another phone.
 */
export type Workspace = {
  id: string;
  route: string;
  /** Last live copy of the pinned connection; null for the all-devices tab. */
  device: Device | null;
  /** When the pinned connection went away; the tab is a read-only snapshot. */
  disconnectedAt: string | null;
  /** Bumped by an explicit reconnect so the route starts over. */
  epoch: number;
};

export type WorkspacesState = {
  workspaces: Workspace[];
  activeId: string;
  nextId: number;
};

export const ALL_DEVICES_WORKSPACE = "all";

export function initialWorkspaces(route: string): WorkspacesState {
  return {
    workspaces: [
      {
        id: ALL_DEVICES_WORKSPACE,
        route,
        device: null,
        disconnectedAt: null,
        epoch: 0,
      },
    ],
    activeId: ALL_DEVICES_WORKSPACE,
    nextId: 1,
  };
}

export function activeWorkspace(state: WorkspacesState): Workspace {
  return (
    state.workspaces.find((workspace) => workspace.id === state.activeId) ??
    state.workspaces[0]!
  );
}

/** Same adb connection: serial, transport and generation all match. */
export function sameConnection(left: Device, right: Device): boolean {
  return (
    left.serial === right.serial &&
    left.transport_id === right.transport_id &&
    left.connection_generation === right.connection_generation
  );
}

export function openWorkspace(
  state: WorkspacesState,
  device: Device,
  route: string,
): WorkspacesState {
  const id = `device-${state.nextId}`;
  return {
    workspaces: [
      ...state.workspaces,
      { id, route, device, disconnectedAt: null, epoch: 0 },
    ],
    activeId: id,
    nextId: state.nextId + 1,
  };
}

export function closeWorkspace(
  state: WorkspacesState,
  id: string,
): WorkspacesState {
  if (id === ALL_DEVICES_WORKSPACE) return state;
  const index = state.workspaces.findIndex((workspace) => workspace.id === id);
  if (index < 0) return state;
  const workspaces = state.workspaces.filter(
    (workspace) => workspace.id !== id,
  );
  const activeId =
    state.activeId === id
      ? (workspaces[index - 1] ?? workspaces[0]!).id
      : state.activeId;
  return { ...state, workspaces, activeId };
}

export function activateWorkspace(
  state: WorkspacesState,
  id: string,
): WorkspacesState {
  if (state.activeId === id) return state;
  if (!state.workspaces.some((workspace) => workspace.id === id)) return state;
  return { ...state, activeId: id };
}

export function setWorkspaceRoute(
  state: WorkspacesState,
  id: string,
  route: string,
): WorkspacesState {
  const current = state.workspaces.find((workspace) => workspace.id === id);
  if (!current || current.route === route) return state;
  return {
    ...state,
    workspaces: state.workspaces.map((workspace) =>
      workspace.id === id ? { ...workspace, route } : workspace,
    ),
  };
}

function sameDeviceFields(left: Device, right: Device): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (
      (left as Record<string, unknown>)[key] !==
      (right as Record<string, unknown>)[key]
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Follow a fresh device list. A pinned tab whose connection is gone, or is
 * no longer authorized, turns into a snapshot stamped with `observedAt`. The
 * same connection coming back (an offline blip keeps its transport and
 * generation) resumes the tab; a new connection never does on its own.
 * Returns `state` itself when nothing changed.
 */
export function syncWorkspaces(
  state: WorkspacesState,
  devices: Device[],
  observedAt: string,
): WorkspacesState {
  let changed = false;
  const workspaces = state.workspaces.map((workspace) => {
    const pinned = workspace.device;
    if (!pinned) return workspace;
    const live = devices.find((device) => sameConnection(device, pinned));
    if (live && live.state === "device") {
      const fresh = sameDeviceFields(live, pinned) ? pinned : live;
      if (fresh === pinned && workspace.disconnectedAt === null) {
        return workspace;
      }
      changed = true;
      return { ...workspace, device: fresh, disconnectedAt: null };
    }
    if (workspace.disconnectedAt !== null) return workspace;
    changed = true;
    return { ...workspace, disconnectedAt: observedAt };
  });
  return changed ? { ...state, workspaces } : state;
}

/**
 * The connection a snapshot tab may move to: exactly one authorized device
 * with the pinned serial on a new connection, with no model or build
 * fingerprint that contradicts the snapshot (a reused `host:port` serial
 * could belong to another phone).
 */
export function reconnectCandidate(
  workspace: Workspace,
  devices: Device[],
): Device | null {
  const pinned = workspace.device;
  if (!pinned || workspace.disconnectedAt === null) return null;
  const matches = devices.filter(
    (device) =>
      device.state === "device" &&
      device.serial === pinned.serial &&
      !sameConnection(device, pinned) &&
      compatible(device.model, pinned.model) &&
      compatible(device.build_fingerprint, pinned.build_fingerprint),
  );
  return matches.length === 1 ? matches[0]! : null;
}

function compatible(left: string | null, right: string | null): boolean {
  return left === null || right === null || left === right;
}

export function reconnectWorkspace(
  state: WorkspacesState,
  id: string,
  device: Device,
): WorkspacesState {
  return {
    ...state,
    workspaces: state.workspaces.map((workspace) =>
      workspace.id === id
        ? {
            ...workspace,
            device,
            disconnectedAt: null,
            epoch: workspace.epoch + 1,
          }
        : workspace,
    ),
  };
}

/** What a pinned workspace hands its routes in place of the full list. */
export type DeviceScope = {
  device: Device;
  frozen: boolean;
};

/**
 * The device list a pinned workspace's routes see: only the pinned
 * connection. While it is missing or frozen the last live copy stands in, so
 * routes keep their state instead of resetting for an empty list.
 */
export function scopeListResult(
  result: ListDevicesResult | null,
  scope: DeviceScope,
): ListDevicesResult {
  const live =
    result && !scope.frozen
      ? result.devices.find(
          (device) =>
            device.state === "device" && sameConnection(device, scope.device),
        )
      : undefined;
  return {
    adb_resolved: result?.adb_resolved ?? true,
    adb_path: result?.adb_path ?? null,
    devices: [live ?? scope.device],
  };
}

export const DeviceScopeContext = createContext<DeviceScope | null>(null);

export type WorkspaceFrame = {
  id: string;
  /** The tab on screen. Window-wide listeners run only for it. */
  active: boolean;
  /** Disconnected snapshot: nothing in it may reach a phone. */
  readOnly: boolean;
  /** Pinned to one connection (every tab but the all-devices one). */
  pinned: boolean;
};

export const WorkspaceFrameContext = createContext<WorkspaceFrame>({
  id: ALL_DEVICES_WORKSPACE,
  active: true,
  readOnly: false,
  pinned: false,
});

export function useWorkspaceFrame(): WorkspaceFrame {
  return useContext(WorkspaceFrameContext);
}

/**
 * Window-wide keyboard handlers belong to the tab on screen. Escape still
 * works in a snapshot tab so a dialog left open there can be dismissed.
 */
export function useWorkspaceActive(): boolean {
  return useWorkspaceFrame().active;
}

/** Drops and other window-wide actions that can reach a phone. */
export function useWorkspaceInteractive(): boolean {
  const frame = useWorkspaceFrame();
  return frame.active && !frame.readOnly;
}
