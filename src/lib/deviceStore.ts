import { useContext, useSyncExternalStore } from "react";

import {
  errorMessage,
  callListDevices,
  callWatchDevices,
  inTauri,
  newOperationId,
  type AdbHealth,
  type DeviceLifecycleEvent,
  type ListDevicesResult,
} from "./tauri";
import {
  TargetOperationCoordinator,
  type TargetOperationLease,
} from "./targetOperation";
import {
  DeviceScopeContext,
  scopeListResult,
  type DeviceScope,
} from "./workspaces";

export type SharedDevicesState =
  | { kind: "loading" }
  | { kind: "no_tauri" }
  | { kind: "ok"; value: ListDevicesResult }
  | { kind: "error"; message: string };

export type DeviceStore = {
  devicesState: SharedDevicesState;
  health: AdbHealth | null;
  observedAt: string | null;
  watching: boolean;
};

let store: DeviceStore = {
  devicesState: { kind: "loading" },
  health: null,
  observedAt: null,
  watching: false,
};
let lastDeviceList: ListDevicesResult | null = null;
const listeners = new Set<() => void>();

function setDeviceStoreState(update: Partial<DeviceStore>) {
  store = { ...store, ...update };
  if (store.devicesState.kind === "ok")
    lastDeviceList = store.devicesState.value;
  for (const listener of listeners) listener();
}

// One scoped view per (store snapshot, scope), so selectors hand
// useSyncExternalStore the same object until either changes.
const scopedViews = new WeakMap<
  DeviceStore,
  WeakMap<DeviceScope, DeviceStore>
>();

/**
 * What a pinned workspace's routes see (IMP-52): the list holds only the
 * pinned connection, and it stays `ok` through watcher errors and restarts
 * so a snapshot tab keeps its state.
 */
export function scopedDeviceStore(
  base: DeviceStore,
  scope: DeviceScope,
  previousList: ListDevicesResult | null = lastDeviceList,
): DeviceStore {
  let views = scopedViews.get(base);
  if (!views) {
    views = new WeakMap();
    scopedViews.set(base, views);
  }
  const cached = views.get(scope);
  if (cached) return cached;
  const list =
    base.devicesState.kind === "ok" ? base.devicesState.value : previousList;
  const view: DeviceStore = {
    ...base,
    devicesState: { kind: "ok", value: scopeListResult(list, scope) },
  };
  views.set(scope, view);
  return view;
}

export function useDeviceStore<T>(selector: (state: DeviceStore) => T): T {
  const scope = useContext(DeviceScopeContext);
  const read = () => selector(scope ? scopedDeviceStore(store, scope) : store);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read,
    read,
  );
}

const lifecycleOperation = new TargetOperationCoordinator(
  () => "device-lifecycle",
);
let lifecycleLease: TargetOperationLease | null = null;

export function startDeviceLifecycle() {
  if (lifecycleLease?.isCurrent()) return;
  if (!inTauri()) {
    setDeviceStoreState({
      devicesState: { kind: "no_tauri" },
      health: null,
      observedAt: null,
      watching: false,
    });
    return;
  }

  const operationId = newOperationId("device-watch");
  const lease = lifecycleOperation.begin();
  lease.registerCancellation(operationId);
  lifecycleLease = lease;
  let fallbackInFlight = false;
  setDeviceStoreState({
    devicesState: { kind: "loading" },
    watching: true,
  });

  const scanOnce = async (watchError: string, watcherStillActive: boolean) => {
    if (fallbackInFlight) return;
    fallbackInFlight = true;
    try {
      const value = await callListDevices();
      if (!lease.isCurrent()) return;
      setDeviceStoreState({
        devicesState: { kind: "ok", value },
        observedAt: new Date().toISOString(),
        watching: watcherStillActive,
      });
    } catch (fallbackError) {
      if (!lease.isCurrent()) return;
      const fallbackMessage =
        fallbackError instanceof Error
          ? fallbackError.message
          : String(fallbackError);
      setDeviceStoreState({
        devicesState: {
          kind: "error",
          message: `${watchError} ${fallbackMessage}`,
        },
        watching: watcherStillActive,
      });
    } finally {
      fallbackInFlight = false;
    }
  };

  const onEvent = (event: DeviceLifecycleEvent) => {
    if (!lease.isCurrent()) return;
    if (event.kind === "snapshot") {
      setDeviceStoreState({
        devicesState: { kind: "ok", value: event.result },
        health: event.health,
        observedAt: event.observed_at,
        watching: true,
      });
    } else {
      setDeviceStoreState({
        devicesState: { kind: "error", message: event.message },
        observedAt: event.observed_at,
        watching: true,
      });
      void scanOnce(event.message, true);
    }
  };

  void callWatchDevices({ operationId, onEvent })
    .catch(async (error) => {
      if (lease.isCurrent()) {
        await scanOnce(errorMessage(error), false);
      }
    })
    .finally(() => {
      if (lease.finish()) {
        lifecycleLease = null;
        setDeviceStoreState({ watching: false });
      }
    });
}

export async function stopDeviceLifecycle() {
  lifecycleLease = null;
  setDeviceStoreState({ watching: false });
  await lifecycleOperation.invalidate();
}

export async function restartDeviceLifecycle() {
  await stopDeviceLifecycle();
  startDeviceLifecycle();
}

/** Test-only accessor for the module-level store singleton. */
export function __getDeviceStoreForTests(): DeviceStore {
  return store;
}

/** Test-only reset so each test starts from a clean lifecycle. */
export function __resetDeviceStoreForTests() {
  lifecycleLease = null;
  lifecycleOperation.invalidate();
  lastDeviceList = null;
  store = {
    devicesState: { kind: "loading" },
    health: null,
    observedAt: null,
    watching: false,
  };
  listeners.clear();
}
