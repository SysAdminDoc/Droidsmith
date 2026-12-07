import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ChangeEvent,
  ComponentType,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import mitLicense from "../LICENSE?raw";
import thirdPartyNotices from "../third-party-notices.json";

import {
  callHeartbeat,
  callOpenRepository,
  errorMessage,
  inTauri,
  type Heartbeat,
} from "./lib/tauri";
import {
  startDeviceLifecycle,
  stopDeviceLifecycle,
  useDeviceStore,
} from "./lib/deviceStore";
import { cn } from "./lib/cn";
import {
  loadDroidsmithLanguage,
  normalizeLanguage,
  SUPPORTED_LANGUAGES,
} from "./lib/i18n";
import { setStoredLanguage } from "./lib/settings";
import {
  applyTheme,
  loadStoredTheme,
  persistTheme,
  type DroidsmithTheme,
} from "./lib/theme";
import {
  activateWorkspace,
  activeWorkspace,
  closeWorkspace,
  DeviceScopeContext,
  initialWorkspaces,
  openWorkspace,
  reconnectCandidate,
  reconnectWorkspace,
  setWorkspaceRoute,
  syncWorkspaces,
  WorkspaceFrameContext,
  type Workspace,
} from "./lib/workspaces";
import type { Device } from "./lib/tauri";
import { SnapshotBanner, WorkspaceTabs } from "./routes/WorkspaceTabs";
import { CommandPalette, type PaletteItem } from "./routes/CommandPalette";
import { useCommandPalette } from "./routes/useCommandPalette";
import { useFocusTrap } from "./lib/useFocusTrap";
import OnboardingTour from "./routes/Onboarding";
import DiagnosticsCenter from "./routes/DiagnosticsCenter";
import SettingsDataControls from "./routes/SettingsDataControls";

import { Button, StatePanel } from "./routes/common";
import droidsmithLogo from "./assets/droidsmith-logo.png";

const DROIDSMITH_REPOSITORY_URL = "https://github.com/SysAdminDoc/Droidsmith";

declare global {
  interface Window {
    __DROIDSMITH_SMOKE_ROUTE_FAILURE__?: NavItem["id"];
  }
}

type RouteModule = { default: ComponentType };
type RouteLoader = () => Promise<RouteModule>;

export type NavItem = {
  id:
    | "devices"
    | "wireless"
    | "apps"
    | "debloat"
    | "profiles"
    | "mirror"
    | "console"
    | "logcat"
    | "fastboot"
    | "apk-analyzer"
    | "tuning";
  labelKey: string;
  milestone: string;
  descriptionKey: string;
  load: RouteLoader;
};

/** Single source of truth for the sidebar. Exported so tests can verify
 *  the list stays aligned with `ROADMAP.md` without duplicating it. */
export const NAV_ITEMS: ReadonlyArray<NavItem> = [
  {
    id: "devices",
    labelKey: "nav.devices",
    milestone: "R-012",
    descriptionKey: "devices.description",
    load: () => import("./routes/Devices"),
  },
  {
    id: "wireless",
    labelKey: "nav.wireless",
    milestone: "R-015",
    descriptionKey: "wireless.description",
    load: () => import("./routes/Wireless"),
  },
  {
    id: "apps",
    labelKey: "nav.apps",
    milestone: "R-020",
    descriptionKey: "apps.description",
    load: () => import("./routes/Apps"),
  },
  {
    id: "debloat",
    labelKey: "nav.debloat",
    milestone: "R-033",
    descriptionKey: "debloat.description",
    load: () => import("./routes/Debloat"),
  },
  {
    id: "profiles",
    labelKey: "nav.profiles",
    milestone: "R-034",
    descriptionKey: "profiles.description",
    load: () => import("./routes/Profiles"),
  },
  {
    id: "mirror",
    labelKey: "nav.mirror",
    milestone: "R-040",
    descriptionKey: "mirror.description",
    load: () => import("./routes/Mirror"),
  },
  {
    id: "console",
    labelKey: "nav.console",
    milestone: "R-050",
    descriptionKey: "console.description",
    load: () => import("./routes/Console"),
  },
  {
    id: "logcat",
    labelKey: "nav.logcat",
    milestone: "R-051",
    descriptionKey: "logcat.description",
    load: () => import("./routes/Logcat"),
  },
  {
    id: "fastboot",
    labelKey: "nav.fastboot",
    milestone: "R-052",
    descriptionKey: "fastboot.description",
    load: () => import("./routes/Fastboot"),
  },
  {
    id: "tuning",
    labelKey: "nav.tuning",
    milestone: "R-082",
    descriptionKey: "tuning.description",
    load: () => import("./routes/DeviceSettings"),
  },
  {
    id: "apk-analyzer",
    labelKey: "nav.apkAnalyzer",
    milestone: "R-097",
    descriptionKey: "apk.description",
    load: () => import("./routes/ApkAnalyzer"),
  },
] as const;

const routeModuleCache = new Map<NavItem["id"], Promise<RouteModule>>();

function loadRouteModule(item: NavItem): Promise<RouteModule> {
  const cached = routeModuleCache.get(item.id);
  if (cached) return cached;

  const promise = Promise.resolve()
    .then(() => {
      if (
        import.meta.env.DEV &&
        window.__DROIDSMITH_SMOKE_ROUTE_FAILURE__ === item.id
      ) {
        window.__DROIDSMITH_SMOKE_ROUTE_FAILURE__ = undefined;
        throw new Error(`Synthetic route load failure: ${item.id}`);
      }
      return item.load();
    })
    .catch((error: unknown) => {
      if (routeModuleCache.get(item.id) === promise) {
        routeModuleCache.delete(item.id);
      }
      throw error;
    });
  routeModuleCache.set(item.id, promise);
  return promise;
}

function preloadRoute(item: NavItem): void {
  void loadRouteModule(item).catch(() => {
    // Preloading is speculative. A failed request is evicted above so route
    // activation can retry through the visible, recoverable error surface.
  });
}

type LoadState =
  | { status: "loading" }
  | { status: "desktop_unavailable" }
  | { status: "ok"; value: Heartbeat }
  | { status: "error"; error: string };

export default function App() {
  const { t } = useTranslation();
  const [hb, setHb] = useState<LoadState>({ status: "loading" });
  const [workspaceState, setWorkspaceState] = useState(() =>
    initialWorkspaces(NAV_ITEMS[0].id),
  );
  const currentWorkspace = activeWorkspace(workspaceState);
  const active = currentWorkspace.route as NavItem["id"];
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [theme, setTheme] = useState<DroidsmithTheme>(() => loadStoredTheme());
  const [routeAnnouncement, setRouteAnnouncement] = useState<
    NavItem["id"] | null
  >(null);
  const mainRef = useRef<HTMLElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const palette = useCommandPalette();

  useEffect(() => {
    applyTheme(theme);
    persistTheme(theme);
  }, [theme]);

  const paletteItems: PaletteItem[] = useMemo(
    () =>
      NAV_ITEMS.map((item) => ({
        id: `nav:${item.id}`,
        label: t(item.labelKey),
        description: t(item.descriptionKey),
        category: t("palette.navigationCategory"),
      })),
    [t],
  );

  const loadHeartbeat = useCallback(async () => {
    if (!inTauri()) {
      setHb({ status: "desktop_unavailable" });
      return;
    }

    setHb({ status: "loading" });
    try {
      const value = await callHeartbeat();
      setHb({ status: "ok", value });
    } catch (e) {
      setHb({
        status: "error",
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }, []);

  useEffect(() => {
    void loadHeartbeat();
  }, [loadHeartbeat]);

  useEffect(() => {
    startDeviceLifecycle();
    return () => {
      void stopDeviceLifecycle();
    };
  }, []);

  // Every workspace follows the full device list; a pinned tab whose
  // connection is gone becomes a snapshot (IMP-52).
  const devicesState = useDeviceStore((store) => store.devicesState);
  const observedAt = useDeviceStore((store) => store.observedAt);
  const allDevices = useMemo(
    () => (devicesState.kind === "ok" ? devicesState.value.devices : null),
    [devicesState],
  );
  const authorizedDevices = useMemo(
    () => (allDevices ?? []).filter((device) => device.state === "device"),
    [allDevices],
  );
  useEffect(() => {
    if (!allDevices) return;
    setWorkspaceState((current) =>
      syncWorkspaces(
        current,
        allDevices,
        observedAt ?? new Date().toISOString(),
      ),
    );
  }, [allDevices, observedAt]);

  const scrollMainToTop = useCallback(() => {
    setTimeout(() => {
      window.scrollTo({ top: 0, left: 0 });
      mainRef.current?.scrollTo({ top: 0, left: 0 });
      mainRef.current?.focus();
    }, 0);
  }, []);

  const showWorkspace = useCallback(
    (id: string) => {
      setWorkspaceState((current) => activateWorkspace(current, id));
      scrollMainToTop();
    },
    [scrollMainToTop],
  );

  const openDeviceWorkspace = useCallback(
    (device: Device) => {
      setWorkspaceState((current) =>
        openWorkspace(current, device, activeWorkspace(current).route),
      );
      scrollMainToTop();
    },
    [scrollMainToTop],
  );

  const closeDeviceWorkspace = useCallback((id: string) => {
    setWorkspaceState((current) => closeWorkspace(current, id));
  }, []);

  const reconnectDeviceWorkspace = useCallback((id: string, device: Device) => {
    setWorkspaceState((current) => reconnectWorkspace(current, id, device));
  }, []);

  const routeLabel = useCallback(
    (route: string) =>
      t((NAV_ITEMS.find((item) => item.id === route) ?? NAV_ITEMS[0]).labelKey),
    [t],
  );

  const activeItem = NAV_ITEMS.find((i) => i.id === active) ?? NAV_ITEMS[0];

  useEffect(() => {
    const activeIndex = NAV_ITEMS.findIndex((item) => item.id === active);
    const likelyNext = NAV_ITEMS[activeIndex + 1];
    if (!likelyNext) return;
    const timeout = window.setTimeout(() => preloadRoute(likelyNext), 1_500);
    return () => window.clearTimeout(timeout);
  }, [active]);

  const activateRoute = useCallback((route: NavItem["id"]) => {
    setWorkspaceState((current) =>
      setWorkspaceRoute(current, current.activeId, route),
    );
    setRouteAnnouncement(route);
    setTimeout(() => {
      window.scrollTo({ top: 0, left: 0 });
      sidebarRef.current?.scrollTo({ top: 0, left: 0 });
      mainRef.current?.scrollTo({ top: 0, left: 0 });
      mainRef.current?.focus();
    }, 0);
  }, []);

  return (
    <div className="app-shell min-h-full overflow-hidden bg-anvil-950 text-anvil-100 lg:grid lg:h-full lg:grid-rows-[minmax(0,1fr)_2.15rem]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-circuit-300 focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-anvil-950"
      >
        {t("app.skipToContent")}
      </a>
      <div className="relative flex min-h-full min-w-0 flex-col lg:h-full lg:min-h-0 lg:flex-row">
        <aside
          ref={sidebarRef}
          className="sidebar-shell border-b border-white/10 bg-[#07131b] px-2.5 py-2.5 lg:sticky lg:top-0 lg:flex lg:h-full lg:w-[12rem] lg:shrink-0 lg:flex-col lg:overflow-y-auto lg:border-b-0 lg:border-e lg:border-white/[0.13] lg:px-2 lg:py-2.5"
          aria-label={t("app.sidebarLabel")}
        >
          <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] pb-2.5">
            <Brand state={hb} />
            <button
              type="button"
              className="grid h-8 w-8 shrink-0 place-items-center rounded text-anvil-400 transition hover:bg-white/[0.06] hover:text-anvil-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-circuit-300"
              aria-label={t("palette.title")}
              title={`${t("palette.title")} (Ctrl+K)`}
              onClick={() => palette.setOpen(true)}
            >
              <svg
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="1.75"
                aria-hidden="true"
              >
                <path d="M5 7h14M5 12h14M5 17h14" />
              </svg>
            </button>
          </div>

          <nav
            className="nav-strip mt-2 flex snap-x gap-1 overflow-x-auto pb-2 text-sm lg:block lg:space-y-0.5 lg:overflow-visible lg:pb-0"
            aria-label={t("app.primaryNav")}
          >
            {NAV_ITEMS.map((item) => (
              <NavStub
                key={item.id}
                item={item}
                label={t(item.labelKey)}
                description={t(item.descriptionKey)}
                active={active === item.id}
                onPreload={() => preloadRoute(item)}
                onActivate={() => activateRoute(item.id)}
              />
            ))}
          </nav>

          <div className="mt-2 lg:mt-auto lg:border-t lg:border-white/[0.1] lg:pt-2">
            <ShellActions
              onOpenSettings={() => setShowSettings(true)}
              onOpenGuide={() => setShowOnboarding(true)}
              onOpenAbout={() => setShowAbout(true)}
              theme={theme}
              onToggleTheme={() =>
                setTheme((current) => (current === "dark" ? "light" : "dark"))
              }
            />
          </div>
        </aside>

        <main
          ref={mainRef}
          id="main-content"
          tabIndex={-1}
          aria-label={t(activeItem.labelKey)}
          className="main-shell technical-canvas min-w-0 flex-1 overflow-auto px-3 py-2.5 outline-none sm:px-4 lg:h-full lg:px-4 lg:py-2.5 xl:px-5"
        >
          <div className="mx-auto max-w-[96rem]">
            <WorkspaceTabs
              state={workspaceState}
              devices={authorizedDevices}
              routeLabel={routeLabel}
              onActivate={showWorkspace}
              onClose={closeDeviceWorkspace}
              onOpen={openDeviceWorkspace}
            />
            {workspaceState.workspaces.map((workspace) => (
              <WorkspacePane
                key={workspace.id}
                workspace={workspace}
                active={workspace.id === workspaceState.activeId}
                devices={authorizedDevices}
                onReconnect={reconnectDeviceWorkspace}
                onClose={closeDeviceWorkspace}
              />
            ))}
          </div>
        </main>
      </div>
      <RuntimeRail state={hb} />
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {routeAnnouncement
          ? t("app.routeChanged", {
              route: t(
                NAV_ITEMS.find((item) => item.id === routeAnnouncement)
                  ?.labelKey ?? NAV_ITEMS[0].labelKey,
              ),
            })
          : ""}
      </div>
      {showOnboarding && (
        <OnboardingModal onDismiss={() => setShowOnboarding(false)} />
      )}
      {showDiagnostics && (
        <DiagnosticsCenter onDismiss={() => setShowDiagnostics(false)} />
      )}
      {showSettings && (
        <SettingsModal
          theme={theme}
          onToggleTheme={() =>
            setTheme((current) => (current === "dark" ? "light" : "dark"))
          }
          onDismiss={() => setShowSettings(false)}
        />
      )}
      {showAbout && (
        <AboutModal
          state={hb}
          onRetry={() => void loadHeartbeat()}
          onOpenDiagnostics={() => {
            setShowAbout(false);
            setShowDiagnostics(true);
          }}
          onDismiss={() => setShowAbout(false)}
        />
      )}
      <CommandPalette
        open={palette.open}
        onClose={() => palette.setOpen(false)}
        items={paletteItems}
        onSelect={(item) => {
          if (item.id.startsWith("nav:")) {
            const navId = item.id.slice(4) as NavItem["id"];
            activateRoute(navId);
          }
        }}
      />
    </div>
  );
}

// A snapshot tab keeps text selectable and scrollable but swallows
// activation, so nothing left on screen can start work on a phone.
function blockSnapshotClick(event: ReactMouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}

function blockSnapshotKeys(event: ReactKeyboardEvent) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    event.stopPropagation();
  }
}

/**
 * One device workspace (IMP-52). Every pane stays mounted so a tab keeps its
 * route, filters, Android user and running sessions while another is shown.
 * A pinned pane hands its routes a device list holding only its connection.
 */
function WorkspacePane({
  workspace,
  active,
  devices,
  onReconnect,
  onClose,
}: {
  workspace: Workspace;
  active: boolean;
  devices: Device[];
  onReconnect: (id: string, device: Device) => void;
  onClose: (id: string) => void;
}) {
  const item =
    NAV_ITEMS.find((entry) => entry.id === workspace.route) ?? NAV_ITEMS[0];
  const pinned = workspace.device;
  const snapshot = workspace.disconnectedAt !== null;
  const scope = useMemo(
    () => (pinned ? { device: pinned, frozen: snapshot } : null),
    [pinned, snapshot],
  );
  const frame = useMemo(
    () => ({
      id: workspace.id,
      active,
      readOnly: snapshot,
      pinned: pinned !== null,
    }),
    [workspace.id, active, snapshot, pinned],
  );
  const candidate = useMemo(
    () => reconnectCandidate(workspace, devices),
    [workspace, devices],
  );
  const bannerId = `workspace-${workspace.id}-snapshot`;

  return (
    <DeviceScopeContext.Provider value={scope}>
      <WorkspaceFrameContext.Provider value={frame}>
        <div
          id={`workspace-${workspace.id}`}
          data-workspace={workspace.id}
          hidden={!active}
        >
          {pinned && workspace.disconnectedAt !== null && (
            <SnapshotBanner
              id={bannerId}
              device={pinned}
              disconnectedAt={workspace.disconnectedAt}
              candidate={candidate}
              onReconnect={() => {
                if (candidate) onReconnect(workspace.id, candidate);
              }}
              onClose={() => onClose(workspace.id)}
            />
          )}
          <fieldset
            disabled={snapshot}
            aria-describedby={snapshot ? bannerId : undefined}
            className="m-0 min-w-0 border-0 p-0"
            onClickCapture={snapshot ? blockSnapshotClick : undefined}
            onKeyDownCapture={snapshot ? blockSnapshotKeys : undefined}
          >
            <LazyRoute key={workspace.epoch} item={item} />
          </fieldset>
        </div>
      </WorkspaceFrameContext.Provider>
    </DeviceScopeContext.Provider>
  );
}

function LazyRoute({ item }: { item: NavItem }) {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const routeLabel = t(item.labelKey);

  const retry = () => {
    routeModuleCache.delete(item.id);
    setAttempt((current) => current + 1);
    requestAnimationFrame(() => {
      document.getElementById("main-content")?.focus();
    });
  };

  const failure = (
    <StatePanel
      title={t("app.routeLoadFailed", { route: routeLabel })}
      tone="danger"
      live="assertive"
      actions={
        <Button type="button" variant="danger" size="sm" onClick={retry}>
          {t("app.retryRoute")}
        </Button>
      }
    >
      <p>{t("app.routeLoadFailedBody")}</p>
    </StatePanel>
  );

  const loading = (
    <StatePanel
      title={t("app.routeLoading", { route: routeLabel })}
      tone="info"
      live="polite"
    >
      <p>{t("app.routeLoadingBody")}</p>
    </StatePanel>
  );

  return (
    <div className="route-frame" data-route={item.id}>
      <RouteAttempt
        key={`${item.id}:${attempt}`}
        item={item}
        failure={failure}
        loading={loading}
      />
    </div>
  );
}

function RouteAttempt({
  item,
  failure,
  loading,
}: {
  item: NavItem;
  failure: ReactNode;
  loading: ReactNode;
}) {
  const RouteComponent = useMemo(
    () => lazy(() => loadRouteModule(item)),
    [item],
  );
  return (
    <RouteErrorBoundary fallback={failure}>
      <Suspense fallback={loading}>
        <RouteComponent />
      </Suspense>
    </RouteErrorBoundary>
  );
}

class RouteErrorBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function OnboardingModal({ onDismiss }: { onDismiss: () => void }) {
  const trapRef = useFocusTrap<HTMLDivElement>();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onDismiss]);

  return (
    <div
      ref={trapRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
      tabIndex={-1}
      className="ds-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 outline-none backdrop-blur-sm"
    >
      <OnboardingTour onDismiss={onDismiss} />
    </div>
  );
}

function SettingsModal({
  theme,
  onToggleTheme,
  onDismiss,
}: {
  theme: DroidsmithTheme;
  onToggleTheme: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const trapRef = useFocusTrap<HTMLDivElement>();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onDismiss]);

  return (
    <div
      ref={trapRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      tabIndex={-1}
      className="ds-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 outline-none backdrop-blur-sm"
    >
      <div className="ds-dialog max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-lg border border-white/10 bg-surface-dialog p-5 shadow-2xl sm:p-6">
        <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
          <div>
            <h2
              id="settings-modal-title"
              className="text-lg font-semibold text-anvil-50"
            >
              {t("app.settings")}
            </h2>
            <p className="mt-1 text-sm text-anvil-400">
              {t("app.settingsDescription")}
            </p>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
            {t("common.close")}
          </Button>
        </div>
        <div className="border-b border-white/10 py-5">
          <p className="text-xs font-medium text-anvil-300">
            {t("language.label")}
          </p>
          <LanguageSelector className="mt-2 max-w-sm" />
          <button
            type="button"
            className="mt-4 flex items-center gap-2 text-xs text-anvil-300 hover:text-anvil-50"
            onClick={onToggleTheme}
            aria-label={t("theme.toggle")}
          >
            <span className="font-medium">{t("theme.label")}:</span>
            <span>{t(`theme.${theme}`)}</span>
          </button>
        </div>
        <div className="pt-5">
          <SettingsDataControls embedded />
        </div>
      </div>
    </div>
  );
}

function AboutModal({
  state,
  onRetry,
  onOpenDiagnostics,
  onDismiss,
}: {
  state: LoadState;
  onRetry: () => void;
  onOpenDiagnostics: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const trapRef = useFocusTrap<HTMLDivElement>();
  const [repositoryError, setRepositoryError] = useState<string | null>(null);

  const handleOpenRepository = async () => {
    setRepositoryError(null);
    if (!inTauri()) {
      window.open(DROIDSMITH_REPOSITORY_URL, "_blank", "noopener,noreferrer");
      return;
    }
    try {
      await callOpenRepository();
    } catch (error) {
      setRepositoryError(errorMessage(error));
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onDismiss]);

  return (
    <div
      ref={trapRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="about-modal-title"
      tabIndex={-1}
      className="ds-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 outline-none backdrop-blur-sm"
    >
      <div className="ds-dialog max-h-[min(90vh,52rem)] w-full max-w-2xl overflow-y-auto rounded-lg border border-white/10 bg-surface-dialog p-6 shadow-2xl">
        <div className="flex items-start gap-4">
          <LogoMark />
          <div className="min-w-0">
            <h2
              id="about-modal-title"
              className="text-xl font-semibold text-anvil-50"
            >
              {t("app.name")}
            </h2>
            <p className="mt-1 text-sm text-anvil-400">{t("app.tagline")}</p>
          </div>
        </div>
        <p className="mt-5 text-sm leading-6 text-anvil-300">
          {t("app.aboutDescription")}
        </p>
        <AboutRuntime state={state} onRetry={onRetry} />
        <section
          aria-labelledby="about-licensing-title"
          className="mt-6 border-t border-white/10 pt-5"
        >
          <h3
            id="about-licensing-title"
            className="text-sm font-semibold text-anvil-100"
          >
            {t("app.licensing")}
          </h3>
          <p className="mt-2 text-xs leading-5 text-anvil-400">
            {t("app.licenseSummary")}
          </p>
          <details open className="mt-4 rounded-md border border-white/10">
            <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-anvil-200">
              {t("app.mitLicense")}
            </summary>
            <pre className="max-h-44 overflow-auto whitespace-pre-wrap border-t border-white/10 bg-black/20 p-3 font-mono text-[0.68rem] leading-4 text-anvil-300">
              {mitLicense.trim()}
            </pre>
          </details>
          <h4 className="mt-5 text-xs font-semibold uppercase tracking-[0.14em] text-anvil-400">
            {t("app.thirdPartyNotices")}
          </h4>
          <ul className="mt-2 grid gap-2">
            {thirdPartyNotices.notices.map((notice) => (
              <li
                key={notice.id}
                className="rounded-md border border-white/10 bg-black/10 p-3 text-xs"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <strong className="text-anvil-100">{notice.component}</strong>
                  <span className="font-mono text-circuit-200">
                    {notice.license}
                  </span>
                </div>
                <p className="mt-1 leading-5 text-anvil-400">{notice.usage}</p>
                <dl className="mt-2 grid gap-1 text-[0.68rem] text-anvil-500 sm:grid-cols-[4.5rem_minmax(0,1fr)]">
                  <dt>{t("app.noticeStatus")}</dt>
                  <dd className="break-words font-mono">{notice.status}</dd>
                  <dt>{t("app.noticeSource")}</dt>
                  <dd className="break-all font-mono">{notice.source}</dd>
                </dl>
              </li>
            ))}
          </ul>
        </section>
        {repositoryError && (
          <p role="alert" className="mt-4 text-xs text-red-200">
            {t("app.repositoryOpenFailed", { message: repositoryError })}
          </p>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-2 border-t border-white/10 pt-4">
          <Button type="button" variant="ghost" onClick={onDismiss}>
            {t("common.close")}
          </Button>
          <Button type="button" variant="ghost" onClick={handleOpenRepository}>
            {t("app.openRepository")}
          </Button>
          <Button type="button" onClick={onOpenDiagnostics}>
            <DiagnosticsIcon />
            {t("diagnostics.open")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function AboutRuntime({
  state,
  onRetry,
}: {
  state: LoadState;
  onRetry: () => void;
}) {
  const { t } = useTranslation();

  if (state.status === "loading") {
    return (
      <p className="mt-4 text-xs text-anvil-500">{t("runtime.checking")}</p>
    );
  }

  if (state.status === "error") {
    return (
      <div className="mt-4 flex items-center justify-between gap-3 text-xs text-red-200">
        <span>{t("runtime.failed")}</span>
        <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
          {t("runtime.retry")}
        </Button>
      </div>
    );
  }

  return (
    <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-anvil-500">
      <span>
        {state.status === "ok"
          ? t("app.version", { version: state.value.version })
          : t("runtime.browserPreview")}
      </span>
      <span aria-hidden="true">•</span>
      <span>
        {state.status === "ok"
          ? t("runtime.desktop")
          : t("runtime.notAttached")}
      </span>
    </div>
  );
}

function RuntimeRail({ state }: { state: LoadState }) {
  const { t } = useTranslation();
  const devicesState = useDeviceStore((store) => store.devicesState);
  const health = useDeviceStore((store) => store.health);
  const deviceCount =
    devicesState.kind === "ok" ? devicesState.value.devices.length : 0;
  const adbResolved =
    devicesState.kind === "ok" && devicesState.value.adb_resolved;
  const statusLabel =
    devicesState.kind === "no_tauri"
      ? t("runtime.browserPreview")
      : devicesState.kind === "loading"
        ? t("runtime.checking")
        : adbResolved
          ? `${t("devices.adbReady")} · ${t("runtime.desktop")}`
          : t("devices.adbMissing");

  return (
    <footer
      className="runtime-rail hidden min-w-0 items-center border-t border-white/[0.13] bg-[#061019] px-4 text-[0.72rem] text-anvil-400 lg:flex"
      aria-label={t("runtime.desktop")}
    >
      <span className="flex items-center gap-2 text-anvil-200">
        <span
          className={cn(
            "h-2 w-2 rounded-sm",
            adbResolved ? "bg-emerald-300" : "bg-amber-300",
          )}
          aria-hidden="true"
        />
        {statusLabel}
      </span>
      <RuntimeDivider />
      <span>{t("common.deviceCount", { count: deviceCount })}</span>
      {health?.client_version && (
        <>
          <RuntimeDivider />
          <span>
            {t("devices.health.client")} {health.client_version}
          </span>
        </>
      )}
      {health?.usb_backend && (
        <>
          <RuntimeDivider />
          <span>
            {t("devices.health.usbBackend")}: {health.usb_backend}
          </span>
        </>
      )}
      {health?.mdns_enabled != null && (
        <>
          <RuntimeDivider />
          <span>
            {t("devices.health.mdns")}: {health.mdns_enabled ? "ON" : "OFF"}
          </span>
        </>
      )}
      <span className="ms-auto text-anvil-500">
        {state.status === "ok"
          ? t("app.version", { version: state.value.version })
          : t("app.name")}
      </span>
    </footer>
  );
}

function RuntimeDivider() {
  return <span className="mx-4 h-4 w-px bg-white/[0.14]" aria-hidden="true" />;
}

function ShellActions({
  className,
  onOpenSettings,
  onOpenGuide,
  onOpenAbout,
  theme,
  onToggleTheme,
}: {
  className?: string;
  onOpenSettings: () => void;
  onOpenGuide: () => void;
  onOpenAbout: () => void;
  theme: DroidsmithTheme;
  onToggleTheme: () => void;
}) {
  const { t } = useTranslation();

  return (
    <div className={cn("grid gap-0", className)}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-full justify-start px-2.5"
        onClick={onOpenSettings}
      >
        <SettingsIcon />
        {t("app.settings")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-full justify-start px-2.5"
        onClick={onToggleTheme}
        aria-label={t("theme.toggle")}
      >
        <span aria-hidden="true">{theme === "dark" ? "☼" : "◐"}</span>
        {t(`theme.${theme === "dark" ? "light" : "dark"}`)}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-full justify-start px-2.5"
        onClick={onOpenGuide}
      >
        <HelpIcon />
        {t("app.help")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-full justify-start px-2.5"
        onClick={onOpenAbout}
      >
        <AboutIcon />
        {t("app.about")}
      </Button>
    </div>
  );
}

function LanguageSelector({ className }: { className?: string }) {
  const { t, i18n } = useTranslation();
  const [languageError, setLanguageError] = useState<{
    kind: "load" | "save";
    message: string;
  } | null>(null);
  const persistenceRevision = useRef(0);
  const persistenceQueue = useRef<Promise<void>>(Promise.resolve());
  const currentLanguage =
    normalizeLanguage(i18n.resolvedLanguage ?? i18n.language) ?? "en";

  const handleChange = useCallback(
    async (event: ChangeEvent<HTMLSelectElement>) => {
      const nextLanguage = normalizeLanguage(event.target.value);
      if (!nextLanguage) return;
      const revision = ++persistenceRevision.current;
      setLanguageError(null);
      try {
        await loadDroidsmithLanguage(nextLanguage);
        if (revision !== persistenceRevision.current) return;
        await i18n.changeLanguage(nextLanguage);
      } catch (error) {
        if (revision === persistenceRevision.current) {
          setLanguageError({ kind: "load", message: errorMessage(error) });
        }
        return;
      }

      const save = persistenceQueue.current.then(async () => {
        await setStoredLanguage(nextLanguage);
      });
      persistenceQueue.current = save.catch(() => undefined);
      try {
        await save;
      } catch (error) {
        if (revision === persistenceRevision.current) {
          setLanguageError({ kind: "save", message: errorMessage(error) });
        }
      }
    },
    [i18n],
  );

  return (
    <label className={cn("block", className)}>
      <span className="sr-only">{t("language.label")}</span>
      <select
        value={currentLanguage}
        onChange={(event) => void handleChange(event)}
        aria-label={t("language.label")}
        aria-describedby={
          languageError ? "language-persistence-error" : undefined
        }
        className="ds-field h-9 w-full rounded-md border border-transparent bg-white/[0.035] px-3 text-xs text-anvil-300 outline-none transition hover:bg-white/[0.06] focus:border-circuit-300/60 focus:ring-2 focus:ring-circuit-300/20"
      >
        {SUPPORTED_LANGUAGES.map((language) => (
          <option key={language.code} value={language.code}>
            {t(language.labelKey)}
          </option>
        ))}
      </select>
      {languageError && (
        <span
          id="language-persistence-error"
          role="alert"
          className="mt-1 block text-xs text-red-300"
        >
          {t(
            languageError.kind === "load"
              ? "language.loadFailed"
              : "language.saveFailed",
            { message: languageError.message },
          )}
        </span>
      )}
    </label>
  );
}

function Brand({ state }: { state: LoadState }) {
  const { t } = useTranslation();

  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2.5">
        <LogoMark />
        <div className="min-w-0">
          <h1 className="truncate text-[0.98rem] font-semibold tracking-[-0.015em] text-anvil-50">
            {t("app.name")}
          </h1>
          <p className="sr-only">{t("app.tagline")}</p>
        </div>
      </div>
      {state.status === "ok" && (
        <span className="sr-only">
          {t("app.version", { version: state.value.version })}
        </span>
      )}
    </div>
  );
}

function NavStub({
  item,
  label,
  description,
  active,
  onPreload,
  onActivate,
}: {
  item: NavItem;
  label: string;
  description: string;
  active: boolean;
  onPreload: () => void;
  onActivate: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onActivate}
      onFocus={onPreload}
      onPointerEnter={onPreload}
      aria-current={active ? "page" : undefined}
      aria-describedby={`${item.id}-description`}
      className={cn(
        "group relative flex min-h-9 min-w-[11.5rem] items-center gap-2.5 rounded-none px-2.5 py-1.5 text-start text-[0.7rem] uppercase tracking-[0.08em] transition duration-150 lg:min-w-0",
        "snap-start",
        "focus:outline-none focus-visible:ring-2 focus-visible:ring-circuit-300 focus-visible:ring-offset-2 focus-visible:ring-offset-anvil-950",
        active
          ? "bg-circuit-300/[0.08] text-circuit-100 before:absolute before:inset-y-0 before:start-0 before:w-0.5 before:bg-circuit-300"
          : "text-anvil-300 hover:bg-white/[0.04] hover:text-anvil-50",
      )}
    >
      <NavIcon id={item.id} active={active} />
      <span className="min-w-0 flex-1">
        <span className="font-medium">{label}</span>
        <span id={`${item.id}-description`} className="sr-only">
          {description}
        </span>
      </span>
    </button>
  );
}

function LogoMark() {
  return (
    <img
      src={droidsmithLogo}
      alt=""
      className="h-8 w-8 shrink-0 rounded"
      aria-hidden="true"
    />
  );
}

function SettingsIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3A1.7 1.7 0 0 0 10 3v-.2h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z" />
    </svg>
  );
}

function HelpIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M9.8 9a2.3 2.3 0 1 1 3.3 2.1c-.8.4-1.1.9-1.1 1.7M12 16.5h.01" />
    </svg>
  );
}

function AboutIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 10.5V17M12 7h.01" />
    </svg>
  );
}

function DiagnosticsIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      aria-hidden="true"
    >
      <path d="M5 5.5h14v13H5zM8 9h3M8 12h8M8 15h6" />
      <path d="m15.5 7.5 1 1 2-2" />
    </svg>
  );
}

function NavIcon({ id, active }: { id: NavItem["id"]; active: boolean }) {
  const className = cn(
    "mt-0.5 h-5 w-5 shrink-0 transition",
    active ? "text-circuit-100" : "text-anvil-500 group-hover:text-anvil-300",
  );

  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.75"
      aria-hidden="true"
    >
      {id === "devices" && (
        <>
          <path d="M8 4.5h8a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2Z" />
          <path d="M10 7.5h4M10 16.5h4" />
        </>
      )}
      {id === "wireless" && (
        <>
          <path d="M7.25 14.25a6.75 6.75 0 0 1 9.5 0M4.5 11.25a10.6 10.6 0 0 1 15 0M10 17.25a2.85 2.85 0 0 1 4 0" />
          <path d="M12 20h.01" />
        </>
      )}
      {id === "apps" && (
        <>
          <path d="M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z" />
        </>
      )}
      {id === "debloat" && (
        <>
          <path d="M12 4.5 18 7v4.5c0 3.75-2.4 6.6-6 8-3.6-1.4-6-4.25-6-8V7l6-2.5Z" />
          <path d="m9.5 12.25 1.7 1.7 3.6-4" />
        </>
      )}
      {id === "profiles" && (
        <>
          <path d="M7 4.5h8l3 3v12H7a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2Z" />
          <path d="M15 4.5v3h3M8.5 11h6M8.5 14.5h6" />
        </>
      )}
      {id === "mirror" && (
        <>
          <path d="M8 4.5h8a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2Z" />
          <path d="M9 8h6v5H9zM10.5 16.5h3" />
        </>
      )}
      {id === "console" && (
        <>
          <path d="m5 7 4 4-4 4M11 16h8" />
        </>
      )}
      {id === "logcat" && (
        <>
          <path d="M6 6h12M6 10h8M6 14h12M6 18h6" />
        </>
      )}
      {id === "fastboot" && (
        <>
          <path d="m13 3.5-7 10h5l-1 7 7-10h-5l1-7Z" />
        </>
      )}
      {id === "tuning" && (
        <>
          <path d="M4 7h5M13 7h7M4 12h9M17 12h3M4 17h2M10 17h10" />
          <circle cx="11" cy="7" r="2" />
          <circle cx="15" cy="12" r="2" />
          <circle cx="8" cy="17" r="2" />
        </>
      )}
      {id === "apk-analyzer" && (
        <>
          <path d="M6 3.5h8l4 4v5.25M14 3.5v4h4" />
          <path d="M10.5 20.5H6v-17M8.5 11h5M8.5 14h3" />
          <circle cx="16" cy="17" r="3" />
          <path d="m18.25 19.25 2.25 2.25" />
        </>
      )}
    </svg>
  );
}
