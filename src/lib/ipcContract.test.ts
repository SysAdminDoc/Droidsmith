import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

type SentCommand = { cmd: string; payload: Record<string, unknown> };

const sent = vi.hoisted(() => [] as SentCommand[]);

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, payload?: Record<string, unknown>) => {
    sent.push({ cmd, payload: payload ?? {} });
    return null;
  },
  Channel: class {},
}));

import { commands } from "./bindings";

type IsolationResult = { cmd: string; payload: { reason?: string } };

function loadIsolationHook(): (message: unknown) => IsolationResult {
  const source = readFileSync(
    fileURLToPath(new URL("../../isolation/index.js", import.meta.url)),
    "utf8",
  );
  const isolationWindow: {
    __TAURI_ISOLATION_HOOK__?: (message: unknown) => IsolationResult;
  } = {};
  new Function("window", source)(isolationWindow);
  if (!isolationWindow.__TAURI_ISOLATION_HOOK__) {
    throw new Error("isolation hook was not installed");
  }
  return isolationWindow.__TAURI_ISOLATION_HOOK__;
}

// Argument values are irrelevant here: every generated command builds its
// payload from shorthand keys, so placeholder arguments still produce the
// exact key set the renderer sends in the desktop app.
async function sendEveryCommand(): Promise<SentCommand[]> {
  sent.length = 0;
  for (const call of Object.values(commands) as Array<
    (...args: unknown[]) => Promise<unknown>
  >) {
    await call(...Array.from({ length: call.length }, () => null));
  }
  return [...sent];
}

describe("generated IPC commands", () => {
  it("send only the camelCase argument keys Tauri reads", async () => {
    // Every Rust command uses the default `#[tauri::command]` argument case,
    // so Tauri looks each argument up by its lowerCamelCase name and fails the
    // call with "missing required key" when the renderer sends anything else.
    const offenders = (await sendEveryCommand()).flatMap(({ cmd, payload }) =>
      Object.keys(payload)
        .filter((key) => !/^[a-z][A-Za-z0-9]*$/u.test(key))
        .map((key) => `${cmd}.${key}`),
    );

    expect(offenders).toEqual([]);
  });

  it("pass the isolation policy's argument-key allowlist", async () => {
    const hook = loadIsolationHook();
    const rejected = (await sendEveryCommand()).flatMap(({ cmd, payload }) => {
      const reason = hook({ cmd, payload, callback: 1, error: 2 }).payload
        ?.reason;
      const keyRejections = [
        "command_not_allowed",
        `${cmd}_payload_not_object`,
        `${cmd}_payload_unexpected_key`,
        `${cmd}_payload_missing_key`,
      ];
      return reason !== undefined && keyRejections.includes(reason)
        ? [`${cmd}: ${reason}`]
        : [];
    });

    expect(rejected).toEqual([]);
  });
});
