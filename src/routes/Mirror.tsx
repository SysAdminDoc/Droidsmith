import { useCallback, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  errorMessage,
  callLaunchScrcpy,
  callListPackages,
  callLocateScrcpy,
  callScrcpyCapabilities,
  callScrcpySessionStatus,
  callSelectHostPath,
  callStopScrcpy,
  deviceTarget,
  inTauri,
  type DeviceTarget,
  type ScrcpyCapabilities,
  type ScrcpySession,
} from "../lib/tauri";
import {
  resolveAuthorizedTarget,
  useAuthorizedDevices,
  useTransportAuthorization,
} from "../lib/useAuthorizedDevices";
import { formatDateTime } from "../lib/i18n";
import { useTargetOperation } from "../lib/targetOperation";
import {
  loadStoredMirrorPreset,
  resetStoredMirrorPreset,
  saveStoredMirrorPreset,
} from "../lib/settings";
import { deviceIdentityKey } from "../lib/deviceIdentity";

import {
  DEFAULT_MIRROR_PRESET,
  isValidPackageName,
  type KeyboardMode,
  type MirrorPreset,
} from "./mirrorPresets";
import {
  canRetryEncoderConstraints,
  IGNORE_ENCODER_CONSTRAINTS_FLAG,
} from "./mirrorRecovery";

import {
  Badge,
  Button,
  Card,
  EmptyState,
  FieldInput,
  FieldSelect,
  PaneHeader,
  RevealInFolderButton,
  StatePanel,
  TransportBadge,
  TransportTrustNotice,
} from "./common";

type ScrcpyState =
  | { kind: "checking" }
  | { kind: "found"; path: string }
  | { kind: "not_found" };

type CapabilityState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "ready"; value: ScrcpyCapabilities }
  | { kind: "error"; message: string };

type SessionState =
  | { kind: "idle" }
  | { kind: "launching" }
  | { kind: "running"; session: ScrcpySession }
  | { kind: "ended"; session: ScrcpySession }
  | { kind: "error"; message: string };

const KEYBOARD_MODES: { value: KeyboardMode; labelKey: string }[] = [
  { value: "default", labelKey: "mirror.keyboardDefault" },
  { value: "sdk", labelKey: "mirror.keyboardSdk" },
  { value: "uhid", labelKey: "mirror.keyboardUhid" },
  { value: "aoa", labelKey: "mirror.keyboardAoa" },
  { value: "disabled", labelKey: "mirror.keyboardDisabled" },
];

const CAPTURE_ORIENTATIONS = [
  "0",
  "90",
  "180",
  "270",
  "flip0",
  "flip90",
  "flip180",
  "flip270",
  "@",
  "@0",
  "@90",
  "@180",
  "@270",
  "@flip0",
  "@flip90",
  "@flip180",
  "@flip270",
] as const;

export default function MirrorRoute() {
  const startAppListId = useId();
  const { t } = useTranslation();
  const { devicesState, authorizedDevices } = useAuthorizedDevices();
  const [scrcpyState, setScrcpyState] = useState<ScrcpyState>({
    kind: "checking",
  });
  const [selectedTarget, setSelectedTarget] = useState<DeviceTarget | null>(
    null,
  );
  const {
    accepted: transportOverrideAccepted,
    setAccepted: setTransportOverrideAccepted,
    authorizedTarget,
  } = useTransportAuthorization(selectedTarget);
  const [session, setSession] = useState<SessionState>({ kind: "idle" });
  const [recordingPath, setRecordingPath] = useState<string | null>(null);
  const [capabilityState, setCapabilityState] = useState<CapabilityState>({
    kind: "idle",
  });
  const [capabilityProbeRevision, setCapabilityProbeRevision] = useState(0);
  const inventoryOperation = useTargetOperation(
    authorizedTarget,
    "mirror-app-inventory",
  );
  const capabilityOperation = useTargetOperation(
    selectedTarget,
    `mirror-capabilities:${capabilityProbeRevision}`,
  );
  const presetOperation = useTargetOperation(selectedTarget, "mirror-preset");
  const sessionOperation = useTargetOperation(
    authorizedTarget,
    "mirror-session",
  );
  const [preset, setPreset] = useState<MirrorPreset>(DEFAULT_MIRROR_PRESET);
  const [presetMessage, setPresetMessage] = useState<string | null>(null);
  // On-demand package inventory for the launch-app (--start-app) picker.
  const [appInventory, setAppInventory] = useState<
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "ready"; packages: string[] }
    | { kind: "error"; message: string }
  >({ kind: "idle" });
  const loadAppInventory = useCallback(async () => {
    if (!authorizedTarget) return;
    const lease = inventoryOperation.begin();
    setAppInventory({ kind: "loading" });
    try {
      const packages = await callListPackages(authorizedTarget, "all");
      lease.commit(() =>
        setAppInventory({
          kind: "ready",
          packages: packages.map((entry) => entry.package).sort(),
        }),
      );
    } catch (error) {
      lease.commit(() =>
        setAppInventory({ kind: "error", message: errorMessage(error) }),
      );
    }
  }, [authorizedTarget, inventoryOperation]);

  const checkScrcpy = useCallback(async () => {
    if (!inTauri()) return;
    setScrcpyState({ kind: "checking" });
    try {
      const path = await callLocateScrcpy();
      if (path) {
        setScrcpyState({ kind: "found", path });
      } else {
        setScrcpyState({ kind: "not_found" });
      }
    } catch {
      setScrcpyState({ kind: "not_found" });
    }
  }, []);

  useEffect(() => {
    void checkScrcpy();
  }, [checkScrcpy]);

  useEffect(() => {
    setSelectedTarget((previous) =>
      resolveAuthorizedTarget(previous, authorizedDevices),
    );
  }, [authorizedDevices]);

  useEffect(() => {
    if (!selectedTarget) {
      setAppInventory({ kind: "idle" });
      return;
    }
    const lease = presetOperation.begin();
    setPresetMessage(null);
    // A mirror session belongs to a specific device — reset tracking when
    // the target changes so the UI doesn't show device A's running session
    // (and disabled launch button) while device B is selected. The A scrcpy
    // window keeps running independently.
    setSession({ kind: "idle" });
    setRecordingPath(null);
    setAppInventory({ kind: "idle" });
    setPreset(DEFAULT_MIRROR_PRESET);
    void loadStoredMirrorPreset(deviceIdentityKey(selectedTarget))
      .then((stored) => {
        lease.commit(() => setPreset(stored));
      })
      .catch((error) => {
        lease.commit(() => {
          setPreset(DEFAULT_MIRROR_PRESET);
          setPresetMessage(
            t("mirror.presetLoadFailed", {
              message: errorMessage(error),
            }),
          );
        });
      });
  }, [presetOperation, selectedTarget, t]);

  useEffect(() => {
    if (scrcpyState.kind !== "found" || !selectedTarget) {
      setCapabilityState({ kind: "idle" });
      return;
    }
    const lease = capabilityOperation.begin();
    setCapabilityState({ kind: "checking" });
    void callScrcpyCapabilities(selectedTarget)
      .then((value) => {
        lease.commit(() => setCapabilityState({ kind: "ready", value }));
      })
      .catch((error) => {
        lease.commit(() => {
          setCapabilityState({
            kind: "error",
            message: errorMessage(error),
          });
        });
      });
  }, [
    capabilityOperation,
    capabilityProbeRevision,
    scrcpyState.kind,
    selectedTarget,
  ]);

  useEffect(() => {
    if (capabilityState.kind !== "ready") return;
    setPreset((previous) => {
      const videoCodec = capabilityState.value.available_video_codecs.includes(
        previous.videoCodec,
      )
        ? previous.videoCodec
        : (capabilityState.value.available_video_codecs[0] ?? "h264");
      const videoEncoder = capabilityState.value.video_encoders.some(
        (encoder) =>
          encoder.codec === videoCodec &&
          encoder.name === previous.videoEncoder,
      )
        ? previous.videoEncoder
        : "";
      return { ...previous, videoCodec, videoEncoder };
    });
  }, [capabilityState]);

  const runningSessionId =
    session.kind === "running" ? session.session.id : null;

  useEffect(() => {
    if (runningSessionId === null) return;
    const timer = window.setInterval(() => {
      const lease = sessionOperation.begin();
      void callScrcpySessionStatus(runningSessionId)
        .then((next) => {
          lease.commit(() =>
            setSession((current) => {
              if (
                current.kind !== "running" ||
                current.session.id !== runningSessionId
              ) {
                return current;
              }
              return next.state === "running"
                ? { kind: "running", session: next }
                : { kind: "ended", session: next };
            }),
          );
        })
        .catch((e) => {
          // Guard like the success path: a status poll for a superseded
          // session must not clobber a freshly-launched one.
          lease.commit(() =>
            setSession((current) => {
              if (
                current.kind !== "running" ||
                current.session.id !== runningSessionId
              ) {
                return current;
              }
              return { kind: "error", message: errorMessage(e) };
            }),
          );
        });
    }, 2000);
    return () => window.clearInterval(timer);
  }, [runningSessionId, sessionOperation]);

  const savePreset = useCallback(async () => {
    if (!selectedTarget) return;
    const lease = presetOperation.begin();
    try {
      await saveStoredMirrorPreset(deviceIdentityKey(selectedTarget), preset);
      lease.commit(() =>
        setPresetMessage(
          t("mirror.presetSaved", { serial: selectedTarget.serial }),
        ),
      );
    } catch (error) {
      lease.commit(() =>
        setPresetMessage(
          t("mirror.presetSaveFailed", {
            message: errorMessage(error),
          }),
        ),
      );
    }
  }, [preset, presetOperation, selectedTarget, t]);

  const resetPreset = useCallback(async () => {
    const lease = presetOperation.begin();
    setPreset(DEFAULT_MIRROR_PRESET);
    try {
      if (selectedTarget) {
        await resetStoredMirrorPreset(deviceIdentityKey(selectedTarget));
      }
      lease.commit(() => setPresetMessage(t("mirror.presetReset")));
    } catch (error) {
      lease.commit(() =>
        setPresetMessage(
          t("mirror.presetSaveFailed", {
            message: errorMessage(error),
          }),
        ),
      );
    }
  }, [presetOperation, selectedTarget, t]);

  const launchMirror = useCallback(
    async (retrySessionId?: number) => {
      if (
        !selectedTarget ||
        !authorizedTarget ||
        scrcpyState.kind !== "found" ||
        capabilityState.kind !== "ready"
      )
        return;
      const lease = sessionOperation.begin();
      setSession({ kind: "launching" });
      try {
        const recordingGrant =
          preset.recording && retrySessionId === undefined
            ? await callSelectHostPath(
                "scrcpy_record_save",
                `droidsmith-recording-${new Date().toISOString().slice(0, 10)}.mp4`,
              )
            : null;
        if (!lease.isCurrent()) return;
        if (
          retrySessionId === undefined &&
          preset.recording &&
          !recordingGrant
        ) {
          setSession({ kind: "idle" });
          return;
        }
        if (retrySessionId === undefined) {
          setRecordingPath(recordingGrant?.local_path ?? null);
        }
        const next = await callLaunchScrcpy(
          {
            serial: selectedTarget.serial,
            target: authorizedTarget,
            max_size: parsePositiveInt(preset.maxSize),
            bit_rate: preset.bitRate.trim() || null,
            no_audio: preset.noAudio,
            keyboard_mode: preset.keyboardMode,
            video_codec: preset.videoCodec,
            video_encoder: preset.videoEncoder || null,
            turn_screen_off: preset.turnScreenOff,
            stay_awake: preset.stayAwake,
            show_touches: preset.showTouches,
            flex_display: preset.flexDisplay,
            keep_active: preset.keepActive,
            max_fps: parsePositiveInt(preset.maxFps),
            fullscreen: preset.fullscreen,
            always_on_top: preset.alwaysOnTop,
            no_control: preset.noControl,
            crop: preset.crop.trim() || null,
            display_orientation: preset.displayOrientation || null,
            display_id: parseDisplayId(preset.displayId),
            mouse_mode:
              preset.mouseMode === "default" ? null : preset.mouseMode,
            screen_off_timeout: parsePositiveInt(preset.screenOffTimeout),
            audio_codec:
              preset.audioCodec === "default" ? null : preset.audioCodec,
            new_display: preset.newDisplay.trim() || null,
            audio_source:
              preset.audioSource === "output" ? null : preset.audioSource,
            video_source: preset.videoSource === "camera" ? "camera" : null,
            camera_facing:
              preset.videoSource === "camera" ? preset.cameraFacing : null,
            camera_size:
              preset.videoSource === "camera" && preset.cameraSize.trim()
                ? preset.cameraSize.trim()
                : null,
            camera_torch: preset.videoSource === "camera" && preset.cameraTorch,
            camera_zoom:
              preset.videoSource === "camera" && preset.cameraZoom.trim()
                ? preset.cameraZoom.trim()
                : null,
            capture_orientation: preset.captureOrientation || null,
            no_clipboard_autosync: preset.noClipboardAutosync,
            push_target: preset.pushTarget.trim() || null,
            display_ime_policy: preset.displayImePolicy || null,
            no_vd_destroy_content: preset.noVdDestroyContent,
            start_app: preset.startApp.trim() || null,
            no_window: preset.noWindow,
            ignore_video_encoder_constraints:
              retrySessionId !== undefined ||
              preset.ignoreVideoEncoderConstraints,
          },
          recordingGrant?.id,
          retrySessionId,
        );
        if (!lease.isCurrent()) {
          // The backend validated and launched the original immutable target,
          // but that session no longer belongs to the visible selection. Stop it
          // immediately so a late response cannot leave an untracked window or
          // recording running for the previous device.
          try {
            await callStopScrcpy(next.id);
          } catch {
            // The visible target owns a different lifecycle; never surface a
            // stale cleanup failure over its session state.
          }
          return;
        }
        lease.commit(() => setSession({ kind: "running", session: next }));
      } catch (e) {
        lease.commit(() =>
          setSession({
            kind: "error",
            message: errorMessage(e),
          }),
        );
      }
    },
    [
      authorizedTarget,
      capabilityState.kind,
      selectedTarget,
      scrcpyState,
      preset,
      sessionOperation,
    ],
  );

  const stopMirror = useCallback(async () => {
    if (session.kind !== "running") return;
    const lease = sessionOperation.begin();
    try {
      const stopped = await callStopScrcpy(session.session.id);
      lease.commit(() => setSession({ kind: "ended", session: stopped }));
    } catch (e) {
      lease.commit(() =>
        setSession({
          kind: "error",
          message: errorMessage(e),
        }),
      );
    }
  }, [session, sessionOperation]);

  return (
    <>
      <PaneHeader
        title={t("mirror.title")}
        description={t("mirror.description")}
        meta={
          <div className="flex flex-wrap items-center gap-2">
            {scrcpyState.kind === "found" && (
              <Badge tone="success">{t("mirror.scrcpyFound")}</Badge>
            )}
            {capabilityState.kind === "ready" && (
              <Badge tone="info">scrcpy {capabilityState.value.version}</Badge>
            )}
            {scrcpyState.kind === "not_found" && (
              <Badge tone="warning">{t("mirror.scrcpyMissingShort")}</Badge>
            )}
            {scrcpyState.kind === "checking" && (
              <Badge tone="info">{t("common.checking")}</Badge>
            )}
            {selectedTarget && (
              <>
                <Badge tone="info">
                  <code className="font-mono">{selectedTarget.serial}</code>
                </Badge>
                <TransportBadge kind={selectedTarget.transport_kind} />
              </>
            )}
          </div>
        }
      />

      <section className="mt-4 max-w-none space-y-3">
        {devicesState.kind === "no_tauri" && (
          <StatePanel title={t("common.desktopRequired")} tone="info">
            <p>{t("mirror.desktopRequiredBody")}</p>
          </StatePanel>
        )}

        {scrcpyState.kind === "not_found" && (
          <StatePanel title={t("mirror.scrcpyMissing")} tone="warning">
            <p>
              {t("mirror.scrcpyInstallPrefix")} <code>scrcpy.org</code>{" "}
              {t("mirror.scrcpyInstallSuffix")}
            </p>
            <pre className="mt-2 rounded-md border border-white/10 bg-white/[0.04] p-3 font-mono text-xs text-anvil-200">
              {`# Windows (scoop)\nscoop install scrcpy\n\n# macOS (brew)\nbrew install scrcpy\n\n# Linux (apt)\nsudo apt install scrcpy`}
            </pre>
            <div className="mt-3">
              <Button
                type="button"
                size="sm"
                onClick={() => void checkScrcpy()}
              >
                {t("common.checkAgain")}
              </Button>
            </div>
          </StatePanel>
        )}

        {scrcpyState.kind === "found" && (
          <>
            {authorizedDevices.length === 0 && (
              <StatePanel title={t("common.noAuthorized")} tone="warning">
                <p>{t("mirror.noAuthorizedBody")}</p>
              </StatePanel>
            )}

            {authorizedDevices.length > 1 && (
              <Card className="p-4">
                <h3 className="text-sm font-semibold text-anvil-50">
                  {t("common.targetDevice")}
                </h3>
                <div className="mt-3 flex flex-wrap gap-2">
                  {authorizedDevices.map((d) => (
                    <Button
                      key={`${d.transport_id ?? d.serial}:${d.connection_generation}`}
                      type="button"
                      variant={
                        d.transport_id === selectedTarget?.transport_id &&
                        d.connection_generation ===
                          selectedTarget?.connection_generation
                          ? "primary"
                          : "secondary"
                      }
                      size="sm"
                      disabled={session.kind === "launching"}
                      onClick={() => setSelectedTarget(deviceTarget(d))}
                    >
                      {d.model ?? d.serial}
                    </Button>
                  ))}
                </div>
              </Card>
            )}

            <TransportTrustNotice
              target={selectedTarget}
              accepted={transportOverrideAccepted}
              onAcceptedChange={setTransportOverrideAccepted}
            />

            {selectedTarget && capabilityState.kind === "checking" && (
              <StatePanel title={t("mirror.probingCapabilities")} tone="info">
                <p>{t("mirror.probingCapabilitiesBody")}</p>
              </StatePanel>
            )}

            {selectedTarget && capabilityState.kind === "error" && (
              <StatePanel
                title={t("mirror.capabilityProbeFailed")}
                tone="danger"
                actions={
                  <Button
                    type="button"
                    size="sm"
                    onClick={() =>
                      setCapabilityProbeRevision((revision) => revision + 1)
                    }
                  >
                    {t("common.checkAgain")}
                  </Button>
                }
              >
                <p>{capabilityState.message}</p>
              </StatePanel>
            )}

            {capabilityState.kind === "ready" &&
              capabilityState.value.probe_warning && (
                <StatePanel
                  title={t("mirror.capabilityProbeLimited")}
                  tone="warning"
                >
                  <p>{capabilityState.value.probe_warning}</p>
                </StatePanel>
              )}

            {/* Advisory only: a known-vulnerable scrcpy is never blocked from
                launching, but the host risk is stated before the user points it
                at a device. */}
            {capabilityState.kind === "ready" &&
              capabilityState.value.security.status === "known_vulnerable" && (
                <StatePanel title={t("mirror.security.title")} tone="warning">
                  <p>
                    {t("mirror.security.body", {
                      version: capabilityState.value.version,
                      advisories:
                        capabilityState.value.security.advisories.join(", "),
                      floor:
                        capabilityState.value.security.security_floor_version,
                    })}
                  </p>
                  {capabilityState.value.security.source_url && (
                    <p className="mt-2 break-all font-mono text-xs text-anvil-300">
                      {capabilityState.value.security.source_url}
                    </p>
                  )}
                </StatePanel>
              )}

            {selectedTarget && (
              <Card className="p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-anvil-50">
                      {t("mirror.options")}
                    </h3>
                    <p className="mt-1 text-xs text-anvil-400">
                      {t("mirror.scrcpyAt")}{" "}
                      <code className="text-anvil-200">{scrcpyState.path}</code>
                    </p>
                    {capabilityState.kind === "ready" && (
                      <p className="mt-1 text-xs text-anvil-400">
                        {t("mirror.negotiatedCapabilities", {
                          version: capabilityState.value.version,
                          count:
                            capabilityState.value.available_video_codecs.length,
                        })}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void savePreset()}
                    >
                      {t("mirror.savePreset")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => void resetPreset()}
                    >
                      {t("mirror.resetPreset")}
                    </Button>
                  </div>
                </div>
                {presetMessage && (
                  <p role="status" className="mt-3 text-xs text-circuit-100">
                    {presetMessage}
                  </p>
                )}

                <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  <label className="grid gap-1.5">
                    <span className="text-xs font-medium text-anvil-400">
                      {t("mirror.maxSize")}
                    </span>
                    <FieldInput
                      type="text"
                      value={preset.maxSize}
                      onChange={(e) =>
                        setPreset((prev) => ({
                          ...prev,
                          maxSize: e.target.value,
                        }))
                      }
                      placeholder="1024"
                      inputMode="numeric"
                      className="font-mono"
                    />
                  </label>
                  <label className="grid gap-1.5">
                    <span className="text-xs font-medium text-anvil-400">
                      {t("mirror.maxFps")}
                    </span>
                    <FieldInput
                      type="text"
                      value={preset.maxFps}
                      onChange={(e) =>
                        setPreset((prev) => ({
                          ...prev,
                          maxFps: e.target.value.replace(/\D/g, "").slice(0, 3),
                        }))
                      }
                      placeholder={t("mirror.maxFpsPlaceholder")}
                      inputMode="numeric"
                      className="font-mono"
                    />
                  </label>
                  <label className="grid gap-1.5">
                    <span className="text-xs font-medium text-anvil-400">
                      {t("mirror.crop")}
                    </span>
                    <FieldInput
                      type="text"
                      value={preset.crop}
                      onChange={(e) =>
                        setPreset((prev) => ({
                          ...prev,
                          crop: e.target.value
                            .replace(/[^\d:]/g, "")
                            .slice(0, 27),
                        }))
                      }
                      placeholder="1224:1440:0:0"
                      inputMode="numeric"
                      className="font-mono"
                    />
                  </label>
                  <label className="grid gap-1.5">
                    <span className="text-xs font-medium text-anvil-400">
                      {t("mirror.screenOffTimeout")}
                    </span>
                    <FieldInput
                      type="text"
                      value={preset.screenOffTimeout}
                      onChange={(e) =>
                        setPreset((prev) => ({
                          ...prev,
                          screenOffTimeout: e.target.value
                            .replace(/\D/g, "")
                            .slice(0, 6),
                        }))
                      }
                      placeholder={t("mirror.screenOffTimeoutPlaceholder")}
                      inputMode="numeric"
                      className="font-mono"
                    />
                  </label>
                  <label className="grid gap-1.5">
                    <span className="text-xs font-medium text-anvil-400">
                      {t("mirror.displayOrientation")}
                    </span>
                    <FieldSelect
                      value={preset.displayOrientation}
                      onChange={(event) =>
                        setPreset((previous) => ({
                          ...previous,
                          displayOrientation: event.target
                            .value as MirrorPreset["displayOrientation"],
                        }))
                      }
                    >
                      <option value="">{t("mirror.orientationDefault")}</option>
                      <option value="0">0°</option>
                      <option value="90">90°</option>
                      <option value="180">180°</option>
                      <option value="270">270°</option>
                      <option value="flip0">
                        {t("mirror.orientationFlip")} 0°
                      </option>
                      <option value="flip90">
                        {t("mirror.orientationFlip")} 90°
                      </option>
                      <option value="flip180">
                        {t("mirror.orientationFlip")} 180°
                      </option>
                      <option value="flip270">
                        {t("mirror.orientationFlip")} 270°
                      </option>
                    </FieldSelect>
                  </label>
                  {capabilityState.kind === "ready" &&
                    capabilityState.value.supports_display_id &&
                    capabilityState.value.displays.length > 0 && (
                      <label className="grid gap-1.5">
                        <span className="text-xs font-medium text-anvil-400">
                          {t("mirror.displayId")}
                        </span>
                        <FieldSelect
                          value={preset.displayId}
                          onChange={(event) =>
                            setPreset((previous) => ({
                              ...previous,
                              displayId: event.target.value,
                            }))
                          }
                        >
                          <option value="">
                            {t("mirror.displayIdDefault")}
                          </option>
                          {capabilityState.value.displays.map((display) => (
                            <option key={display.id} value={display.id}>
                              {displayLabel(display)}
                            </option>
                          ))}
                        </FieldSelect>
                      </label>
                    )}
                  {capabilityState.kind === "ready" &&
                    capabilityState.value.supports_capture_orientation && (
                      <label className="grid gap-1.5">
                        <span className="text-xs font-medium text-anvil-400">
                          {t("mirror.captureOrientation")}
                        </span>
                        <FieldSelect
                          value={preset.captureOrientation}
                          onChange={(event) =>
                            setPreset((previous) => ({
                              ...previous,
                              captureOrientation: event.target
                                .value as MirrorPreset["captureOrientation"],
                            }))
                          }
                        >
                          <option value="">
                            {t("mirror.orientationDefault")}
                          </option>
                          {CAPTURE_ORIENTATIONS.map((orientation) => (
                            <option key={orientation} value={orientation}>
                              {orientation}
                            </option>
                          ))}
                        </FieldSelect>
                      </label>
                    )}
                  <label className="grid gap-1.5">
                    <span className="text-xs font-medium text-anvil-400">
                      {t("mirror.audioCodec")}
                    </span>
                    <FieldSelect
                      value={preset.audioCodec}
                      onChange={(event) =>
                        setPreset((previous) => ({
                          ...previous,
                          audioCodec: event.target
                            .value as MirrorPreset["audioCodec"],
                        }))
                      }
                      disabled={preset.noAudio}
                    >
                      <option value="default">
                        {t("mirror.audioCodecDefault")}
                      </option>
                      <option value="opus">Opus</option>
                      <option value="aac">AAC</option>
                      <option value="flac">FLAC</option>
                      <option value="raw">{t("mirror.audioCodecRaw")}</option>
                    </FieldSelect>
                  </label>
                  <label className="grid gap-1.5">
                    <span className="text-xs font-medium text-anvil-400">
                      {t("mirror.audioSource")}
                    </span>
                    <FieldSelect
                      value={preset.audioSource}
                      onChange={(event) =>
                        setPreset((previous) => ({
                          ...previous,
                          audioSource: event.target.value,
                        }))
                      }
                      disabled={preset.noAudio}
                    >
                      <option value="output">
                        {t("mirror.audioSourceOutput")}
                      </option>
                      <option value="mic">{t("mirror.audioSourceMic")}</option>
                      {capabilityState.kind === "ready" &&
                        capabilityState.value
                          .supports_audio_source_expansion && (
                          <>
                            <option value="mic-unprocessed">
                              {t("mirror.audioSourceMicUnprocessed")}
                            </option>
                            <option value="mic-voice-communication">
                              {t("mirror.audioSourceMicVoiceComm")}
                            </option>
                            <option value="mic-voice-recognition">
                              {t("mirror.audioSourceMicVoiceRec")}
                            </option>
                            <option value="voice-call">
                              {t("mirror.audioSourceVoiceCall")}
                            </option>
                            <option value="playback">
                              {t("mirror.audioSourcePlayback")}
                            </option>
                          </>
                        )}
                    </FieldSelect>
                  </label>
                  {capabilityState.kind === "ready" &&
                    capabilityState.value.supports_new_display && (
                      <label className="grid gap-1.5 sm:col-span-2">
                        <span className="text-xs font-medium text-anvil-400">
                          {t("mirror.newDisplay")}
                        </span>
                        <FieldInput
                          type="text"
                          value={preset.newDisplay}
                          onChange={(e) =>
                            setPreset((prev) => ({
                              ...prev,
                              newDisplay: e.target.value
                                .replace(/[^\dx/]/g, "")
                                .slice(0, 15),
                            }))
                          }
                          placeholder="1920x1080/240"
                          inputMode="text"
                          className="font-mono"
                        />
                      </label>
                    )}
                  {capabilityState.kind === "ready" &&
                    capabilityState.value.supports_push_target && (
                      <label className="grid gap-1.5 sm:col-span-2">
                        <span className="text-xs font-medium text-anvil-400">
                          {t("mirror.pushTarget")}
                        </span>
                        <FieldInput
                          type="text"
                          value={preset.pushTarget}
                          onChange={(e) =>
                            setPreset((prev) => ({
                              ...prev,
                              pushTarget: sanitizePushTargetInput(
                                e.target.value,
                              ).slice(0, 4096),
                            }))
                          }
                          placeholder="/sdcard/Download/"
                          inputMode="text"
                          className="font-mono"
                        />
                      </label>
                    )}
                  {capabilityState.kind === "ready" &&
                    capabilityState.value.supports_start_app && (
                      <label className="grid gap-1.5 sm:col-span-2">
                        <span className="text-xs font-medium text-anvil-400">
                          {t("mirror.startApp")}
                        </span>
                        <div className="flex gap-2">
                          <FieldInput
                            type="text"
                            value={preset.startApp}
                            onChange={(e) =>
                              setPreset((prev) => ({
                                ...prev,
                                startApp: e.target.value
                                  .replace(/[^A-Za-z0-9._-]/g, "")
                                  .slice(0, 255),
                              }))
                            }
                            placeholder="com.example.app"
                            inputMode="text"
                            className="min-w-0 flex-1 font-mono"
                            list={startAppListId}
                            autoComplete="off"
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => void loadAppInventory()}
                            disabled={
                              !authorizedTarget ||
                              appInventory.kind === "loading"
                            }
                          >
                            {appInventory.kind === "loading"
                              ? t("mirror.startAppLoading")
                              : t("mirror.startAppLoad")}
                          </Button>
                        </div>
                        <datalist id={startAppListId}>
                          {appInventory.kind === "ready" &&
                            appInventory.packages.map((pkg) => (
                              <option key={pkg} value={pkg} />
                            ))}
                        </datalist>
                        {appInventory.kind === "ready" && (
                          <span className="text-xs text-anvil-500">
                            {t("mirror.startAppLoaded", {
                              count: appInventory.packages.length,
                            })}
                          </span>
                        )}
                        {appInventory.kind === "error" && (
                          <span
                            className="text-xs text-amber-200"
                            role="status"
                          >
                            {t("mirror.startAppError", {
                              message: appInventory.message,
                            })}
                          </span>
                        )}
                        {preset.startApp.trim() !== "" &&
                          !isValidPackageName(preset.startApp.trim()) && (
                            <span
                              className="text-xs text-amber-200"
                              role="status"
                            >
                              {t("mirror.startAppInvalid")}
                            </span>
                          )}
                        <span className="text-xs text-anvil-500">
                          {t("mirror.startAppHint")}
                        </span>
                      </label>
                    )}
                  {capabilityState.kind === "ready" &&
                    capabilityState.value.supports_camera && (
                      <label className="grid gap-1.5">
                        <span className="text-xs font-medium text-anvil-400">
                          {t("mirror.videoSource")}
                        </span>
                        <FieldSelect
                          value={preset.videoSource}
                          onChange={(event) =>
                            setPreset((previous) => ({
                              ...previous,
                              videoSource: event.target.value,
                            }))
                          }
                        >
                          <option value="display">
                            {t("mirror.videoSourceDisplay")}
                          </option>
                          <option value="camera">
                            {t("mirror.videoSourceCamera")}
                          </option>
                        </FieldSelect>
                      </label>
                    )}
                  {preset.videoSource === "camera" &&
                    capabilityState.kind === "ready" &&
                    capabilityState.value.supports_camera && (
                      <>
                        <label className="grid gap-1.5">
                          <span className="text-xs font-medium text-anvil-400">
                            {t("mirror.cameraFacing")}
                          </span>
                          <FieldSelect
                            value={preset.cameraFacing}
                            onChange={(event) =>
                              setPreset((previous) => ({
                                ...previous,
                                cameraFacing: event.target.value,
                              }))
                            }
                          >
                            <option value="back">
                              {t("mirror.cameraFacingBack")}
                            </option>
                            <option value="front">
                              {t("mirror.cameraFacingFront")}
                            </option>
                            <option value="external">
                              {t("mirror.cameraFacingExternal")}
                            </option>
                          </FieldSelect>
                        </label>
                        <label className="grid gap-1.5">
                          <span className="text-xs font-medium text-anvil-400">
                            {t("mirror.cameraSize")}
                          </span>
                          <FieldInput
                            type="text"
                            value={preset.cameraSize}
                            onChange={(e) =>
                              setPreset((prev) => ({
                                ...prev,
                                cameraSize: e.target.value
                                  .replace(/[^\dx]/g, "")
                                  .slice(0, 11),
                              }))
                            }
                            placeholder="1920x1080"
                            inputMode="text"
                            className="font-mono"
                          />
                        </label>
                        {capabilityState.value.supports_camera_zoom && (
                          <label className="grid gap-1.5">
                            <span className="text-xs font-medium text-anvil-400">
                              {t("mirror.cameraZoom")}
                            </span>
                            <FieldInput
                              type="text"
                              value={preset.cameraZoom}
                              onChange={(e) =>
                                setPreset((prev) => ({
                                  ...prev,
                                  cameraZoom: e.target.value
                                    .replace(/[^\d.]/g, "")
                                    .slice(0, 12),
                                }))
                              }
                              placeholder="1.0"
                              inputMode="decimal"
                              className="font-mono"
                            />
                          </label>
                        )}
                        {capabilityState.value.supports_camera_torch && (
                          <Toggle
                            checked={preset.cameraTorch}
                            onChange={(checked) =>
                              setPreset((prev) => ({
                                ...prev,
                                cameraTorch: checked,
                              }))
                            }
                            label={t("mirror.cameraTorch")}
                          />
                        )}
                      </>
                    )}
                  <label className="grid gap-1.5">
                    <span className="text-xs font-medium text-anvil-400">
                      {t("mirror.videoCodec")}
                    </span>
                    <FieldSelect
                      value={preset.videoCodec}
                      onChange={(event) =>
                        setPreset((previous) => ({
                          ...previous,
                          videoCodec: event.target
                            .value as MirrorPreset["videoCodec"],
                          videoEncoder: "",
                        }))
                      }
                      disabled={capabilityState.kind !== "ready"}
                    >
                      {(capabilityState.kind === "ready"
                        ? capabilityState.value.available_video_codecs
                        : ["h264"]
                      ).map((codec) => (
                        <option key={codec} value={codec}>
                          {codec.toUpperCase()}
                        </option>
                      ))}
                    </FieldSelect>
                  </label>
                  <label className="grid gap-1.5">
                    <span className="text-xs font-medium text-anvil-400">
                      {t("mirror.videoEncoder")}
                    </span>
                    <FieldSelect
                      value={preset.videoEncoder}
                      onChange={(event) =>
                        setPreset((previous) => ({
                          ...previous,
                          videoEncoder: event.target.value,
                        }))
                      }
                      disabled={capabilityState.kind !== "ready"}
                      className="font-mono text-xs"
                    >
                      <option value="">{t("mirror.encoderAutomatic")}</option>
                      {(capabilityState.kind === "ready"
                        ? capabilityState.value.video_encoders.filter(
                            (encoder) => encoder.codec === preset.videoCodec,
                          )
                        : []
                      ).map((encoder) => (
                        <option key={encoder.name} value={encoder.name}>
                          {encoder.name}
                          {encoder.software
                            ? ` (${t("mirror.encoderSoftware")})`
                            : ""}
                        </option>
                      ))}
                    </FieldSelect>
                  </label>
                  <label className="grid gap-1.5">
                    <span className="text-xs font-medium text-anvil-400">
                      {t("mirror.bitRate")}
                    </span>
                    <FieldInput
                      type="text"
                      value={preset.bitRate}
                      onChange={(e) =>
                        setPreset((prev) => ({
                          ...prev,
                          bitRate: e.target.value,
                        }))
                      }
                      placeholder="8M"
                      className="font-mono"
                    />
                  </label>
                  <label className="grid gap-1.5">
                    <span className="text-xs font-medium text-anvil-400">
                      {t("mirror.keyboardMode")}
                    </span>
                    <FieldSelect
                      value={preset.keyboardMode}
                      onChange={(e) =>
                        setPreset((prev) => ({
                          ...prev,
                          keyboardMode: e.target.value as KeyboardMode,
                        }))
                      }
                    >
                      {KEYBOARD_MODES.map((mode) => (
                        <option key={mode.value} value={mode.value}>
                          {t(mode.labelKey)}
                        </option>
                      ))}
                    </FieldSelect>
                  </label>
                  {capabilityState.kind === "ready" &&
                    capabilityState.value.supports_mouse && (
                      <label className="grid gap-1.5">
                        <span className="text-xs font-medium text-anvil-400">
                          {t("mirror.mouseMode")}
                        </span>
                        <FieldSelect
                          value={preset.mouseMode}
                          onChange={(event) =>
                            setPreset((previous) => ({
                              ...previous,
                              mouseMode: event.target
                                .value as MirrorPreset["mouseMode"],
                            }))
                          }
                        >
                          <option value="default">
                            {t("mirror.mouseModeDefault")}
                          </option>
                          <option value="sdk">SDK</option>
                          <option value="uhid">UHID</option>
                          <option value="aoa">AOA</option>
                          <option value="disabled">
                            {t("mirror.keyboardDisabled")}
                          </option>
                        </FieldSelect>
                      </label>
                    )}
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <Toggle
                    checked={preset.noAudio}
                    onChange={(checked) =>
                      setPreset((prev) => ({ ...prev, noAudio: checked }))
                    }
                    label={t("mirror.disableAudio")}
                  />
                  <Toggle
                    checked={preset.recording}
                    onChange={(checked) =>
                      setPreset((prev) => ({ ...prev, recording: checked }))
                    }
                    label={t("mirror.recordSession")}
                  />
                  <Toggle
                    checked={preset.turnScreenOff}
                    onChange={(checked) =>
                      setPreset((prev) => ({
                        ...prev,
                        turnScreenOff: checked,
                      }))
                    }
                    label={t("mirror.turnScreenOff")}
                  />
                  <Toggle
                    checked={preset.stayAwake}
                    onChange={(checked) =>
                      setPreset((prev) => ({ ...prev, stayAwake: checked }))
                    }
                    label={t("mirror.stayAwake")}
                  />
                  <Toggle
                    checked={preset.showTouches}
                    onChange={(checked) =>
                      setPreset((prev) => ({ ...prev, showTouches: checked }))
                    }
                    label={t("mirror.showTouches")}
                  />
                  <Toggle
                    checked={preset.fullscreen}
                    onChange={(checked) =>
                      setPreset((prev) => ({ ...prev, fullscreen: checked }))
                    }
                    label={t("mirror.fullscreen")}
                  />
                  <Toggle
                    checked={preset.alwaysOnTop}
                    onChange={(checked) =>
                      setPreset((prev) => ({ ...prev, alwaysOnTop: checked }))
                    }
                    label={t("mirror.alwaysOnTop")}
                  />
                  <Toggle
                    checked={preset.noControl}
                    onChange={(checked) =>
                      setPreset((prev) => ({ ...prev, noControl: checked }))
                    }
                    label={t("mirror.noControl")}
                  />
                  {capabilityState.kind === "ready" &&
                    capabilityState.value.supports_no_clipboard_autosync && (
                      <Toggle
                        checked={preset.noClipboardAutosync}
                        onChange={(checked) =>
                          setPreset((prev) => ({
                            ...prev,
                            noClipboardAutosync: checked,
                          }))
                        }
                        label={t("mirror.noClipboardAutosync")}
                      />
                    )}
                  {capabilityState.kind === "ready" &&
                    capabilityState.value.supports_flex_display && (
                      <Toggle
                        checked={preset.flexDisplay}
                        onChange={(checked) =>
                          setPreset((prev) => ({
                            ...prev,
                            flexDisplay: checked,
                          }))
                        }
                        label={t("mirror.flexDisplay")}
                      />
                    )}
                  {capabilityState.kind === "ready" &&
                    capabilityState.value.supports_keep_active && (
                      <Toggle
                        checked={preset.keepActive}
                        onChange={(checked) =>
                          setPreset((prev) => ({
                            ...prev,
                            keepActive: checked,
                          }))
                        }
                        label={t("mirror.keepActive")}
                      />
                    )}
                  {capabilityState.kind === "ready" &&
                    capabilityState.value.supports_no_vd_destroy_content && (
                      <Toggle
                        checked={preset.noVdDestroyContent}
                        onChange={(checked) =>
                          setPreset((prev) => ({
                            ...prev,
                            noVdDestroyContent: checked,
                          }))
                        }
                        label={t("mirror.noVdDestroyContent")}
                      />
                    )}
                  {capabilityState.kind === "ready" &&
                    capabilityState.value.supports_no_window && (
                      <Toggle
                        checked={preset.noWindow}
                        onChange={(checked) =>
                          setPreset((prev) => ({
                            ...prev,
                            noWindow: checked,
                          }))
                        }
                        label={t("mirror.noWindow")}
                      />
                    )}
                  {capabilityState.kind === "ready" &&
                    capabilityState.value
                      .supports_ignore_video_encoder_constraints && (
                      <Toggle
                        checked={preset.ignoreVideoEncoderConstraints}
                        onChange={(checked) =>
                          setPreset((previous) => ({
                            ...previous,
                            ignoreVideoEncoderConstraints: checked,
                          }))
                        }
                        label={t("mirror.ignoreEncoderConstraints")}
                      />
                    )}
                </div>

                {preset.ignoreVideoEncoderConstraints && (
                  <p
                    className="mt-3 text-sm leading-5 text-amber-100"
                    role="status"
                  >
                    {t("mirror.ignoreEncoderConstraintsRisk")}
                  </p>
                )}

                {capabilityState.kind === "ready" &&
                  capabilityState.value.supports_display_ime_policy && (
                    <label className="mt-4 flex flex-col gap-1 text-xs text-anvil-300">
                      <span>{t("mirror.displayImePolicy")}</span>
                      <FieldSelect
                        value={preset.displayImePolicy}
                        onChange={(e) =>
                          setPreset((prev) => ({
                            ...prev,
                            displayImePolicy: e.target.value,
                          }))
                        }
                        className="w-56"
                      >
                        <option value="">
                          {t("mirror.displayImePolicyDefault")}
                        </option>
                        <option value="local">local</option>
                        <option value="hide">hide</option>
                        <option value="fallback">fallback</option>
                      </FieldSelect>
                    </label>
                  )}

                {preset.recording && (
                  <p className="mt-4 rounded-md border border-circuit-300/20 bg-circuit-300/10 p-3 text-xs leading-5 text-anvil-300">
                    {t("mirror.recordDestinationHint")}
                  </p>
                )}

                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => void launchMirror()}
                    disabled={
                      capabilityState.kind !== "ready" ||
                      session.kind === "launching" ||
                      session.kind === "running"
                    }
                  >
                    {session.kind === "launching"
                      ? t("mirror.launching")
                      : session.kind === "running"
                        ? t("mirror.sessionActive")
                        : t("mirror.launch")}
                  </Button>
                  {session.kind === "running" && (
                    <Button
                      type="button"
                      variant="danger"
                      onClick={() => void stopMirror()}
                    >
                      {t("mirror.stopSession")}
                    </Button>
                  )}
                  {session.kind === "running" && (
                    <Badge tone="success">PID {session.session.pid}</Badge>
                  )}
                </div>
              </Card>
            )}

            {appInventory.kind === "ready" &&
              appInventory.packages.length === 0 && (
                <EmptyState
                  className="mt-4"
                  title={t("mirror.startAppEmptyTitle")}
                >
                  {t("mirror.startAppEmptyBody")}
                </EmptyState>
              )}

            {session.kind === "error" && (
              <StatePanel
                title={t("mirror.launchFailed")}
                tone="danger"
                live="assertive"
              >
                <p>{session.message}</p>
              </StatePanel>
            )}

            {session.kind === "running" && (
              <SessionPanel session={session.session} tone="success" />
            )}

            {session.kind === "ended" && (
              <SessionPanel
                session={session.session}
                tone={
                  session.session.state === "exited" &&
                  session.session.exit_code !== 0
                    ? "danger"
                    : "warning"
                }
              />
            )}

            {session.kind === "ended" &&
              capabilityState.kind === "ready" &&
              canRetryEncoderConstraints(
                session.session,
                capabilityState.value,
              ) && (
                <StatePanel
                  title={t("mirror.encoderConstraintRecoveryTitle")}
                  tone="warning"
                  actions={
                    <Button
                      type="button"
                      onClick={() => void launchMirror(session.session.id)}
                    >
                      {t("mirror.retryWithEncoderConstraintOverride")}
                    </Button>
                  }
                >
                  <p>{t("mirror.encoderConstraintRecoveryBody")}</p>
                  <code className="mt-2 block font-mono text-xs text-amber-100">
                    {IGNORE_ENCODER_CONSTRAINTS_FLAG}
                  </code>
                </StatePanel>
              )}

            {session.kind === "ended" && recordingPath && (
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-xs text-anvil-300">
                  {t("mirror.recordingSavedTo", { path: recordingPath })}
                </p>
                <RevealInFolderButton path={recordingPath} />
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex min-h-10 items-center gap-2 border-b border-white/10 px-1 py-2">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-white/20 bg-white/[0.06] text-circuit-300 focus:ring-2 focus:ring-circuit-300/30"
      />
      <span className="text-sm text-anvil-200">{label}</span>
    </label>
  );
}

function SessionPanel({
  session,
  tone,
}: {
  session: ScrcpySession;
  tone: "success" | "warning" | "danger";
}) {
  const { t, i18n } = useTranslation();
  const running = session.state === "running";
  const failed =
    session.state === "exited" &&
    session.exit_code !== 0 &&
    session.exit_reason !== null;
  return (
    <StatePanel
      title={
        running
          ? t("mirror.sessionRunning")
          : failed
            ? t(`mirror.failureReasons.${session.exit_reason}.title`)
            : t("mirror.sessionEndedTitle")
      }
      tone={tone}
    >
      <p>
        {running
          ? t("mirror.sessionRunningBody", { pid: session.pid })
          : failed
            ? t(`mirror.failureReasons.${session.exit_reason}.body`)
            : t("mirror.sessionEndedBody", {
                code: session.exit_code ?? t("common.notReported"),
              })}
      </p>
      <p className="mt-2 text-xs text-anvil-400">
        {t("mirror.sessionStarted", {
          time: formatDateTime(
            session.started_at,
            i18n.resolvedLanguage ?? i18n.language,
          ),
        })}
      </p>
      <pre className="mt-3 overflow-auto rounded-md border border-white/10 bg-black/30 p-3 font-mono text-xs leading-5 text-anvil-200">
        scrcpy {session.args.join(" ")}
      </pre>
      {session.stderr_tail && (
        <div className="mt-3">
          <p className="text-xs font-medium text-anvil-400">
            {t("mirror.stderrTail")}
          </p>
          <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-white/10 bg-black/30 p-3 font-mono text-xs leading-5 text-anvil-200">
            {session.stderr_tail}
          </pre>
        </div>
      )}
    </StatePanel>
  );
}

function parsePositiveInt(value: string): number | null {
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseDisplayId(value: string): number | null {
  if (!/^\d{1,10}$/u.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 0xffffffff
    ? parsed
    : null;
}

function displayLabel(display: ScrcpyCapabilities["displays"][number]): string {
  const dimensions =
    display.width !== null && display.height !== null
      ? ` (${display.width}x${display.height})`
      : "";
  return `${display.id}${dimensions}`;
}

function sanitizePushTargetInput(value: string): string {
  return Array.from(value)
    .filter(
      (character) =>
        character.charCodeAt(0) >= 0x20 && !"\\`$;|&<>".includes(character),
    )
    .join("");
}
