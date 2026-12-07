import { formatNumber, languageMetadata } from "./i18n";

/**
 * Device temperatures arrive in Celsius. US English reads them in
 * Fahrenheit; every other language keeps Celsius. One decimal either way.
 */
export function formatTemperature(celsius: number, language: string): string {
  const region = new Intl.Locale(languageMetadata(language).locale).region;
  const fahrenheit = region === "US";
  return formatNumber(fahrenheit ? (celsius * 9) / 5 + 32 : celsius, language, {
    style: "unit",
    unit: fahrenheit ? "fahrenheit" : "celsius",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

/**
 * Locale-aware byte formatter shared by every route that reports artifact or
 * bundle sizes (APK Analyzer, Bugreport, Diagnostics). Fraction digits and
 * grouping follow the active language.
 */
export function formatBytes(bytes: number, language: string): string {
  if (bytes < 1024) return `${formatNumber(bytes, language)} B`;
  if (bytes < 1024 * 1024) {
    return `${formatNumber(bytes / 1024, language, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })} KB`;
  }
  return `${formatNumber(bytes / (1024 * 1024), language, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} MB`;
}
