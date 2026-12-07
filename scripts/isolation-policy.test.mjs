import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { URL } from "node:url";
import vm from "node:vm";

const source = await readFile(
  new URL("../isolation/index.js", import.meta.url),
  "utf8",
);
const tauriConfig = JSON.parse(
  await readFile(
    new URL("../src-tauri/tauri.conf.json", import.meta.url),
    "utf8",
  ),
);
const languageContract = JSON.parse(
  await readFile(new URL("../language-contract.json", import.meta.url), "utf8"),
);
const tauriLib = await readFile(
  new URL("../src-tauri/src/lib.rs", import.meta.url),
  "utf8",
);
const commandRegistry = await readFile(
  new URL("../src-tauri/src/command_registry.rs", import.meta.url),
  "utf8",
);
const commandCore = await readFile(
  new URL("../src-tauri/src/commands.rs", import.meta.url),
  "utf8",
);
const commandDomainNames = [
  "actions_commands",
  "console",
  "devices",
  "diagnostics",
  "files",
  "installs",
  "mirror",
  "packages",
  "packs",
  "plans",
  "profiles",
  "settings_commands",
  "system",
  "wireless",
];
const commandDomains = Object.fromEntries(
  await Promise.all(
    commandDomainNames.map(async (name) => [
      name,
      await readFile(
        new URL(`../src-tauri/src/commands/${name}.rs`, import.meta.url),
        "utf8",
      ),
    ]),
  ),
);
const sandbox = { window: {} };
vm.runInNewContext(source, sandbox, { filename: "isolation/index.js" });
const hook = sandbox.window.__TAURI_ISOLATION_HOOK__;
const blockedCommand = "__droidsmith_isolation_rejected__";
const pathGrant = "123e4567-e89b-42d3-a456-426614174000";

const target = Object.freeze({
  serial: "R58M12345",
  transport_id: 7,
  connection_generation: 2,
  transport_kind: "usb",
  untrusted_transport_override: false,
  model: "Pixel 9",
  product: "tokay",
  device: "tokay",
  build_fingerprint: "google/tokay/tokay:17/test:user/release-keys",
});

function message(cmd, payload) {
  return { cmd, callback: 1, error: 2, options: {}, payload };
}

function registeredCommandNames() {
  const block = commandRegistry.match(
    /macro_rules! droidsmith_commands[\s\S]*?\$consumer!\[([\s\S]*?)\]\s*\};/u,
  )?.[1];
  assert.ok(block);
  const names = block.match(/[a-z][a-z0-9_]*/gu) ?? [];
  assert.equal(
    names.length,
    new Set(names).size,
    "command registry has duplicates",
  );
  return names;
}

test("production config enables isolation with a strict CSP", () => {
  const security = tauriConfig.app.security;
  assert.equal(security.pattern.use, "isolation");
  assert.equal(security.pattern.options.dir, "../isolation");
  assert.equal(security.csp.includes("'unsafe-inline'"), false);
  assert.equal(security.csp.includes("'unsafe-eval'"), false);
  assert.match(security.csp, /script-src 'self'/u);
  assert.match(security.csp, /style-src 'self'/u);
  assert.match(security.csp, /object-src 'none'/u);
});

test("the main window may make the native theme call the renderer sends", async () => {
  // `setTheme` from `@tauri-apps/api/app` invokes `plugin:app|set_app_theme`,
  // which `core:default` leaves out. Without its permission the title bar
  // keeps the old theme and the call fails on every toggle.
  const themeSource = await readFile(
    new URL("../src/lib/theme.ts", import.meta.url),
    "utf8",
  );
  const capability = JSON.parse(
    await readFile(
      new URL("../src-tauri/capabilities/default.json", import.meta.url),
      "utf8",
    ),
  );
  assert.match(themeSource, /import\("@tauri-apps\/api\/app"\)/u);
  assert.match(themeSource, /setTheme\(theme\)/u);
  assert.ok(capability.windows.includes("main"));
  assert.ok(
    capability.permissions.includes("core:app:allow-set-app-theme"),
    "capabilities/default.json must grant core:app:allow-set-app-theme",
  );
});

test("every registered Rust command has an explicit isolation classification", () => {
  const readOnlyBlock = source.match(
    /READ_ONLY_COMMANDS = new Set\(\[([\s\S]*?)\]\);/u,
  )?.[1];
  const sensitiveBlock = source.match(
    /SENSITIVE_COMMANDS = Object\.freeze\(\{([\s\S]*?)^ {2}\}\);/mu,
  )?.[1];
  assert.ok(readOnlyBlock);
  assert.ok(sensitiveBlock);
  assert.match(
    tauriLib,
    /command_registry::droidsmith_commands!\(\s*collect_registered_commands\s*\)/u,
  );

  const registered = new Set(registeredCommandNames());
  const readOnly = new Set(
    [...readOnlyBlock.matchAll(/"([a-z][a-z0-9_]*)"/gu)].map(
      (match) => match[1],
    ),
  );
  const sensitive = new Set(
    [...sensitiveBlock.matchAll(/^ {4}([a-z][a-z0-9_]*):/gmu)].map(
      (match) => match[1],
    ),
  );
  const classified = new Set([...readOnly, ...sensitive]);
  assert.deepEqual([...classified].sort(), [...registered].sort());
});

test("domain modules and the declarative registry retain exact command parity", () => {
  assert.doesNotMatch(commandCore, /#\[tauri::command\]/u);
  assert.ok(
    commandCore.split(/\r?\n/u).length < 2_000,
    "shared command core grew back into a monolith",
  );
  for (const name of commandDomainNames) {
    assert.match(commandCore, new RegExp(`mod ${name};`, "u"));
  }

  const definitions = Object.values(commandDomains).flatMap((content) =>
    [
      ...content.matchAll(
        /#\[tauri::command\]\s*#\[specta::specta\]\s*(?:#\[[^\]]+\]\s*)*pub (?:async )?fn ([a-z][a-z0-9_]*)/gu,
      ),
    ].map((match) => match[1]),
  );
  assert.equal(
    definitions.length,
    new Set(definitions).size,
    "domain command definitions have duplicate wire names",
  );
  assert.deepEqual(
    [...definitions].sort(),
    [...registeredCommandNames()].sort(),
  );
});

test("passes known read-only and plugin commands unchanged", () => {
  const readOnly = message("list_devices", {});
  const plugin = message("plugin:dialog|save", { options: {} });
  assert.equal(hook(readOnly), readOnly);
  assert.equal(hook(plugin), plugin);
});

test("passes a schema-valid sensitive command", () => {
  const valid = message("pull_file", {
    target,
    remotePath: "/sdcard/Download/report.txt",
    pathGrant,
    operationId: "pull-123",
    onEvent: 99,
  });
  assert.equal(hook(valid), valid);
});

test("validates captured display-control recovery argv", () => {
  const valid = message("apply_action", {
    plan: {
      request: {
        context: {
          device_control_restore_argv: ["wm", "density", "480"],
        },
      },
    },
  });
  assert.equal(hook(valid), valid);

  const injected = message("apply_action", {
    plan: {
      request: {
        context: {
          device_control_restore_argv: ["wm", "density", "480\nreboot"],
        },
      },
    },
  });
  assert.equal(hook(injected).cmd, blockedCommand);
});

test("passes a package action whose shell_argv is empty (debloat/disable)", () => {
  // Non-shell package mutations (disable/enable/uninstall/archive) always carry
  // an empty context.shell_argv; the policy must not reject that empty array.
  const disable = message("apply_action", {
    plan: {
      request: {
        serial: target.serial,
        target,
        package: "com.samsung.android.app.tips",
        kind: "disable",
        user_id: 0,
        pack_context: {
          pack_id: "qa-pack",
          revision: 1,
          provenance_source: "bundled",
          provenance_license: "MIT",
          compatibility_status: "compatible",
          override_accepted: false,
        },
        context: {
          confirmation_source: "debloat_preview",
          shell_argv: [],
          device_control_restore_argv: [],
        },
      },
      args: [
        "pm",
        "disable-user",
        "--user",
        "0",
        "com.samsung.android.app.tips",
      ],
      incident_id: "op-abc123",
      description: "Disable com.samsung.android.app.tips for user 0",
      before_state: "installed_enabled",
    },
  });
  assert.equal(hook(disable), disable);

  // A real (non-empty) shell_argv is still held to the argv-injection contract.
  const injected = message("apply_action", {
    plan: {
      request: {
        context: { shell_argv: ["settings", "put", "x\nreboot"] },
      },
    },
  });
  assert.equal(hook(injected).cmd, blockedCommand);
});

test("opens only the backend-resolved diagnostics directory", () => {
  const valid = message("reveal_diagnostics_directory", {});
  assert.equal(hook(valid), valid);
  assert.equal(
    hook(
      message("reveal_diagnostics_directory", {
        path: "C:/Users/QA/Documents",
      }),
    ).cmd,
    blockedCommand,
  );
});

test("accepts exactly every shipped settings language", () => {
  const supported = languageContract.languages.map((language) => language.code);
  assert.deepEqual(supported, ["de", "en", "es", "ru", "zh"]);
  for (const language of supported) {
    const valid = message("set_settings_language", { language });
    assert.equal(hook(valid), valid);
  }
  for (const language of ["", "fr", "EN", "../de", 7, null]) {
    assert.equal(
      hook(message("set_settings_language", { language })).cmd,
      blockedCommand,
    );
  }
});

test("validates portable settings import previews and apply modes", () => {
  const preview = message("preview_settings_import", {
    pathGrant,
  });
  const merge = message("apply_settings_import", {
    importId: pathGrant,
    mode: "merge",
  });
  const replace = message("apply_settings_import", {
    importId: pathGrant,
    mode: "replace",
  });
  const restore = message("restore_settings_import_backup", {});
  for (const valid of [preview, merge, replace, restore]) {
    assert.equal(hook(valid), valid);
  }

  for (const invalid of [
    message("preview_settings_import", { pathGrant: "C:/settings.json" }),
    message("apply_settings_import", {
      importId: "not-a-preview-id",
      mode: "merge",
    }),
    message("apply_settings_import", {
      importId: pathGrant,
      mode: "overwrite",
    }),
  ]) {
    assert.equal(hook(invalid).cmd, blockedCommand);
  }
});

test("permits only explicitly confirmed structured file mutations", () => {
  const valid = message("apply_remote_file_mutation", {
    target,
    request: {
      kind: "rename",
      source_path: "/sdcard/Download/Résumé final.txt",
      destination_path: "/sdcard/Download/Résumé archived.txt",
    },
    confirmed: true,
  });
  assert.equal(hook(valid), valid);

  for (const invalid of [
    { ...valid.payload, confirmed: false },
    {
      ...valid.payload,
      request: {
        ...valid.payload.request,
        source_path: "/sdcard/../data/secret",
      },
    },
    {
      ...valid.payload,
      request: {
        kind: "delete_file",
        source_path: "/sdcard/Download/report.txt",
        destination_path: "/sdcard/Download/other.txt",
      },
    },
  ]) {
    assert.equal(
      hook(message("apply_remote_file_mutation", invalid)).cmd,
      blockedCommand,
    );
  }
});

test("requires confirmation for a native-grant file push", () => {
  const payload = {
    target,
    pathGrant,
    remotePath: "/sdcard/Download/Résumé final.txt",
    confirmed: true,
    operationId: "push-123",
    onEvent: 99,
  };
  const valid = message("push_file", payload);
  assert.equal(hook(valid), valid);
  assert.equal(
    hook(message("push_file", { ...payload, confirmed: false })).cmd,
    blockedCommand,
  );
});

test("rejects malformed path grants without echoing them", () => {
  for (const invalidGrant of ["not-a-grant", "/tmp/../etc/passwd"]) {
    const result = hook(
      message("take_screenshot", { target, pathGrant: invalidGrant }),
    );
    assert.equal(result.cmd, blockedCommand);
    assert.equal(result.payload.code, "ipc_policy_rejected");
    assert.equal(JSON.stringify(result).includes(invalidGrant), false);
  }
});

test("rejects remote traversal and unexpected command fields", () => {
  const traversal = hook(
    message("pull_file", {
      target,
      remotePath: "/sdcard/../data/secret",
      pathGrant,
      operationId: "pull-456",
      onEvent: 99,
    }),
  );
  const unexpected = hook(
    message("take_screenshot", {
      target,
      pathGrant,
      arbitrary_path: "/etc/passwd",
    }),
  );
  assert.equal(traversal.cmd, blockedCommand);
  assert.equal(unexpected.cmd, blockedCommand);
});

test("rejects malformed targets and future mutation commands by default", () => {
  const malformed = hook(
    message("take_screenshot", {
      target: { ...target, connection_generation: 0 },
      pathGrant,
    }),
  );
  const unknown = hook(message("delete_remote_file", { path: "/sdcard/x" }));
  assert.equal(malformed.cmd, blockedCommand);
  assert.equal(unknown.cmd, blockedCommand);
});

test("validates transport provenance and explicit override fields", () => {
  for (const malformedTarget of [
    { ...target, transport_kind: "wifi" },
    { ...target, untrusted_transport_override: "yes" },
  ]) {
    assert.equal(
      hook(
        message("take_screenshot", {
          target: malformedTarget,
          pathGrant,
        }),
      ).cmd,
      blockedCommand,
    );
  }
});

test("rejects option-like wireless hosts and non-string pairing codes", () => {
  const host = hook(
    message("connect_wireless", {
      request: { host: "-a", port: 5555, legacy_tcp: false },
    }),
  );
  const code = hook(
    message("pair_wireless", {
      request: { host: "pixel.local", port: 37001, pairing_code: 123456 },
    }),
  );
  assert.equal(host.cmd, blockedCommand);
  assert.equal(code.cmd, blockedCommand);
});

test("requires an explicit legacy TCP classification on wireless connect", () => {
  const valid = message("connect_wireless", {
    request: { host: "pixel.local", port: 5555, legacy_tcp: true },
  });
  const missing = message("connect_wireless", {
    request: { host: "pixel.local", port: 5555 },
  });
  assert.equal(hook(valid), valid);
  assert.equal(hook(missing).cmd, blockedCommand);
});

test("accepts only a one-shot grant for optional scrcpy recording", () => {
  const request = {
    serial: target.serial,
    target,
    max_size: 1280,
    bit_rate: "8M",
    no_audio: false,
    keyboard_mode: "uhid",
    video_codec: "h265",
    video_encoder: "c2.vendor.hevc.encoder",
    turn_screen_off: false,
    stay_awake: true,
    show_touches: false,
    flex_display: false,
    keep_active: false,
    max_fps: 60,
    fullscreen: false,
    always_on_top: false,
    no_control: false,
    crop: null,
    display_orientation: null,
    screen_off_timeout: null,
    audio_codec: null,
    new_display: null,
    audio_source: null,
    video_source: null,
    camera_facing: null,
    camera_size: null,
    display_ime_policy: null,
    no_vd_destroy_content: false,
    start_app: "com.example.app",
    no_window: false,
    ignore_video_encoder_constraints: false,
  };
  const valid = message("launch_scrcpy", { request, pathGrant });
  assert.equal(hook(valid), valid);
  assert.equal(
    hook(
      message("launch_scrcpy", {
        request: { ...request, video_encoder: "bad encoder" },
      }),
    ).cmd,
    blockedCommand,
  );
  assert.equal(
    hook(
      message("launch_scrcpy", {
        request: { ...request, record_path: "C:/arbitrary/output.mp4" },
      }),
    ).cmd,
    blockedCommand,
  );
});

test("requires an explicit isolated scrcpy encoder-constraint retry", () => {
  const request = {
    serial: target.serial,
    target,
    max_size: 1280,
    bit_rate: "8M",
    no_audio: false,
    keyboard_mode: "uhid",
    video_codec: "h264",
    video_encoder: null,
    turn_screen_off: false,
    stay_awake: true,
    show_touches: false,
    flex_display: false,
    keep_active: false,
    ignore_video_encoder_constraints: true,
  };
  const reviewed = message("launch_scrcpy", {
    request,
    pathGrant: null,
    retrySessionId: 7,
  });
  assert.equal(hook(reviewed), reviewed);
  assert.equal(
    hook(
      message("launch_scrcpy", {
        request: { ...request, ignore_video_encoder_constraints: false },
        pathGrant: null,
        retrySessionId: 7,
      }),
    ).cmd,
    blockedCommand,
  );
  assert.equal(
    hook(
      message("launch_scrcpy", {
        request,
        pathGrant,
        retrySessionId: 7,
      }),
    ).cmd,
    blockedCommand,
  );
});

test("accepts the complete persisted mirror preset contract", () => {
  const preset = {
    maxSize: "1280",
    bitRate: "8M",
    noAudio: false,
    recording: false,
    keyboardMode: "uhid",
    videoCodec: "h264",
    videoEncoder: "",
    turnScreenOff: false,
    stayAwake: true,
    showTouches: false,
    flexDisplay: false,
    keepActive: false,
    maxFps: "60",
    fullscreen: false,
    alwaysOnTop: false,
    noControl: false,
    crop: "",
    displayOrientation: "",
    screenOffTimeout: "",
    audioCodec: "default",
    newDisplay: "",
    audioSource: "output",
    videoSource: "display",
    cameraFacing: "back",
    cameraSize: "",
    displayImePolicy: "",
    noVdDestroyContent: false,
    startApp: "com.example.app",
    noWindow: false,
    ignoreVideoEncoderConstraints: true,
  };
  const valid = message("set_settings_mirror_preset", {
    deviceIdentity: target.serial,
    preset,
  });
  assert.equal(hook(valid), valid);
  assert.equal(
    hook(
      message("set_settings_mirror_preset", {
        deviceIdentity: target.serial,
        preset: { ...preset, startApp: "--no-window" },
      }),
    ).cmd,
    blockedCommand,
  );
});

test("validates the target for scrcpy capability probes", () => {
  const valid = message("scrcpy_capabilities", { target });
  const invalid = message("scrcpy_capabilities", {
    target: { ...target, transport_kind: "invented" },
  });
  assert.equal(hook(valid), valid);
  assert.equal(hook(invalid).cmd, blockedCommand);
});

test("bounds lazy package metadata requests to one validated package", () => {
  const valid = message("get_package_metadata", {
    target,
    package: "com.example.app",
    userId: 0,
  });
  assert.equal(hook(valid), valid);
  assert.equal(
    hook(
      message("get_package_metadata", {
        ...valid.payload,
        package: "../base.apk",
      }),
    ).cmd,
    blockedCommand,
  );
  assert.equal(
    hook(
      message("get_package_metadata", {
        ...valid.payload,
        packages: ["com.other"],
      }),
    ).cmd,
    blockedCommand,
  );
});

test("allows bounded multiline Logcat exports", () => {
  const valid = message("save_logcat_export", {
    pathGrant,
    contents: "first line\nsecond line\n",
  });
  assert.equal(hook(valid), valid);
});

test("allows bounded recovery baseline export and read-only inspection", () => {
  const exportMessage = message("export_recovery_baseline", {
    target,
    userId: 0,
    actions: [{ package: "com.example.app", kind: "disable" }],
    pack: { id: "pixel-safe", revision: 4 },
    pathGrant,
  });
  const inspectMessage = message("inspect_recovery_baseline", {
    target,
    pathGrant,
    roundTrip: "reapply",
  });
  assert.equal(hook(exportMessage), exportMessage);
  assert.equal(hook(inspectMessage), inspectMessage);

  // The OTA round-trip direction decides which way the reviewed plans point,
  // so it is a required part of the payload rather than an optional hint.
  const directionless = message("inspect_recovery_baseline", {
    target,
    pathGrant,
  });
  assert.equal(hook(directionless).cmd, blockedCommand);

  const invalid = message("export_recovery_baseline", {
    target,
    userId: 0,
    actions: [{ package: "com.example.app", kind: "shell" }],
    pack: null,
    pathGrant,
  });
  assert.equal(hook(invalid).cmd, blockedCommand);
});

test("allows scoped profile preview and validates current schema exports", () => {
  const inspectMessage = message("inspect_profile", {
    target,
    pathGrant,
  });
  const profile = {
    name: "QA setup",
    version: "2",
    description: "Reviewed package state",
    device: {
      require_serial_prefix: "R58",
      require_manufacturer: "Google",
      require_model: "Pixel 9",
      require_android_min: 34,
      require_android_max: 36,
    },
    user: { mode: "explicit", id: 10 },
    actions: [{ kind: "disable", package: "com.example.app" }],
  };
  const saveMessage = message("save_profile", {
    pathGrant,
    profile,
  });
  assert.equal(hook(inspectMessage), inspectMessage);
  assert.equal(hook(saveMessage), saveMessage);

  for (const invalidProfile of [
    { ...profile, version: "1" },
    { ...profile, user: { mode: "current", id: 10 } },
    { ...profile, actions: [{ kind: "shell", package: "com.example.app" }] },
    {
      ...profile,
      device: {
        ...profile.device,
        require_android_min: 36,
        require_android_max: 34,
      },
    },
  ]) {
    assert.equal(
      hook(
        message("save_profile", {
          pathGrant,
          profile: invalidProfile,
        }),
      ).cmd,
      blockedCommand,
    );
  }
});

test("allows scoped package exports and rejects malformed Android users", () => {
  for (const cmd of ["export_package_apks", "backup_package"]) {
    const valid = message(cmd, {
      target,
      package: "com.example.app",
      userId: 10,
      pathGrant,
      operationId: `${cmd}-123`,
      onEvent: 99,
    });
    assert.equal(hook(valid), valid);
    assert.equal(
      hook(message(cmd, { ...valid.payload, userId: -1 })).cmd,
      blockedCommand,
    );
  }
});

test("requires explicit privacy confirmation for bugreport capture", () => {
  const valid = message("capture_bugreport", {
    target,
    pathGrant,
    privacyConfirmed: true,
    operationId: "bugreport-123",
    onEvent: 99,
  });
  assert.equal(hook(valid), valid);
  assert.equal(
    hook(
      message("capture_bugreport", {
        ...valid.payload,
        privacyConfirmed: false,
      }),
    ).cmd,
    blockedCommand,
  );
});

test("takes only a boolean USB backend switch with a review flag", () => {
  const valid = message("switch_adb_usb_backend", {
    enabled: true,
    confirmed: true,
    operationId: "adb-usb-backend-123",
    onEvent: 99,
  });
  assert.equal(hook(valid), valid);
  for (const payload of [
    { ...valid.payload, enabled: "ADB_USB_LEGACY=1" },
    { ...valid.payload, confirmed: "yes" },
    { ...valid.payload, variable: "ADB_TRACE" },
  ]) {
    assert.equal(
      hook(message("switch_adb_usb_backend", payload)).cmd,
      blockedCommand,
    );
  }
});

test("gates Perfetto capture to fixed presets and explicit local privacy review", () => {
  const capabilities = message("perfetto_capabilities", { target });
  assert.equal(hook(capabilities), capabilities);
  const valid = message("capture_perfetto_trace", {
    target,
    pathGrant,
    presetId: "ui_rendering",
    privacyConfirmed: true,
    operationId: "perfetto-123",
    onEvent: 99,
  });
  assert.equal(hook(valid), valid);
  for (const invalid of [
    { ...valid.payload, privacyConfirmed: false },
    { ...valid.payload, presetId: "../../custom" },
    { ...valid.payload, pathGrant: "not-a-grant" },
  ]) {
    assert.equal(
      hook(message("capture_perfetto_trace", invalid)).cmd,
      blockedCommand,
    );
  }

  const open = message("open_artifact_with", {
    path: "C:/Users/QA/Desktop/trace.perfetto-trace",
  });
  assert.equal(hook(open), open);
  assert.equal(
    hook(message("open_artifact_with", { path: "../escape" })).cmd,
    blockedCommand,
  );
});

test("persists bounded Logcat query presets and rejects catastrophic regex", () => {
  const query = {
    id: "crash-watch",
    name: "Crashes",
    tagFilter: "ActivityManager",
    messageFilter: "FATAL EXCEPTION|ANR in",
    pidFilter: "",
    minLevel: "E",
    maxAgeSeconds: 3600,
    useRegex: true,
    negateTag: false,
    negateMessage: false,
    negatePid: false,
  };
  const list = message("list_logcat_queries", { deviceIdentity: null });
  assert.equal(hook(list), list);
  const listDevice = message("list_logcat_queries", {
    deviceIdentity: "R58M12345",
  });
  assert.equal(hook(listDevice), listDevice);

  const saveGlobal = message("save_logcat_queries", {
    scope: "global",
    deviceIdentity: null,
    queries: [query],
  });
  assert.equal(hook(saveGlobal), saveGlobal);
  const saveDevice = message("save_logcat_queries", {
    scope: "device",
    deviceIdentity: "R58M12345",
    queries: [query],
  });
  assert.equal(hook(saveDevice), saveDevice);
  const clear = message("save_logcat_queries", {
    scope: "global",
    deviceIdentity: null,
    queries: [],
  });
  assert.equal(hook(clear), clear);

  for (const invalid of [
    { scope: "device", deviceIdentity: null, queries: [query] },
    { scope: "planet", deviceIdentity: null, queries: [query] },
    {
      scope: "global",
      deviceIdentity: null,
      queries: [{ ...query, messageFilter: "(a+)+" }],
    },
    {
      scope: "global",
      deviceIdentity: null,
      queries: [{ ...query, messageFilter: "(\\w)\\1" }],
    },
    {
      scope: "global",
      deviceIdentity: null,
      queries: [{ ...query, id: "bad id" }],
    },
    {
      scope: "global",
      deviceIdentity: null,
      queries: [query, { ...query }],
    },
  ]) {
    assert.equal(
      hook(message("save_logcat_queries", invalid)).cmd,
      blockedCommand,
    );
  }
});

test("allows read-only layout capture and bounded hierarchy export", () => {
  const capture = message("capture_layout", { target });
  assert.equal(hook(capture), capture);
  const save = message("save_layout_export", {
    pathGrant,
    contents: "<hierarchy></hierarchy>\n",
  });
  assert.equal(hook(save), save);

  const malformedTarget = hook(
    message("capture_layout", {
      target: { ...target, connection_generation: 0 },
    }),
  );
  const badGrant = hook(
    message("save_layout_export", {
      pathGrant: "not-a-grant",
      contents: "<hierarchy/>",
    }),
  );
  assert.equal(malformedTarget.cmd, blockedCommand);
  assert.equal(badGrant.cmd, blockedCommand);
});

test("scopes pack import, pack export, and offline APK analysis", () => {
  const analyze = message("analyze_apk", { pathGrant });
  const importPack = message("import_pack", {
    pathGrant,
    expectedSha256: "a".repeat(64),
  });
  const removePack = message("remove_imported_pack", {
    packId: "qa-debloat",
  });
  const exportPack = message("export_device_pack", {
    target,
    userId: 10,
    pathGrant,
  });
  for (const valid of [analyze, importPack, removePack, exportPack]) {
    assert.equal(hook(valid), valid);
  }

  for (const invalid of [
    message("import_pack", {
      pathGrant,
      expectedSha256: "not-a-sha256",
    }),
    message("remove_imported_pack", { packId: "../escape" }),
    message("export_device_pack", {
      target,
      userId: -1,
      pathGrant,
    }),
  ]) {
    assert.equal(hook(invalid).cmd, blockedCommand);
  }
});

test("validates device settings, wireless history, and gnirehtet controls", () => {
  const validMessages = [
    message("list_device_settings", { target }),
    message("put_device_setting", {
      target,
      settingId: "window_animation_scale",
      value: "0.5",
    }),
    message("list_running_services", {
      target,
      package: "com.example.app",
    }),
    message("disconnect_device", { target }),
    message("observe_device_fingerprint", { target }),
    message("forget_wireless_endpoint", { host: "pixel.local", port: 5555 }),
    message("set_wireless_auto_reconnect", { enabled: true }),
    message("start_gnirehtet", { target }),
    message("find_gnirehtet_session", { target }),
    message("gnirehtet_session_status", { sessionId: 7 }),
    message("stop_gnirehtet", { sessionId: 7 }),
    message("journal_undo", { target, entryId: 3 }),
    message("journal_undo_batch", { target, batchId: "batch-7f3a-2026" }),
  ];
  for (const valid of validMessages) assert.equal(hook(valid), valid);

  for (const invalid of [
    message("put_device_setting", {
      target,
      settingId: "arbitrary_secure_key",
      value: "1",
    }),
    message("forget_wireless_endpoint", { host: "-a", port: 5555 }),
    message("set_wireless_auto_reconnect", { enabled: "yes" }),
    message("stop_gnirehtet", { sessionId: 0 }),
    message("journal_undo", { target, entryId: 0 }),
    message("journal_undo_batch", { target, batchId: "not a batch id" }),
  ]) {
    assert.equal(hook(invalid).cmd, blockedCommand);
  }
});

test("accepts only supported absolute OS-dropped Android packages", () => {
  const valid = message("grant_dropped_path", {
    path: "C:/Users/QA/Downloads/app.apks",
  });
  assert.equal(hook(valid), valid);
  for (const path of [
    "relative/app.apk",
    "C:/Users/QA/../secret.apk",
    "C:/Users/QA/Downloads/readme.txt",
  ]) {
    assert.equal(
      hook(message("grant_dropped_path", { path })).cmd,
      blockedCommand,
    );
  }
});

test("allows only bounded native dialog purposes and file names", () => {
  const valid = message("select_host_path", {
    purpose: "screenshot_save",
    suggestedName: "capture.png",
  });
  assert.equal(hook(valid), valid);
  const recovery = message("select_host_path", {
    purpose: "recovery_baseline_open",
    suggestedName: null,
  });
  assert.equal(hook(recovery), recovery);
  const packageExport = message("select_host_path", {
    purpose: "package_export_save",
    suggestedName: "com.example.app.apks.zip",
  });
  assert.equal(hook(packageExport), packageExport);
  const bugreport = message("select_host_path", {
    purpose: "bugreport_save",
    suggestedName: "droidsmith-bugreport-2026-07-15.zip",
  });
  assert.equal(hook(bugreport), bugreport);
  const recording = message("select_host_path", {
    purpose: "scrcpy_record_save",
    suggestedName: "droidsmith-recording-2026-07-15.mp4",
  });
  assert.equal(hook(recording), recording);
  const profileOpen = message("select_host_path", {
    purpose: "profile_open",
    suggestedName: null,
  });
  const packImport = message("select_host_path", {
    purpose: "pack_import_open",
    suggestedName: null,
  });
  const packExport = message("select_host_path", {
    purpose: "pack_export_save",
    suggestedName: "device-debloat.yaml",
  });
  const apkAnalyze = message("select_host_path", {
    purpose: "apk_analyze_open",
    suggestedName: null,
  });
  const settingsImport = message("select_host_path", {
    purpose: "settings_import",
    suggestedName: null,
  });
  for (const valid of [
    profileOpen,
    packImport,
    packExport,
    apkAnalyze,
    settingsImport,
  ]) {
    assert.equal(hook(valid), valid);
  }

  for (const payload of [
    { purpose: "arbitrary_write", suggestedName: "capture.png" },
    { purpose: "screenshot_save", suggestedName: "../capture.png" },
  ]) {
    assert.equal(
      hook(message("select_host_path", payload)).cmd,
      blockedCommand,
    );
  }
});
