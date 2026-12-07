import { Channel } from "@tauri-apps/api/core";

import {
  commands,
  type ActionContext as GeneratedActionContext,
  type ActionRequest as GeneratedActionRequest,
  type AdbRecoveryResult,
  type AppMemoryLimit,
  type AndroidUser,
  type AppPackage,
  type AppPackageMetadata,
  type AppliedAction as GeneratedAppliedAction,
  type ApplyActionResult as GeneratedApplyActionResult,
  type BaselineActionInput,
  type BaselinePack,
  type BatchActionItemResult as GeneratedBatchActionItemResult,
  type BatchActionPlan as GeneratedBatchActionPlan,
  type BatchActionResult as GeneratedBatchActionResult,
  type BaselineRoundTrip,
  type BugreportCaptureResult,
  type Device,
  type DeviceInfo,
  type ExplainFailureRequest,
  type ExplainPackageHazardsRequest,
  type FingerprintObservation,
  type Quirk,
  type DeviceSetting,
  type DeviceSettingChange,
  type DeviceLifecycleEvent,
  type DeviceState,
  type DeviceTarget as GeneratedDeviceTarget,
  type DisconnectResult,
  type DropboxEntryText,
  type DropboxListing,
  type FastbootDevice,
  type FleetRunResult,
  type FleetReportView,
  type Heartbeat,
  type HostArtifact,
  type HostDoctorReport,
  type ApkAnalysis,
  type ExportedDevicePack,
  type HostPathGrant,
  type HostPathPurpose,
  type ImportedPack,
  type InstallOptions,
  type InstallPackageResult,
  type JournalEntry as GeneratedJournalEntry,
  type LaunchScrcpyRequest,
  type LayoutSnapshot,
  type LegacySettingsImport,
  type LogcatQuery,
  type LogcatQueryLibrary,
  type LogcatQueryScope,
  type ListDevicesResult,
  type ListWirelessServicesResult,
  type NetworkConnection,
  type OperationEvent,
  type PackageBackupPreflight,
  type PackageActionCapabilities,
  type PackageExportResult,
  type PackageFilter,
  type PackageListing,
  type Pack as GeneratedPack,
  type PackCandidate as GeneratedPackCandidate,
  type PackEntry as GeneratedPackEntry,
  type PackListing as GeneratedPackListing,
  type PackTargets as GeneratedPackTargets,
  type PermissionInfo,
  type PerfettoCapabilities,
  type PerfettoCaptureResult,
  type PlanPackRequest as GeneratedPlanPackRequest,
  type PlannedAction as GeneratedPlannedAction,
  type PlannedPack as GeneratedPlannedPack,
  type ProcessExitHistory,
  type ProcessInfo,
  type RunningService,
  type UninstallRecoveryAssessment,
  type UninstallRecoveryEvidence,
  type Profile,
  type ProfilePreview,
  type RecoveryBaselineDiff as GeneratedRecoveryBaselineDiff,
  type RemoteFileMutationPlan,
  type RemoteFileMutationRequest,
  type RemoteListing,
  type GnirehtetSession,
  type SavedResult,
  type ScrcpyCapabilities as GeneratedScrcpyCapabilities,
  type ScrcpySession,
  type ScrcpyVideoEncoder as GeneratedScrcpyVideoEncoder,
  type ShellActionPlan as GeneratedShellActionPlan,
  type SettingsExportResult,
  type SettingsImportMode,
  type SettingsImportPreview,
  type SettingsImportResult,
  type SettingsLanguage,
  type SettingsLoadResult,
  type SettingsScope,
  type SettingsSnapshot,
  type MirrorPreset as GeneratedSettingsMirrorPreset,
  type SupportPreview,
  type WipeResult,
  type WirelessCommandResult,
  type WirelessConnectRequest,
  type WirelessDeviceRisk,
  type WirelessEndpoint,
  type WirelessFailureDiagnostics,
  type WirelessFailureHintCode,
  type WirelessHistorySnapshot,
  type WirelessPairRequest,
} from "./bindings";
import i18n from "./i18n";

export * from "./bindings";

type RequiredFields<T, K extends keyof T> = Omit<T, K> & Required<Pick<T, K>>;

/**
 * Generated inputs retain Rust's serde-default optionality. The renderer
 * receives these records after backend normalization, so refine only those
 * guaranteed output fields used by the UI.
 */
export type DeviceTarget = RequiredFields<
  GeneratedDeviceTarget,
  "transport_kind" | "untrusted_transport_override"
>;
export type ActionContext = RequiredFields<
  GeneratedActionContext,
  | "confirmation_source"
  | "permission"
  | "shell_argv"
  | "device_control_restore_argv"
  | "device_control_expected_before"
  | "transport_override"
  | "restore_enabled_state"
  | "batch_id"
>;
export type ActionRequest = Omit<
  GeneratedActionRequest,
  "target" | "user_id" | "context"
> & {
  target: DeviceTarget;
  user_id: number;
  context?: ActionContext;
};
export type PlannedAction = Omit<GeneratedPlannedAction, "request"> & {
  request: ActionRequest;
};
export type { UninstallRecoveryAssessment, UninstallRecoveryEvidence };
export type AppliedAction = Omit<
  GeneratedAppliedAction,
  "plan" | "before_state" | "after_state"
> & {
  plan: PlannedAction;
  before_state: string;
  after_state: string;
};
export type JournalEntry = Omit<
  GeneratedJournalEntry,
  "applied" | "outcome" | "failure"
> & {
  applied: AppliedAction;
  outcome: NonNullable<GeneratedJournalEntry["outcome"]>;
  failure: string | null;
};
export type ApplyActionResult = Omit<GeneratedApplyActionResult, "entry"> & {
  entry: JournalEntry;
};
export type BatchActionPlan = Omit<GeneratedBatchActionPlan, "plans"> & {
  plans: PlannedAction[];
};
export type BatchActionItemResult = Omit<
  GeneratedBatchActionItemResult,
  "entry"
> & {
  entry: JournalEntry | null;
};
export type BatchActionResult = Omit<GeneratedBatchActionResult, "items"> & {
  items: BatchActionItemResult[];
};
export type PackEntry = RequiredFields<
  GeneratedPackEntry,
  "depends_on" | "needed_by" | "labels"
>;
export type PackTargets = RequiredFields<
  GeneratedPackTargets,
  | "manufacturer"
  | "rom"
  | "model"
  | "build_fingerprint"
  | "android_min"
  | "android_max"
  | "user_scope"
>;
export type Pack = Omit<
  GeneratedPack,
  "id" | "revision" | "targets" | "packages" | "provenance"
> & {
  id: string;
  revision: number;
  targets: PackTargets;
  packages: PackEntry[];
  provenance: NonNullable<GeneratedPack["provenance"]>;
};
export type PackCandidate = Omit<GeneratedPackCandidate, "pack"> & {
  pack: Pack;
};
export type PackListing = Omit<GeneratedPackListing, "packs"> & {
  packs: PackCandidate[];
};
export type PlanPackRequest = RequiredFields<
  GeneratedPlanPackRequest,
  "override_compatibility"
>;
export type PlannedPack = Omit<GeneratedPlannedPack, "plans"> & {
  plans: PlannedAction[];
};
export type RecoveryBaselineDiff = Omit<
  GeneratedRecoveryBaselineDiff,
  "plans"
> & { plans: PlannedAction[] };
export type ShellActionPlan = Omit<GeneratedShellActionPlan, "plan"> & {
  plan: PlannedAction | null;
};
export type ScrcpyVideoEncoder = Omit<GeneratedScrcpyVideoEncoder, "codec"> & {
  codec: ScrcpyVideoCodec;
};
export type ScrcpyCapabilities = Omit<
  GeneratedScrcpyCapabilities,
  "available_video_codecs" | "video_encoders"
> & {
  available_video_codecs: ScrcpyVideoCodec[];
  video_encoders: ScrcpyVideoEncoder[];
};

/** Compatibility aliases for established renderer-facing names. */
export type SavedDiagnostics = SavedResult;
export type WipeDiagnosticsResult = WipeResult;
export type SerializedDeviceState = DeviceState | { Other: string };

export type OperationOptions<TEvent = OperationEvent> = {
  operationId?: string;
  onEvent?: (event: TEvent) => void;
};

export type ScrcpyVideoCodec = "h264" | "h265" | "av1" | "vp8" | "vp9";

export type LaunchScrcpyOptions = Omit<
  LaunchScrcpyRequest,
  "max_size" | "bit_rate" | "keyboard_mode" | "video_codec" | "video_encoder"
> & {
  max_size?: number | null;
  bit_rate?: string | null;
  keyboard_mode?: string | null;
  video_codec?: ScrcpyVideoCodec | null;
  video_encoder?: string | null;
};

let operationCounter = 0;

export function deviceTarget(device: Device): DeviceTarget {
  const {
    serial,
    transport_id,
    connection_generation,
    transport_kind,
    model,
    product,
    device: codename,
    build_fingerprint,
  } = device;
  return {
    serial,
    transport_id,
    connection_generation,
    transport_kind,
    untrusted_transport_override: false,
    model,
    product,
    device: codename,
    build_fingerprint,
  };
}

export function requiresTransportOverride(
  target: DeviceTarget | null | undefined,
): boolean {
  return (
    target?.transport_kind === "legacy_tcp" ||
    target?.transport_kind === "unknown_tcp"
  );
}

export function withTransportOverride(
  target: DeviceTarget,
  accepted: boolean,
): DeviceTarget {
  return {
    ...target,
    untrusted_transport_override: accepted && requiresTransportOverride(target),
  };
}

export function newOperationId(prefix: string): string {
  operationCounter += 1;
  const safePrefix = prefix.toLowerCase().replace(/[^a-z0-9_.-]/g, "-");
  return `${safePrefix}-${Date.now().toString(36)}-${operationCounter.toString(36)}`;
}

function operationChannel<TEvent>(
  prefix: string,
  options?: OperationOptions<TEvent>,
): { operationId: string; channel: Channel<TEvent> } {
  const operationId = options?.operationId ?? newOperationId(prefix);
  const channel = new Channel<TEvent>();
  channel.onmessage = (event) => options?.onEvent?.(event);
  return { operationId, channel };
}

function rendererRecord<T>(value: unknown): T {
  // Rust fills serde-defaulted fields before any command returns. Specta
  // correctly keeps them optional for inputs; this facade exposes the stricter
  // post-deserialization shape already guaranteed by the backend.
  return value as T;
}

export class WirelessCommandFailure extends Error {
  readonly code: string;
  readonly hintCode: WirelessFailureHintCode | null;
  readonly diagnostics: WirelessFailureDiagnostics | null;

  constructor(
    message: string,
    code = "wireless_adb_failed",
    hintCode: WirelessFailureHintCode | null = null,
    diagnostics: WirelessFailureDiagnostics | null = null,
  ) {
    super(message);
    this.name = "WirelessCommandFailure";
    this.code = code;
    this.hintCode = hintCode;
    this.diagnostics = diagnostics;
  }
}

export function summarizeState(s: SerializedDeviceState): string {
  if (typeof s === "string") return s.replace(/_/g, " ");
  const raw = "other" in s ? s.other : s.Other;
  return `other (${raw})`;
}

/** True only inside the Tauri runtime, not the plain Vite development page. */
export function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function callHeartbeat(): Promise<Heartbeat> {
  return commands.heartbeat();
}

export type SettingsMirrorPreset = GeneratedSettingsMirrorPreset;

export async function callInitializeSettings(
  legacy: LegacySettingsImport,
): Promise<SettingsLoadResult> {
  return commands.initializeSettings(legacy);
}

export async function callSetSettingsLanguage(
  language: SettingsLanguage,
): Promise<SettingsSnapshot> {
  return commands.setSettingsLanguage(language);
}

export async function callGetSettingsMirrorPreset(
  deviceIdentity: string,
): Promise<SettingsMirrorPreset | null> {
  return commands.getSettingsMirrorPreset(deviceIdentity);
}

export async function callSetSettingsMirrorPreset(
  deviceIdentity: string,
  preset: SettingsMirrorPreset,
): Promise<SettingsSnapshot> {
  return commands.setSettingsMirrorPreset(deviceIdentity, preset);
}

export async function callResetSettingsMirrorPreset(
  deviceIdentity: string,
): Promise<SettingsSnapshot> {
  return commands.resetSettingsMirrorPreset(deviceIdentity);
}

export async function callResetSettings(
  scope: SettingsScope,
): Promise<SettingsSnapshot> {
  return commands.resetSettings(scope);
}

export async function callExportSettings(
  scope: SettingsScope,
  pathGrant: string,
): Promise<SettingsExportResult> {
  return commands.exportSettings(scope, pathGrant);
}

export async function callPreviewSettingsImport(
  pathGrant: string,
): Promise<SettingsImportPreview> {
  return commands.previewSettingsImport(pathGrant);
}

export async function callApplySettingsImport(
  importId: string,
  mode: SettingsImportMode,
): Promise<SettingsImportResult> {
  return commands.applySettingsImport(importId, mode);
}

export async function callRestoreSettingsImportBackup(): Promise<SettingsSnapshot> {
  return commands.restoreSettingsImportBackup();
}

export async function callHasSettingsImportBackup(): Promise<boolean> {
  return commands.hasSettingsImportBackup();
}

export async function callListLogcatQueries(
  deviceIdentity: string | null,
): Promise<LogcatQueryLibrary> {
  return commands.listLogcatQueries(deviceIdentity);
}

export async function callSaveLogcatQueries(
  scope: LogcatQueryScope,
  deviceIdentity: string | null,
  queries: LogcatQuery[],
): Promise<LogcatQueryLibrary> {
  return commands.saveLogcatQueries(scope, deviceIdentity, queries);
}

export async function callRunHostDoctor(): Promise<HostDoctorReport> {
  return commands.runHostDoctor();
}

export async function callListDevices(): Promise<ListDevicesResult> {
  return commands.listDevices();
}

export async function callGetAppMemoryLimit(
  target: GeneratedDeviceTarget,
): Promise<AppMemoryLimit> {
  return commands.getAppMemoryLimit(target);
}

export async function callWatchDevices(
  options?: OperationOptions<DeviceLifecycleEvent>,
): Promise<void> {
  const { operationId, channel } = operationChannel("devices", options);
  await commands.watchDevices(operationId, channel);
}

export async function callRecoverAdb(
  confirmed: boolean,
  options?: OperationOptions,
): Promise<AdbRecoveryResult> {
  const { operationId, channel } = operationChannel("adb-recovery", options);
  return commands.recoverAdb(confirmed, operationId, channel);
}

/** R-093: move adb to its other USB backend (or back) and restart it. */
export async function callSwitchAdbUsbBackend(
  enabled: boolean,
  confirmed: boolean,
  options?: OperationOptions,
): Promise<AdbRecoveryResult> {
  const { operationId, channel } = operationChannel("adb-usb-backend", options);
  return commands.switchAdbUsbBackend(enabled, confirmed, operationId, channel);
}

export async function callPreviewDiagnostics(): Promise<SupportPreview> {
  return commands.previewDiagnostics();
}

export async function callSelectHostPath(
  purpose: HostPathPurpose,
  suggestedName?: string,
): Promise<HostPathGrant | null> {
  return commands.selectHostPath(purpose, suggestedName ?? null);
}

export async function callGrantDroppedPath(
  path: string,
): Promise<HostPathGrant> {
  return commands.grantDroppedPath(path);
}

export async function callDisconnectDevice(
  target: DeviceTarget,
): Promise<DisconnectResult> {
  return commands.disconnectDevice(target);
}

export async function callRevealInFolder(path: string): Promise<void> {
  await commands.revealInFolder(path);
}

export async function callOpenArtifactWith(path: string): Promise<void> {
  await commands.openArtifactWith(path);
}

export async function callOpenRepository(): Promise<void> {
  await commands.openRepository();
}

export async function callRevealDiagnosticsDirectory(): Promise<void> {
  await commands.revealDiagnosticsDirectory();
}

export async function callSaveDiagnostics(
  pathGrant: string,
): Promise<SavedDiagnostics> {
  return commands.saveDiagnostics(pathGrant);
}

export async function callWipeDiagnostics(
  confirmed: boolean,
): Promise<WipeDiagnosticsResult> {
  return commands.wipeDiagnostics(confirmed);
}

export async function callListWirelessServices(): Promise<ListWirelessServicesResult> {
  return commands.listWirelessServices();
}

export async function callListWirelessDebuggingRisks(): Promise<
  WirelessDeviceRisk[]
> {
  return commands.listWirelessDebuggingRisks();
}

export async function callPairWireless(
  request: WirelessPairRequest,
): Promise<WirelessCommandResult> {
  try {
    return await commands.pairWireless(request);
  } catch (error) {
    throw normalizeWirelessFailure(error);
  }
}

export async function callConnectWireless(
  request: WirelessConnectRequest,
): Promise<WirelessCommandResult> {
  try {
    return await commands.connectWireless(request);
  } catch (error) {
    throw normalizeWirelessFailure(error);
  }
}

export type { WirelessEndpoint, WirelessHistorySnapshot };

export async function callListWirelessHistory(): Promise<WirelessHistorySnapshot> {
  return commands.listWirelessHistory();
}

export async function callForgetWirelessEndpoint(
  host: string,
  port: number,
): Promise<WirelessHistorySnapshot> {
  return commands.forgetWirelessEndpoint(host, port);
}

export async function callSetWirelessAutoReconnect(
  enabled: boolean,
): Promise<WirelessHistorySnapshot> {
  return commands.setWirelessAutoReconnect(enabled);
}

/**
 * Stable user-facing summaries for the command boundary. The native message
 * remains available below as labelled technical detail, while the summary is
 * localized through the active i18next language. Prefix matching keeps newer
 * command codes safe by putting them in the closest established category.
 */
const COMMAND_ERROR_CATEGORIES: Record<string, string> = {
  transport: "transport",
  mirror: "mirror",
  profile: "profile",
  pack: "pack",
  validation: "validation",
  operation: "operation",
  files: "files",
  device: "device",
  storage: "storage",
};

type ParsedCommandError = {
  code: string | null;
  message: string;
  native: boolean;
};

/**
 * Extract a localized, privacy-aware message from an unknown thrown value.
 * Tauri command rejections arrive as plain `{ code, message }` objects (the
 * serialized `CommandError`), not `Error` instances, so a naive `String(error)`
 * renders the useless "[object Object]". Native/OEM text is kept verbatim in
 * a labelled technical-details section; renderer-originated text is redacted
 * for host paths and identifiers before it reaches the UI.
 */
export function errorMessage(error: unknown): string {
  const parsed = parseCommandError(error);
  const category = commandErrorCategory(parsed.code);
  const summary = i18n.t(`errors.command.${category}`, {
    defaultValue: i18n.t("errors.command.generic"),
  });
  const detail = parsed.native
    ? parsed.message
    : redactRendererDetail(parsed.message);
  const technical = detail.trim()
    ? `${i18n.t("errors.technicalDetails")}: ${detail}`
    : i18n.t("errors.technicalDetailsUnavailable");
  return `${summary}\n${technical}`;
}

function parseCommandError(error: unknown): ParsedCommandError {
  if (isRecord(error) && typeof error.code === "string") {
    return {
      code: error.code,
      message:
        typeof error.message === "string" ? error.message : String(error),
      native: true,
    };
  }
  if (error instanceof Error) {
    const payload = errorPayload(error.message);
    if (isRecord(payload) && typeof payload.code === "string") {
      return {
        code: payload.code,
        message:
          typeof payload.message === "string" ? payload.message : error.message,
        native: true,
      };
    }
    return { code: null, message: error.message, native: false };
  }
  if (typeof error === "string") {
    const payload = errorPayload(error);
    if (isRecord(payload) && typeof payload.code === "string") {
      return {
        code: payload.code,
        message: typeof payload.message === "string" ? payload.message : error,
        native: true,
      };
    }
    return { code: null, message: error, native: false };
  }
  return { code: null, message: String(error), native: false };
}

function commandErrorCategory(code: string | null): string {
  if (!code) return "generic";
  if (
    code.startsWith("adb_") ||
    code.startsWith("fastboot_") ||
    code === "wireless_adb_failed" ||
    code === "device_not_found"
  ) {
    return COMMAND_ERROR_CATEGORIES.transport;
  }
  if (code.startsWith("scrcpy_") || code.startsWith("gnirehtet_")) {
    return COMMAND_ERROR_CATEGORIES.mirror;
  }
  if (code.startsWith("profile_")) return COMMAND_ERROR_CATEGORIES.profile;
  if (code.startsWith("pack_") || code === "no_resource_dir") {
    return COMMAND_ERROR_CATEGORIES.pack;
  }
  if (
    code.startsWith("invalid_") ||
    code.startsWith("dropped_path_") ||
    code === "confirmation_required" ||
    code === "untrusted_transport_override_required"
  ) {
    return COMMAND_ERROR_CATEGORIES.validation;
  }
  if (
    code.startsWith("operation_") ||
    code.startsWith("process_") ||
    code.includes("batch_")
  ) {
    return COMMAND_ERROR_CATEGORIES.operation;
  }
  if (
    code.includes("file") ||
    code.includes("path") ||
    code === "reveal_failed" ||
    code === "open_with_failed"
  ) {
    return COMMAND_ERROR_CATEGORIES.files;
  }
  if (
    code.includes("package") ||
    code.includes("install") ||
    code.includes("device") ||
    code === "current_user_missing"
  ) {
    return COMMAND_ERROR_CATEGORIES.device;
  }
  if (
    code === "io_error" ||
    code === "no_app_data_dir" ||
    code === "host_operation_serialize_failed"
  ) {
    return COMMAND_ERROR_CATEGORIES.storage;
  }
  return "generic";
}

export function normalizeWirelessFailure(
  error: unknown,
): WirelessCommandFailure {
  if (error instanceof WirelessCommandFailure) return error;

  let payload: unknown = error;
  if (error instanceof Error) payload = errorPayload(error.message) ?? error;
  else if (typeof error === "string") payload = errorPayload(error) ?? error;

  if (isRecord(payload)) {
    const message =
      typeof payload.message === "string" ? payload.message : String(error);
    const code =
      typeof payload.code === "string" ? payload.code : "wireless_adb_failed";
    const hintCode =
      payload.hint_code === "vpn_interference_likely" ||
      payload.hint_code === "mdns_interference_likely"
        ? payload.hint_code
        : null;
    const diagnostics = isWirelessFailureDiagnostics(payload.diagnostics)
      ? payload.diagnostics
      : null;
    return new WirelessCommandFailure(message, code, hintCode, diagnostics);
  }

  return new WirelessCommandFailure(rawErrorMessage(error));
}

function rawErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }
  return String(error);
}

function redactRendererDetail(value: string): string {
  const printable = [...value]
    .map((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127 ? " " : character;
    })
    .join("");
  return printable
    .replace(/\b[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+/gu, "<url>")
    .replace(/\b[A-Za-z]:[\\/][^\s"'<>]*/gu, "<path>")
    .replace(
      /(^|\s)\/(?:Users|home|private|tmp|var|etc|opt)\/[^\s"'<>]*/gu,
      "$1<path>",
    )
    .replace(/\b[A-Fa-f0-9]{8}-[A-Fa-f0-9-]{27,36}\b/gu, "<id>")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/gu, "<network>")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu, "<email>")
    .replace(
      /\b(serial|token|password|secret|host|endpoint|device(?:[ _-]?id)?)(\s*[:=]\s*)[^\s,;]+/giu,
      "$1$2<redacted>",
    )
    .replace(/\b[A-Za-z0-9_-]{24,}\b/gu, "<redacted>")
    .trim()
    .slice(0, 500);
}

function errorPayload(message: string): unknown | null {
  try {
    return JSON.parse(message) as unknown;
  } catch {
    return null;
  }
}

function isWirelessFailureDiagnostics(
  value: unknown,
): value is WirelessFailureDiagnostics {
  return (
    isRecord(value) &&
    (typeof value.platform_tools_version === "string" ||
      value.platform_tools_version === null) &&
    (typeof value.mdns_enabled === "boolean" || value.mdns_enabled === null) &&
    (typeof value.mdns_backend === "string" || value.mdns_backend === null) &&
    typeof value.mdns_check_succeeded === "boolean" &&
    typeof value.active_vpn_interfaces === "number" &&
    (value.endpoint_kind === "ip_address" ||
      value.endpoint_kind === "local_name") &&
    typeof value.adb_error_kind === "string"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export async function callGetDeviceInfo(
  target: DeviceTarget,
): Promise<DeviceInfo> {
  return commands.getDeviceInfo(target);
}

export type { FingerprintObservation };

/**
 * Record the device's current build fingerprint and report whether it changed
 * since Droidsmith last saw it (i.e. an OTA update happened). Used to prompt a
 * debloat-drift review (R-087).
 */
export async function callObserveDeviceFingerprint(
  target: DeviceTarget,
): Promise<FingerprintObservation> {
  return commands.observeDeviceFingerprint(target);
}

/**
 * Match a failed operation against the bundled vendor-quirk rules. Returns the
 * first applicable quirk (title + explanation + optional mitigation) or null
 * when the raw error should stand on its own.
 */
export async function callExplainFailure(
  req: ExplainFailureRequest,
): Promise<Quirk | null> {
  return commands.explainFailure(req);
}

/** Match selected packages against bundled predictive hazard rules in one
 * bounded resource scan. Error-dependent failure rules cannot match here. */
export async function callExplainPackageHazards(
  req: ExplainPackageHazardsRequest,
): Promise<Quirk[]> {
  return commands.explainPackageHazards(req);
}

export async function callListDeviceSettings(
  target: DeviceTarget,
): Promise<DeviceSetting[]> {
  return commands.listDeviceSettings(target);
}

export async function callPutDeviceSetting(
  target: DeviceTarget,
  settingId: string,
  value: string,
): Promise<DeviceSettingChange> {
  return commands.putDeviceSetting(target, settingId, value);
}

export async function callListPackages(
  target: DeviceTarget,
  filter: PackageFilter,
  userId = 0,
): Promise<AppPackage[]> {
  return (await commands.listPackages(target, filter, userId)).packages;
}

export async function callListPackagesWithCapability(
  target: DeviceTarget,
  filter: PackageFilter,
  userId = 0,
): Promise<PackageListing> {
  return commands.listPackages(target, filter, userId);
}

export async function callGetPackageActionCapabilities(
  target: DeviceTarget,
): Promise<PackageActionCapabilities> {
  return commands.getPackageActionCapabilities(target);
}

export async function callGetPackageMetadata(
  target: DeviceTarget,
  packageName: string,
  userId = 0,
): Promise<AppPackageMetadata> {
  return commands.getPackageMetadata(target, packageName, userId);
}

export async function callListUsers(
  target: DeviceTarget,
): Promise<AndroidUser[]> {
  return commands.listUsers(target);
}

export async function callInspectProfile(
  target: DeviceTarget,
  pathGrant: string,
): Promise<ProfilePreview> {
  return rendererRecord(await commands.inspectProfile(target, pathGrant));
}

/** Render a saved fleet run report. Offline by construction: no device target
 *  is passed and the backend command never builds a transport. */
export async function callInspectFleetReport(
  pathGrant: string,
): Promise<FleetReportView> {
  return rendererRecord(await commands.inspectFleetReport(pathGrant));
}

export async function callRunProfileFleet(
  profile: Profile,
  apply: boolean,
  pathGrant: string,
  options?: OperationOptions,
): Promise<FleetRunResult> {
  const { operationId, channel } = operationChannel("profile-fleet", options);
  return rendererRecord(
    await commands.runProfileFleet(
      profile,
      apply,
      pathGrant,
      operationId,
      channel,
    ),
  );
}

export async function callSaveProfile(
  pathGrant: string,
  profile: Profile,
): Promise<HostArtifact> {
  return commands.saveProfile(pathGrant, profile);
}

export async function callPlanAction(
  request: ActionRequest,
): Promise<PlannedAction> {
  return rendererRecord(await commands.planAction(request));
}

export async function callPlanActionBatch(
  requests: ActionRequest[],
): Promise<BatchActionPlan> {
  return rendererRecord(
    await commands.planActionBatch(requests),
  ) as BatchActionPlan;
}

export async function callApplyAction(
  plan: PlannedAction,
): Promise<ApplyActionResult> {
  return rendererRecord(await commands.applyAction(plan));
}

export async function callApplyActionBatch(
  batch: BatchActionPlan,
): Promise<BatchActionResult> {
  return rendererRecord(
    await commands.applyActionBatch(batch),
  ) as BatchActionResult;
}

export async function callExportRecoveryBaseline(
  target: DeviceTarget,
  userId: number,
  actions: BaselineActionInput[],
  pack: BaselinePack | null,
  pathGrant: string,
): Promise<HostArtifact> {
  return commands.exportRecoveryBaseline(
    target,
    userId,
    actions,
    pack,
    pathGrant,
  );
}

export async function callInspectRecoveryBaseline(
  target: DeviceTarget,
  pathGrant: string,
  roundTrip: BaselineRoundTrip,
): Promise<RecoveryBaselineDiff> {
  return rendererRecord(
    await commands.inspectRecoveryBaseline(target, pathGrant, roundTrip),
  );
}

export async function callAssessUninstallRecovery(
  target: DeviceTarget,
  userId: number,
  packages: string[],
): Promise<UninstallRecoveryAssessment[]> {
  return rendererRecord(
    await commands.assessUninstallRecovery(target, userId, packages),
  );
}

export async function callJournalList(
  target: DeviceTarget,
): Promise<JournalEntry[]> {
  return rendererRecord(await commands.journalList(target));
}

export async function callJournalUndo(
  target: DeviceTarget,
  entryId: number,
): Promise<JournalEntry> {
  return rendererRecord(await commands.journalUndo(target, entryId));
}

export async function callJournalUndoBatch(
  target: DeviceTarget,
  batchId: string,
): Promise<BatchActionResult> {
  return rendererRecord(
    await commands.journalUndoBatch(target, batchId),
  ) as BatchActionResult;
}

export async function callListNetworkConnections(
  target: DeviceTarget,
): Promise<NetworkConnection[]> {
  return commands.listNetworkConnections(target);
}

export async function callListDropboxEntries(
  target: DeviceTarget,
): Promise<DropboxListing> {
  return commands.listDropboxEntries(target);
}

export async function callReadDropboxEntry(
  target: DeviceTarget,
  timestamp: string,
  tag: string,
  occurrence: number,
): Promise<DropboxEntryText> {
  return commands.readDropboxEntry(target, timestamp, tag, occurrence);
}

export async function callPreflightPackageBackup(
  target: DeviceTarget,
  pkg: string,
  userId: number,
): Promise<PackageBackupPreflight> {
  return commands.preflightPackageBackup(target, pkg, userId);
}

export async function callExportPackageApks(
  target: DeviceTarget,
  pkg: string,
  userId: number,
  pathGrant: string,
  options?: OperationOptions,
): Promise<PackageExportResult> {
  const { operationId, channel } = operationChannel("package-export", options);
  return commands.exportPackageApks(
    target,
    pkg,
    userId,
    pathGrant,
    operationId,
    channel,
  );
}

export async function callBackupPackage(
  target: DeviceTarget,
  pkg: string,
  userId: number,
  pathGrant: string,
  options?: OperationOptions,
): Promise<PackageExportResult> {
  const { operationId, channel } = operationChannel("legacy-backup", options);
  return commands.backupPackage(
    target,
    pkg,
    userId,
    pathGrant,
    operationId,
    channel,
  );
}

export async function callCaptureBugreport(
  target: DeviceTarget,
  pathGrant: string,
  privacyConfirmed: boolean,
  options?: OperationOptions,
): Promise<BugreportCaptureResult> {
  const { operationId, channel } = operationChannel("bugreport", options);
  return commands.captureBugreport(
    target,
    pathGrant,
    privacyConfirmed,
    operationId,
    channel,
  );
}

export async function callPerfettoCapabilities(
  target: DeviceTarget,
): Promise<PerfettoCapabilities> {
  return commands.perfettoCapabilities(target);
}

export async function callCapturePerfettoTrace(
  target: DeviceTarget,
  pathGrant: string,
  presetId: string,
  privacyConfirmed: boolean,
  options?: OperationOptions,
): Promise<PerfettoCaptureResult> {
  const { operationId, channel } = operationChannel("perfetto", options);
  return commands.capturePerfettoTrace(
    target,
    pathGrant,
    presetId,
    privacyConfirmed,
    operationId,
    channel,
  );
}

export async function callListRemoteFiles(
  target: DeviceTarget,
  remotePath: string,
): Promise<RemoteListing> {
  return commands.listRemoteFiles(target, remotePath);
}

export async function callPlanRemoteFileMutation(
  request: RemoteFileMutationRequest,
): Promise<RemoteFileMutationPlan> {
  return commands.planRemoteFileMutation(request);
}

export async function callApplyRemoteFileMutation(
  target: DeviceTarget,
  request: RemoteFileMutationRequest,
  confirmed: boolean,
): Promise<ApplyActionResult> {
  return rendererRecord(
    await commands.applyRemoteFileMutation(target, request, confirmed),
  );
}

export async function callPushFile(
  target: DeviceTarget,
  pathGrant: string,
  remotePath: string,
  confirmed: boolean,
  options?: OperationOptions,
): Promise<ApplyActionResult> {
  const { operationId, channel } = operationChannel("push", options);
  return rendererRecord(
    await commands.pushFile(
      target,
      pathGrant,
      remotePath,
      confirmed,
      operationId,
      channel,
    ),
  );
}

export async function callPullFile(
  target: DeviceTarget,
  remotePath: string,
  pathGrant: string,
  options?: OperationOptions,
): Promise<HostArtifact> {
  const { operationId, channel } = operationChannel("pull", options);
  return commands.pullFile(target, remotePath, pathGrant, operationId, channel);
}

export async function callListPermissions(
  target: DeviceTarget,
  pkg: string,
): Promise<PermissionInfo[]> {
  return commands.listPermissions(target, pkg);
}

export async function callSetPermission(
  target: DeviceTarget,
  pkg: string,
  permission: string,
  grant: boolean,
  userId: number,
): Promise<ApplyActionResult> {
  return rendererRecord(
    await commands.setPermission(target, pkg, permission, grant, userId),
  );
}

export async function callListProcesses(
  target: DeviceTarget,
): Promise<ProcessInfo[]> {
  return commands.listProcesses(target);
}

export async function callListProcessExitHistory(
  target: DeviceTarget,
  pkg: string,
  userId: number,
): Promise<ProcessExitHistory> {
  return commands.listProcessExitHistory(target, pkg, userId);
}

export async function callListRunningServices(
  target: DeviceTarget,
  pkg: string,
): Promise<RunningService[]> {
  return commands.listRunningServices(target, pkg);
}

export async function callTakeScreenshot(
  target: DeviceTarget,
  pathGrant: string,
): Promise<HostArtifact> {
  return commands.takeScreenshot(target, pathGrant);
}

export async function callLocateScrcpy(): Promise<string | null> {
  return commands.locateScrcpy();
}

export async function callScrcpyCapabilities(
  target: DeviceTarget,
): Promise<ScrcpyCapabilities> {
  return rendererRecord(await commands.scrcpyCapabilities(target));
}

export async function callLaunchScrcpy(
  opts: LaunchScrcpyOptions,
  pathGrant?: string,
  retrySessionId?: number,
): Promise<ScrcpySession> {
  const request: LaunchScrcpyRequest = {
    ...opts,
    max_size: opts.max_size ?? null,
    bit_rate: opts.bit_rate ?? null,
    keyboard_mode: opts.keyboard_mode ?? null,
    video_codec: opts.video_codec ?? null,
    video_encoder: opts.video_encoder ?? null,
  };
  return commands.launchScrcpy(
    request,
    pathGrant ?? null,
    retrySessionId ?? null,
  );
}

export async function callScrcpySessionStatus(
  sessionId: number,
): Promise<ScrcpySession> {
  return commands.scrcpySessionStatus(sessionId);
}

export async function callStopScrcpy(
  sessionId: number,
): Promise<ScrcpySession> {
  return commands.stopScrcpy(sessionId);
}

export type { GnirehtetSession };

export async function callLocateGnirehtet(): Promise<string | null> {
  return commands.locateGnirehtet();
}

export async function callStartGnirehtet(
  target: DeviceTarget,
): Promise<GnirehtetSession> {
  return commands.startGnirehtet(target);
}

/**
 * Return the supervised gnirehtet session already running for this device, if
 * any, so a remount can re-attach instead of spawning a duplicate (tethering
 * persists across navigation).
 */
export async function callFindGnirehtetSession(
  target: DeviceTarget,
): Promise<GnirehtetSession | null> {
  return commands.findGnirehtetSession(target);
}

export async function callGnirehtetSessionStatus(
  sessionId: number,
): Promise<GnirehtetSession> {
  return commands.gnirehtetSessionStatus(sessionId);
}

export async function callStopGnirehtet(
  sessionId: number,
): Promise<GnirehtetSession> {
  return commands.stopGnirehtet(sessionId);
}

export async function callShellRun(
  target: DeviceTarget,
  argv: string[],
  options?: OperationOptions,
): Promise<string> {
  const { operationId, channel } = operationChannel("shell", options);
  return commands.shellRun(target, argv, operationId, channel);
}

export async function callStreamLogcat(
  target: DeviceTarget,
  options?: OperationOptions,
): Promise<void> {
  const { operationId, channel } = operationChannel("logcat", options);
  await commands.streamLogcat(target, operationId, channel);
}

export async function callCancelOperation(
  operationId: string,
): Promise<boolean> {
  // A stop click can race the backend's validation/registration window. Retry
  // briefly so an immediate cancel or route unmount cannot orphan the child.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      if (await commands.cancelOperation(operationId)) return true;
    } catch {
      return false;
    }
    await new Promise((resolve) => globalThis.setTimeout(resolve, 40));
  }
  return false;
}

export async function callSaveLogcatExport(
  pathGrant: string,
  contents: string,
): Promise<string> {
  return commands.saveLogcatExport(pathGrant, contents);
}

export async function callCaptureLayout(
  target: DeviceTarget,
): Promise<LayoutSnapshot> {
  return commands.captureLayout(target);
}

export async function callSaveLayoutExport(
  pathGrant: string,
  contents: string,
): Promise<string> {
  return commands.saveLayoutExport(pathGrant, contents);
}

export async function callPlanShellAction(
  target: DeviceTarget,
  argv: string[],
): Promise<ShellActionPlan> {
  return rendererRecord(await commands.planShellAction({ target, argv }));
}

export async function callApplyDeviceControl(
  target: DeviceTarget,
  argv: string[],
): Promise<ApplyActionResult> {
  return rendererRecord(await commands.applyDeviceControl(target, argv));
}

export async function callInstallApk(
  target: DeviceTarget,
  pathGrant: string,
  installOptions: InstallOptions = {},
  options?: OperationOptions,
): Promise<InstallPackageResult> {
  const { operationId, channel } = operationChannel("install", options);
  return commands.installApk(
    target,
    pathGrant,
    installOptions,
    operationId,
    channel,
  );
}

export async function callExtractApk(
  target: DeviceTarget,
  remotePath: string,
  pathGrant: string,
  options?: OperationOptions,
): Promise<HostArtifact> {
  const { operationId, channel } = operationChannel("extract", options);
  return commands.extractApk(
    target,
    remotePath,
    pathGrant,
    operationId,
    channel,
  );
}

export async function callLocateFastboot(): Promise<string | null> {
  return commands.locateFastboot();
}

export async function callListFastbootDevices(): Promise<FastbootDevice[]> {
  return commands.listFastbootDevices();
}

export async function callFastbootGetvar(
  serial: string,
  key: string,
): Promise<string> {
  return commands.fastbootGetvar(serial, key);
}

export async function callListPacks(
  target: DeviceTarget,
  userId: number,
): Promise<PackListing> {
  return rendererRecord(await commands.listPacks(target, userId));
}

export async function callPlanPack(
  request: PlanPackRequest,
): Promise<PlannedPack> {
  return rendererRecord(await commands.planPack(request));
}

export async function callImportPack(
  pathGrant: string,
  expectedSha256?: string,
): Promise<ImportedPack> {
  return commands.importPack(pathGrant, expectedSha256?.trim() || null);
}

export async function callRemoveImportedPack(packId: string): Promise<boolean> {
  return commands.removeImportedPack(packId);
}

export async function callAnalyzeApk(pathGrant: string): Promise<ApkAnalysis> {
  return rendererRecord(await commands.analyzeApk(pathGrant));
}

export async function callExportDevicePack(
  target: DeviceTarget,
  userId: number,
  pathGrant: string,
): Promise<ExportedDevicePack> {
  return rendererRecord(
    await commands.exportDevicePack(target, userId, pathGrant),
  );
}
