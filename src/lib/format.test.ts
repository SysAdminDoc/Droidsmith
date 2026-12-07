import { describe, expect, it } from "vitest";

import { formatTemperature } from "./format";

describe("formatTemperature", () => {
  it("reads Fahrenheit in US English", () => {
    expect(formatTemperature(37, "en")).toBe("98.6°F");
    expect(formatTemperature(29.5, "en")).toBe("85.1°F");
    expect(formatTemperature(0, "en")).toBe("32.0°F");
    expect(formatTemperature(-40, "en")).toBe("-40.0°F");
  });

  it("keeps Celsius in the other languages", () => {
    expect(formatTemperature(29.5, "de")).toMatch(/^29,5\s?°C$/);
    expect(formatTemperature(29.5, "es")).toMatch(/^29,5\s?°C$/);
    expect(formatTemperature(29.5, "ru")).toMatch(/^29,5\s?°C$/);
    expect(formatTemperature(29.5, "zh")).toMatch(/^29\.5\s?°C$/);
  });

  it("falls back to US English for an unknown language", () => {
    expect(formatTemperature(37, "xx")).toBe("98.6°F");
  });
});
