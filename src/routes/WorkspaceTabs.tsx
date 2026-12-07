import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "../lib/cn";
import type { Device } from "../lib/tauri";
import { ALL_DEVICES_WORKSPACE, type WorkspacesState } from "../lib/workspaces";
import { Button } from "./common";

function deviceLabel(device: Device): string {
  return device.marketing_name ?? device.model ?? device.serial;
}

/**
 * Shown above a pinned tab whose connection went away. The tab below keeps
 * what it last showed, with every control disabled, until the user moves it
 * to the phone's new connection or closes it.
 */
export function SnapshotBanner({
  id,
  device,
  disconnectedAt,
  candidate,
  onReconnect,
  onClose,
}: {
  id: string;
  device: Device;
  disconnectedAt: string;
  candidate: Device | null;
  onReconnect: () => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const when = new Date(disconnectedAt);
  const time = Number.isNaN(when.getTime())
    ? disconnectedAt
    : new Intl.DateTimeFormat(i18n.language, {
        dateStyle: "medium",
        timeStyle: "medium",
      }).format(when);
  return (
    <div
      id={id}
      role="status"
      data-snapshot-banner=""
      className="mb-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-amber-300/25 bg-amber-300/[0.07] px-3 py-2 text-xs text-amber-50"
    >
      <p className="min-w-0 flex-1">
        <span className="font-semibold">
          {t("workspaces.snapshotTitle", { name: deviceLabel(device) })}
        </span>{" "}
        <span className="text-amber-100/85">
          {t("workspaces.snapshotBody", { time })}
        </span>
      </p>
      <div className="flex items-center gap-2">
        {candidate ? (
          <Button
            type="button"
            size="sm"
            variant="primary"
            onClick={onReconnect}
          >
            {t("workspaces.reconnect")}
          </Button>
        ) : (
          <span className="text-amber-100/75">{t("workspaces.waiting")}</span>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          {t("workspaces.closeTab")}
        </Button>
      </div>
    </div>
  );
}

/**
 * IMP-52 tab strip. Hidden until there is a second device or a second tab,
 * so a single-phone setup looks the way it always has.
 */
export function WorkspaceTabs({
  state,
  devices,
  routeLabel,
  onActivate,
  onClose,
  onOpen,
}: {
  state: WorkspacesState;
  devices: Device[];
  routeLabel: (route: string) => string;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onOpen: (device: Device) => void;
}) {
  const { t } = useTranslation();
  const [choosing, setChoosing] = useState(false);
  const chooserRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!choosing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setChoosing(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!chooserRef.current?.contains(event.target as Node)) {
        setChoosing(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [choosing]);

  if (state.workspaces.length < 2 && devices.length < 2) return null;

  return (
    <nav
      aria-label={t("workspaces.stripLabel")}
      className="mb-2.5 flex flex-wrap items-center gap-1.5 border-b border-white/[0.1] pb-2"
    >
      <ul className="flex flex-wrap items-center gap-1.5">
        {state.workspaces.map((workspace) => {
          const active = workspace.id === state.activeId;
          const pinned = workspace.device;
          const name = pinned
            ? deviceLabel(pinned)
            : t("workspaces.allDevices");
          const snapshot = workspace.disconnectedAt !== null;
          return (
            <li
              key={workspace.id}
              className={cn(
                "flex items-stretch rounded border",
                active
                  ? "border-circuit-300/50 bg-circuit-300/[0.08]"
                  : "border-white/[0.12] bg-white/[0.02]",
              )}
            >
              <button
                type="button"
                aria-current={active ? "page" : undefined}
                aria-controls={`workspace-${workspace.id}`}
                onClick={() => onActivate(workspace.id)}
                className="flex min-h-8 items-center gap-2 rounded-s px-2.5 text-xs text-anvil-100 transition hover:bg-white/[0.05] focus:outline-none focus-visible:ring-2 focus-visible:ring-circuit-300"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-1.5 w-1.5 shrink-0 rounded-sm",
                    !pinned && "bg-anvil-400",
                    pinned && !snapshot && "bg-emerald-300",
                    pinned && snapshot && "bg-amber-300",
                  )}
                />
                <span className="font-medium">{name}</span>
                <span className="text-anvil-400">
                  {routeLabel(workspace.route)}
                </span>
                {snapshot && (
                  <span className="text-amber-200">
                    {t("workspaces.snapshotBadge")}
                  </span>
                )}
              </button>
              {workspace.id !== ALL_DEVICES_WORKSPACE && (
                <button
                  type="button"
                  aria-label={t("workspaces.closeTabNamed", { name })}
                  title={t("workspaces.closeTab")}
                  onClick={() => onClose(workspace.id)}
                  className="grid w-7 place-items-center rounded-e border-s border-white/[0.08] text-anvil-400 transition hover:bg-white/[0.06] hover:text-anvil-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-circuit-300"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="h-3.5 w-3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeWidth="2"
                    aria-hidden="true"
                  >
                    <path d="M7 7l10 10M17 7L7 17" />
                  </svg>
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <div ref={chooserRef} className="relative">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-expanded={choosing}
          aria-controls="workspace-device-chooser"
          disabled={devices.length === 0}
          onClick={() => setChoosing((open) => !open)}
        >
          {t("workspaces.openTab")}
        </Button>
        {choosing && (
          <div
            id="workspace-device-chooser"
            className="absolute start-0 top-full z-30 mt-1 min-w-[14rem] rounded-md border border-white/10 bg-surface-dialog p-1.5 shadow-2xl"
          >
            <p className="px-1.5 pb-1 text-[0.68rem] font-semibold uppercase tracking-[0.08em] text-anvil-400">
              {t("workspaces.chooseDevice")}
            </p>
            <ul>
              {devices.map((device) => (
                <li
                  key={`${device.transport_id}:${device.connection_generation}`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setChoosing(false);
                      onOpen(device);
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded px-1.5 py-1.5 text-start text-xs text-anvil-100 hover:bg-white/[0.06] focus:outline-none focus-visible:ring-2 focus-visible:ring-circuit-300"
                  >
                    <span className="font-medium">{deviceLabel(device)}</span>
                    <span className="font-mono text-anvil-400">
                      {device.serial}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </nav>
  );
}
