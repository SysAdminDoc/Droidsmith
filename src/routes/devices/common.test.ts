import { describe, expect, it } from "vitest";

import { deviceStateHelpKey, deviceStateTone, formatLinkSpeed } from "./common";

describe("structured device presentation", () => {
  it("keeps detached, no-permission, and rescue states distinct", () => {
    expect(deviceStateHelpKey("detached")).toBe("devices.stateHelp.detached");
    expect(deviceStateHelpKey("no_permissions")).toBe(
      "devices.stateHelp.no_permissions",
    );
    expect(deviceStateHelpKey("rescue")).toBe("devices.stateHelp.rescue");
    expect(deviceStateTone("detached")).toBe("warning");
    expect(deviceStateTone("no_permissions")).toBe("danger");
    expect(deviceStateTone("rescue")).toBe("info");
  });

  it("does not attach an error explanation to an actionable device", () => {
    expect(deviceStateHelpKey("device")).toBeNull();
  });

  it("reads ADB link speeds as megabits per second", () => {
    // adb reports `max_speed: 5000` for a SuperSpeed phone: the fields come
    // from NegotiatedSpeedMbps() and MaxSpeedMbps() in its transport layer.
    expect(formatLinkSpeed(5_000)).toBe("5 Gbps");
    expect(formatLinkSpeed(10_000)).toBe("10 Gbps");
    expect(formatLinkSpeed(2_500)).toBe("2.5 Gbps");
    expect(formatLinkSpeed(480)).toBe("480 Mbps");
    expect(formatLinkSpeed(12)).toBe("12 Mbps");
  });

  it("has no label for a link speed adb could not measure", () => {
    expect(formatLinkSpeed(0)).toBeNull();
  });
});
