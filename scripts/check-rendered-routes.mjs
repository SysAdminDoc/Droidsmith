/* global window, document, navigator, performance, Event, getComputedStyle, HTMLElement, requestAnimationFrame, NodeFilter, Node, CSS */
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { argv, env, execPath, platform, stdout } from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { contrastRatio, resolveRenderedColors } from "../src/lib/contrast.ts";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const uiSmokePort =
  env.DROIDSMITH_UI_SMOKE_PORT ?? String(await findOpenPort());
const baseUrl = `http://127.0.0.1:${uiSmokePort}`;
const screenshotDir = path.join(repoRoot, "test-results", "rendered-routes");
const docsScreenshotDir = path.join(repoRoot, "docs", "screenshots");
const languageContract = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "language-contract.json"), "utf8"),
);
const releasePolicy = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "release-policy.json"), "utf8"),
);
const appVersion = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"),
).version;
const accessibilityAuditPolicy = releasePolicy.accessibilityAudit;
const packageInventoryPerformancePolicy =
  releasePolicy.rendererPerformance.packageInventory;
const localeContracts = languageContract.languages.map(({ code, locale }) => ({
  code,
  locale,
  messages: JSON.parse(
    fs.readFileSync(
      path.join(repoRoot, "src", "locales", `${code}.json`),
      "utf8",
    ),
  ),
}));
// When set, refresh the committed README screenshots from the mocked-native
// state instead of only asserting they are free of desktop-required placeholders.
const captureDocs = argv.includes("--capture-docs");

fs.mkdirSync(screenshotDir, { recursive: true });

const server = startVite();

try {
  await waitForHttp(baseUrl);

  const browser = await chromium.launch();
  try {
    if (captureDocs) {
      await runDocCaptureFlow(browser);
    } else if (argv.includes("--package-scale")) {
      await runPackageInventoryScaleFlow(browser);
    } else if (argv.includes("--workspaces")) {
      await runWorkspaceFlow(browser);
    } else if (argv.includes("--desktop")) {
      await runDesktopFlow(browser);
      await runAccessibilityAuditFlow(browser);
    } else {
      await runDesktopFlow(browser);
      await runAccessibilityAuditFlow(browser);
      await runMobileFlow(browser);
      await runLocaleZoomFlow(browser);
      await runApkAccessibilityFlow(browser);
      await runLazyRouteRecoveryFlow(browser);
      await runResilienceFlow(browser);
      await runWatcherFallbackFlow(browser);
      await runWorkspaceFlow(browser);
      await runRendererErrorFlow(browser);
      await runStaticRecoveryFallbackFlow(browser);
      await runDocCaptureFlow(browser);
      await runPackageInventoryScaleFlow(browser);
    }
  } finally {
    await browser.close();
  }

  stdout.write("Rendered route smoke OK\n");
} finally {
  stopServer(server);
}

// IMP-125: measure the real package-grid path at a declared inventory scale.
// This stays headless and deliberately does not capture a screenshot: it is a
// performance guard, not a visual snapshot. The thresholds live beside the
// renderer bundle budget in release-policy.json.
async function runPackageInventoryScaleFlow(browser) {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
  });
  const page = await context.newPage();
  const errors = collectConsoleErrors(page);
  await installTauriMock(page);
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.evaluate(() => window.__DROIDSMITH_MOCK_LARGE_PACKAGES__(true));
  await page.getByRole("button", { name: "Select Pixel QA" }).click();

  const expectedPackageCount = packageInventoryPerformancePolicy.packageCount;
  await page.evaluate(() => {
    window.__DROIDSMITH_PACKAGE_SCALE_START__ = performance.now();
  });
  await page.getByRole("button", { name: /Apps/ }).click();
  const packageGrid = page.getByRole("grid", { name: "Installed packages" });
  await packageGrid.waitFor();
  await page.locator("[data-package-row]").first().waitFor();
  await page.waitForFunction(
    (expected) =>
      document.querySelector("[role='grid']")?.getAttribute("aria-rowcount") ===
      String(expected + 1),
    expectedPackageCount,
  );
  const initialRenderMs = await page.evaluate(
    () => performance.now() - window.__DROIDSMITH_PACKAGE_SCALE_START__,
  );
  assertPackageScaleBudget(
    "initial render",
    initialRenderMs,
    packageInventoryPerformancePolicy.initialRenderBudgetMs,
  );
  const renderedPackageCount = await packageGrid
    .locator("[data-package-row]")
    .count();
  if (
    renderedPackageCount >= expectedPackageCount ||
    (await packageGrid.getAttribute("aria-rowcount")) !==
      String(expectedPackageCount + 1)
  ) {
    throw new Error(
      `Package scale fixture rendered the wrong inventory; expected ${expectedPackageCount} rows, got ${renderedPackageCount} DOM rows and aria-rowcount ${await packageGrid.getAttribute("aria-rowcount")}`,
    );
  }
  const packageScroller = packageGrid.locator("xpath=..");
  await packageScroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await page.getByText("com.example.scale.0995", { exact: true }).waitFor();

  const filter = page.getByRole("radio", { name: "User", exact: true });
  await page.evaluate(() => {
    window.__DROIDSMITH_PACKAGE_SCALE_START__ = performance.now();
  });
  await filter.click();
  await page.waitForFunction((expected) => {
    const rows = document.querySelectorAll("[data-package-row]").length;
    return rows > 0 && rows < expected;
  }, expectedPackageCount);
  const filterMs = await page.evaluate(
    () => performance.now() - window.__DROIDSMITH_PACKAGE_SCALE_START__,
  );
  assertPackageScaleBudget(
    "filter interaction",
    filterMs,
    packageInventoryPerformancePolicy.interactionBudgetMs,
  );

  await page.getByRole("radio", { name: "All", exact: true }).click();
  await page.locator("[data-package-row]").first().waitFor();
  const search = page.getByLabel("Filter packages by name");
  await page.evaluate(() => {
    window.__DROIDSMITH_PACKAGE_SCALE_START__ = performance.now();
  });
  await search.fill("scale.0001");
  await page.waitForFunction(
    () => document.querySelectorAll("[data-package-row]").length === 1,
  );
  const searchMs = await page.evaluate(
    () => performance.now() - window.__DROIDSMITH_PACKAGE_SCALE_START__,
  );
  assertPackageScaleBudget(
    "search interaction",
    searchMs,
    packageInventoryPerformancePolicy.interactionBudgetMs,
  );
  await page.getByText("com.example.scale.0001", { exact: true }).waitFor();

  await search.fill("");
  await page.locator("[data-package-row]").first().waitFor();
  const typeHeader = page.getByRole("columnheader").nth(2);
  await page.evaluate(() => {
    window.__DROIDSMITH_PACKAGE_SCALE_START__ = performance.now();
  });
  await page.getByRole("button", { name: "Type", exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll("th")[2]?.getAttribute("aria-sort") ===
      "ascending",
  );
  const sortMs = await page.evaluate(
    () => performance.now() - window.__DROIDSMITH_PACKAGE_SCALE_START__,
  );
  assertPackageScaleBudget(
    "sort interaction",
    sortMs,
    packageInventoryPerformancePolicy.interactionBudgetMs,
  );
  if ((await typeHeader.getAttribute("aria-sort")) !== "ascending") {
    throw new Error("Package type sort did not expose aria-sort=ascending");
  }

  assertNoConsoleErrors(errors, "package inventory scale flow");
  stdout.write(
    `Package inventory scale OK (${expectedPackageCount} rows; render ${Math.round(initialRenderMs)}ms, filter ${Math.round(filterMs)}ms, search ${Math.round(searchMs)}ms, sort ${Math.round(sortMs)}ms)\n`,
  );
  await context.close();
}

function assertPackageScaleBudget(label, elapsedMs, budgetMs) {
  if (!Number.isFinite(elapsedMs) || elapsedMs > budgetMs) {
    throw new Error(
      `Package inventory ${label} exceeded the declared ${budgetMs}ms budget (${Math.round(elapsedMs)}ms)`,
    );
  }
}

// IMP-104: keep semantic accessibility regression coverage on the same mocked
// native state as the rendered-route smoke. The rule set and its single scoped
// exclusion are reviewed in release-policy.json rather than hidden in code.
async function runAccessibilityAuditFlow(browser) {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
  });
  const page = await context.newPage();
  const errors = collectConsoleErrors(page);
  await installTauriMock(page);
  await page.goto(baseUrl, { waitUntil: "networkidle" });

  const routes = [
    "Devices",
    "Wireless",
    "Apps",
    "Debloat",
    "Profiles",
    "Mirror",
    "Console",
    "Logcat",
    "Fastboot",
    "Tuning",
    "APK Analyzer",
  ];
  for (const theme of ["dark", "light"]) {
    await page.evaluate((nextTheme) => {
      document.documentElement.dataset.theme = nextTheme;
      document.documentElement.style.colorScheme = nextTheme;
    }, theme);
    for (const route of routes) {
      await page
        .getByRole("button", { name: new RegExp(`^${escapeRegex(route)}`) })
        .first()
        .click();
      await page.getByRole("heading", { name: route, exact: true }).waitFor();
      const accessibilityTree = await page.locator("body").ariaSnapshot();
      if (/\bR-\d{3}\b/u.test(accessibilityTree)) {
        throw new Error(
          `${route} exposed an internal roadmap id:\n${accessibilityTree}`,
        );
      }
      await assertAxeClean(page, `${theme} ${route} route`);
      await assertContrastClean(page, `${theme} ${route} route`);
    }

    await page.keyboard.press("Control+k");
    await page.getByRole("dialog", { name: "Command palette" }).waitFor();
    await assertAxeClean(page, `${theme} command palette`);
    await assertContrastClean(page, `${theme} command palette`);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Help", exact: true }).click();
    await page.getByRole("dialog", { name: "Getting started" }).waitFor();
    await assertAxeClean(page, `${theme} onboarding dialog`);
    await assertContrastClean(page, `${theme} onboarding dialog`);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("dialog", { name: /settings/i }).waitFor();
    await assertAxeClean(page, `${theme} settings dialog`);
    await assertContrastClean(page, `${theme} settings dialog`);
    await page.keyboard.press("Escape");

    await page
      .getByRole("button", { name: /^Console/ })
      .first()
      .click();
    await page.getByRole("heading", { name: "Console", exact: true }).waitFor();
    await page.getByLabel("ADB shell command").fill("rm /sdcard/qa.txt");
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await page
      .getByRole("alertdialog", { name: "Review shell mutation" })
      .waitFor();
    await assertAxeClean(page, `${theme} destructive action review dialog`);
    await assertContrastClean(
      page,
      `${theme} destructive action review dialog`,
    );
    await page.keyboard.press("Escape");
  }

  assertNoConsoleErrors(errors, "accessibility route smoke");
  await context.close();
}

async function runDesktopFlow(browser) {
  const page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
  });
  const errors = collectConsoleErrors(page);
  await installTauriMock(page);
  await page.goto(baseUrl, { waitUntil: "networkidle" });

  await page.getByRole("heading", { name: "Droidsmith" }).waitFor();
  await page.getByText("ADB lifecycle health", { exact: true }).waitFor();
  await page.getByText("ADB ready", { exact: true }).waitFor();
  await page.getByText(/Platform Tools 37\.0\.1 makes libadbmdns/).waitFor();
  await page.getByRole("button", { name: "Select Pixel QA" }).waitFor();
  await page.getByText("Negotiated 5 Gbps", { exact: true }).waitFor();
  await page.getByText("Maximum 10 Gbps", { exact: true }).waitFor();
  if ((await page.locator("tr[role='button']").count()) !== 0) {
    throw new Error("Device table rows must retain native table semantics");
  }
  await page.getByRole("button", { name: "More device options" }).click();
  await page.getByRole("menuitem", { name: "Review recovery" }).click();
  await page
    .getByRole("dialog", { name: "Review ADB restart and reconnect" })
    .waitFor();
  await page.getByText("adb kill-server", { exact: true }).waitFor();
  await page.getByText("adb reconnect offline", { exact: true }).waitFor();
  await assertTabMovesFocus(page, "ADB recovery review");
  await page.getByRole("button", { name: "Confirm and run" }).click();
  await page
    .getByText("ADB restarted and the offline reconnect request completed.")
    .waitFor();
  await page
    .getByText("kill-server requester chain", { exact: true })
    .waitFor();
  await page
    .getByText("Android Studio --device-manager", { exact: true })
    .waitFor();
  await page.getByLabel("Copyable diagnostics").waitFor({ state: "visible" });
  await page.screenshot({
    path: path.join(screenshotDir, "desktop-adb-health-recovery.png"),
    fullPage: false,
  });
  await page.getByRole("button", { name: "Close", exact: true }).click();

  // R-093: the USB backend switch reviews the exact restart, records the
  // variable it started adb under, and the panel then offers the way back.
  await page
    .getByText(/adb's other USB backend may handle them better/)
    .waitFor();
  await page.getByRole("button", { name: "Switch to legacy" }).click();
  const usbReview = page.getByRole("dialog", {
    name: "Review USB backend switch",
  });
  await usbReview
    .getByText("ADB_USB_LEGACY=1 adb start-server", { exact: true })
    .waitFor();
  await usbReview.getByRole("button", { name: "Confirm and run" }).click();
  await usbReview
    .getByText("ADB restarted and the offline reconnect request completed.")
    .waitFor();
  const usbDiagnostics = await usbReview
    .getByLabel("Copyable diagnostics")
    .inputValue();
  if (
    !usbDiagnostics.includes("Environment: ADB_USB_LEGACY=1") ||
    !usbDiagnostics.includes("USB backend override: ADB_USB_LEGACY=1")
  ) {
    throw new Error("USB backend switch diagnostics must name the override");
  }
  await usbReview.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByText("Droidsmith starts adb with ADB_USB_LEGACY=1.", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Back to libadbusb" }).click();
  await usbReview.getByText("adb start-server", { exact: true }).waitFor();
  await usbReview.getByRole("button", { name: "Confirm and run" }).click();
  await usbReview
    .getByText("ADB restarted and the offline reconnect request completed.")
    .waitFor();
  await usbReview.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Switch to legacy" }).waitFor();

  // Read-only layout inspector: capture the mocked UI hierarchy, verify its
  // deterministic accessibility audit links to exact nodes, and exercise all
  // privacy-scoped export formats.
  await page.getByRole("button", { name: "Select Pixel QA" }).click();
  await page.getByRole("heading", { name: "Layout inspector" }).waitFor();

  // R-092: Advanced Protection shows in device details, with the note about
  // new USB connections while the screen is locked.
  await page.getByText("Advanced Protection", { exact: true }).waitFor();
  await page
    .getByText(/won't accept new USB connections while its screen is locked/)
    .waitFor();

  // R-102: the crash log lists DropBox crashes (newest first, crashes only by
  // default), opens one entry's text and refuses to open binary entries.
  const crashLog = page.getByRole("region", { name: "Crash log" });
  await crashLog.getByRole("button", { name: "Load" }).click();
  await crashLog.getByText("com.example.qa", { exact: true }).waitFor();
  if ((await crashLog.getByText("SYSTEM_BOOT").count()) !== 0) {
    throw new Error("crash log showed a non-crash entry by default");
  }
  await crashLog.getByText("Binary", { exact: true }).waitFor();
  await crashLog
    .getByRole("button", {
      name: "View data_app_crash from 2026-06-08 01:45:55",
    })
    .click();
  await crashLog.getByText(/qa crash/).waitFor();
  await crashLog.getByRole("button", { name: "Show all entries" }).click();
  await crashLog.getByText("SYSTEM_BOOT", { exact: true }).waitFor();
  await crashLog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Capture hierarchy" }).click();
  await page.getByRole("heading", { name: "Accessibility audit" }).waitFor();
  await page.getByText("Findings: 4", { exact: true }).waitFor();
  await page.getByText("Density: 320 dpi", { exact: true }).waitFor();
  await page
    .getByText("Captured UI data may be sensitive", { exact: true })
    .waitFor();
  await page.getByText(/Color contrast is not evaluated/).waitFor();
  if (
    (await page
      .getByRole("heading", { name: "Resource ID is duplicated" })
      .count()) !== 2
  ) {
    throw new Error("Layout audit did not report both duplicate-ID nodes");
  }
  await page.getByText("com.example.audit:id/duplicate").first().waitFor();
  await page.screenshot({
    path: path.join(screenshotDir, "desktop-layout-audit.png"),
    fullPage: false,
  });
  await page.getByRole("button", { name: "Go to node 0" }).click();
  await page.locator('[data-layout-node="0"]:focus').waitFor();
  // IMP-71: filtering to zero matches shows an empty state, not a blank panel.
  const layoutFilter = page.getByLabel("Filter layout nodes");
  await layoutFilter.fill("zzz-no-such-node");
  await page.getByText("No matching nodes", { exact: true }).waitFor();
  await layoutFilter.fill("");
  await page.getByText("com.example.audit:id/tiny").last().waitFor();
  await page.getByRole("button", { name: "Export XML" }).click();
  await page.getByText(/Layout saved to .*\.xml/).waitFor();
  await page.getByRole("button", { name: "Export audit JSON" }).click();
  await page.getByText(/Layout saved to .*\.json/).waitFor();
  await page.getByRole("button", { name: "Export audit text" }).click();
  await page.getByText(/Layout saved to .*\.txt/).waitFor();

  // R-106: capability-gated Perfetto capture exposes its exact bounded
  // sources before consent, preserves the path grant/target, and returns only
  // a local artifact with reveal/open-with actions.
  const perfettoPanel = page
    .getByRole("heading", { name: "Perfetto system trace" })
    .locator("../../../..");
  await perfettoPanel.getByText("Available", { exact: true }).waitFor();
  await perfettoPanel.getByText("10 seconds", { exact: true }).waitFor();
  await perfettoPanel.getByText("32 MB", { exact: true }).first().waitFor();
  await perfettoPanel.getByText("64.0 MB", { exact: true }).first().waitFor();
  await perfettoPanel
    .getByText(/linux\.ftrace/)
    .first()
    .waitFor();
  const perfettoCapture = perfettoPanel.getByRole("button", {
    name: "Choose destination and capture",
  });
  if (!(await perfettoCapture.isDisabled())) {
    throw new Error("Perfetto capture must require privacy acknowledgement");
  }
  await perfettoPanel
    .getByRole("checkbox", {
      name: "I reviewed the trace sources, limits, and privacy warning.",
    })
    .check();
  await perfettoCapture.click();
  await perfettoPanel
    .getByText("Perfetto trace saved", { exact: true })
    .waitFor();
  await perfettoPanel
    .getByText(/droidsmith-ui_rendering-Pixel-QA\.perfetto-trace/)
    .waitFor();
  await perfettoPanel.getByRole("button", { name: "Show in folder" }).waitFor();
  await perfettoPanel.getByRole("button", { name: "Open with…" }).waitFor();
  await perfettoPanel.screenshot({
    path: path.join(screenshotDir, "desktop-perfetto-trace.png"),
  });

  // Persistent display controls capture their exact prior value, expose an
  // immediate Restore action, and route that inverse through the durable
  // journal instead of resetting to a guessed universal default.
  const displayPanel = page
    .getByRole("heading", { name: "Display tuning", exact: true })
    .locator("..");
  await displayPanel.getByLabel("Density (DPI)").fill("500");
  await displayPanel.getByRole("button", { name: "Set", exact: true }).click();
  await displayPanel.getByText("Density set to 500", { exact: true }).waitFor();
  await displayPanel
    .getByRole("button", { name: "Restore previous display state" })
    .click();
  await displayPanel
    .getByText("Previous display state restored and verified.", { exact: true })
    .waitFor();
  await displayPanel.getByRole("button", { name: "Force dark on" }).click();
  await displayPanel.getByText("Force dark enabled", { exact: true }).waitFor();
  await displayPanel
    .getByRole("button", { name: "Restore previous display state" })
    .click();
  await displayPanel
    .getByText("Previous display state restored and verified.", { exact: true })
    .waitFor();
  await displayPanel.screenshot({
    path: path.join(screenshotDir, "desktop-display-restore.png"),
  });

  // IMP-82: destructive process control is a real modal contract, not an
  // inline region mislabeled as an alertdialog. Focus starts on Cancel, stays
  // trapped, Escape dismisses, and the trigger regains focus.
  const processPanel = page
    .getByRole("heading", { name: "Process manager", exact: true })
    .locator("../../..");
  await processPanel.getByRole("button", { name: "Load", exact: true }).click();
  const appProcessRow = processPanel
    .getByRole("row")
    .filter({ hasText: "com.example.qa" });

  await processPanel
    .getByLabel("Package", { exact: true })
    .fill("com.example.qa");
  await processPanel.getByLabel("Android user", { exact: true }).fill("0");
  await processPanel
    .getByRole("button", { name: "Load history", exact: true })
    .click();
  await processPanel.getByRole("row").filter({ hasText: "ANR" }).waitFor();
  await processPanel.getByText("Low memory", { exact: true }).waitFor();

  const forceStopButton = appProcessRow.getByRole("button", {
    name: "Force-stop",
    exact: true,
  });
  await forceStopButton.click();
  const forceStopDialog = page.getByRole("alertdialog", {
    name: "Force-stop app?",
  });
  await forceStopDialog.waitFor();
  if ((await forceStopDialog.getAttribute("aria-modal")) !== "true") {
    throw new Error("Force-stop review must be modal");
  }
  await assertFocusedButton(page, "Cancel");
  await assertTabMovesFocus(page, "Process force-stop review");
  await page.keyboard.press("Escape");
  await forceStopDialog.waitFor({ state: "hidden" });
  await assertFocusedButton(page, "Force-stop");

  // Persist gnirehtet across navigation: the Share Internet panel re-attaches to
  // an already-running session on mount (shows Active + Stop, not Start).
  const tetherPanel = page
    .getByRole("heading", { name: "Share Internet", exact: true })
    .locator("../../..");
  await tetherPanel.getByText("Active", { exact: true }).waitFor();
  await tetherPanel.getByRole("button", { name: "Stop Sharing" }).click();
  await page.getByText("Internet sharing stopped.", { exact: true }).waitFor();

  await page.getByRole("button", { name: "About", exact: true }).click();
  const aboutDialog = page.getByRole("dialog", { name: "Droidsmith" });
  await aboutDialog.getByRole("heading", { name: "Licensing" }).waitFor();
  await aboutDialog.getByText("MIT License", { exact: true }).waitFor();
  await aboutDialog.getByText("Third-party notices", { exact: true }).waitFor();
  await aboutDialog.getByText("adb", { exact: true }).waitFor();
  await aboutDialog
    .getByRole("button", { name: "Open repository in browser" })
    .waitFor();
  await page.getByRole("button", { name: "Diagnostics", exact: true }).click();
  const diagnosticsDialog = page.getByRole("dialog", {
    name: "Diagnostics center",
  });
  await diagnosticsDialog.waitFor();
  await page.getByText("Nothing is uploaded", { exact: true }).waitFor();
  await diagnosticsDialog
    .getByRole("button", { name: "Run connection doctor" })
    .click();
  await diagnosticsDialog
    .getByText("Custom ADB server configuration is active", { exact: true })
    .waitFor();
  await diagnosticsDialog.getByText(/value redacted/).waitFor();
  const diagnosticsPreview = page.getByLabel("Redacted bundle preview");
  await diagnosticsPreview.waitFor();
  const diagnosticsValue = await diagnosticsPreview.inputValue();
  if (
    !diagnosticsValue.includes('"uploads_performed": false') ||
    !diagnosticsValue.includes("device-01") ||
    diagnosticsValue.includes("QA123")
  ) {
    throw new Error(
      "Diagnostics preview did not enforce the redacted local-only contract",
    );
  }
  await page.getByRole("button", { name: "Save bundle" }).click();
  await page
    .getByText(/Saved .* support bundle to .*droidsmith-support\.json/)
    .waitFor();
  await diagnosticsDialog
    .getByRole("button", { name: "Review privacy warning" })
    .click();
  await diagnosticsDialog
    .getByText(/dumpsys and dumpstate output, Logcat history, screenshots/)
    .waitFor();
  await diagnosticsDialog
    .getByRole("checkbox", {
      name: /I understand the likely contents/,
    })
    .check();
  await diagnosticsDialog
    .getByRole("button", { name: "Choose destination and capture" })
    .click();
  await diagnosticsDialog
    .getByText("Sensitive bugreport saved locally", { exact: true })
    .waitFor();
  await diagnosticsDialog
    .getByText(/droidsmith-bugreport-2026-07-15\.zip\.metadata\.json/)
    .waitFor();
  await page
    .getByRole("button", { name: "Wipe local diagnostic history" })
    .click();
  await page
    .getByRole("alertdialog", { name: "Wipe erasable diagnostic history?" })
    .waitFor();
  await assertTabMovesFocus(page, "Diagnostics wipe review");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.screenshot({
    path: path.join(screenshotDir, "desktop-diagnostics-center.png"),
    fullPage: false,
  });
  await page.getByRole("button", { name: "Close", exact: true }).click();

  await page.getByRole("button", { name: "Select Pixel QA" }).click();
  await page.getByRole("heading", { name: "File manager" }).waitFor();
  await page.getByRole("button", { name: "Browse", exact: true }).click();
  await page.getByText("Résumé final.txt", { exact: true }).waitFor();
  const filePanel = page
    .getByRole("heading", { name: "File manager", exact: true })
    .locator("../../..");
  const pushFileButton = filePanel.getByRole("button", {
    name: "Push file",
    exact: true,
  });
  const newFolderButton = filePanel.getByRole("button", {
    name: "New folder",
    exact: true,
  });
  await page.evaluate(() =>
    window.__DROIDSMITH_MOCK_DIRECTORY_PERMISSIONS__("dr-xr-xr-x"),
  );
  await filePanel.getByRole("button", { name: "Refresh", exact: true }).click();
  if (
    !(await pushFileButton.isDisabled()) ||
    !(await newFolderButton.isDisabled())
  ) {
    throw new Error(
      "File mutations must be disabled for a non-writable directory",
    );
  }
  if (
    !(await filePanel.innerText()).includes(
      "Device permissions do not allow changes here",
    )
  ) {
    throw new Error("File mutation block reason was not rendered");
  }
  await page.evaluate(() =>
    window.__DROIDSMITH_MOCK_DIRECTORY_PERMISSIONS__("?"),
  );
  await filePanel.getByRole("button", { name: "Refresh", exact: true }).click();
  if (
    (await pushFileButton.isDisabled()) ||
    (await newFolderButton.isDisabled())
  ) {
    throw new Error(
      "Unknown directory permissions must leave mutations enabled",
    );
  }
  await page.evaluate(() =>
    window.__DROIDSMITH_MOCK_DIRECTORY_PERMISSIONS__("drwxrwx---"),
  );
  await filePanel.getByRole("button", { name: "Refresh", exact: true }).click();

  await page.getByRole("button", { name: "New folder" }).click();
  await page.getByRole("dialog", { name: "Create device folder" }).waitFor();
  await page.getByLabel("Name", { exact: true }).fill("Project notes");
  await page.getByRole("button", { name: "Review file change" }).click();
  const mkdirReview = page.getByRole("alertdialog", {
    name: "Review file change",
  });
  await mkdirReview.waitFor();
  await mkdirReview
    .getByText('adb shell "mkdir" "/sdcard/Project notes"', { exact: true })
    .waitFor();
  await assertTabMovesFocus(page, "File mkdir review");
  await mkdirReview.getByRole("button", { name: "Confirm and run" }).click();
  await page.getByText("Project notes/", { exact: true }).waitFor();

  const unicodeRow = page
    .getByText("Résumé final.txt", { exact: true })
    .locator("..");
  await unicodeRow.getByRole("button", { name: "Rename" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Résumé archived.txt");
  await page.getByRole("button", { name: "Review file change" }).click();
  const renameReview = page.getByRole("alertdialog", {
    name: "Review file change",
  });
  await renameReview
    .getByText(
      'adb shell "mv" "-n" "/sdcard/Résumé final.txt" "/sdcard/Résumé archived.txt"',
      { exact: true },
    )
    .waitFor();
  await renameReview.getByRole("button", { name: "Confirm and run" }).click();
  await page.getByText("Résumé archived.txt", { exact: true }).waitFor();

  const protectedRow = page
    .getByText("Protected notes.txt", { exact: true })
    .locator("..");
  await protectedRow.getByRole("button", { name: "Delete" }).click();
  const deleteReview = page.getByRole("alertdialog", {
    name: "Review file change",
  });
  await deleteReview
    .getByText('adb shell "rm" "-f" "/sdcard/Protected notes.txt"', {
      exact: true,
    })
    .waitFor();
  await deleteReview.getByRole("button", { name: "Confirm and run" }).click();
  await page.getByText(/Permission denied.*left available/).waitFor();
  await deleteReview.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "Push file" }).click();
  const pushReview = page.getByRole("alertdialog", {
    name: "Review file change",
  });
  await pushReview.waitFor();
  await pushReview
    .getByText(
      'adb push "C:/Users/QA/Downloads/新しい report.txt" "/sdcard/新しい report.txt"',
      { exact: true },
    )
    .waitFor();
  await pushReview.getByRole("button", { name: "Confirm and run" }).click();
  await page.getByText("新しい report.txt", { exact: true }).waitFor();
  await page.screenshot({
    path: path.join(
      screenshotDir,
      "desktop-file-manager-guarded-operations.png",
    ),
    fullPage: false,
  });

  // Localize platform-tools rationale: run Host Doctor and confirm the dynamic
  // platform-tools summary renders from the localized template. The trailing
  // sentence exists only in the locale string, not the Rust `summary` fallback.
  await page.getByRole("button", { name: "Run connection doctor" }).click();
  await page
    .getByText(
      /Existing operations remain available unless a known-bad release is detected/,
    )
    .waitFor();
  await page
    .getByText(/unstable hidden settings key.*never blocks an operation/)
    .waitFor();
  await page.evaluate(() => window.__DROIDSMITH_MOCK_EMPTY_FINDINGS__(true));
  await page.getByRole("button", { name: "Run connection doctor" }).click();
  await page.getByText("No host problems found", { exact: true }).waitFor();
  await page
    .getByText(
      "ADB, USB, drivers, and host prerequisites reported no actionable findings.",
      { exact: true },
    )
    .waitFor();

  for (const route of ["Devices", "Apps", "Debloat", "Profiles", "Console"]) {
    await page.getByRole("button", { name: new RegExp(route) }).click();
    await page.getByRole("heading", { name: route, exact: true }).waitFor();
    await assertMainFocused(page, route);
  }

  await page.getByLabel("ADB shell command").fill("getprop ro.product.model");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByText("Pixel QA", { exact: true }).waitFor();
  await page.getByLabel("ADB shell command").fill("rm /sdcard/qa.txt");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "Review shell mutation" })
    .waitFor();
  await page.getByText("Dangerous mutation", { exact: true }).waitFor();
  await assertTabMovesFocus(page, "Console mutation review");
  await page.screenshot({
    path: path.join(screenshotDir, "desktop-console-mutation-review.png"),
    fullPage: false,
  });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  await page.evaluate(() =>
    window.__DROIDSMITH_MOCK_TRANSPORT__("unknown_tcp"),
  );
  await page
    .getByRole("heading", { name: "Unauthenticated wireless transport" })
    .waitFor();
  await page.getByLabel("ADB shell command").fill("getprop ro.product.model");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByText(/untrusted_transport_override_required/).waitFor();
  await page
    .getByLabel(
      "Allow privileged operations over this connection until I select another device.",
    )
    .check();
  await page.getByLabel("ADB shell command").fill("getprop ro.product.model");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByText("Pixel QA", { exact: true }).waitFor();
  const privilegedTargetAccepted = await page.evaluate(
    () => window.__DROIDSMITH_LAST_PRIVILEGED_TARGET__,
  );
  if (
    privilegedTargetAccepted?.transport_kind !== "unknown_tcp" ||
    privilegedTargetAccepted?.untrusted_transport_override !== true
  ) {
    throw new Error(
      "Unsafe transport acknowledgement was not scoped to the live target",
    );
  }
  await page.evaluate(() => window.__DROIDSMITH_MOCK_TRANSPORT__("usb"));
  await page
    .getByRole("heading", { name: "Unauthenticated wireless transport" })
    .waitFor({ state: "hidden" });

  await page.getByRole("button", { name: /Logcat/ }).click();
  await page.getByRole("heading", { name: "Logcat", exact: true }).waitFor();
  await assertMainFocused(page, "Logcat");
  await page.getByRole("button", { name: "Start tail" }).click();
  await page.getByText(/I\/QA\(\s*123\): first part complete/).waitFor();
  await page
    .getByText(/Logcat disconnected; reconnecting \(attempt 2\)/)
    .waitFor();
  await page.getByText(/W\/QA\(\s*123\): after reconnect/).waitFor();
  const logOutput = page.getByRole("log", { name: "Logcat output" });
  if ((await logOutput.getAttribute("aria-live")) !== "off") {
    throw new Error("Logcat output must not announce every appended line");
  }
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll("[role='status']")).some((element) =>
      /Logcat updated; \d+ visible lines?\./.test(element.textContent ?? ""),
    ),
  );
  await assertNoHorizontalOverflow(page, "desktop Logcat stream");
  await page.screenshot({
    path: path.join(screenshotDir, "desktop-logcat-stream.png"),
    fullPage: false,
  });
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("button", { name: "Start tail" }).waitFor();

  await page.getByRole("button", { name: /Apps/ }).click();
  await page.getByText("com.example.app").waitFor();
  await page.getByText("Example App", { exact: true }).waitFor();
  await page.getByText("com.android.settings").waitFor();
  // R-087: an OTA fingerprint change surfaces a dismissible debloat-drift notice.
  const otaNotice = page
    .getByText("Device updated since last use", { exact: true })
    .locator("../..");
  await otaNotice.waitFor();
  await otaNotice.getByRole("button", { name: "Dismiss" }).click();
  await page
    .getByText("Device updated since last use", { exact: true })
    .waitFor({ state: "detached" });
  const exampleAppRow = page
    .getByRole("row")
    .filter({ hasText: "com.example.app" });
  await exampleAppRow.getByLabel("Actions: com.example.app").click();
  await exampleAppRow.getByRole("menuitem", { name: "Export APKs" }).click();
  await page.getByText("APK export verified", { exact: true }).waitFor();
  await page.getByText(/Exported and hashed 2 base\/split APK files/).waitFor();
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await page.getByRole("button", { name: "Show advanced data export" }).click();
  await exampleAppRow.getByLabel("Actions: com.example.app").click();
  await exampleAppRow.getByRole("menuitem", { name: "Legacy data…" }).click();
  await page
    .getByText("Review deprecated data export", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Continue legacy export" }).click();
  await page.getByText("Legacy archive inspected", { exact: true }).waitFor();
  await page
    .getByText(/Restore compatibility and completeness are not verified/)
    .waitFor();
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await page.evaluate(() => window.__DROIDSMITH_MOCK_HOTPLUG__(false));
  await page.getByText("No authorized devices", { exact: true }).waitFor();
  await page.getByText("com.example.app").waitFor({ state: "hidden" });
  await page.evaluate(() => window.__DROIDSMITH_MOCK_HOTPLUG__(true));
  await page.getByText("com.example.app").waitFor();

  // Target-bound permission loading uses the shared operation generation; its
  // normal empty result remains usable after the disconnect/reconnect above.
  const reattachedExampleRow = page
    .getByRole("row")
    .filter({ hasText: "com.example.app" });
  await reattachedExampleRow.getByLabel("Actions: com.example.app").click();
  await reattachedExampleRow.getByRole("menuitem", { name: "Perms" }).click();
  const permissionsPanel = page
    .getByRole("heading", { name: "Permissions", exact: true })
    .locator("xpath=../../..");
  await permissionsPanel.getByText("No permissions found").waitFor();
  await permissionsPanel.getByRole("button", { name: "Close" }).click();

  // IMP-62: the package table is an ARIA grid with roving-tabindex cell
  // navigation. Drive it from the keyboard and assert the tab stop moves.
  const packageGrid = page.getByRole("grid", { name: "Installed packages" });
  await packageGrid.waitFor();
  const activeCell = () =>
    page.evaluate(
      () => document.activeElement?.getAttribute("data-grid-cell") ?? null,
    );
  await page.evaluate(() =>
    document.querySelector('[data-grid-cell="0-0"]')?.focus(),
  );
  await page.keyboard.press("ArrowDown");
  if ((await activeCell()) !== "1-0") {
    throw new Error(
      `Grid ArrowDown should move the tab stop to cell 1-0, got ${await activeCell()}`,
    );
  }
  await page.keyboard.press("ArrowRight");
  if ((await activeCell()) !== "1-1") {
    throw new Error(
      `Grid ArrowRight should move the tab stop to cell 1-1, got ${await activeCell()}`,
    );
  }
  await page.keyboard.press("End");
  if ((await activeCell()) !== "1-4") {
    throw new Error(
      `Grid End should move the tab stop to the last cell 1-4, got ${await activeCell()}`,
    );
  }
  await page.keyboard.press("Enter");
  const enteredTag = await page.evaluate(
    () => document.activeElement?.tagName ?? null,
  );
  if (enteredTag !== "BUTTON") {
    throw new Error(
      `Grid Enter should hand focus to the cell's control, got ${enteredTag}`,
    );
  }

  // Opt-in incremental install records and surfaces its mode.
  await page.getByRole("checkbox", { name: "Incremental" }).check();
  await page.getByRole("button", { name: "Install package" }).click();
  await page.getByText(/Installed incrementally/).waitFor();
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await page.getByRole("checkbox", { name: "Incremental" }).uncheck();

  await page.getByRole("button", { name: "Install package" }).click();
  await page
    .getByText("INSTALL_FAILED_VERSION_DOWNGRADE", { exact: true })
    .waitFor();
  await page.getByText(/hidden-key signal is an unstable heuristic/).waitFor();
  await page.getByRole("button", { name: "Review guarded override" }).click();
  await page
    .getByRole("alertdialog", { name: "Confirm an unsafe install override" })
    .waitFor();
  await page.getByText(/retries with -d/).waitFor();
  await assertTabMovesFocus(page, "Apps install override review");
  await page.screenshot({
    path: path.join(screenshotDir, "desktop-apps-install-override.png"),
    fullPage: false,
  });
  await page.getByRole("button", { name: "Install with override" }).click();
  await page.getByText("Package installed", { exact: true }).waitFor();
  // R-130 storage lines ride the lazy per-row metadata path, which this
  // harness never triggers (the mocked label "Example App" has never
  // rendered here either). Coverage is the parser unit tests over verbatim
  // device output; IMP-111 owns component-level tests for this route.
  await assertNoHorizontalOverflow(page, "desktop Apps table");
  await page.screenshot({
    path: path.join(screenshotDir, "desktop-apps-table.png"),
    fullPage: false,
  });

  // R-126, first half: before the update, restore every recoverable package
  // to the state the baseline recorded, and name what cannot come back.
  await page.getByRole("button", { name: "Restore before update…" }).click();
  await page.getByText("Read-only recovery diff", { exact: true }).waitFor();
  await page.getByText("Build changed / OTA drift", { exact: true }).waitFor();
  await page.getByText("Skipped safely", { exact: true }).waitFor();
  await page
    .getByText(
      "Pre-update restore: every recoverable package returns to the state the baseline recorded.",
      { exact: true },
    )
    .waitFor();
  await page
    .getByText("1 packages this baseline cannot recover", { exact: true })
    .waitFor();
  await page.getByText(/com\.example\.wiped/).waitFor();
  await page.getByRole("button", { name: "Apply 1 reviewed actions" }).click();
  await page.getByText("Applied: 1; failed: 0.", { exact: true }).waitFor();
  await page
    .getByRole("button", { name: "Close recovery baseline", exact: true })
    .click();

  // R-126, second half: after the update, the same baseline plans the opposite
  // direction, and the irreversible list is identical at both ends.
  await page.getByRole("button", { name: "Re-apply after update…" }).click();
  await page
    .getByText(
      "Post-update re-apply: the recorded actions are re-applied only to packages the update reverted.",
      { exact: true },
    )
    .waitFor();
  await page
    .getByText("1 packages this baseline cannot recover", { exact: true })
    .waitFor();
  await page
    .getByText("Drifted (reverted by update)", { exact: true })
    .waitFor();
  await assertNoHorizontalOverflow(page, "desktop OTA re-apply review");
  await page
    .getByRole("button", { name: "Close recovery baseline", exact: true })
    .click();

  await page
    .getByRole("row")
    .filter({ hasText: "com.example.app" })
    .getByRole("button", { name: "Suspend" })
    .click();
  await page.getByRole("alertdialog").waitFor();
  await page.getByText(/pm suspend --user 0 com\.example\.app/).waitFor();
  await page.getByText("Tier 1 · Fully reversible", { exact: true }).waitFor();
  await assertTabMovesFocus(page, "Apps action overlay");
  if (
    (await page
      .getByRole("button", { name: "Export pre-change baseline" })
      .count()) !== 0
  ) {
    throw new Error(
      "Suspend review exposed an incompatible enabled-state baseline",
    );
  }
  await page.getByRole("button", { name: "Cancel" }).click();
  await assertFocusedButton(page, "Suspend");

  await page
    .getByRole("row")
    .filter({ hasText: "com.example.app" })
    .getByRole("button", { name: "Suspend" })
    .click();
  await page.getByRole("alertdialog").waitFor();
  // Hold the mocked apply open until the progress dialog has been seen; with
  // only the mock's 150ms delay, a loaded machine finished the action before
  // the wait below started and the dialog was already gone.
  await page.evaluate(() => {
    window.__DROIDSMITH_APPLY_HOLD__ = new Promise((resolve) => {
      window.__DROIDSMITH_APPLY_RELEASE__ = resolve;
    });
  });
  await page.getByRole("button", { name: "Apply change" }).click();
  await page
    .getByRole("dialog", { name: "Applying change" })
    .waitFor({ state: "visible" });
  await page.evaluate(() => {
    window.__DROIDSMITH_APPLY_HOLD__ = undefined;
    window.__DROIDSMITH_APPLY_RELEASE__();
  });
  await page.getByText("Action completed", { exact: true }).waitFor();
  await page
    .getByRole("status")
    .filter({
      has: page.getByRole("heading", { name: "Action completed", exact: true }),
    })
    .getByRole("button", { name: "Dismiss", exact: true })
    .click();

  const suspendJournalRow = page
    .getByRole("row")
    .filter({ hasText: "com.example.app" })
    .filter({ hasText: "Suspend" });
  await suspendJournalRow.getByText(/unsuspended.*suspended/).waitFor();
  await suspendJournalRow.getByRole("button", { name: "Undo" }).click();
  await page.getByText("Undo completed for com.example.app.").waitFor();

  const archiveActionRow = page
    .getByRole("row")
    .filter({ hasText: "com.example.app" });
  await archiveActionRow.getByLabel("Actions: com.example.app").click();
  await archiveActionRow.getByRole("menuitem", { name: "Archive" }).click();
  const archiveReview = page.getByRole("alertdialog", {
    name: "Apply package action",
  });
  await archiveReview.waitFor();
  await archiveReview
    .getByText(/pm archive --user 0 com\.example\.app/)
    .waitFor();
  if (
    (await archiveReview
      .getByRole("button", {
        name: "Export pre-change baseline",
      })
      .count()) !== 0
  ) {
    throw new Error("Archive review exposed an incompatible portable baseline");
  }
  await archiveReview.getByRole("button", { name: "Apply change" }).click();
  await page.getByText("Action completed", { exact: true }).waitFor();
  await page
    .getByRole("status")
    .filter({
      has: page.getByRole("heading", { name: "Action completed", exact: true }),
    })
    .getByRole("button", { name: "Dismiss", exact: true })
    .click();
  const archivedPackageRow = page
    .getByRole("row")
    .filter({ hasText: "com.example.app" })
    .filter({ has: page.getByRole("button", { name: "Unarchive" }) });
  await archivedPackageRow.getByText("Archived", { exact: true }).waitFor();

  const archiveJournalRow = page
    .getByRole("row")
    .filter({ hasText: "com.example.app" })
    .filter({ hasText: "Archive" });
  await archiveJournalRow.getByRole("button", { name: "Undo" }).click();
  await page.getByText("Undo completed for com.example.app.").waitFor();
  const restoredPackageRow = page
    .getByRole("row")
    .filter({ hasText: "com.example.app" })
    .filter({ has: page.getByRole("button", { name: "Suspend" }) });
  await restoredPackageRow.getByText("Enabled", { exact: true }).waitFor();
  await page.evaluate(() => window.__DROIDSMITH_MOCK_ARCHIVE_API__(34));
  await page.getByRole("button", { name: "Refresh packages" }).click();
  await page
    .getByRole("heading", { name: "App archiving unavailable" })
    .waitFor();
  if (
    (await restoredPackageRow
      .getByRole("menuitem", { name: "Archive" })
      .count()) !== 0
  ) {
    throw new Error("Android 14 exposed an unsupported archive action");
  }
  await page.evaluate(() => window.__DROIDSMITH_MOCK_ARCHIVE_API__(35));

  // R-122: the uninstall review must state, before the user commits, whether
  // the package can be brought back. The fixture is user-installed, so the
  // answer is that it cannot.
  await restoredPackageRow
    .getByLabel("Actions: com.example.app", { exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Uninstall" }).click();
  const recoveryPanel = page.getByTestId("uninstall-recovery");
  await recoveryPanel.getByText("Cannot be undone").waitFor();
  await recoveryPanel
    .getByText(/The only copy of this app lives in user storage/)
    .waitFor();
  if ((await recoveryPanel.getAttribute("data-recovery-tone")) !== "danger") {
    throw new Error("an unrecoverable uninstall was not presented as danger");
  }
  await assertNoHorizontalOverflow(page, "desktop uninstall recovery review");
  await page.getByRole("button", { name: "Cancel" }).click();
  await recoveryPanel.waitFor({ state: "detached" });

  await page.getByRole("button", { name: /Profiles/ }).click();
  await page.getByRole("heading", { name: "Profiles", exact: true }).waitFor();
  await page.getByLabel("Name", { exact: true }).fill("QA profile");
  await page
    .getByLabel("Search packages for profile actions")
    .fill("com.example.app");
  await page.getByRole("checkbox", { name: /com\.example\.app/ }).check();
  await page.getByRole("button", { name: "Add selected (1)" }).click();
  await page.getByRole("button", { name: "Validate and export" }).click();
  await page.getByText("Profile saved", { exact: true }).waitFor();
  // R-138: the GUI can plan the authored profile across the connected fleet;
  // the backend returns the same redacted report view used by the report tab.
  await page.getByRole("button", { name: "Apply to fleet" }).click();
  await page.getByRole("button", { name: "Plan fleet run" }).click();
  await page
    .getByText("Report for profile QA profile", { exact: true })
    .waitFor();
  await page.getByText("1 devices", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Close report" }).click();
  await page.getByRole("button", { name: "Import and preview" }).click();
  await page.getByRole("button", { name: "Choose profile" }).click();
  await page.getByText("Full dry-run diff", { exact: true }).waitFor();
  await page
    .getByText("Explicit migration required: v1 to v3", { exact: true })
    .waitFor();
  await page.getByText("Already matches", { exact: true }).waitFor();
  // R-128: a v3 filter step is reviewable only if the review names what it
  // selected, and separately names what it could not decide.
  await page
    .getByText("Filter predicates resolved against this device", {
      exact: true,
    })
    .waitFor();
  await page
    .getByText("Matched 1: com.example.carrier", { exact: true })
    .waitFor();
  await page
    .getByText("1 packages excluded — the filter could not be decided", {
      exact: true,
    })
    .waitFor();
  await page
    .getByText("this device did not report `installer`", { exact: false })
    .waitFor();
  await page.getByRole("button", { name: "Save reviewed v3 profile" }).click();
  await page.getByText(/Validated schema v3 profile saved to/).waitFor();
  await assertNoHorizontalOverflow(page, "desktop Profiles diff");

  // R-129: a saved fleet report renders read-only, names devices by digest,
  // and never shows a serial.
  await page.getByRole("button", { name: "Fleet report" }).click();
  await page.getByRole("button", { name: "Open report…" }).click();
  await page
    .getByText("Report for profile QA fleet debloat", { exact: true })
    .waitFor();
  await page.getByText("Resumed run, generation 1", { exact: true }).waitFor();
  // The status badge, not the totals line: an action the source report proved
  // applied must render as excluded rather than as a success or a failure.
  await page
    .getByRole("row", { name: /com\.example\.done/ })
    .getByText("Not replayed", { exact: true })
    .waitFor();
  await page
    .getByRole("row", { name: /com\.example\.absent/ })
    .getByText("package not found", { exact: true })
    .waitFor();
  await page
    .getByText(
      "Digest covers the serial only — the run never bound this device.",
      { exact: true },
    )
    .waitFor();
  const reportBody = await page.locator("main").innerText();
  for (const digestPrefix of ["cccccccccccc", "aaaaaaaaaaaa"]) {
    if (!reportBody.includes(digestPrefix)) {
      throw new Error(
        `Fleet report did not name device ${digestPrefix} by digest`,
      );
    }
  }
  if (/\bQA1234567890\b/u.test(reportBody)) {
    throw new Error("Fleet report leaked a raw device serial");
  }
  await assertNoHorizontalOverflow(page, "desktop fleet report");
  await page.getByRole("button", { name: "Close report" }).click();
  await page.getByRole("button", { name: "Author" }).click();
  await page.screenshot({
    path: path.join(screenshotDir, "desktop-profiles-diff.png"),
    fullPage: false,
  });

  await page.keyboard.press("Control+k");
  await page.getByRole("dialog", { name: "Command palette" }).waitFor();
  await assertFocusedLabel(page, "Command palette search");
  const paletteInput = page.getByRole("combobox", {
    name: "Command palette search",
  });
  const controlledListbox = await paletteInput.getAttribute("aria-controls");
  if (
    !controlledListbox ||
    (await page.locator(`#${controlledListbox}`).count()) !== 1
  ) {
    throw new Error("Command palette combobox does not control its listbox");
  }
  const firstActiveOption = await paletteInput.getAttribute(
    "aria-activedescendant",
  );
  await paletteInput.press("ArrowDown");
  const secondActiveOption = await paletteInput.getAttribute(
    "aria-activedescendant",
  );
  if (!firstActiveOption || firstActiveOption === secondActiveOption) {
    throw new Error("Command palette did not expose its active option");
  }
  await paletteInput.fill("no-such-droidsmith-command");
  await page.getByText("No matching workspace", { exact: true }).waitFor();
  if ((await paletteInput.getAttribute("aria-expanded")) !== "true") {
    throw new Error(
      "Command palette collapsed its still-visible empty listbox",
    );
  }
  if ((await paletteInput.getAttribute("aria-activedescendant")) !== null) {
    throw new Error(
      "Command palette exposed an active option for empty results",
    );
  }
  await paletteInput.press("ArrowDown");
  if ((await paletteInput.getAttribute("aria-activedescendant")) !== null) {
    throw new Error("Command palette created an invalid empty-result index");
  }
  await paletteInput.fill("debloat");
  await page.waitForFunction(
    (selector) =>
      document
        .querySelector(selector)
        ?.getAttribute("aria-activedescendant") === "command-palette-option-0",
    '[role="combobox"]',
  );
  await paletteInput.press("Enter");
  await page.getByRole("heading", { name: "Debloat", exact: true }).waitFor();
  await assertMainFocused(page, "Debloat");

  // R-098: export the current device's debloat state to a shareable pack.
  await page.getByRole("button", { name: "Export to pack…" }).click();
  await page.getByText(/Exported 2 packages to .qa-device-export./).waitFor();

  await page.getByRole("button", { name: /QA Debloat Pack/ }).click();
  await page.getByRole("heading", { name: "Compatibility checks" }).waitFor();
  await page.getByText(/Pack qa-debloat · revision 3 · MIT/).waitFor();
  await assertNoHorizontalOverflow(page, "desktop Debloat pack preview");
  await page.screenshot({
    path: path.join(screenshotDir, "desktop-debloat-preview.png"),
    fullPage: false,
  });
  // IMP-63: a curated preset pre-checks only its matching packages. "Privacy
  // Max" matches the telemetry-labelled com.example.app (1 of the pack).
  await page.getByRole("button", { name: /Privacy Max/ }).click();
  await page.getByRole("button", { name: /Apply 1 package/ }).waitFor();
  // Restore the broader selection the rest of this flow exercises.
  await page.getByRole("checkbox", { name: /com\.example\.fail/ }).check();
  await page.getByRole("checkbox", { name: /com\.android\.settings/ }).check();
  await page
    .getByRole("button", { name: "Export baseline before applying" })
    .click();
  await page.getByText(/Baseline saved to .*qa-debloat/).waitFor();
  await page.getByRole("button", { name: /Apply 3 packages/ }).click();
  const debloatReview = page.getByRole("alertdialog", {
    name: "Confirm debloat changes",
  });
  await debloatReview.waitFor();
  await debloatReview
    .getByText("com.android.settings", { exact: true })
    .waitFor();
  await debloatReview.locator("dd").getByText("3", { exact: true }).waitFor();
  await debloatReview.locator("dd").getByText("2", { exact: true }).waitFor();
  await debloatReview
    .getByText(/PackageManager reports android\.uid\.system/)
    .waitFor();
  // R-124: predictive vendor hazards are visible before the user confirms.
  await debloatReview.getByText("Observed package hazards").waitFor();
  await debloatReview
    .getByText("QA firmware reports launcher breakage", { exact: true })
    .waitFor();
  await debloatReview
    .getByRole("link", { name: "Open public evidence" })
    .waitFor();
  // R-112: the review surfaces packages that are running services right now.
  await debloatReview.getByText("Some selected apps are running now").waitFor();
  await debloatReview.getByText("com.example.app", { exact: true }).waitFor();
  await assertTabMovesFocus(page, "Debloat final safety review");
  await page.screenshot({
    path: path.join(screenshotDir, "desktop-debloat-final-review.png"),
    fullPage: false,
  });
  const debloatDisable = debloatReview.getByRole("button", {
    name: "Apply actions to 3 packages",
  });
  await debloatDisable.waitFor();
  if (await debloatDisable.isDisabled()) {
    const unsafeAcknowledgements = debloatReview.getByRole("checkbox", {
      name: /I reviewed this package/,
    });
    if ((await unsafeAcknowledgements.count()) !== 2) {
      throw new Error(
        "Unsafe debloat entries did not require one acknowledgement per package",
      );
    }
    for (let index = 0; index < 2; index += 1) {
      await unsafeAcknowledgements.nth(index).check();
    }
  } else {
    throw new Error(
      "Unsafe-tier debloat selection did not gate the confirm button",
    );
  }
  await debloatDisable.click();
  // The completion title uses an em-dash separator ("{{name}} — debloat
  // complete"); match any single separator char so the assertion survives
  // dash-style normalization in the locale files.
  await page.getByText(/QA Debloat Pack . debloat complete/).waitFor();
  await page.getByText("Failed", { exact: true }).waitFor();
  await page.getByRole("button", { name: /Retry 1 failed/ }).waitFor();
  await assertNoHorizontalOverflow(page, "desktop Debloat queue");
  await page.screenshot({
    path: path.join(screenshotDir, "desktop-debloat-queue.png"),
    fullPage: false,
  });

  // IMP-68: the failed row can explain itself via the bundled quirk rules.
  await page.getByRole("button", { name: "Why did this fail?" }).click();
  await page
    .getByText("Vendor blocks disabling this package", { exact: true })
    .waitFor();

  // R-097: the offline APK analyzer renders a manifest/dex/signing report.
  await page.getByRole("button", { name: /APK Analyzer/ }).click();
  await page
    .getByRole("heading", { name: "APK Analyzer", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Choose an APK" }).click();
  await page.getByText("com.example.qa", { exact: true }).waitFor();
  await page.getByText("Multidex / 64K+", { exact: true }).waitFor();
  await page
    .getByText("Signature artifacts (v2, v3)", { exact: true })
    .waitFor();
  await page
    .getByText("Verified by apksigner", { exact: true })
    .first()
    .waitFor();
  await page
    .getByText("CN=Example QA Signer, O=Droidsmith QA", { exact: true })
    .first()
    .waitFor();
  await page
    .getByRole("heading", { name: "Verified proof of rotation", exact: true })
    .waitFor();
  await page
    .getByText("android.permission.POST_NOTIFICATIONS", { exact: true })
    .waitFor();
  await assertNoHorizontalOverflow(page, "desktop APK Analyzer report");
  await page.screenshot({
    path: path.join(screenshotDir, "desktop-apk-analyzer.png"),
    fullPage: false,
  });
  // R-114: compare the analyzed APK against another (here, the same file) and
  // render the offline version-diff summary.
  await page.getByRole("button", { name: "Compare with another APK" }).click();
  await page.getByText("No tracked differences between these APKs.").waitFor();
  await page.evaluate(() => {
    window.__DROIDSMITH_MOCK_APK_VERIFICATION__ = "not_verified";
  });
  await page.getByRole("button", { name: "Choose an APK" }).click();
  await page
    .getByText("Android SDK apksigner was not found.", { exact: true })
    .waitFor();
  await page.getByText("Not verified", { exact: true }).first().waitFor();

  await page.getByRole("button", { name: /Wireless/ }).click();
  await page.getByRole("heading", { name: "Wireless", exact: true }).waitFor();
  // R-116: the model and .local host name from adb's mDNS record show under
  // the discovered service.
  await page.getByText("Pixel 9 · Android.local", { exact: true }).waitFor();

  // CVE-2026-0073 gate: the unpatched device from the mock must name itself and
  // its patch level, and must hold the wireless actions closed until the risk
  // is explicitly acknowledged.
  const wirelessRisk = page.getByRole("alert").filter({
    hasText: "Unpatched device detected",
  });
  await wirelessRisk.waitFor();
  await wirelessRisk.getByText("Pixel Test", { exact: true }).waitFor();
  await wirelessRisk
    .getByText("security patch 2026-04-01", { exact: false })
    .waitFor();
  const wirelessConnectPanel = page
    .getByRole("heading", { name: "Paired endpoint", exact: true })
    .locator("..")
    .locator("..");
  await wirelessConnectPanel.getByLabel("Host").fill("pixel.local");
  await wirelessConnectPanel.getByLabel("Port").fill("38899");
  const wirelessConnectButton = wirelessConnectPanel.getByRole("button", {
    name: "Connect",
    exact: true,
  });
  if (await wirelessConnectButton.isEnabled()) {
    throw new Error(
      "Wireless connect was available before the CVE-2026-0073 risk was acknowledged",
    );
  }
  await wirelessRisk.getByRole("checkbox").check();
  if (!(await wirelessConnectButton.isEnabled())) {
    throw new Error(
      "Acknowledging the CVE-2026-0073 risk did not release the wireless actions",
    );
  }
  await assertNoHorizontalOverflow(page, "desktop Wireless risk advisory");
  await wirelessConnectButton.click();
  await page
    .getByText("An active VPN or tunnel may be blocking the device route", {
      exact: true,
    })
    .waitFor();
  const wirelessDiagnostics = page.getByLabel(
    "Copyable wireless failure diagnostics",
  );
  await wirelessDiagnostics.waitFor();
  const wirelessDiagnosticsValue = await wirelessDiagnostics.inputValue();
  if (
    !wirelessDiagnosticsValue.includes('"active_vpn_interfaces": 1') ||
    wirelessDiagnosticsValue.includes("pixel.local")
  ) {
    throw new Error(
      "Wireless diagnostics did not enforce the privacy-bounded evidence contract",
    );
  }
  await assertNoHorizontalOverflow(page, "desktop Wireless failure hint");
  await page.screenshot({
    path: path.join(screenshotDir, "desktop-wireless-failure-hint.png"),
    fullPage: false,
  });

  // R-086: the connection-history panel surfaces a saved endpoint with a
  // one-click reconnect and the opt-in reconnect-on-launch toggle.
  await page.getByRole("heading", { name: "Connection history" }).waitFor();
  await page.getByText("192.168.1.42:5555", { exact: true }).waitFor();
  const wirelessAutoReconnect = page.getByRole("checkbox", {
    name: "Reconnect known devices on launch",
  });
  await wirelessAutoReconnect.check();
  await wirelessAutoReconnect.uncheck();
  await page
    .getByRole("row", { name: /192\.168\.1\.42:5555/ })
    .getByRole("button", { name: "Reconnect" })
    .waitFor();

  await page.getByRole("button", { name: /Mirror/ }).click();
  await page.getByRole("heading", { name: "Mirror", exact: true }).waitFor();
  // R-121: a supported scrcpy must not raise the host-risk advisory.
  if (await page.getByText("Host risk").first().isVisible()) {
    throw new Error(
      "Mirror raised the scrcpy host-risk advisory for a supported version",
    );
  }
  await page.getByText("scrcpy 4.1", { exact: true }).waitFor();
  // R-088: the expanded scrcpy flag surface is present.
  await page
    .getByRole("checkbox", { name: "View only (no control)" })
    .waitFor();
  await page.getByLabel("Max FPS").fill("60");
  // R-089: validation-heavier flags are exposed and selectable.
  await page.getByLabel("Crop (w:h:x:y)").fill("1224:1440:0:0");
  await page.getByLabel("Display orientation").selectOption("90");
  await page.getByLabel("Audio codec").selectOption("opus");
  // R-089: version-gated virtual display + audio-source picker.
  await page.getByLabel("Audio source").selectOption("mic-unprocessed");
  await page.getByLabel("Virtual display (WxH/dpi)").fill("1920x1080/240");
  // R-111: the launch-app control loads the package inventory for autocomplete.
  await page.getByLabel("Launch app on connect").fill("com.example.app");
  await page.getByRole("button", { name: "Load installed apps" }).click();
  await page.getByText(/Autocomplete: \d+ apps/).waitFor();
  await page.evaluate(() => {
    window.__DROIDSMITH_MOCK_EMPTY_PACKAGES__(true);
  });
  await page.getByRole("button", { name: "Load installed apps" }).click();
  await page.getByText("No installed apps found", { exact: true }).waitFor();
  // R-089: camera mirroring reveals facing/size controls, then back to screen.
  await page.getByLabel("Video source").selectOption("camera");
  await page.getByLabel("Camera facing").selectOption("front");
  await page.getByLabel("Camera size (WxH)").fill("1920x1080");
  await page.getByLabel("Video source").selectOption("display");
  await page.getByLabel("Video codec").selectOption("h265");
  await page.getByLabel("Video encoder").selectOption("c2.vendor.hevc.encoder");
  await page.getByRole("checkbox", { name: "Record session" }).check();
  // R-117: control/record-only mode (no mirror window), version-gated.
  await page
    .getByRole("checkbox", { name: "No window (control/record only)" })
    .check();
  await page
    .getByText(/native save dialog will choose the .mp4 or .mkv/)
    .waitFor();
  await page.getByRole("button", { name: "Launch mirror" }).click();
  await page.getByText("Mirror session running", { exact: true }).waitFor();
  await page
    .getByText(/--record C:\/Users\/QA\/Desktop\/droidsmith-recording/)
    .waitFor();
  await page.getByRole("button", { name: "Stop session" }).click();
  await page.getByText("Mirror session ended", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Launch mirror" }).click();
  await page
    .getByText("Device rejected the constrained video size", { exact: true })
    .waitFor();
  await page.getByText(/MediaCodec encoder failed to initialize/).waitFor();
  const encoderConstraintRecovery = page.getByText(
    "Reported encoder limits may be wrong",
    { exact: true },
  );
  await encoderConstraintRecovery.waitFor();
  await page
    .getByText("--ignore-video-encoder-constraints", { exact: true })
    .waitFor();
  await encoderConstraintRecovery.scrollIntoViewIfNeeded();
  await assertNoHorizontalOverflow(
    page,
    "desktop Mirror encoder-constraint recovery",
  );
  await page.screenshot({
    path: path.join(
      screenshotDir,
      "desktop-mirror-encoder-constraint-recovery.png",
    ),
    fullPage: false,
  });
  await page.getByRole("button", { name: "Retry with override" }).click();
  await page.getByText("Mirror session running", { exact: true }).waitFor();
  await page.getByText(/--ignore-video-encoder-constraints/).waitFor();

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Language", { exact: true }).selectOption("ru");
  await page.waitForFunction(
    () =>
      document.documentElement.lang === "ru" &&
      document.documentElement.dir === "ltr",
  );

  // IMP-76: a desktop persistence rejection is visible while the selected
  // locale remains active for this session.
  await page.evaluate(() =>
    window.__DROIDSMITH_MOCK_FAIL_NEXT__("set_settings_language"),
  );
  await page.getByLabel("Язык", { exact: true }).selectOption("es");
  await page.waitForFunction(() => document.documentElement.lang === "es");
  await page
    .getByRole("alert")
    .getByText(/set_settings_language/)
    .waitFor();
  if (
    (await page.getByLabel("Idioma", { exact: true }).inputValue()) !== "es"
  ) {
    throw new Error("Language persistence failure reverted the active locale");
  }

  // IMP-68: exercise Settings export and reset flows. A subsequent successful
  // save clears the persistence error and returns the smoke flow to English.
  await page.getByLabel("Idioma", { exact: true }).selectOption("en");
  await page.waitForFunction(() => document.documentElement.lang === "en");
  if (await page.getByText(/set_settings_language/).isVisible()) {
    throw new Error("Language persistence error did not clear after a retry");
  }
  await page.getByRole("button", { name: "Export scope" }).click();
  await page.getByText(/Settings exported to/).waitFor();

  // R-104: preview a complete portable import without exposing values, choose
  // replace semantics, apply it, and restore the automatic pre-import backup.
  await page.getByRole("button", { name: "Import settings" }).click();
  await page
    .getByRole("heading", { name: "Review portable settings" })
    .waitFor();
  await page.getByLabel("Import behavior").selectOption("replace");
  await page.getByText("Wireless endpoints").waitFor();
  await page.getByText(/deviceFingerprints/).waitFor();
  await page.getByRole("button", { name: "Apply import" }).click();
  await page.getByText(/A pre-import backup is available/).waitFor();
  await page.getByRole("button", { name: "Restore pre-import backup" }).click();
  await page.getByText(/pre-import settings backup was restored/).waitFor();

  // A malformed/unreadable source is reported without opening a preview or
  // changing current settings.
  await page.evaluate(() =>
    window.__DROIDSMITH_MOCK_FAIL_NEXT__("preview_settings_import"),
  );
  await page.getByRole("button", { name: "Import settings" }).click();
  await page.getByText(/preview_settings_import/).waitFor();
  await page.getByRole("button", { name: "Reset scope" }).click();
  await page.getByRole("button", { name: "Reset selected scope" }).click();
  await page.getByText(/reset to defaults/).waitFor();

  // Close the app settings modal opened above so it stops intercepting clicks.
  await page.keyboard.press("Escape");
  await page
    .getByRole("dialog", { name: /settings/i })
    .waitFor({ state: "hidden" });

  // R-082: the Tuning route reads and writes the curated system-settings
  // catalog and keeps a revertable change log.
  await page.getByRole("button", { name: /Tuning/ }).click();
  await page.getByRole("heading", { name: "Tuning", exact: true }).waitFor();
  const animationCard = page
    .getByRole("heading", { name: "Window animation scale", exact: true })
    .locator("../../..");
  await animationCard.waitFor();
  await animationCard
    .getByLabel("Window animation scale", { exact: true })
    .fill("0.5");
  await animationCard.getByRole("button", { name: "Apply" }).click();
  await page
    .getByText("adb shell settings put global window_animation_scale 0.5")
    .first()
    .waitFor();
  await page.getByRole("button", { name: "Revert" }).first().click();
  await page
    .getByText("adb shell settings put global window_animation_scale 1.0")
    .first()
    .waitFor();

  assertNoConsoleErrors(errors, "desktop route smoke");
  await page.close();
}

async function runMobileFlow(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
  });
  const page = await context.newPage();
  const errors = collectConsoleErrors(page);
  await installTauriMock(page);
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "About", exact: true }).click();
  await page.getByRole("button", { name: "Diagnostics", exact: true }).click();
  await page.getByRole("dialog", { name: "Diagnostics center" }).waitFor();
  await assertNoHorizontalOverflow(page, "mobile Diagnostics center");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: /Apps/ }).click();
  await page.getByText("com.example.app").waitFor();
  await assertNoHorizontalOverflow(page, "mobile Apps route");
  await page.screenshot({
    path: path.join(screenshotDir, "mobile-apps-route.png"),
    fullPage: false,
  });
  assertNoConsoleErrors(errors, "mobile route smoke");
  await context.close();
}

// IMP-51: assert every route renders cleanly under a non-English locale and a
// 200% accessibility zoom, catching layout overflow and locale-only crashes the
// English desktop/mobile flows miss.
async function runLocaleZoomFlow(browser) {
  // A 640px CSS viewport reflows a 1280px desktop at 200% accessibility zoom
  // (WCAG 1.4.10 reflow), the layout an actual 200% zoom produces.
  const page = await browser.newPage({ viewport: { width: 640, height: 900 } });
  const errors = collectConsoleErrors(page);
  await installTauriMock(page);
  await page.goto(baseUrl, { waitUntil: "networkidle" });

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Language", { exact: true }).selectOption("ru");
  await page.waitForFunction(() => document.documentElement.lang === "ru");
  await page.keyboard.press("Escape");

  const routes = [
    "Устройства",
    "Беспроводное",
    "Приложения",
    "Очистка",
    "Профили",
    "Зеркало",
    "Консоль",
    "Logcat",
    "Fastboot",
    "Настройка",
  ];
  for (const name of routes) {
    await page
      .getByRole("button", { name: new RegExp(name, "u") })
      .first()
      .click();
    await page.getByRole("heading", { name, exact: true }).first().waitFor();
    await assertNoDocumentOverflow(page, `ru+zoom ${name}`);
  }

  await page.screenshot({
    path: path.join(screenshotDir, "locale-zoom-logcat.png"),
    fullPage: false,
  });
  assertNoConsoleErrors(errors, "locale+zoom route smoke");
  await page.close();
}

// IMP-82: exercise the offline analyzer's keyboard, semantic, selected-locale,
// mobile, and 200%-zoom contracts in every shipped language. This also proves
// static StatePanels stay silent while a newly-rendered failure is announced.
async function runApkAccessibilityFlow(browser) {
  for (const { code, locale, messages } of localeContracts) {
    const context = await browser.newContext({
      viewport: { width: 640, height: 900 },
    });
    const page = await context.newPage();
    const errors = collectConsoleErrors(page);
    await installTauriMock(page, { initialSettingsLanguage: code });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForFunction(
      (language) => document.documentElement.lang === language,
      code,
    );

    const analyzerNav = page
      .getByRole("button", {
        name: new RegExp(escapeRegex(messages.nav.apkAnalyzer), "u"),
      })
      .first();
    await analyzerNav.focus();
    await page.keyboard.press("Enter");
    await page
      .getByRole("heading", { name: messages.apk.title, exact: true })
      .waitFor();
    await assertMainFocused(page, messages.nav.apkAnalyzer);

    const emptyHeading = page.getByRole("heading", {
      name: messages.apk.emptyTitle,
      exact: true,
    });
    await emptyHeading.waitFor();
    if (
      (await page
        .locator('[role="status"], [role="alert"]')
        .filter({ has: emptyHeading })
        .count()) !== 0
    ) {
      throw new Error(`${code} APK empty state must not be a live region`);
    }

    await page.keyboard.press("Tab");
    await assertFocusedButton(page, messages.apk.choose);
    await page.evaluate(() =>
      window.__DROIDSMITH_MOCK_FAIL_NEXT__("analyze_apk"),
    );
    await page.keyboard.press("Enter");
    const failureHeading = page.getByRole("heading", {
      name: messages.apk.failed,
      exact: true,
    });
    await page.getByRole("alert").filter({ has: failureHeading }).waitFor();

    await page
      .getByRole("button", { name: messages.apk.choose, exact: true })
      .click();
    await page.getByText("com.example.qa", { exact: true }).waitFor();
    await page.getByRole("table").waitFor();
    await page
      .getByText(new Intl.NumberFormat(locale).format(8123), { exact: true })
      .waitFor();
    await assertNoDocumentOverflow(page, `${code} APK Analyzer at 200% zoom`);

    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoDocumentOverflow(page, `${code} APK Analyzer mobile`);
    await assertNoHorizontalOverflow(page, `${code} APK Analyzer mobile`);

    const wirelessNav = page
      .getByRole("button", {
        name: new RegExp(escapeRegex(messages.nav.wireless), "u"),
      })
      .first();
    await wirelessNav.click();
    const expectedTimestamp = new Intl.DateTimeFormat(locale, {
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(1_752_000_000_000));
    await page.getByText(expectedTimestamp, { exact: true }).waitFor();

    assertNoConsoleErrors(errors, `${code} APK accessibility route`);
    await context.close();
  }
}

// IMP-83: a speculative route preload failure must not poison activation, and
// an active chunk failure must expose a keyboard-reachable retry that restores
// focus to the active workspace after the module loads.
async function runLazyRouteRecoveryFlow(browser) {
  const preloadPage = await browser.newPage({
    viewport: { width: 1100, height: 760 },
  });
  await installTauriMock(preloadPage);
  await preloadPage.goto(baseUrl, { waitUntil: "networkidle" });
  await preloadPage
    .getByRole("heading", { name: "Devices", exact: true })
    .waitFor();
  const preloadNav = preloadPage.locator(
    'button[aria-describedby="apk-analyzer-description"]',
  );
  await preloadPage.evaluate(() => {
    window.__DROIDSMITH_SMOKE_ROUTE_FAILURE__ = "apk-analyzer";
  });
  await preloadNav.focus();
  await preloadPage.waitForFunction(
    () => window.__DROIDSMITH_SMOKE_ROUTE_FAILURE__ === undefined,
  );
  await preloadPage.keyboard.press("Enter");
  await preloadPage
    .getByRole("heading", { name: "APK Analyzer", exact: true })
    .waitFor();
  await assertMainFocused(preloadPage, "APK Analyzer");
  if (
    (await preloadPage.getByText("Could not load APK Analyzer").count()) !== 0
  ) {
    throw new Error("A failed speculative preload poisoned route activation");
  }
  await preloadPage.close();

  const retryPage = await browser.newPage({
    viewport: { width: 1100, height: 760 },
  });
  await installTauriMock(retryPage);
  await retryPage.goto(baseUrl, { waitUntil: "networkidle" });
  await retryPage
    .getByRole("heading", { name: "Devices", exact: true })
    .waitFor();
  await retryPage.evaluate(() => {
    window.__DROIDSMITH_SMOKE_ROUTE_FAILURE__ = "apk-analyzer";
    document
      .querySelector('button[aria-describedby="apk-analyzer-description"]')
      ?.click();
  });
  await retryPage
    .getByRole("alert")
    .filter({
      has: retryPage.getByRole("heading", {
        name: "Could not load APK Analyzer",
        exact: true,
      }),
    })
    .waitFor();
  await retryPage.screenshot({
    path: path.join(screenshotDir, "desktop-route-load-recovery.png"),
    fullPage: false,
  });
  await assertMainFocused(retryPage, "APK Analyzer");
  await retryPage.keyboard.press("Tab");
  await assertFocusedButton(retryPage, "Retry workspace");
  await retryPage.keyboard.press("Enter");
  await retryPage
    .getByRole("heading", { name: "APK Analyzer", exact: true })
    .waitFor();
  await assertMainFocused(retryPage, "APK Analyzer");
  await retryPage.close();
}

// IMP-51: exercise the loading, error, and empty rendered states plus a
// stale-completion race and a detached-workspace guard that the golden-path
// desktop flow never reaches.
async function runResilienceFlow(browser) {
  const page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
  });
  const errors = collectConsoleErrors(page);
  await installTauriMock(page);
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /Apps/ }).waitFor();

  // Loading state: hold the package listing so the skeleton renders, then
  // release it and confirm the real content replaces it.
  await page.evaluate(() => window.__DROIDSMITH_MOCK_GATE__("list_packages"));
  await page.getByRole("button", { name: /Apps/ }).click();
  await page.locator('[aria-label="Loading packages"]').waitFor();
  await page.evaluate(() =>
    window.__DROIDSMITH_MOCK_RELEASE__("list_packages"),
  );
  await page.getByText("com.example.app").waitFor();

  // R-123: optional actions come from `pm help`; an unadvertised command is
  // hidden and the primary action falls back to disable instead of breaking.
  await page.evaluate(() =>
    window.__DROIDSMITH_MOCK_SUSPEND_SUPPORTED__(false),
  );
  await page.getByRole("button", { name: "Refresh packages" }).click();
  const unsupportedRow = page
    .getByRole("row")
    .filter({ hasText: "com.example.app" });
  await unsupportedRow.getByRole("button", { name: "Disable" }).waitFor();
  if (
    (await unsupportedRow.getByRole("button", { name: "Suspend" }).count()) !==
    0
  ) {
    throw new Error("An unadvertised pm suspend command remained visible");
  }
  await page.evaluate(() => window.__DROIDSMITH_MOCK_SUSPEND_SUPPORTED__(true));
  await page.getByRole("button", { name: "Refresh packages" }).click();
  await unsupportedRow.getByRole("button", { name: "Suspend" }).waitFor();

  // Empty state: an authorized device with zero packages must show the empty
  // panel, not a bare table.
  await page.evaluate(() => window.__DROIDSMITH_MOCK_EMPTY_PACKAGES__(true));
  await page.getByRole("button", { name: "Refresh packages" }).click();
  await page.getByText("No matching packages").waitFor();
  await page.evaluate(() => window.__DROIDSMITH_MOCK_EMPTY_PACKAGES__(false));

  // Error state: a failed enumeration surfaces a danger panel and recovers on
  // the next successful refresh.
  await page.evaluate(() =>
    window.__DROIDSMITH_MOCK_FAIL_NEXT__("list_packages"),
  );
  await page.getByRole("button", { name: "Refresh packages" }).click();
  await page.getByText("Package enumeration failed").waitFor();
  await page.getByRole("button", { name: "Refresh packages" }).click();
  await page.getByText("com.example.app").waitFor();

  // Stale completion: hold a package listing, bump the device generation via a
  // hotplug reconnect while it is in flight, then release the stale response.
  // The workspace must reflect the reconnect, not the superseded request, and
  // must not raise a console error.
  await page.evaluate(() => window.__DROIDSMITH_MOCK_GATE__("list_packages"));
  await page.getByRole("button", { name: "Refresh packages" }).click();
  await page.locator('[aria-label="Loading packages"]').waitFor();
  await page.evaluate(() => window.__DROIDSMITH_MOCK_HOTPLUG__(false));
  await page.getByText("No authorized devices", { exact: true }).waitFor();
  // A destructive control cannot be present once the workspace is detached.
  if (
    (await page.getByRole("button", { name: "Refresh packages" }).count()) !== 0
  ) {
    throw new Error("Detached Apps workspace still exposes package controls");
  }
  await page.evaluate(() =>
    window.__DROIDSMITH_MOCK_RELEASE__("list_packages"),
  );
  await page.evaluate(() => window.__DROIDSMITH_MOCK_HOTPLUG__(true));
  await page.getByText("com.example.app").waitFor();

  await page.screenshot({
    path: path.join(screenshotDir, "resilience-apps-states.png"),
    fullPage: false,
  });
  assertNoConsoleErrors(errors, "resilience route smoke");
  await page.close();
}

async function runWatcherFallbackFlow(browser) {
  const page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
  });
  const errors = collectConsoleErrors(page);
  await installTauriMock(page, { failAlwaysCommands: ["watch_devices"] });
  await page.goto(baseUrl, { waitUntil: "networkidle" });

  await page.getByText("ADB ready", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Select Pixel QA" }).waitFor();
  await page.getByText("Watcher stopped", { exact: true }).waitFor();
  assertNoConsoleErrors(errors, "watcher fallback smoke");
  await page.close();
}

// IMP-52: two phones in side-by-side tabs. Each tab keeps its own route and
// running work, commands reach only the tab's own connection, a phone that
// leaves turns its tab into a read-only snapshot, and the tab moves to the
// phone's new connection only when the user asks.
async function runWorkspaceFlow(browser) {
  // axe needs a page from an explicit context.
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
  });
  const page = await context.newPage();
  const errors = collectConsoleErrors(page);
  await installTauriMock(page, { secondDevice: true });
  await page.goto(baseUrl, { waitUntil: "networkidle" });

  const strip = page.getByRole("navigation", { name: "Device tabs" });
  const primaryNav = page.getByRole("navigation", {
    name: "Primary navigation",
  });
  const pane = page.locator("[data-workspace]:not([hidden])");
  const tab = (name) =>
    strip.getByRole("button", { name: new RegExp(`^${name}`) });
  const activeTab = (name) =>
    strip.locator("button[aria-current='page']", { hasText: name });
  const takeTargets = () =>
    page.evaluate(() => window.__DROIDSMITH_MOCK_TARGETS__.splice(0));
  const assertTargets = (calls, cmd, transport, label) => {
    const hits = calls.filter((call) => call.cmd === cmd);
    if (hits.length === 0) {
      throw new Error(`${label}: ${cmd} never ran`);
    }
    const stray = calls.filter((call) => call.transport !== transport);
    if (stray.length > 0) {
      throw new Error(
        `${label}: commands reached another connection: ${JSON.stringify(stray)}`,
      );
    }
  };
  const openTab = async (name) => {
    await strip.getByRole("button", { name: "Open device tab" }).click();
    await page
      .locator("#workspace-device-chooser")
      .getByRole("button", { name: new RegExp(name) })
      .click();
    await activeTab(name).waitFor();
  };
  const goTo = async (route) => {
    await primaryNav.getByRole("button", { name: new RegExp(route) }).click();
    await pane
      .getByRole("heading", { name: route, exact: true })
      .first()
      .waitFor();
  };
  const applyAnimationScale = async (value) => {
    const card = pane
      .getByRole("heading", { name: "Window animation scale", exact: true })
      .locator("../../..");
    await card.waitFor();
    await card
      .getByLabel("Window animation scale", { exact: true })
      .fill(value);
    await card.getByRole("button", { name: "Apply" }).click();
    await pane
      .getByText(
        `adb shell settings put global window_animation_scale ${value}`,
      )
      .first()
      .waitFor();
  };

  await tab("All devices").waitFor();
  await openTab("Pixel QA");
  await goTo("Tuning");
  await takeTargets();
  await applyAnimationScale("0.5");
  assertTargets(await takeTargets(), "put_device_setting", 7, "Pixel QA tab");

  // A new tab opens on the route in view.
  await openTab("Galaxy QA");
  await pane.getByRole("heading", { name: "Tuning", exact: true }).waitFor();
  await applyAnimationScale("0.75");
  assertTargets(await takeTargets(), "put_device_setting", 21, "Galaxy QA tab");

  await goTo("Logcat");
  await pane.getByRole("button", { name: "Start tail" }).click();
  await pane.getByText(/W\/QA\(\s*123\): after reconnect/).waitFor();
  assertTargets(await takeTargets(), "stream_logcat", 21, "Galaxy QA Logcat");

  // Switching tabs keeps each tab's route and work.
  await tab("Pixel QA").click();
  await activeTab("Pixel QA").waitFor();
  await pane.getByRole("heading", { name: "Tuning", exact: true }).waitFor();
  await pane
    .getByText("adb shell settings put global window_animation_scale 0.5")
    .first()
    .waitFor();
  await tab("Galaxy QA").click();
  await activeTab("Galaxy QA").waitFor();
  await pane.getByText(/W\/QA\(\s*123\): after reconnect/).waitFor();
  await pane.getByRole("button", { name: "Stop", exact: true }).waitFor();

  // The phone leaves: its tab becomes a snapshot and nothing in it acts.
  await page.evaluate(() => window.__DROIDSMITH_MOCK_SECOND_DEVICE__(false));
  await pane.getByText("Galaxy QA disconnected.").waitFor();
  await pane.getByText(/Snapshot from Jul 14, 2026/).waitFor();
  await pane.getByText("Waiting for the phone to come back.").waitFor();
  await activeTab("Snapshot").waitFor();
  await pane.getByText(/W\/QA\(\s*123\): after reconnect/).waitFor();
  if (
    !(await pane
      .getByRole("button", { name: "Stop", exact: true })
      .isDisabled())
  ) {
    throw new Error("A snapshot tab must disable its controls");
  }
  if ((await pane.getByRole("button", { name: "Reconnect" }).count()) !== 0) {
    throw new Error("Reconnect must wait for the phone to come back");
  }

  // It comes back on a new connection: offered, never applied on its own.
  await page.evaluate(() => window.__DROIDSMITH_MOCK_SECOND_DEVICE__(true));
  await pane.getByRole("button", { name: "Reconnect" }).waitFor();
  await pane.getByText("Galaxy QA disconnected.").waitFor();
  await takeTargets();
  await pane.getByRole("button", { name: "Reconnect" }).click();
  await pane
    .getByText("Galaxy QA disconnected.")
    .waitFor({ state: "detached" });
  await pane.getByRole("button", { name: "Start tail" }).click();
  await pane.getByText(/W\/QA\(\s*123\): after reconnect/).waitFor();
  assertTargets(await takeTargets(), "stream_logcat", 23, "reconnected tab");
  await pane.getByRole("button", { name: "Stop", exact: true }).click();
  await pane.getByRole("button", { name: "Start tail" }).waitFor();

  // A dropped APK installs on the tab in view only, with Apps open in both.
  await goTo("Apps");
  await tab("Pixel QA").click();
  await activeTab("Pixel QA").waitFor();
  await goTo("Apps");
  await pane.getByText("com.example.app").first().waitFor();
  await takeTargets();
  const listeners = await page.evaluate(() =>
    window.__DROIDSMITH_MOCK_DROP__(["C:/Users/QA/Downloads/sample.apk"]),
  );
  if (listeners !== 1) {
    throw new Error(`Expected one drop listener, found ${listeners}`);
  }
  await page.waitForFunction(() =>
    window.__DROIDSMITH_MOCK_TARGETS__.some(
      (call) => call.cmd === "install_apk",
    ),
  );
  assertTargets(await takeTargets(), "install_apk", 7, "dropped APK");

  // Hidden tabs stay mounted, so two tabs on one route must not share element
  // ids: labels, datalists and jump targets resolve to the first match.
  await goTo("Devices");
  await tab("Galaxy QA").click();
  await activeTab("Galaxy QA").waitFor();
  await goTo("Devices");
  await assertUniqueIds(page, "two tabs on Devices");

  await assertAxeClean(page, "device tabs");
  await page.screenshot({
    path: path.join(screenshotDir, "workspace-tabs.png"),
    fullPage: false,
  });

  await strip.getByRole("button", { name: "Close the Galaxy QA tab" }).click();
  await tab("Galaxy QA").waitFor({ state: "detached" });
  await activeTab("Pixel QA").waitFor();

  assertNoConsoleErrors(errors, "device tabs");
  await context.close();
}

async function runRendererErrorFlow(browser) {
  const page = await browser.newPage({
    viewport: { width: 1100, height: 760 },
  });
  await installTauriMock(page, {
    initialSettingsLanguage: "es",
    rendererFailure: true,
    mockClipboard: true,
  });
  await page.goto(baseUrl, { waitUntil: "networkidle" });

  await page
    .getByRole("heading", {
      name: "Droidsmith encontró un error de visualización inesperado",
    })
    .waitFor();
  const summary = page.getByLabel("Resumen de error redactado");
  const value = await summary.inputValue();
  if (
    value.includes("QA123") ||
    value.includes("Users\\QA") ||
    !value.includes("<redacted>") ||
    !value.includes("<path>")
  ) {
    throw new Error("Renderer recovery summary was not redacted");
  }
  await page.getByRole("button", { name: "Copiar resumen redactado" }).click();
  await page.getByText("Resumen de error redactado copiado.").waitFor();
  const copied = await page.evaluate(
    () => window.__DROIDSMITH_MOCK_CLIPBOARD__,
  );
  if (copied !== value) {
    throw new Error("Renderer recovery did not copy the redacted summary");
  }
  await page
    .getByRole("button", { name: "Abrir carpeta de diagnóstico" })
    .click();
  await page.getByText("Se abrió la carpeta de diagnóstico local.").waitFor();
  if (
    !(await page.evaluate(
      () => window.__DROIDSMITH_MOCK_DIAGNOSTICS_REVEALED__,
    ))
  ) {
    throw new Error("Renderer recovery did not request the backend log folder");
  }
  await page.getByRole("button", { name: "Recargar Droidsmith" }).waitFor();
  await page.screenshot({
    path: path.join(screenshotDir, "renderer-error-recovery.png"),
    fullPage: false,
  });
  await page.close();
}

async function runStaticRecoveryFallbackFlow(browser) {
  const page = await browser.newPage({
    viewport: { width: 900, height: 600 },
  });
  await installTauriMock(page, {
    rendererFailure: true,
    recoveryFailure: true,
  });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page
    .getByRole("heading", {
      name: "Droidsmith could not render its recovery controls.",
    })
    .waitFor();
  await page.getByText("Close and reopen Droidsmith to continue.").waitFor();
  if ((await page.getByRole("button").count()) !== 0) {
    throw new Error("Second recovery failure did not degrade to static text");
  }
  await page.close();
}

// Render every primary workspace from mocked-native state so visual-system
// changes cannot be verified only on the default route. The seven README views
// are also refreshed when invoked with --capture-docs. Every route is exercised
// at a narrow width to catch reflow regressions in secondary workflows.
async function runDocCaptureFlow(browser) {
  const shots = [
    {
      id: "devices",
      docName: "droidsmith-overview",
      nav: /Devices/,
      title: "Devices",
    },
    {
      id: "wireless",
      nav: /Wireless/,
      title: "Wireless",
    },
    {
      id: "apps",
      docName: "droidsmith-apps",
      nav: /Apps/,
      title: "Apps",
    },
    {
      id: "debloat",
      docName: "droidsmith-debloat",
      nav: /Debloat/,
      title: "Debloat",
    },
    {
      id: "profiles",
      docName: "droidsmith-profiles",
      nav: /Profiles/,
      title: "Profiles",
    },
    {
      id: "mirror",
      docName: "droidsmith-mirror",
      nav: /Mirror/,
      title: "Mirror",
    },
    {
      id: "console",
      nav: /Console/,
      title: "Console",
    },
    {
      id: "logcat",
      docName: "droidsmith-logcat",
      nav: /Logcat/,
      title: "Logcat",
    },
    {
      id: "fastboot",
      nav: /Fastboot/,
      title: "Fastboot",
    },
    {
      id: "tuning",
      nav: /Tuning/,
      title: "Tuning",
    },
    {
      id: "apk-analyzer",
      docName: "droidsmith-apk-analyzer",
      nav: /APK Analyzer/,
      title: "APK Analyzer",
    },
  ];

  if (captureDocs) fs.mkdirSync(docsScreenshotDir, { recursive: true });

  const page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
  });
  const errors = collectConsoleErrors(page);
  await installTauriMock(page, { marketingMode: captureDocs });
  await page.goto(baseUrl, { waitUntil: "networkidle" });

  for (const shot of shots) {
    await page.getByRole("button", { name: shot.nav }).first().click();
    await page
      .getByRole("heading", { name: shot.title, exact: true })
      .waitFor();
    if (
      (await page
        .getByText("Desktop shell required", { exact: true })
        .count()) !== 0
    ) {
      throw new Error(
        `${shot.id} still renders the desktop-required placeholder`,
      );
    }
    if (captureDocs) {
      await prepareMarketingCapture(page, shot.id);
    }
    await page.screenshot({
      path: path.join(screenshotDir, `design-${shot.id}.png`),
      fullPage: false,
    });
    if (captureDocs && shot.docName) {
      await page.screenshot({
        path: path.join(docsScreenshotDir, `${shot.docName}.png`),
        fullPage: false,
      });
    }
  }

  // The documented workflows must also survive a narrow viewport.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const shot of shots) {
    await page.getByRole("button", { name: shot.nav }).first().click();
    await page
      .getByRole("heading", { name: shot.title, exact: true })
      .waitFor();
    await assertNoHorizontalOverflow(page, `narrow ${shot.id}`);
  }

  assertNoConsoleErrors(errors, "doc capture smoke");
  await page.close();
}

async function prepareMarketingCapture(page, routeId) {
  if (routeId === "devices") {
    await page
      .getByRole("heading", { name: "Device details", exact: true })
      .waitFor();
    return;
  }
  if (routeId === "apps") {
    const otaNotice = page
      .getByText("Device updated since last use", { exact: true })
      .locator("../..");
    if ((await otaNotice.count()) > 0) {
      await otaNotice.getByRole("button", { name: "Dismiss" }).click();
    }
    await page.getByText("Maps", { exact: true }).waitFor();
    return;
  }
  if (routeId === "debloat") {
    await page.getByRole("button", { name: /Pixel Essentials/ }).click();
    await page.getByRole("heading", { name: "Compatibility checks" }).waitFor();
    return;
  }
  if (routeId === "profiles") {
    await page
      .getByLabel("Name", { exact: true })
      .fill("Daily driver essentials");
    await page
      .getByLabel("Description", { exact: true })
      .fill("Keep the core work apps ready after device setup.");
    await page
      .getByRole("checkbox", { name: /com\.google\.android\.apps\.maps/ })
      .check();
    await page.getByRole("button", { name: "Add selected (1)" }).click();
    await page.getByText("1 action", { exact: true }).waitFor();
    return;
  }
  if (routeId === "logcat") {
    await page.getByRole("button", { name: "Start tail" }).click();
    await page
      .getByText(/Displayed com\.acme\.notes\/\.MainActivity/)
      .waitFor();
    await page.getByText(/Skipped 32 frames/).waitFor();
    return;
  }
  if (routeId === "apk-analyzer") {
    await page.getByRole("button", { name: "Choose an APK" }).click();
    await page.getByText("com.acme.notes", { exact: true }).waitFor();
    await page
      .getByText("Verified by apksigner", { exact: true })
      .first()
      .waitFor();
  }
}

function collectConsoleErrors(page) {
  const errors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push(msg.text());
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

function assertNoConsoleErrors(errors, label) {
  if (errors.length > 0) {
    throw new Error(`${label} console errors:\n${errors.join("\n")}`);
  }
}

async function assertUniqueIds(page, label) {
  const duplicates = await page.evaluate(() => {
    const seen = new Map();
    for (const element of document.querySelectorAll("[id]")) {
      seen.set(element.id, (seen.get(element.id) ?? 0) + 1);
    }
    return [...seen].filter(([, count]) => count > 1).map(([id]) => id);
  });
  if (duplicates.length > 0) {
    throw new Error(`${label}: duplicate element ids ${duplicates.join(", ")}`);
  }
}

async function assertAxeClean(page, label) {
  if (
    !Array.isArray(accessibilityAuditPolicy?.tags) ||
    !Array.isArray(accessibilityAuditPolicy?.excludedRules)
  ) {
    throw new Error("release-policy.json accessibilityAudit is malformed");
  }
  await settleLayout(page);
  const builder = new AxeBuilder({ page }).withTags(
    accessibilityAuditPolicy.tags,
  );
  const excludedRuleIds = accessibilityAuditPolicy.excludedRules.map(
    (entry) => entry.id,
  );
  if (excludedRuleIds.length > 0) builder.disableRules(excludedRuleIds);
  const { violations } = await builder.analyze();
  if (violations.length === 0) return;

  const details = violations
    .map((violation) => {
      const nodes = violation.nodes
        .map(
          (node) =>
            `  ${node.target.join(" ")}\n  ${node.failureSummary ?? node.html}`,
        )
        .join("\n");
      return `${violation.id} (${violation.impact ?? "unknown impact"}): ${violation.help}\n${nodes}`;
    })
    .join("\n\n");
  throw new Error(`${label} accessibility violations:\n${details}`);
}

async function assertContrastClean(page, label) {
  const thresholds = accessibilityAuditPolicy?.contrast;
  if (!thresholds) {
    throw new Error(
      "release-policy.json accessibilityAudit.contrast is missing",
    );
  }
  await settleLayout(page);
  const samples = await collectRenderedContrastSamples(page);
  if (samples.length < 10) {
    throw new Error(
      `${label} contrast audit collected only ${samples.length} samples`,
    );
  }
  const failures = [];
  for (const sample of samples) {
    const rendered = resolveRenderedColors(sample.color, sample.backgrounds);
    const ratio = contrastRatio(rendered.foreground, rendered.background);
    const largeText =
      sample.fontSize >= thresholds.largeTextMinPx ||
      (sample.fontSize >= thresholds.boldTextMinPx &&
        sample.fontWeight >= thresholds.boldWeightMinimum);
    const minimum =
      sample.kind === "interactive"
        ? thresholds.interactiveMinimum
        : largeText
          ? thresholds.largeTextMinimum
          : thresholds.normalTextMinimum;
    if (ratio + 0.005 < minimum) {
      failures.push(
        `${sample.selector} ${JSON.stringify(sample.label)}: ${ratio.toFixed(2)} < ${minimum.toFixed(1)} ` +
          `(fg ${sample.color}; backgrounds ${sample.backgrounds.join(" -> ")})`,
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(`${label} contrast violations:\n${failures.join("\n")}`);
  }
}

async function collectRenderedContrastSamples(page) {
  return page.evaluate(() => {
    const interactiveSelector = [
      "a[href]",
      "button",
      "input:not([type='checkbox']):not([type='radio']):not([type='range'])",
      "select",
      "textarea",
      "[role='button']",
      "[role='link']",
      "[role='menuitem']",
      "[role='option']",
      "[role='switch']",
      "[role='tab']",
    ].join(",");
    const elements = new Set(document.querySelectorAll(interactiveSelector));
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent?.trim()) {
        const parent = node.parentElement;
        if (parent && !parent.matches("script, style")) elements.add(parent);
      }
    }

    const selectorFor = (element) => {
      if (element.id) return `#${CSS.escape(element.id)}`;
      const parts = [];
      for (
        let current = element;
        current && current !== document.body;
        current = current.parentElement
      ) {
        let part = current.tagName.toLowerCase();
        const parent = current.parentElement;
        if (parent) {
          const siblings = [...parent.children].filter(
            (sibling) => sibling.tagName === current.tagName,
          );
          if (siblings.length > 1) {
            part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
          }
        }
        parts.unshift(part);
        if (parts.length === 4) break;
      }
      return parts.join(" > ");
    };

    return [...elements].flatMap((element) => {
      if (!(element instanceof HTMLElement)) return [];
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      if (
        rect.width < 1 ||
        rect.height < 1 ||
        style.display === "none" ||
        style.visibility !== "visible" ||
        Number(style.opacity) === 0 ||
        style.clipPath === "inset(50%)" ||
        style.clip === "rect(0px, 0px, 0px, 0px)" ||
        element.closest("[aria-hidden='true'], [hidden], [inert]") ||
        element.closest(":disabled, [aria-disabled='true']")
      ) {
        return [];
      }

      const directText = [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent?.trim() ?? "")
        .filter(Boolean)
        .join(" ");
      const interactive = element.matches(interactiveSelector);
      if (!directText && !interactive) return [];

      const backgrounds = [];
      for (let current = element; current; current = current.parentElement) {
        backgrounds.push(getComputedStyle(current).backgroundColor);
      }
      const parsedWeight = Number.parseInt(style.fontWeight, 10);
      return [
        {
          selector: selectorFor(element),
          label: (
            directText ||
            element.getAttribute("aria-label") ||
            element.textContent ||
            element.tagName
          )
            .trim()
            .replace(/\s+/gu, " ")
            .slice(0, 100),
          kind: directText ? "text" : "interactive",
          color: style.color,
          backgrounds,
          fontSize: Number.parseFloat(style.fontSize),
          fontWeight: Number.isFinite(parsedWeight) ? parsedWeight : 400,
        },
      ];
    });
  });
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

async function assertFocusedLabel(page, label) {
  await page.waitForFunction(
    (expected) =>
      document.activeElement?.getAttribute("aria-label") === expected,
    label,
  );
  const activeLabel = await page.evaluate(() => {
    const active = document.activeElement;
    if (!active) return "";
    return active.getAttribute("aria-label") ?? "";
  });
  if (activeLabel !== label) {
    throw new Error(`Expected focus on ${label}, got ${activeLabel}`);
  }
}

async function assertTabMovesFocus(page, label) {
  await page.keyboard.press("Tab");
  const focused = await page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return "";
    return `${active.tagName}:${active.textContent?.trim() ?? ""}`;
  });
  if (!focused) {
    throw new Error(`${label} did not expose a tabbable control`);
  }
}

async function assertMainFocused(page, route) {
  try {
    await page.waitForFunction(
      (expected) => {
        const active = document.activeElement;
        return (
          active?.tagName === "MAIN" &&
          active.getAttribute("aria-label") === expected
        );
      },
      route,
      { timeout: 3_000 },
    );
  } catch {
    const focusState = await page.evaluate(() => ({
      activeTag: document.activeElement?.tagName,
      activeLabel: document.activeElement?.getAttribute("aria-label"),
      activeText: document.activeElement?.textContent?.trim().slice(0, 80),
      mainLabel: document.querySelector("main")?.getAttribute("aria-label"),
      paletteDialogs: document.querySelectorAll(
        "[role='dialog'][aria-labelledby='command-palette-title']",
      ).length,
      activeConnected: document.activeElement?.isConnected,
    }));
    throw new Error(
      `${route} route did not move focus to main: ${JSON.stringify(focusState)}`,
    );
  }
}

async function assertFocusedButton(page, name) {
  await page.waitForFunction((expected) => {
    const active = document.activeElement;
    return (
      active?.getAttribute("role") === null &&
      active?.tagName === "BUTTON" &&
      active.textContent?.trim() === expected
    );
  }, name);
}

// The WCAG 1.4.10 reflow criterion: content must not require two-dimensional
// scrolling. This checks the document itself rather than per-element scrollWidth
// (native selects clip long option text and ellipsis text legitimately overflow
// their own box without widening the page).
async function assertNoDocumentOverflow(page, label) {
  await settleLayout(page);
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth - root.clientWidth;
  });
  if (overflow > 2) {
    throw new Error(`${label} document overflow: ${overflow}px`);
  }
}

async function settleLayout(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const settle = () =>
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        if (document.fonts && document.fonts.ready) {
          void document.fonts.ready.then(settle);
        } else {
          settle();
        }
      }),
  );
}

async function assertNoHorizontalOverflow(page, label) {
  // Let web-font metrics and layout settle before measuring so a mid-reflow
  // paragraph (e.g. under a locale switch or zoom change) cannot report a
  // transient overflow.
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const settle = () =>
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        if (document.fonts && document.fonts.ready) {
          void document.fonts.ready.then(settle);
        } else {
          settle();
        }
      }),
  );
  const offenders = await page
    .locator(
      "button, select, input, label, h1, h2, h3, h4, p, [role='option'], [role='radio']",
    )
    .evaluateAll((elements) =>
      elements.flatMap((element) => {
        if (!(element instanceof HTMLElement)) return [];
        if (element.closest(".overflow-x-auto")) return [];
        if (element.closest(".sr-only")) return [];
        const rect = element.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) return [];
        const style = getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden")
          return [];
        if (element.scrollWidth <= element.clientWidth + 2) return [];
        const text = (element.textContent ?? "").trim().replace(/\s+/g, " ");
        return [`${element.tagName.toLowerCase()}: ${text.slice(0, 120)}`];
      }),
    );

  if (offenders.length > 0) {
    throw new Error(`${label} horizontal overflow:\n${offenders.join("\n")}`);
  }
}

async function installTauriMock(
  page,
  {
    failStartupCommands = [],
    failAlwaysCommands = [],
    initialSettingsLanguage = "en",
    rendererFailure = false,
    recoveryFailure = false,
    mockClipboard = false,
    marketingMode = false,
    mockAppVersion = appVersion,
    secondDevice = false,
  } = {},
) {
  await page.addInitScript(
    (options) => {
      window.__DROIDSMITH_MOCK_OPTIONS__ = options;
    },
    {
      failStartupCommands,
      failAlwaysCommands,
      initialSettingsLanguage,
      rendererFailure,
      recoveryFailure,
      mockClipboard,
      marketingMode,
      mockAppVersion,
      secondDevice,
    },
  );
  await page.addInitScript(() => {
    const {
      failStartupCommands,
      failAlwaysCommands,
      initialSettingsLanguage,
      rendererFailure,
      recoveryFailure,
      mockClipboard,
      marketingMode,
      mockAppVersion,
      secondDevice,
    } = window.__DROIDSMITH_MOCK_OPTIONS__;
    window.__DROIDSMITH_SMOKE_RENDER_FAILURE__ = rendererFailure;
    window.__DROIDSMITH_SMOKE_RECOVERY_FAILURE__ = recoveryFailure;
    if (mockClipboard) {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          async writeText(value) {
            window.__DROIDSMITH_MOCK_CLIPBOARD__ = value;
          },
        },
      });
    }
    const callbacks = new Map();
    const channelIndexes = new Map();
    const pendingOperations = new Map();
    let nextCallbackId = 1;
    let nextEventId = 1;
    const device = {
      serial: marketingMode ? "R3CN70A1B2C" : "QA123",
      state: "device",
      model: marketingMode ? "Pixel 9 Pro" : "Pixel QA",
      product: "oriole",
      device: "oriole",
      bus_address: "1-4",
      connection_type: "usb",
      negotiated_speed: 5_000,
      max_speed: 10_000,
      build_fingerprint: marketingMode
        ? "google/caiman/caiman:16/BP2A.260805.012/12345678:user/release-keys"
        : "google/oriole/oriole:15/QA",
      transport_id: 7,
      connection_generation: 8,
      transport_kind: "usb",
      wireless: false,
    };
    // IMP-52: a second phone for the side-by-side device tab flow.
    const device2 = {
      ...device,
      serial: "QA456",
      model: "Galaxy QA",
      product: "b0q",
      device: "b0q",
      bus_address: "1-5",
      build_fingerprint: "samsung/b0q/b0q:16/QA2",
      transport_id: 21,
      connection_generation: 22,
    };
    let device2Connected = Boolean(secondDevice);
    const mockDevices = () =>
      device2Connected ? [device, { ...device2 }] : [device];
    // Which connection each device command reached, in call order.
    window.__DROIDSMITH_MOCK_TARGETS__ = [];
    // Drag-drop listeners by event id, so the flow can drop a file.
    const dragDropHandlers = new Map();
    window.__DROIDSMITH_MOCK_DROP__ = (paths) => {
      for (const handler of dragDropHandlers.values()) {
        callbacks.get(handler)?.({
          event: "tauri://drag-drop",
          id: 1,
          payload: { paths, position: { x: 400, y: 300 } },
        });
      }
      return dragDropHandlers.size;
    };
    const platformToolsPolicy = {
      status: "supported",
      rationale:
        "Platform Tools 37.0.1 makes libadbmdns the default mDNS backend.",
      recommended_version: "37.0.1",
      warning_below_version: "36.0.2",
      policy_reviewed_on: "2026-08-08",
      source_url: "https://developer.android.com/tools/releases/platform-tools",
    };
    const adbHealth = {
      server_status_supported: true,
      client_version: "37.0.1",
      server_version: "37.0.1",
      server_build: "123456",
      kill_server_blame_supported: true,
      usb_backend: "NATIVE",
      usb_backend_expectation: {
        expected_backend: "libadbusb",
        override_variable: "ADB_USB_LEGACY",
        override_value: "1",
        override_backend: "legacy",
      },
      usb_backend_override: null,
      mdns_backend: "LIBADBMDNS",
      mdns_enabled: true,
      mdns_check: "mDNS responder available",
      burst_mode: true,
      recommended_for_wifi_v2: true,
      wifi_v2_state: "supported",
      wifi_v2_devices: [marketingMode ? "Pixel 9 Pro" : "Pixel QA"],
      warning: null,
      platform_tools: platformToolsPolicy,
    };
    const testPackages = [
      {
        package: "com.example.app",
        enabled: true,
        suspended: false,
        archived: false,
        system: false,
        apk_path: "/data/app/com.example.app/base.apk",
        uid: 10101,
        installer: "com.android.vending",
      },
      {
        package: "com.android.settings",
        enabled: true,
        archived: false,
        system: true,
        apk_path: "/system/priv-app/Settings/Settings.apk",
        uid: 1000,
        installer: null,
      },
      {
        package: "com.example.disabled",
        enabled: false,
        archived: false,
        system: false,
        apk_path: "/data/app/com.example.disabled/base.apk",
        uid: 10102,
        installer: null,
      },
      {
        package: "com.example.fail",
        enabled: true,
        archived: false,
        system: false,
        apk_path: "/data/app/com.example.fail/base.apk",
        uid: 10103,
        installer: null,
      },
    ];
    const marketingPackages = [
      {
        package: "com.google.android.apps.maps",
        enabled: true,
        suspended: false,
        archived: false,
        system: false,
        apk_path: "/data/app/com.google.android.apps.maps/base.apk",
        uid: 10101,
        installer: "com.android.vending",
      },
      {
        package: "com.android.settings",
        enabled: true,
        suspended: false,
        archived: false,
        system: true,
        apk_path: "/system/priv-app/Settings/Settings.apk",
        uid: 1000,
        installer: null,
      },
      {
        package: "org.mozilla.firefox",
        enabled: false,
        suspended: false,
        archived: false,
        system: false,
        apk_path: "/data/app/org.mozilla.firefox/base.apk",
        uid: 10102,
        installer: "com.android.vending",
      },
      {
        package: "com.spotify.music",
        enabled: true,
        suspended: true,
        archived: false,
        system: false,
        apk_path: "/data/app/com.spotify.music/base.apk",
        uid: 10103,
        installer: "com.android.vending",
      },
    ];
    const packages = marketingMode ? marketingPackages : testPackages;
    const scalePackages = [
      ...testPackages,
      ...Array.from({ length: 996 }, (_, index) => ({
        package: `com.example.scale.${String(index).padStart(4, "0")}`,
        enabled: index % 5 !== 0,
        suspended: false,
        archived: false,
        system: index % 4 === 0,
        apk_path: `/data/app/com.example.scale.${String(index).padStart(4, "0")}/base.apk`,
        uid: 20000 + index,
        installer: index % 3 === 0 ? "com.android.vending" : null,
      })),
    ];
    let remoteFiles = [
      {
        name: "Résumé final.txt",
        is_dir: false,
        size: 2048,
        permissions: "-rw-rw----",
        parse_error: null,
      },
      {
        name: "Protected notes.txt",
        is_dir: false,
        size: 1024,
        permissions: "-r--------",
        parse_error: null,
      },
    ];
    let remoteDirectoryPermissions = "drwxrwx---";
    let journalId = 20;
    const runtimeJournal = [];
    let densityOverride = 480;
    let nightMode = null;
    let installAttempts = 0;
    let scrcpyLaunches = 0;
    let fingerprintObserved = false;
    let gnirehtetStopped = false;
    let settingsLanguage = initialSettingsLanguage;
    let settingsImportBackupAvailable = false;
    const logcatQueries = { global: [] };
    let archiveApi = 35;
    let suspendActionsSupported = true;
    window.__DROIDSMITH_MOCK_ARCHIVE_API__ = (api) => {
      archiveApi = api;
    };
    window.__DROIDSMITH_MOCK_SUSPEND_SUPPORTED__ = (supported) => {
      suspendActionsSupported = supported;
    };

    // IMP-51 resilience controls: force the next call of a command to reject,
    // hold a command's response until released (to reproduce loading and stale
    // completions), and empty a listing to exercise empty states.
    const failNext = new Set(failStartupCommands);
    const failAlways = new Set(failAlwaysCommands);
    const gateResolvers = new Map();
    const gatePromises = new Map();
    let emptyPackages = false;
    let largePackageInventory = false;
    let emptyFindings = false;
    window.__DROIDSMITH_MOCK_FAIL_NEXT__ = (cmd) => failNext.add(cmd);
    window.__DROIDSMITH_MOCK_GATE__ = (cmd) => {
      gatePromises.set(
        cmd,
        new Promise((resolve) => gateResolvers.set(cmd, resolve)),
      );
    };
    window.__DROIDSMITH_MOCK_RELEASE__ = (cmd) => {
      const resolve = gateResolvers.get(cmd);
      if (resolve) {
        resolve();
        gateResolvers.delete(cmd);
      }
    };
    window.__DROIDSMITH_MOCK_EMPTY_PACKAGES__ = (value) => {
      emptyPackages = value;
    };
    window.__DROIDSMITH_MOCK_LARGE_PACKAGES__ = (value) => {
      largePackageInventory = value;
    };
    window.__DROIDSMITH_MOCK_EMPTY_FINDINGS__ = (value) => {
      emptyFindings = value;
    };
    window.__DROIDSMITH_MOCK_DIRECTORY_PERMISSIONS__ = (permissions) => {
      remoteDirectoryPermissions = permissions;
    };
    // R-082 tuning: curated device-settings catalog with mutable values so
    // put_device_setting round-trips through the subsequent list.
    const deviceSettingsCatalog = [
      {
        id: "window_animation_scale",
        namespace: "global",
        key: "window_animation_scale",
        control: { kind: "float", min: 0, max: 10 },
        value: "1.0",
      },
      {
        id: "transition_animation_scale",
        namespace: "global",
        key: "transition_animation_scale",
        control: { kind: "float", min: 0, max: 10 },
        value: "1.0",
      },
      {
        id: "animator_duration_scale",
        namespace: "global",
        key: "animator_duration_scale",
        control: { kind: "float", min: 0, max: 10 },
        value: "1.0",
      },
      {
        id: "screen_off_timeout",
        namespace: "system",
        key: "screen_off_timeout",
        control: { kind: "int", min: 15000, max: 1800000 },
        value: "30000",
      },
      {
        id: "font_scale",
        namespace: "system",
        key: "font_scale",
        control: { kind: "float", min: 0.5, max: 2 },
        value: null,
      },
      {
        id: "stay_on_while_plugged_in",
        namespace: "global",
        key: "stay_on_while_plugged_in",
        control: {
          kind: "choice",
          options: [
            { value: "0", label: "Off" },
            { value: "7", label: "On (any charger)" },
          ],
        },
        value: "0",
      },
    ];
    const qaPackAssessment = {
      status: "compatible",
      override_required: false,
      checks: [
        {
          field: "manufacturer",
          status: "compatible",
          expected: ["Google"],
          actual: "Google",
        },
        {
          field: "build_fingerprint",
          status: "compatible",
          expected: ["google/"],
          actual: marketingMode
            ? "google/caiman/caiman:16/BP2A.260805.012"
            : "google/oriole/oriole:15/QA",
        },
        {
          field: "android_user",
          status: "compatible",
          expected: ["owner"],
          actual: "0 (current)",
        },
      ],
      entries: marketingMode
        ? [
            {
              id: "com.google.android.apps.wellbeing",
              status: "ready",
              detail: null,
              effective_removal: "recommended",
              resolved_action: "suspend",
              shared_system_uid: false,
              verification: "verified",
            },
            {
              id: "com.google.android.apps.tips",
              status: "ready",
              detail: null,
              effective_removal: "recommended",
              resolved_action: "disable",
              shared_system_uid: false,
              verification: "verified",
            },
            {
              id: "com.google.android.as",
              status: "ready",
              detail: null,
              effective_removal: "unsafe",
              resolved_action: "disable",
              shared_system_uid: true,
              verification: "not_verified",
            },
          ]
        : [
            {
              id: "com.example.app",
              status: "ready",
              detail: null,
              effective_removal: "recommended",
              resolved_action: "suspend",
              shared_system_uid: false,
              verification: "unknown",
            },
            {
              id: "com.example.fail",
              status: "ready",
              detail: null,
              effective_removal: "unsafe",
              resolved_action: "disable",
              shared_system_uid: true,
              verification: "unknown",
            },
            {
              id: "com.android.settings",
              status: "ready",
              detail: null,
              effective_removal: "unsafe",
              resolved_action: "disable",
              shared_system_uid: false,
              verification: "unknown",
            },
          ],
    };

    window.__TAURI_INTERNALS__ = {
      async invoke(cmd, args = {}) {
        if (failAlways.has(cmd)) {
          throw new Error(`mock-forced persistent failure: ${cmd}`);
        }
        if (failNext.has(cmd)) {
          failNext.delete(cmd);
          throw new Error(`mock-forced failure: ${cmd}`);
        }
        if (gatePromises.has(cmd)) {
          const pending = gatePromises.get(cmd);
          gatePromises.delete(cmd);
          await pending;
        }
        if (args.target?.serial) {
          window.__DROIDSMITH_MOCK_TARGETS__.push({
            cmd,
            serial: args.target.serial,
            transport: args.target.transport_id,
          });
        }
        // Tauri event-plugin plumbing used by the Apps drag-drop listener
        // (getCurrentWebview().onDragDropEvent). Drop listeners are kept so
        // __DROIDSMITH_MOCK_DROP__ can deliver a file to whoever listens.
        if (cmd === "plugin:event|listen") {
          const eventId = nextEventId++;
          if (args.event === "tauri://drag-drop") {
            dragDropHandlers.set(eventId, args.handler);
          }
          return eventId;
        }
        if (cmd === "plugin:event|unlisten") {
          dragDropHandlers.delete(args.eventId);
          return null;
        }
        if (cmd === "grant_dropped_path") {
          return {
            id: "123e4567-e89b-42d3-a456-426614174052",
            purpose: "install_open",
            local_path: args.path,
          };
        }
        if (cmd === "reveal_diagnostics_directory") {
          window.__DROIDSMITH_MOCK_DIAGNOSTICS_REVEALED__ = true;
          return null;
        }
        if (cmd === "select_host_path") {
          const selections = {
            diagnostics_save: {
              id: "123e4567-e89b-42d3-a456-426614174001",
              local_path: "C:/Users/QA/Desktop/droidsmith-support.json",
            },
            bugreport_save: {
              id: "123e4567-e89b-42d3-a456-426614174008",
              local_path:
                "C:/Users/QA/Desktop/droidsmith-bugreport-2026-07-15.zip",
            },
            perfetto_trace_save: {
              id: "123e4567-e89b-42d3-a456-426614174013",
              local_path:
                "C:/Users/QA/Desktop/droidsmith-ui_rendering-Pixel-QA.perfetto-trace",
            },
            scrcpy_record_save: {
              id: "123e4567-e89b-42d3-a456-426614174009",
              local_path:
                "C:/Users/QA/Desktop/droidsmith-recording-2026-07-15.mp4",
            },
            install_open: {
              id: "123e4567-e89b-42d3-a456-426614174002",
              local_path: "C:/Users/QA/Downloads/sample.apks",
            },
            recovery_baseline_save: {
              id: "123e4567-e89b-42d3-a456-426614174004",
              local_path:
                "C:/Users/QA/Desktop/droidsmith-recovery-2026-07-15-qa-debloat.json",
            },
            recovery_baseline_open: {
              id: "123e4567-e89b-42d3-a456-426614174005",
              local_path: "C:/Users/QA/Desktop/imported-recovery.json",
            },
            profile_save: {
              id: "123e4567-e89b-42d3-a456-42661417400a",
              local_path: "C:/Users/QA/Desktop/qa-profile-v3.yaml",
            },
            profile_open: {
              id: "123e4567-e89b-42d3-a456-42661417400b",
              local_path: "C:/Users/QA/Desktop/legacy-profile-v1.yaml",
            },
            fleet_report_open: {
              id: "123e4567-e89b-42d3-a456-42661417401a",
              local_path: "C:/Users/QA/Desktop/fleet-run-2026-08-01.json",
            },
            fleet_report_save: {
              id: "123e4567-e89b-42d3-a456-42661417401b",
              local_path: "C:/Users/QA/Desktop/qa-profile-fleet.json",
            },
            package_export_save: {
              id: "123e4567-e89b-42d3-a456-426614174006",
              local_path: "C:/Users/QA/Desktop/com.example.app.apks.zip",
            },
            backup_save: {
              id: "123e4567-e89b-42d3-a456-426614174007",
              local_path: "C:/Users/QA/Desktop/com.example.app.legacy-data.zip",
            },
            push_open: {
              id: "123e4567-e89b-42d3-a456-42661417400c",
              local_path: "C:/Users/QA/Downloads/新しい report.txt",
            },
            settings_export: {
              id: "123e4567-e89b-42d3-a456-42661417400e",
              local_path: "C:/Users/QA/Desktop/droidsmith-settings-all.json",
            },
            settings_import: {
              id: "123e4567-e89b-42d3-a456-426614174011",
              local_path: "C:/Users/QA/Desktop/imported-settings.json",
            },
            apk_analyze_open: {
              id: "123e4567-e89b-42d3-a456-42661417400f",
              local_path: "C:/Users/QA/Downloads/sample.apk",
            },
            pack_export_save: {
              id: "123e4567-e89b-42d3-a456-426614174010",
              local_path: "C:/Users/QA/Desktop/device-debloat.yaml",
            },
          };
          if (args.purpose === "layout_export_save") {
            return {
              id: "123e4567-e89b-42d3-a456-42661417400d",
              purpose: args.purpose,
              local_path: `C:/Users/QA/Desktop/${args.suggestedName}`,
            };
          }
          const selection = selections[args.purpose];
          if (!selection) {
            throw new Error(
              `Unhandled mocked host path purpose: ${args.purpose}`,
            );
          }
          return { ...selection, purpose: args.purpose };
        }
        if (cmd === "heartbeat") {
          return {
            version: mockAppVersion,
            os: { family: "Windows", version: "11", arch: "x86_64" },
            tauri_version: "2.0.0",
            rust_version: "1.88.0",
            app_data_dir: "C:/Users/QA/AppData/Roaming/Droidsmith",
            adb: {
              path: "C:/Android/platform-tools/adb.exe",
              source: "path",
              version: "35.0.2",
              compatibility: {
                ...platformToolsPolicy,
                status: "warn",
                rationale:
                  "Platform Tools 35.0.2 predates the 36.0.2 reliability floor.",
              },
            },
          };
        }
        if (cmd === "run_host_doctor") {
          return {
            scanned_at: "2026-07-15T10:00:00Z",
            platform: "windows",
            adb: {
              resolved: true,
              source: "path",
              version: "37.0.0",
              query_succeeded: true,
              client_version: "37.0.0",
              server_version: "37.0.0",
              compatibility: platformToolsPolicy,
            },
            device_state_counts: { device: 1 },
            advanced_protection_mode: "enabled",
            findings: emptyFindings
              ? []
              : [
                  {
                    code: "advanced_protection_mode",
                    severity: "warning",
                    title: "Advanced Protection Mode may restrict debugging",
                    summary:
                      "A connected device reported Advanced Protection Mode enabled through an unstable hidden settings key. This heuristic may help explain install or connection failures; it is not proof of their cause and never blocks an operation.",
                    evidence: [
                      "settings get secure advanced_protection_mode returned 1",
                    ],
                    remediation: [
                      "Review Android's Advanced Protection restrictions on the device.",
                      "Use the remaining diagnostics to confirm the actual failure cause.",
                    ],
                    official_url:
                      "https://developer.android.com/privacy-and-security/advanced-protection-mode",
                    summary_key: null,
                    summary_params: [],
                  },
                  {
                    code: "adb_ready",
                    severity: "info",
                    title: "ADB executable is ready",
                    summary:
                      "Droidsmith resolved ADB and completed transport enumeration.",
                    evidence: ["Platform Tools version: 37.0.0"],
                    remediation: ["Keep Platform Tools current."],
                    official_url:
                      "https://developer.android.com/tools/releases/platform-tools",
                    summary_key: null,
                    summary_params: [],
                  },
                  {
                    code: "platform_tools_warning",
                    severity: "warning",
                    title: "Platform Tools compatibility needs attention",
                    summary:
                      "Platform Tools 35.0.2 predates the 36.0.2 reliability floor; upgrade to 37.0.0.",
                    evidence: ["Policy reviewed: 2026-07-15"],
                    remediation: [
                      "Install the recommended official Platform Tools release, then rescan.",
                    ],
                    official_url:
                      "https://developer.android.com/tools/releases/platform-tools",
                    summary_key: "below_floor",
                    summary_params: [
                      { key: "version", value: "35.0.2" },
                      { key: "floor", value: "36.0.2" },
                      { key: "recommended", value: "37.0.0" },
                    ],
                  },
                  {
                    code: "server_config_override",
                    severity: "warning",
                    title: "Custom ADB server configuration is active",
                    summary:
                      "An environment variable overrides the default ADB server.",
                    evidence: ["ADB_SERVER_SOCKET is set (value redacted)"],
                    remediation: ["Review the named environment variable."],
                    official_url: "https://developer.android.com/tools/adb",
                    summary_key: null,
                    summary_params: [],
                  },
                ],
            privacy: [
              "No changes were made.",
              "Device serials and environment values were not retained.",
            ],
          };
        }
        if (cmd === "list_devices") {
          return {
            adb_resolved: true,
            adb_path: "C:/Android/platform-tools/adb.exe",
            devices: mockDevices(),
          };
        }
        if (cmd === "list_wireless_services") {
          return {
            adb_resolved: true,
            adb_path: "C:/Android/platform-tools/adb.exe",
            services: [
              {
                name: "adb-EMULATOR5554-QaTest",
                service_type: "_adb-tls-connect._tcp",
                kind: "connect",
                host: "192.168.1.42",
                port: 39959,
                endpoint: "192.168.1.42:39959",
                hostname: "Android.local",
                product_model: "Pixel 9",
              },
            ],
          };
        }
        if (cmd === "list_wireless_debugging_risks") {
          // CVE-2026-0073: one unpatched device so the advisory renders and
          // the pair/connect gate is armed.
          return [
            {
              serial: "EMULATOR5554",
              model: "Pixel Test",
              security_patch: "2026-04-01",
              risk: "auth_bypass_unpatched",
            },
          ];
        }
        if (cmd === "connect_wireless") {
          throw {
            code: "wireless_adb_failed",
            message: "adb exited with code 1: failed to connect",
            hint_code: "vpn_interference_likely",
            diagnostics: {
              platform_tools_version: "37.0.0",
              mdns_enabled: true,
              mdns_backend: "LIBADBMDNS",
              mdns_check_succeeded: true,
              active_vpn_interfaces: 1,
              endpoint_kind: "local_name",
              adb_error_kind: "adb_exit",
            },
          };
        }
        if (cmd === "list_wireless_history") {
          return {
            endpoints: [
              {
                host: "192.168.1.42",
                port: 5555,
                label: null,
                lastConnectedMs: 1_752_000_000_000,
              },
            ],
            autoReconnect: false,
          };
        }
        if (cmd === "forget_wireless_endpoint") {
          return { endpoints: [], autoReconnect: false };
        }
        if (cmd === "set_wireless_auto_reconnect") {
          return {
            endpoints: [
              {
                host: "192.168.1.42",
                port: 5555,
                label: null,
                lastConnectedMs: 1_752_000_000_000,
              },
            ],
            autoReconnect: Boolean(args.enabled),
          };
        }
        if (cmd === "watch_devices") {
          window.__DROIDSMITH_MOCK_HOTPLUG__ = (connected) => {
            if (connected) {
              device.transport_id += 1;
              device.connection_generation += 1;
            }
            emitChannel(args.onEvent, {
              kind: "snapshot",
              result: {
                adb_resolved: true,
                adb_path: "C:/Android/platform-tools/adb.exe",
                devices: connected ? [{ ...device }] : [],
              },
              health: adbHealth,
              observed_at: "2026-07-14T18:00:03Z",
            });
          };
          window.__DROIDSMITH_MOCK_TRANSPORT__ = (kind) => {
            device.transport_kind = kind;
            device.wireless = kind !== "usb";
            device.connection_generation += 1;
            emitChannel(args.onEvent, {
              kind: "snapshot",
              result: {
                adb_resolved: true,
                adb_path: "C:/Android/platform-tools/adb.exe",
                devices: [{ ...device }],
              },
              health: adbHealth,
              observed_at: "2026-07-14T18:00:04Z",
            });
          };
          // IMP-52: the second phone leaves, or comes back on a new
          // connection the way a replug does.
          window.__DROIDSMITH_MOCK_SECOND_DEVICE__ = (connected) => {
            if (connected) {
              device2.transport_id += 2;
              device2.connection_generation += 2;
            }
            device2Connected = connected;
            emitChannel(args.onEvent, {
              kind: "snapshot",
              result: {
                adb_resolved: true,
                adb_path: "C:/Android/platform-tools/adb.exe",
                devices: mockDevices().map((item) => ({ ...item })),
              },
              health: adbHealth,
              observed_at: connected
                ? "2026-07-14T18:07:00Z"
                : "2026-07-14T18:05:00Z",
            });
          };
          emitChannel(args.onEvent, {
            kind: "snapshot",
            result: {
              adb_resolved: true,
              adb_path: "C:/Android/platform-tools/adb.exe",
              devices: mockDevices(),
            },
            // A fresh copy, so a lifecycle restart after the USB backend
            // switch hands the store a new object it re-renders.
            health: { ...adbHealth },
            observed_at: "2026-07-14T18:00:00Z",
          });
          return new Promise((resolve) => {
            pendingOperations.set(args.operationId, {
              resolve,
              channel: args.onEvent,
            });
          });
        }
        if (cmd === "recover_adb") {
          emitChannel(args.onEvent, {
            operation_id: args.operationId,
            kind: "started",
            message: "Recovery sequence started",
          });
          emitChannel(args.onEvent, {
            operation_id: args.operationId,
            kind: "progress",
            message: "Step 3/3: adb reconnect offline",
          });
          return {
            record_path:
              "C:/Users/QA/AppData/Roaming/Droidsmith/host-operations.jsonl",
            record: {
              schema_version: 1,
              operation_id: args.operationId,
              operation: "adb_server_recovery",
              confirmation_source: "devices_health_review",
              outcome: "succeeded",
              started_at: "2026-07-14T18:00:00Z",
              completed_at: "2026-07-14T18:00:02Z",
              commands: [
                ["kill-server"],
                ["start-server"],
                ["reconnect", "offline"],
              ],
              health_before: adbHealth,
              health_after: adbHealth,
              kill_server_blame: [
                "Android Studio --device-manager",
                "adb.exe start-server",
              ],
              failure: null,
              // The Rust record always carries this; empty on adb defaults.
              environment: [],
            },
          };
        }
        if (cmd === "switch_adb_usb_backend") {
          if (typeof args.enabled !== "boolean" || args.confirmed !== true) {
            throw new Error("USB backend switch needs a boolean and a review");
          }
          const assignment = args.enabled ? "ADB_USB_LEGACY=1" : null;
          adbHealth.usb_backend_override = assignment;
          adbHealth.usb_backend = args.enabled ? "NATIVE" : "LIBADBUSB";
          emitChannel(args.onEvent, {
            operation_id: args.operationId,
            kind: "progress",
            message: "Step 2/3: adb start-server",
          });
          return {
            record_path:
              "C:/Users/QA/AppData/Roaming/Droidsmith/host-operations.jsonl",
            record: {
              schema_version: 1,
              operation_id: args.operationId,
              operation: "adb_usb_backend_switch",
              confirmation_source: "devices_usb_backend_review",
              outcome: "succeeded",
              started_at: "2026-07-14T18:01:00Z",
              completed_at: "2026-07-14T18:01:02Z",
              commands: [
                ["kill-server"],
                ["start-server"],
                ["reconnect", "offline"],
              ],
              health_before: adbHealth,
              health_after: adbHealth,
              kill_server_blame: [],
              failure: null,
              environment: assignment ? [assignment] : [],
            },
          };
        }
        if (cmd === "preview_diagnostics") {
          const content = JSON.stringify(
            {
              schema_version: 1,
              generated_at: "2026-07-14T18:02:00Z",
              privacy: {
                local_only: true,
                uploads_performed: false,
                redactions: [
                  "raw device serials",
                  "network device addresses",
                  "wireless pairing secrets",
                  "host filesystem paths",
                  "credential-like values",
                ],
              },
              environment: {
                app_version: mockAppVersion,
                adb_version: "37.0.0",
                adb_compatibility: platformToolsPolicy,
              },
              devices: [
                { id: "device-01", state: "device", model: "Pixel QA" },
              ],
              failed_operations: [
                {
                  source: "device_journal",
                  device_id: "device-01",
                  operation_id: "op-redacted",
                  operation: "disable",
                  outcome: "failed",
                },
              ],
              crash_logs: [],
            },
            null,
            2,
          );
          return {
            generated_at: "2026-07-14T18:02:00Z",
            content,
            byte_size: content.length,
            device_count: 1,
            failed_operation_count: 1,
            crash_line_count: 0,
            local_only: true,
          };
        }
        if (cmd === "save_diagnostics") {
          if (args.pathGrant !== "123e4567-e89b-42d3-a456-426614174001") {
            throw new Error("Diagnostics save did not consume its path grant");
          }
          return {
            path: "C:/Users/QA/Desktop/droidsmith-support.json",
            byte_size: 1024,
            generated_at: "2026-07-14T18:02:01Z",
          };
        }
        if (cmd === "capture_bugreport") {
          if (
            args.pathGrant !== "123e4567-e89b-42d3-a456-426614174008" ||
            args.privacyConfirmed !== true ||
            args.target.transport_id !== 7
          ) {
            throw new Error(
              "Bugreport capture did not preserve its grant, consent, and immutable target",
            );
          }
          emitChannel(args.onEvent, {
            operation_id: args.operationId,
            kind: "started",
            message: "Capturing sensitive Android bugreport",
          });
          return {
            report: {
              local_path:
                "C:/Users/QA/Desktop/droidsmith-bugreport-2026-07-15.zip",
              size_bytes: 12_582_912,
              sha256: "a".repeat(64),
            },
            sidecar: {
              local_path:
                "C:/Users/QA/Desktop/droidsmith-bugreport-2026-07-15.zip.metadata.json",
              size_bytes: 512,
              sha256: "b".repeat(64),
            },
            captured_at: "2026-07-15T10:15:00Z",
          };
        }
        if (cmd === "perfetto_capabilities") {
          return {
            supported: true,
            sdk_level: 35,
            unavailable_reason: null,
            presets: [
              {
                id: "ui_rendering",
                duration_secs: 10,
                buffer_size_mb: 32,
                max_output_bytes: 67_108_864,
                data_sources: [
                  "linux.ftrace",
                  "linux.process_stats",
                  "android.packages_list",
                ],
                atrace_categories: [
                  "gfx",
                  "view",
                  "wm",
                  "am",
                  "input",
                  "binder_driver",
                ],
              },
              {
                id: "app_startup",
                duration_secs: 15,
                buffer_size_mb: 32,
                max_output_bytes: 67_108_864,
                data_sources: [
                  "linux.ftrace",
                  "linux.process_stats",
                  "android.packages_list",
                ],
                atrace_categories: ["am", "wm", "gfx", "view", "dalvik"],
              },
              {
                id: "system_health",
                duration_secs: 30,
                buffer_size_mb: 48,
                max_output_bytes: 67_108_864,
                data_sources: [
                  "linux.ftrace",
                  "linux.process_stats",
                  "linux.sys_stats",
                ],
                atrace_categories: ["am", "wm", "power", "memory"],
              },
            ],
          };
        }
        if (cmd === "capture_perfetto_trace") {
          if (
            args.pathGrant !== "123e4567-e89b-42d3-a456-426614174013" ||
            args.presetId !== "ui_rendering" ||
            args.privacyConfirmed !== true ||
            args.target.transport_id !== 7
          ) {
            throw new Error(
              "Perfetto capture did not preserve its grant, preset, consent, and immutable target",
            );
          }
          emitChannel(args.onEvent, {
            operation_id: args.operationId,
            kind: "progress",
            message: "Pulling the bounded trace to its atomic host stage",
          });
          return {
            artifact: {
              local_path:
                "C:/Users/QA/Desktop/droidsmith-ui_rendering-Pixel-QA.perfetto-trace",
              size_bytes: 4_194_304,
              sha256: "c".repeat(64),
            },
            preset_id: "ui_rendering",
            duration_secs: 10,
            buffer_size_mb: 32,
            max_output_bytes: 67_108_864,
            captured_at: "2026-07-21T18:00:00Z",
          };
        }
        if (cmd === "wipe_diagnostics") {
          return {
            files_removed: 2,
            bytes_removed: 4096,
            device_journals_preserved: true,
          };
        }
        if (cmd === "list_device_settings") {
          return deviceSettingsCatalog.map((setting) => ({ ...setting }));
        }
        if (cmd === "put_device_setting") {
          const setting = deviceSettingsCatalog.find(
            (item) => item.id === args.settingId,
          );
          if (!setting) {
            throw new Error(`unknown setting: ${args.settingId}`);
          }
          const previous = setting.value;
          setting.value = String(args.value);
          return {
            id: setting.id,
            namespace: setting.namespace,
            key: setting.key,
            previous_value: previous,
            new_value: setting.value,
            command: `adb shell settings put ${setting.namespace} ${setting.key} ${setting.value}`,
          };
        }
        if (cmd === "list_packages") {
          const inventory = largePackageInventory ? scalePackages : packages;
          return {
            packages: emptyPackages
              ? []
              : filterPackages(inventory, args.filter ?? "all"),
            archive: {
              supported: archiveApi >= 35,
              api_level: archiveApi,
              reason:
                archiveApi >= 35
                  ? "Android 15+ package archiving is available"
                  : `package archiving requires Android 15 (API 35); device reports API ${archiveApi}`,
            },
          };
        }
        if (cmd === "get_package_action_capabilities") {
          return {
            disable: {
              supported: true,
              reason: "pm disable-user is advertised by this device",
            },
            suspend: {
              supported: suspendActionsSupported,
              reason: suspendActionsSupported
                ? "pm suspend is advertised by this device"
                : "pm suspend is not advertised by this device",
            },
            unsuspend: {
              supported: suspendActionsSupported,
              reason: suspendActionsSupported
                ? "pm unsuspend is advertised by this device"
                : "pm unsuspend is not advertised by this device",
            },
            hide: {
              supported: false,
              reason: "pm hide is not advertised by this device",
            },
            unhide: {
              supported: false,
              reason: "pm unhide is not advertised by this device",
            },
            unstop: {
              supported: false,
              reason: "am force-stop is not advertised by this device",
            },
            disable_until_used: {
              supported: false,
              reason: "pm disable-until-used is not advertised by this device",
            },
            default_state: {
              supported: false,
              reason: "pm default-state is not advertised by this device",
            },
            suspend_quarantine: {
              supported: false,
              reason: "pm suspend-quarantine is not advertised by this device",
            },
            archive: {
              supported: archiveApi >= 35,
              reason:
                archiveApi >= 35
                  ? "pm archive is advertised by this device"
                  : "pm archive is not advertised by this device",
            },
            uninstall_for_user: {
              supported: true,
              reason: "pm uninstall is advertised by this device",
            },
            archived_package_metadata: {
              supported: false,
              reason:
                "archived package metadata is not advertised by this device",
            },
            storage_stats: {
              supported: true,
              reason:
                "pm get-package-storage-stats is advertised by this device",
            },
          };
        }
        if (cmd === "observe_device_fingerprint") {
          // Model an OTA update once, then record it: the first observation
          // reports changed, subsequent ones do not (matching the backend).
          if (fingerprintObserved) {
            return { changed: false, previous: "acme/qa/2:14/NEW" };
          }
          fingerprintObserved = true;
          return { changed: true, previous: "acme/qa/1:13/OLD" };
        }
        if (cmd === "get_device_info") {
          return {
            serial: args.target.serial,
            model: marketingMode ? "Pixel 9 Pro" : "Pixel QA",
            manufacturer: "Google",
            android_version: "17",
            sdk_level: "36",
            build_fingerprint: args.target.build_fingerprint,
            security_patch: "2026-07-01",
            advanced_protection: marketingMode ? null : true,
            usb_data_protection: null,
            hardware_serial: null,
            battery: {
              level: 82,
              status: "Discharging",
              temperature: 30.5,
              health: "Good",
              voltage_mv: 4187,
              technology: "Li-ion",
              cycle_count: 148,
              charge_counter_uah: 3450000,
            },
            storage: {
              total_kb: 113021876,
              used_kb: 87654320,
              available_kb: 25367556,
            },
            storage_partitions: [
              {
                mount: "/system",
                total_kb: 2500000,
                used_kb: 2400000,
                available_kb: 100000,
              },
              {
                mount: "/data",
                total_kb: 113021876,
                used_kb: 87654320,
                available_kb: 25367556,
              },
            ],
            thermal_zones: [
              { name: "CPU", temperature_c: 31.4, status: "None" },
              { name: "battery", temperature_c: 30.5, status: "Light" },
            ],
            wifi_ip: null,
          };
        }
        if (cmd === "list_remote_files") {
          return {
            path: args.remotePath,
            entries: remoteFiles.map((entry) => ({ ...entry })),
            directory_permissions: remoteDirectoryPermissions,
            free_space_kb: 8_388_608,
          };
        }
        if (cmd === "plan_remote_file_mutation") {
          return remoteFilePlan(args.request);
        }
        if (cmd === "apply_remote_file_mutation") {
          if (args.confirmed !== true) {
            throw new Error("confirmation_required");
          }
          const plan = remoteFilePlan(args.request);
          if (plan.source_path.includes("Protected notes.txt")) {
            throw new Error(
              "remote_file_operation_failed: Permission denied by Android storage policy",
            );
          }
          const sourceName = plan.source_path.split("/").pop();
          if (plan.kind === "mkdir") {
            remoteFiles.push({
              name: sourceName,
              is_dir: true,
              size: null,
              permissions: "drwxrwx---",
              parse_error: null,
            });
          } else if (plan.kind === "rename") {
            const entry = remoteFiles.find((item) => item.name === sourceName);
            if (entry) entry.name = plan.destination_path.split("/").pop();
          } else {
            remoteFiles = remoteFiles.filter(
              (item) => item.name !== sourceName,
            );
          }
          return fileMutationResult(plan);
        }
        if (cmd === "push_file") {
          if (
            args.confirmed !== true ||
            args.pathGrant !== "123e4567-e89b-42d3-a456-42661417400c"
          ) {
            throw new Error(
              "File push bypassed its confirmation or path grant",
            );
          }
          emitChannel(args.onEvent, {
            operation_id: args.operationId,
            kind: "progress",
            message: "Pushing file to device",
            elapsed_ms: 1200,
          });
          remoteFiles.push({
            name: args.remotePath.split("/").pop(),
            is_dir: false,
            size: 4096,
            permissions: "-rw-rw----",
            parse_error: null,
          });
          return fileMutationResult({
            kind: "shell",
            source_path: args.remotePath,
            destination_path: null,
            argv: ["droidsmith-file-push", args.remotePath],
            description: "Push native-selected file",
            destructive: false,
          });
        }
        if (cmd === "get_package_metadata") {
          const marketingLabels = {
            "com.android.settings": "Settings",
            "com.google.android.apps.maps": "Maps",
            "com.spotify.music": "Spotify",
            "org.mozilla.firefox": "Firefox",
          };
          return {
            package: args.package,
            label: marketingMode
              ? (marketingLabels[args.package] ?? null)
              : args.package === "com.example.app"
                ? "Example App"
                : null,
            icon_data_uri: null,
            cache_hit: false,
            // R-130: one package reports real storage, the rest are on a
            // device surface that does not, so both the measured and the
            // honestly-unavailable renderings are exercised.
            storage:
              args.package ===
              (marketingMode
                ? "com.google.android.apps.maps"
                : "com.example.app")
                ? { code_bytes: 3584, data_bytes: 6068736, cache_bytes: 439808 }
                : null,
          };
        }
        if (cmd === "preflight_package_backup") {
          return {
            package: args.package,
            android_user: args.userId,
            default_capability: "apk_export",
            legacy_capability: "legacy_data_eligible",
            apk_paths: [
              "/data/app/com.example/base.apk",
              "/data/app/com.example/split_config.en.apk",
            ],
            evidence: {
              device_sdk: 35,
              target_sdk: 30,
              debuggable: false,
              allow_backup: true,
              reason:
                "Package targets an API below the Android 12 exclusion threshold.",
            },
          };
        }
        if (cmd === "export_package_apks") {
          if (args.pathGrant !== "123e4567-e89b-42d3-a456-426614174006") {
            throw new Error("APK export did not consume its scoped path grant");
          }
          return packageExportResult(
            "apk_export",
            "C:/Users/QA/Desktop/com.example.app.apks.zip",
            null,
            2,
          );
        }
        if (cmd === "backup_package") {
          if (args.pathGrant !== "123e4567-e89b-42d3-a456-426614174007") {
            throw new Error(
              "Legacy export did not consume its scoped path grant",
            );
          }
          return packageExportResult(
            "legacy_data",
            "C:/Users/QA/Desktop/com.example.app.legacy-data.zip",
            "app_data_entries_detected",
            1,
          );
        }
        if (cmd === "export_recovery_baseline") {
          if (args.pathGrant !== "123e4567-e89b-42d3-a456-426614174004") {
            throw new Error("Recovery export did not consume its path grant");
          }
          return {
            local_path:
              "C:/Users/QA/Desktop/droidsmith-recovery-2026-07-15-qa-debloat.json",
            size_bytes: 2048,
            sha256: "a".repeat(64),
          };
        }
        if (cmd === "inspect_recovery_baseline") {
          // The two halves of the OTA round trip plan opposite actions
          // against the same device, which is why the direction is an input
          // rather than something the backend infers.
          const reapply = args.roundTrip === "reapply";
          const recoveryPlan = planFor({
            serial: "QA123",
            target: args.target,
            package: "com.example.app",
            kind: reapply ? "disable" : "enable",
            user_id: 0,
            pack_context: null,
            context: {
              confirmation_source: "recovery_baseline",
              permission: null,
              shell_argv: [],
              transport_override: null,
            },
          });
          return {
            baseline: {
              format: "droidsmith_recovery_baseline",
              schema_version: 1,
              exported_at: "2026-07-01T12:00:00Z",
              device: {
                identity_sha256: "b".repeat(64),
                build_fingerprint: "google/oriole/oriole:14/OLD",
              },
              android_user: 0,
              pack: { id: "qa-debloat", revision: 2 },
              packages: [],
            },
            compatibility: {
              device_identity_matches: true,
              build_fingerprint_matches: false,
              android_user_available: true,
              current_device_identity_sha256: "b".repeat(64),
              current_build_fingerprint: device.build_fingerprint,
            },
            rows: [
              {
                package: "com.example.app",
                baseline_present: true,
                baseline_enabled: true,
                live_present: true,
                live_enabled: false,
                requested_action: "disable",
                // Same live device, opposite readings: restoring sees a
                // package to re-enable, re-applying sees one the update
                // reverted.
                status: reapply ? "drifted" : "ready",
                reason_code: reapply ? "post_change_reverted" : null,
                reason: reapply
                  ? "package state was reverted, likely by a system update"
                  : "review this canonical enable-state recovery action",
              },
              {
                package: "com.example.removed",
                baseline_present: true,
                baseline_enabled: true,
                live_present: false,
                live_enabled: null,
                requested_action: "disable",
                status: "skipped",
                reason_code: "live_package_absent",
                reason: "package is absent from the live Android user",
              },
            ],
            round_trip: reapply ? "reapply" : "restore",
            plans: [recoveryPlan],
            irreversible: [
              {
                package: "com.example.wiped",
                requested_action: "clear_data",
                reason:
                  "app data was cleared; the baseline records no data to restore",
              },
            ],
          };
        }
        if (cmd === "save_profile") {
          if (
            args.pathGrant !== "123e4567-e89b-42d3-a456-42661417400a" ||
            args.profile.version !== "3" ||
            args.profile.actions.length === 0
          ) {
            throw new Error("Profile export did not validate schema v3");
          }
          return {
            local_path: "C:/Users/QA/Desktop/qa-profile-v3.yaml",
            size_bytes: 768,
            sha256: "c".repeat(64),
          };
        }
        if (cmd === "run_profile_fleet") {
          if (
            args.pathGrant !== "123e4567-e89b-42d3-a456-42661417401b" ||
            args.profile.version !== "3" ||
            args.profile.actions.length === 0 ||
            typeof args.apply !== "boolean"
          ) {
            throw new Error("Fleet profile run did not validate its request");
          }
          emitChannel(args.onEvent, {
            operation_id: args.operationId,
            kind: "started",
            message: "Running profile across fleet",
          });
          emitChannel(args.onEvent, {
            operation_id: args.operationId,
            kind: "progress",
            message: "Device 1/1: QA123",
          });
          return {
            artifact: {
              local_path: "C:/Users/QA/Desktop/qa-profile-fleet.json",
              size_bytes: 1024,
              sha256: "g".repeat(64),
            },
            report: {
              schema_version: 2,
              generated_at: "2026-08-01T09:20:00Z",
              apply: args.apply,
              profile: {
                name: args.profile.name,
                version: args.profile.version,
                fingerprint_sha256: "h".repeat(64),
                action_set_sha256: "i".repeat(64),
                action_count: args.profile.actions.length,
              },
              lineage: null,
              totals: {
                devices: 1,
                ran: 1,
                errored: 0,
                skipped: 0,
                actions_planned: args.profile.actions.length,
                actions_applied: args.apply ? args.profile.actions.length : 0,
                actions_failed: 0,
                actions_skipped: 0,
              },
              devices: [
                {
                  device: {
                    identity_sha256: "j".repeat(64),
                    fingerprint_bound: true,
                  },
                  outcome: "ran",
                  transport_kind: "usb",
                  android_user: 0,
                  success: true,
                  failure_code: null,
                  failure_reason: null,
                  actions: args.profile.actions.map((action, index) => ({
                    index: index + 1,
                    package: action.package,
                    action: action.kind,
                    user_id: 0,
                    before_state: "enabled",
                    description: `review ${action.package}`,
                    status: args.apply ? "applied" : null,
                    error: null,
                  })),
                },
              ],
              success: true,
            },
          };
        }
        if (cmd === "inspect_fleet_report") {
          if (args.pathGrant !== "123e4567-e89b-42d3-a456-42661417401a") {
            throw new Error("Fleet report open did not consume its read grant");
          }
          // The backend redacts before this boundary, so the fixture carries
          // digests only — a serial appearing here would mean the contract
          // changed underneath the renderer.
          return {
            schema_version: 2,
            generated_at: "2026-08-01T09:12:00Z",
            apply: true,
            profile: {
              name: "QA fleet debloat",
              version: "2",
              fingerprint_sha256: "d".repeat(64),
              action_set_sha256: "e".repeat(64),
              action_count: 2,
            },
            lineage: {
              source_sha256: "f".repeat(64),
              source_generated_at: "2026-08-01T08:30:00Z",
              retry_generation: 1,
              retried_devices: [
                { identity_sha256: "a".repeat(64), fingerprint_bound: false },
              ],
              excluded_devices: [
                {
                  device: {
                    identity_sha256: "b".repeat(64),
                    fingerprint_bound: true,
                  },
                  reason: "every action already applied (2 of 2)",
                },
              ],
              accepted_drift: [],
            },
            totals: {
              devices: 2,
              ran: 1,
              errored: 0,
              skipped: 1,
              actions_planned: 3,
              actions_applied: 1,
              actions_failed: 1,
              actions_skipped: 1,
            },
            devices: [
              {
                device: {
                  identity_sha256: "c".repeat(64),
                  fingerprint_bound: true,
                },
                outcome: "ran",
                transport_kind: "usb",
                android_user: 0,
                success: false,
                failure_code: null,
                failure_reason: null,
                actions: [
                  {
                    index: 1,
                    package: "com.example.app",
                    action: "disable",
                    user_id: 0,
                    before_state: "enabled",
                    description: "Disable com.example.app for user 0",
                    status: "applied",
                    error: null,
                  },
                  {
                    index: 2,
                    package: "com.example.absent",
                    action: "disable",
                    user_id: 0,
                    before_state: "not_installed",
                    description: "Disable com.example.absent for user 0",
                    status: "failed",
                    error: "package not found",
                  },
                  {
                    // Proven applied by the source report, so the resume
                    // excluded it rather than replaying it (R-119).
                    index: 3,
                    package: "com.example.done",
                    action: "disable",
                    user_id: 0,
                    before_state: "disabled",
                    description: "Disable com.example.done for user 0",
                    status: "skipped",
                    error: null,
                  },
                ],
              },
              {
                device: {
                  identity_sha256: "a".repeat(64),
                  fingerprint_bound: false,
                },
                outcome: "skipped",
                transport_kind: null,
                android_user: null,
                success: null,
                failure_code: null,
                failure_reason:
                  "uses an unauthenticated unknown TCP transport; pass --allow-unsafe-transport to include it",
                actions: [],
              },
            ],
            success: false,
          };
        }
        if (cmd === "inspect_profile") {
          if (args.pathGrant !== "123e4567-e89b-42d3-a456-42661417400b") {
            throw new Error("Profile import did not consume its read grant");
          }
          const migrated = {
            name: "Legacy QA setup",
            version: "3",
            description: "Migrated rendered-smoke profile",
            device: {
              require_serial_prefix: "QA",
              require_manufacturer: "Google",
              require_model: "Pixel QA",
              require_android_min: 34,
              require_android_max: 36,
            },
            user: { mode: "owner", id: null },
            actions: [
              {
                kind: "disable",
                package: "com.example.app",
                filter: "",
                note: "",
              },
              {
                kind: "disable",
                package: "com.example.disabled",
                filter: "",
                note: "",
              },
            ],
          };
          return {
            source_version: "1",
            profile: migrated,
            migration: {
              from_version: "1",
              to_version: "3",
              profile: migrated,
              warnings: [
                "Android user 0 was promoted to the profile-level owner constraint.",
              ],
            },
            compatible: true,
            compatibility_issues: [],
            android_user: 0,
            rows: [
              {
                action: migrated.actions[0],
                plan: planFor({
                  serial: "QA123",
                  target: args.target,
                  package: "com.example.app",
                  kind: "disable",
                  user_id: 0,
                  context: {
                    confirmation_source: "profile_preview",
                    permission: null,
                    shell_argv: [],
                    transport_override: null,
                    restore_enabled_state: null,
                  },
                }),
                current_state: "enabled",
                expected_state: "disabled",
                status: "ready",
                reason: "canonical action is ready for explicit review",
              },
              {
                action: migrated.actions[1],
                plan: planFor({
                  serial: "QA123",
                  target: args.target,
                  package: "com.example.disabled",
                  kind: "disable",
                  user_id: 0,
                  context: {
                    confirmation_source: "profile_preview",
                    permission: null,
                    shell_argv: [],
                    transport_override: null,
                    restore_enabled_state: null,
                  },
                }),
                current_state: "disabled",
                expected_state: "disabled",
                status: "already_matches",
                reason: "package is already disabled",
              },
            ],
            // R-128: a v3 filter step names every package it selected, and a
            // package it could not decide is reported rather than dropped.
            filter_matches: [
              {
                action_index: 2,
                filter: 'system & enabled & installer == "com.vendor.store"',
                kind: "disable",
                packages: ["com.example.carrier"],
              },
            ],
            filter_exclusions: [
              {
                action_index: 2,
                filter: 'system & enabled & installer == "com.vendor.store"',
                package: "com.example.noinstaller",
                attribute: "installer",
              },
            ],
          };
        }
        if (cmd === "install_apk") {
          // A dropped APK (IMP-52 flow) installs cleanly on the first try.
          // Incremental installs take a clean success path with the mode
          // recorded, independent of the downgrade-override sequence below.
          if (
            args.options?.incremental ||
            args.pathGrant === "123e4567-e89b-42d3-a456-426614174052"
          ) {
            const incremental = Boolean(args.options?.incremental);
            emitChannel(args.onEvent, {
              operation_id: args.operationId,
              kind: "progress",
              message: incremental
                ? "Installing the APK incrementally"
                : "Installing the APK",
            });
            return {
              succeeded: true,
              source_kind: "apk",
              install_mode: incremental ? "incremental" : "normal",
              file_count: 1,
              total_bytes: 12288,
              output: "Success",
              failure: null,
              audit_id: args.operationId,
              retry_path_grant: null,
            };
          }
          installAttempts += 1;
          const expectedGrant =
            installAttempts === 1
              ? "123e4567-e89b-42d3-a456-426614174002"
              : "123e4567-e89b-42d3-a456-426614174003";
          if (args.pathGrant !== expectedGrant) {
            throw new Error(
              "Install did not consume the expected one-shot grant",
            );
          }
          emitChannel(args.onEvent, {
            operation_id: args.operationId,
            kind: "progress",
            message:
              installAttempts === 1
                ? "Creating an atomic Android install session"
                : "Committing the complete package set",
          });
          if (installAttempts === 1) {
            return {
              succeeded: false,
              source_kind: "apks",
              install_mode: "normal",
              file_count: 3,
              total_bytes: 24576,
              output: "",
              failure: {
                code: "INSTALL_FAILED_VERSION_DOWNGRADE",
                cause:
                  "The selected package has a lower version code than the installed app.",
                remedy: "Use a newer build or review the downgrade override.",
                suggested_override: "allow_downgrade",
                raw_output:
                  "Failure [INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected]",
                advanced_protection_mode: "enabled",
              },
              audit_id: args.operationId,
              retry_path_grant: "123e4567-e89b-42d3-a456-426614174003",
            };
          }
          if (
            !args.options?.override_confirmed ||
            !args.options?.allow_downgrade ||
            args.options?.bypass_low_target_sdk_block
          ) {
            throw new Error(
              "Install retry did not carry the exact confirmed downgrade override",
            );
          }
          return {
            succeeded: true,
            source_kind: "apks",
            install_mode: "normal",
            file_count: 3,
            total_bytes: 24576,
            output: "Success",
            failure: null,
            audit_id: args.operationId,
            retry_path_grant: null,
          };
        }
        if (cmd === "list_users") {
          return [
            { id: 0, name: "Owner", running: true, current: true },
            { id: 10, name: "Work profile", running: true, current: false },
          ];
        }
        if (cmd === "journal_list") {
          // IMP-99: a journal is keyed on serial *and* build fingerprint, so
          // the renderer must send the whole target. Sending a bare serial
          // would silently read a store no mutation path can write.
          if (!args?.target?.build_fingerprint) {
            throw new Error(
              "journal_list was called without a fingerprint-bearing device target",
            );
          }
          return [
            {
              id: 1,
              applied: {
                plan: {
                  request: {
                    serial: "QA123",
                    package: "com.example.disabled",
                    kind: "disable",
                  },
                  args: [
                    "pm",
                    "disable-user",
                    "--user",
                    "0",
                    "com.example.disabled",
                  ],
                  description: "Disable com.example.disabled",
                },
                stdout: "Package com.example.disabled new state: disabled-user",
                applied_at: "2026-06-29T10:00:00Z",
              },
              undone_by: null,
              undoes: null,
              outcome: "succeeded",
              failure: null,
            },
            ...runtimeJournal,
          ];
        }
        if (cmd === "journal_undo") {
          const original = runtimeJournal.find(
            (entry) => entry.id === args.entryId,
          );
          if (
            original?.applied.plan.request.kind === "shell" &&
            original.applied.plan.request.context?.confirmation_source ===
              "device_control"
          ) {
            const request = original.applied.plan.request;
            const restoreArgv = request.context.device_control_restore_argv;
            if (restoreArgv[0] === "wm") {
              densityOverride =
                restoreArgv[2] === "reset" ? null : Number(restoreArgv[2]);
            } else if (restoreArgv[3] === "delete") {
              nightMode = null;
            } else {
              nightMode = Number(restoreArgv[6]);
            }
            const undo = {
              id: ++journalId,
              applied: {
                plan: {
                  ...original.applied.plan,
                  request: {
                    ...request,
                    context: {
                      ...request.context,
                      confirmation_source: "journal_undo",
                      shell_argv: restoreArgv,
                      device_control_restore_argv: request.context.shell_argv,
                      device_control_expected_before:
                        original.applied.after_state,
                    },
                  },
                },
                stdout: "",
                before_state: original.applied.after_state,
                after_state: original.applied.before_state,
                applied_at: "2026-07-15T12:30:00Z",
              },
              undone_by: null,
              undoes: original.id,
              outcome: "succeeded",
              failure: null,
            };
            original.undone_by = undo.id;
            runtimeJournal.push(undo);
            return undo;
          }
          if (original?.applied.plan.request.kind === "suspend") {
            const pkg = packages.find(
              (item) => item.package === original.applied.plan.request.package,
            );
            if (pkg) pkg.suspended = false;
            const undo = {
              id: ++journalId,
              applied: {
                plan: planFor({
                  ...original.applied.plan.request,
                  kind: "unsuspend",
                }),
                stdout: "Success",
                before_state: "suspended",
                after_state: "unsuspended",
                applied_at: "2026-07-15T12:30:00Z",
              },
              undone_by: null,
              undoes: original.id,
              outcome: "succeeded",
              failure: null,
            };
            original.undone_by = undo.id;
            runtimeJournal.push(undo);
            return undo;
          }
          if (!original || original.applied.plan.request.kind !== "archive") {
            throw new Error("journal entry is not safely undoable");
          }
          const pkg = packages.find(
            (item) => item.package === original.applied.plan.request.package,
          );
          if (pkg) {
            pkg.archived = false;
            pkg.enabled = original.applied.before_state.endsWith("_enabled");
          }
          const undo = {
            id: ++journalId,
            applied: {
              plan: planFor({
                ...original.applied.plan.request,
                kind: "request_unarchive",
              }),
              stdout: "Success",
              before_state: "archived",
              after_state: original.applied.before_state,
              applied_at: "2026-07-15T12:30:00Z",
            },
            undone_by: null,
            undoes: original.id,
            outcome: "succeeded",
            failure: null,
          };
          original.undone_by = undo.id;
          runtimeJournal.push(undo);
          return undo;
        }
        if (cmd === "list_processes") {
          return [
            {
              pid: 4242,
              user: "u0_a123",
              vsz_kb: 2_048_000,
              rss_kb: 128_512,
              cpu_percent: 3.5,
              name: "com.example.qa",
              parse_error: null,
            },
            {
              pid: 1,
              user: "root",
              vsz_kb: 64_000,
              rss_kb: 8_192,
              cpu_percent: null,
              name: "init",
              parse_error: null,
            },
          ];
        }
        if (cmd === "list_dropbox_entries") {
          return {
            total_reported: 3,
            unparsed_lines: 0,
            entries: [
              {
                timestamp: "2026-06-08 01:40:00",
                tag: "SYSTEM_BOOT",
                occurrence: 0,
                kind: "other",
                payload: "text",
                size_bytes: 575,
                process: null,
                excerpt: "isPrevious: true/Build: qa ...",
              },
              {
                timestamp: "2026-06-08 01:45:55",
                tag: "data_app_crash",
                occurrence: 0,
                kind: "app_crash",
                payload: "text",
                size_bytes: 2226,
                process: "com.example.qa",
                excerpt:
                  "SystemUptimeMs: 4417021/Process: com.example.qa/PID: 4242 ...",
              },
              {
                timestamp: "2026-06-08 01:46:10",
                tag: "SYSTEM_TOMBSTONE_PROTO_WITH_HEADERS",
                occurrence: 0,
                kind: "native_crash",
                payload: "data",
                size_bytes: 0,
                process: null,
                excerpt: null,
              },
            ],
          };
        }
        if (cmd === "read_dropbox_entry") {
          return {
            timestamp: args.timestamp,
            tag: args.tag,
            occurrence: args.occurrence,
            text: "Process: com.example.qa\njava.lang.IllegalStateException: qa crash",
            truncated: false,
          };
        }
        if (cmd === "list_process_exit_history") {
          return {
            package: args.package,
            user_id: args.userId,
            entries: [
              {
                timestamp: "2026-06-08 01:45:55.364",
                user_id: 0,
                process: "com.example.qa:child",
                reason: "low_memory",
                reason_code: 3,
                status: 0,
                pss_kb: 2560,
                rss_kb: 124928,
                parse_error: null,
              },
              {
                timestamp: "2026-06-08 01:40:00.000",
                user_id: 0,
                process: "com.example.qa",
                reason: "anr",
                reason_code: 6,
                status: 9,
                pss_kb: 4096,
                rss_kb: 8192,
                parse_error: null,
              },
            ],
            truncated: false,
          };
        }
        if (cmd === "plan_action") {
          return planFor(args.request);
        }
        if (cmd === "assess_uninstall_recovery") {
          // R-122: the backend answers for the whole set in one call. The
          // fixture package is user-installed, so uninstalling it is final.
          return args.packages.map((packageName) => ({
            package: packageName,
            evidence: {
              verdict: "not_recoverable",
              reason_code: "only_copy_is_user_installed",
              apk_path: `/data/app/~~a==/${packageName}-b==/base.apk`,
            },
          }));
        }
        if (cmd === "plan_shell_action") {
          window.__DROIDSMITH_LAST_PRIVILEGED_TARGET__ = args.request.target;
          if (
            ["legacy_tcp", "unknown_tcp"].includes(
              args.request.target.transport_kind,
            ) &&
            !args.request.target.untrusted_transport_override
          ) {
            throw {
              code: "untrusted_transport_override_required",
              message: "untrusted_transport_override_required",
            };
          }
          const shellArgv = args.request.argv;
          const readOnly = shellArgv[0] === "getprop";
          return {
            mutating: !readOnly,
            dangerous: !readOnly,
            plan: readOnly
              ? null
              : {
                  request: {
                    serial: "QA123",
                    target: args.request.target,
                    package: "",
                    kind: "shell",
                    user_id: 0,
                    pack_context: null,
                    context: {
                      confirmation_source: "console_review",
                      permission: null,
                      shell_argv: shellArgv,
                      transport_override: null,
                    },
                  },
                  args: shellArgv,
                  description: `Run reviewed shell mutation: ${shellArgv.join(" ")}`,
                  incident_id: `op-ui-console-${journalId + 1}`,
                  before_state: "not_captured",
                },
          };
        }
        if (cmd === "shell_run") {
          if (args.argv[0] === "getprop") {
            emitChannel(args.onEvent, {
              operation_id: args.operationId,
              kind: "started",
              message: "Running ADB shell command",
            });
            emitChannel(args.onEvent, {
              operation_id: args.operationId,
              kind: "output",
              stream: "stdout",
              chunk: "Pixel QA\n",
            });
            return "Pixel QA\n";
          }
          throw new Error("Mock shell_run only allows read-only commands");
        }
        if (cmd === "stream_logcat") {
          emitChannel(args.onEvent, {
            operation_id: args.operationId,
            kind: "started",
            message: "Logcat stream started",
          });
          emitChannel(args.onEvent, {
            operation_id: args.operationId,
            kind: "output",
            stream: "stdout",
            chunk: marketingMode
              ? "I/ActivityTaskManager( 1842): Displayed com.acme.notes/.MainActivity: +438ms\n"
              : "I/QA(  123): first part",
          });
          if (!marketingMode) {
            emitChannel(args.onEvent, {
              operation_id: args.operationId,
              kind: "output",
              stream: "stdout",
              chunk: " complete\n",
            });
          }
          emitChannel(args.onEvent, {
            operation_id: args.operationId,
            kind: "reconnecting",
            message: "Logcat disconnected; reconnecting",
            attempt: 2,
          });
          emitChannel(args.onEvent, {
            operation_id: args.operationId,
            kind: "output",
            stream: "stdout",
            chunk: marketingMode
              ? "W/Choreographer( 1842): Skipped 32 frames! The application may be doing too much work.\n"
              : "W/QA(  123): after reconnect\n",
          });
          return new Promise((resolve) => {
            pendingOperations.set(args.operationId, {
              resolve,
              channel: args.onEvent,
            });
          });
        }
        if (cmd === "cancel_operation") {
          const pending = pendingOperations.get(args.operationId);
          if (!pending) return false;
          pendingOperations.delete(args.operationId);
          emitChannel(pending.channel, {
            operation_id: args.operationId,
            kind: "cancelled",
            message: "Operation cancelled",
          });
          pending.resolve();
          return true;
        }
        if (cmd === "explain_failure") {
          if (
            (args.req?.raw_error ?? "").includes("OEM policy blocked") ||
            (args.req?.package_id ?? "").includes("fail")
          ) {
            return {
              id: "qa-oem-block",
              title: "Vendor blocks disabling this package",
              explanation:
                "This OEM ROM prevents the shell user from disabling the package. Uninstall for the current user instead.",
              matches: null,
              mitigation: { kind: "try_alternative_action" },
            };
          }
          return null;
        }
        if (cmd === "explain_package_hazards") {
          if (!(args.req?.package_ids ?? []).includes("com.example.app"))
            return [];
          return [
            {
              id: "qa-package-hazard",
              title: "QA firmware reports launcher breakage",
              explanation:
                "Evidence basis: sanitized QA report.\nObserved on: QA vendor build 3.",
              matches: {
                error_contains: [],
                manufacturer: ["Google"],
                rom: ["google/"],
                package_id: ["com.example.app"],
              },
              mitigation: {
                kind: "documentation",
                url: "https://github.com/Universal-Debloater-Alliance/universal-android-debloater-next-generation/issues/1150",
                note: "Keep the package on the observed build.",
              },
            },
          ];
        }
        if (cmd === "apply_action") {
          const request = args.plan.request;
          if (request.package === "com.example.fail") {
            throw new Error("OEM policy blocked this package");
          }
          if (window.__DROIDSMITH_APPLY_HOLD__) {
            await window.__DROIDSMITH_APPLY_HOLD__;
          }
          await new Promise((resolve) => window.setTimeout(resolve, 150));
          const pkg = packages.find((item) => item.package === request.package);
          const beforeState =
            request.kind === "suspend" || request.kind === "unsuspend"
              ? pkg?.suspended
                ? "suspended"
                : "unsuspended"
              : request.kind === "archive"
                ? pkg?.enabled
                  ? "user_installed_enabled"
                  : "user_installed_disabled"
                : request.kind === "request_unarchive"
                  ? "archived"
                  : "installed_enabled";
          if (pkg && request.kind === "disable") pkg.enabled = false;
          if (pkg && request.kind === "enable") pkg.enabled = true;
          if (pkg && request.kind === "suspend") pkg.suspended = true;
          if (pkg && request.kind === "unsuspend") pkg.suspended = false;
          if (pkg && request.kind === "archive") {
            pkg.archived = true;
            pkg.enabled = false;
          }
          if (pkg && request.kind === "request_unarchive") {
            pkg.archived = false;
            pkg.enabled = true;
          }
          const afterState =
            request.kind === "suspend"
              ? "suspended"
              : request.kind === "unsuspend"
                ? "unsuspended"
                : request.kind === "archive"
                  ? "archived"
                  : request.kind === "request_unarchive"
                    ? "user_installed_enabled"
                    : "installed_disabled";
          const stdout = `Applied ${request.kind} to ${request.package}`;
          const entry = {
            id: ++journalId,
            applied: {
              plan: args.plan,
              stdout,
              before_state: beforeState,
              after_state: afterState,
              applied_at: "2026-06-29T10:05:00Z",
            },
            undone_by: null,
            undoes: null,
            outcome: "succeeded",
            failure: null,
          };
          runtimeJournal.push(entry);
          return { entry, stdout };
        }
        if (cmd === "apply_device_control") {
          const requestedArgv = args.argv;
          const isDensity = requestedArgv[0] === "wm";
          const beforeState = isDensity
            ? `density:physical=420;override=${densityOverride ?? "unset"}`
            : `night:raw=${nightMode ?? "unset"};effective=${
                nightMode === null
                  ? "system_default"
                  : nightMode === 2
                    ? "yes"
                    : "no"
              }`;
          let shellArgv;
          let restoreArgv;
          let afterState;
          if (isDensity) {
            restoreArgv = [
              "wm",
              "density",
              densityOverride === null ? "reset" : String(densityOverride),
            ];
            densityOverride =
              requestedArgv[2] === "reset" ? null : Number(requestedArgv[2]);
            shellArgv = requestedArgv;
            afterState = `density:physical=420;override=${densityOverride ?? "unset"}`;
          } else {
            restoreArgv =
              nightMode === null
                ? [
                    "settings",
                    "--user",
                    "0",
                    "delete",
                    "secure",
                    "ui_night_mode",
                  ]
                : [
                    "settings",
                    "--user",
                    "0",
                    "put",
                    "secure",
                    "ui_night_mode",
                    String(nightMode),
                  ];
            nightMode = Number(requestedArgv[4]);
            shellArgv = [
              "settings",
              "--user",
              "0",
              "put",
              "secure",
              "ui_night_mode",
              String(nightMode),
            ];
            afterState = `night:raw=${nightMode};effective=${
              nightMode === 2 ? "yes" : "no"
            }`;
          }
          const plan = {
            request: {
              serial: "QA123",
              target: args.target,
              package: "",
              kind: "shell",
              user_id: 0,
              pack_context: null,
              context: {
                confirmation_source: "device_control",
                permission: null,
                shell_argv: shellArgv,
                device_control_restore_argv: restoreArgv,
                device_control_expected_before: null,
                transport_override: null,
                restore_enabled_state: null,
                batch_id: null,
              },
            },
            args: shellArgv,
            description: `Run reviewed shell mutation: ${shellArgv.join(" ")}`,
            incident_id: `op-display-${journalId + 1}`,
            before_state: beforeState,
          };
          const entry = {
            id: ++journalId,
            applied: {
              plan,
              stdout: "",
              display_stdout: "",
              before_state: beforeState,
              after_state: afterState,
              applied_at: "2026-07-15T12:30:00Z",
            },
            undone_by: null,
            undoes: null,
            outcome: "succeeded",
            failure: null,
          };
          runtimeJournal.push(entry);
          return { entry, stdout: "" };
        }
        if (cmd === "list_packs") {
          return {
            errors: [],
            packs: [
              {
                pack: {
                  id: marketingMode ? "pixel-essentials" : "qa-debloat",
                  revision: 3,
                  name: marketingMode ? "Pixel Essentials" : "QA Debloat Pack",
                  version: "1",
                  description: marketingMode
                    ? "A conservative starting point for optional Pixel packages."
                    : "Synthetic pack used by rendered route smoke tests.",
                  targets: {
                    manufacturer: ["Google"],
                    rom: ["Pixel"],
                    model: [],
                    build_fingerprint: ["google/"],
                    android_min: 13,
                    android_max: null,
                    user_scope: "owner",
                  },
                  packages: marketingMode
                    ? [
                        {
                          id: "com.google.android.apps.wellbeing",
                          removal: "recommended",
                          action: "suspend",
                          description:
                            "Digital Wellbeing dashboards and focus tools.",
                          depends_on: [],
                          needed_by: [],
                          labels: ["wellbeing", "optional"],
                        },
                        {
                          id: "com.google.android.apps.tips",
                          removal: "recommended",
                          description:
                            "Pixel Tips tutorials and feature suggestions.",
                          depends_on: [],
                          needed_by: [],
                          labels: ["tutorials"],
                        },
                        {
                          id: "com.google.android.as",
                          removal: "unsafe",
                          description:
                            "On-device intelligence used by several Pixel features.",
                          depends_on: [],
                          needed_by: ["system features"],
                          labels: ["system"],
                        },
                      ]
                    : [
                        {
                          id: "com.example.app",
                          removal: "recommended",
                          action: "suspend",
                          description: "Safe QA package.",
                          depends_on: [],
                          needed_by: [],
                          labels: ["qa", "telemetry"],
                        },
                        {
                          id: "com.example.fail",
                          removal: "recommended",
                          description:
                            "Package that simulates an OEM policy failure.",
                          depends_on: [],
                          needed_by: [],
                          labels: ["qa", "failure"],
                        },
                        {
                          id: "com.android.settings",
                          removal: "unsafe",
                          description:
                            "System settings is intentionally not preselected.",
                          depends_on: [],
                          needed_by: ["device settings"],
                          labels: ["system"],
                        },
                      ],
                  attribution: null,
                  provenance: { source: "ui-smoke", license: "MIT" },
                },
                assessment: qaPackAssessment,
                imported: false,
              },
              {
                pack: {
                  id: "qa-imported",
                  revision: 1,
                  name: marketingMode
                    ? "Personal Pixel Cleanup"
                    : "QA Imported Pack",
                  version: "1",
                  description: marketingMode
                    ? "A locally imported cleanup plan with recorded provenance."
                    : "Synthetic locally-imported pack used by rendered route smoke tests.",
                  targets: {
                    manufacturer: ["Google"],
                    rom: ["Pixel"],
                    model: [],
                    build_fingerprint: ["google/"],
                    android_min: 13,
                    android_max: null,
                    user_scope: "owner",
                  },
                  packages: [
                    {
                      id: "com.example.imported",
                      removal: "recommended",
                      description: "Imported QA package.",
                      depends_on: [],
                      needed_by: [],
                      labels: ["qa"],
                    },
                  ],
                  attribution: null,
                  provenance: { source: "ui-smoke", license: "MIT" },
                },
                assessment: qaPackAssessment,
                imported: true,
              },
            ],
          };
        }
        if (cmd === "remove_imported_pack") {
          return true;
        }
        if (cmd === "export_device_pack") {
          return {
            pack_id: "qa-device-export",
            packages: 2,
            artifact: {
              local_path: "C:/Users/QA/Desktop/device-debloat.yaml",
              size_bytes: 512,
              sha256:
                "1111111111111111111111111111111111111111111111111111111111111111",
            },
          };
        }
        if (cmd === "analyze_apk") {
          const signerCertificate = {
            label: "V3.0 Signer",
            sha256:
              "e116fd40d2ae76931d17f3b0d5caa3e0952ff0138a687de0c44fc3aad2118793",
            subject: marketingMode
              ? "CN=Sample Notes Release, O=Local Demo"
              : "CN=Example QA Signer, O=Droidsmith QA",
            issuer: marketingMode
              ? "CN=Sample Notes Release, O=Local Demo"
              : "CN=Droidsmith QA Root, O=Droidsmith QA",
            valid_from_unix: 1_735_689_600,
            valid_until_unix: 2_051_222_400,
          };
          const notVerified =
            window.__DROIDSMITH_MOCK_APK_VERIFICATION__ === "not_verified";
          return {
            file_name: marketingMode ? "sample-notes.apk" : "sample.apk",
            file_size: 4_215_872,
            sha256:
              "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            package: marketingMode ? "com.acme.notes" : "com.example.qa",
            version_code: 4207,
            version_name: "4.2.0",
            min_sdk: 24,
            target_sdk: 34,
            compile_sdk: 34,
            permissions: [
              "android.permission.INTERNET",
              "android.permission.POST_NOTIFICATIONS",
            ],
            components: {
              activities: 12,
              services: 3,
              receivers: 5,
              providers: 2,
            },
            dex: {
              files: 2,
              defined_classes: 8123,
              method_refs: 71204,
              exceeds_64k: true,
            },
            signing: { v1: false, v2: true, v3: true, v31: false },
            signature_verification: notVerified
              ? {
                  status: "not_verified",
                  unavailable_reason: "not_found",
                  tool: null,
                  verified_schemes: [],
                  signer_count: 0,
                  signers: [],
                  source_stamp_verified: false,
                  source_stamp: null,
                  proof_of_rotation: null,
                  warnings: [],
                  errors: [],
                }
              : {
                  status: "verified",
                  unavailable_reason: null,
                  tool: {
                    version: "0.9",
                    build_tools_version: "37.0.0",
                    source: "android_studio",
                  },
                  verified_schemes: ["v2", "v3"],
                  signer_count: 1,
                  signers: [signerCertificate],
                  source_stamp_verified: false,
                  source_stamp: null,
                  proof_of_rotation: {
                    entries: [
                      {
                        position: 1,
                        certificate: {
                          ...signerCertificate,
                          label: "Signer #1 in lineage",
                          sha256:
                            "1111111111111111111111111111111111111111111111111111111111111111",
                          subject: "CN=Example QA Original Signer",
                        },
                        capabilities: {
                          installed_data: true,
                          shared_uid: true,
                          permission: true,
                          rollback: false,
                          auth: true,
                        },
                      },
                      {
                        position: 2,
                        certificate: {
                          ...signerCertificate,
                          label: "Signer #2 in lineage",
                        },
                        capabilities: {
                          installed_data: true,
                          shared_uid: false,
                          permission: true,
                          rollback: true,
                          auth: true,
                        },
                      },
                    ],
                  },
                  warnings: [],
                  errors: [],
                },
            total_entries: 512,
            largest_entries: [
              {
                name: "classes.dex",
                compressed: 1_800_000,
                uncompressed: 5_400_000,
              },
              {
                name: "resources.arsc",
                compressed: 900_000,
                uncompressed: 1_200_000,
              },
            ],
          };
        }
        if (cmd === "plan_pack") {
          const selected = args.request.selected;
          const actionByPackage = new Map(
            (args.request.action_overrides ?? []).map((item) => [
              item.package,
              item.action,
            ]),
          );
          const packContext = {
            pack_id: "qa-debloat",
            revision: 3,
            provenance_source: "ui-smoke",
            provenance_license: "MIT",
            compatibility_status: "compatible",
            override_accepted: false,
          };
          return {
            pack_id: "qa-debloat",
            revision: 3,
            assessment: qaPackAssessment,
            selected_ids: selected,
            plans: selected.map((packageId) =>
              planFor({
                serial: "QA123",
                target: args.request.target,
                package: packageId,
                kind: actionByPackage.get(packageId) ?? "disable",
                user_id: args.request.user_id,
                pack_context: packContext,
              }),
            ),
            skipped: [],
          };
        }
        if (cmd === "list_running_services") {
          // R-112: com.example.app reports a live service so the debloat review
          // renders the populated running-services warning; the other selected
          // packages report none.
          return args.package === "com.example.app"
            ? [{ component: "com.example.app/.SyncService" }]
            : [];
        }
        if (cmd === "locate_scrcpy") return "C:/Tools/scrcpy.exe";
        if (cmd === "locate_gnirehtet") return "C:/Tools/gnirehtet.exe";
        if (cmd === "find_gnirehtet_session") {
          // Model a session already running for this device so the panel
          // re-attaches on mount (persist tethering across navigation).
          if (gnirehtetStopped) return null;
          return {
            id: 501,
            serial: args.target.serial,
            pid: 6001,
            args: ["run", args.target.serial],
            started_at: "2026-07-21T09:00:00Z",
            state: "running",
            exit_code: null,
            exit_reason: null,
            stderr_tail: "",
          };
        }
        if (cmd === "gnirehtet_session_status") {
          return {
            id: args.sessionId,
            serial: "R58N-QA",
            pid: 6001,
            args: ["run", "R58N-QA"],
            started_at: "2026-07-21T09:00:00Z",
            state: gnirehtetStopped ? "stopped" : "running",
            exit_code: gnirehtetStopped ? 0 : null,
            exit_reason: gnirehtetStopped ? "user_stopped" : null,
            stderr_tail: "",
          };
        }
        if (cmd === "stop_gnirehtet") {
          gnirehtetStopped = true;
          return {
            id: args.sessionId,
            serial: "R58N-QA",
            pid: 6001,
            args: ["run", "R58N-QA"],
            started_at: "2026-07-21T09:00:00Z",
            state: "stopped",
            exit_code: 0,
            exit_reason: "user_stopped",
            stderr_tail: "",
          };
        }
        if (cmd === "scrcpy_capabilities") {
          return {
            path: "C:/Tools/scrcpy.exe",
            version: "4.1",
            // 4.1 is above the CVE-2025-34449 floor, so the host-risk panel
            // must stay hidden here.
            security: {
              status: "supported",
              advisories: [],
              security_floor_version: "3.3.4",
              source_url: null,
            },
            available_video_codecs: ["h264", "h265"],
            video_encoders: [
              {
                codec: "h264",
                name: "c2.vendor.avc.encoder",
                software: false,
              },
              {
                codec: "h265",
                name: "c2.vendor.hevc.encoder",
                software: false,
              },
            ],
            probe_warning: null,
            cache_hit: false,
            supports_flex_display: true,
            supports_keep_active: true,
            supports_new_display: true,
            supports_audio_source_expansion: true,
            supports_camera: true,
            supports_start_app: true,
            supports_no_window: true,
            supports_ignore_video_encoder_constraints: true,
          };
        }
        if (cmd === "launch_scrcpy") {
          const reviewedRetry = args.retrySessionId === 301;
          const invalidInitial =
            !reviewedRetry &&
            args.pathGrant !== "123e4567-e89b-42d3-a456-426614174009";
          const invalidRetry =
            reviewedRetry &&
            (args.pathGrant !== null ||
              args.request.ignore_video_encoder_constraints !== true);
          if (
            invalidInitial ||
            invalidRetry ||
            "record_path" in args.request ||
            args.request.video_codec !== "h265" ||
            args.request.video_encoder !== "c2.vendor.hevc.encoder"
          ) {
            throw new Error(
              "Mirror launch bypassed the native grant or negotiated capabilities",
            );
          }
          scrcpyLaunches += 1;
          return {
            id: 301,
            serial: args.request.serial,
            pid: 4242,
            args: [
              "-s",
              args.request.serial,
              "--video-codec=h265",
              "--video-encoder=c2.vendor.hevc.encoder",
              "--record",
              "C:/Users/QA/Desktop/droidsmith-recording-2026-07-15.mp4",
              ...(reviewedRetry ? ["--ignore-video-encoder-constraints"] : []),
            ],
            started_at: "2026-07-15T11:00:00Z",
            state: "running",
            exit_code: null,
            exit_reason: null,
            stderr_tail: "",
          };
        }
        if (cmd === "scrcpy_session_status") {
          if (scrcpyLaunches === 2) {
            return {
              id: args.sessionId,
              serial: "QA123",
              pid: 4243,
              args: [
                "-s",
                "QA123",
                "--video-codec=h265",
                "--video-encoder=c2.vendor.hevc.encoder",
              ],
              started_at: "2026-07-15T11:01:00Z",
              state: "exited",
              exit_code: 1,
              exit_reason: "encoder_constraint_failed",
              stderr_tail:
                "[server] ERROR: MediaCodec encoder failed to initialize for video size 1920x1080",
            };
          }
          return {
            id: args.sessionId,
            serial: "QA123",
            pid: 4242,
            args: ["-s", "QA123"],
            started_at: "2026-07-15T11:00:00Z",
            state: "running",
            exit_code: null,
            exit_reason: null,
            stderr_tail: "",
          };
        }
        if (cmd === "stop_scrcpy") {
          return {
            id: args.sessionId,
            serial: "QA123",
            pid: 4242,
            args: ["-s", "QA123"],
            started_at: "2026-07-15T11:00:00Z",
            state: "stopped",
            exit_code: 0,
            exit_reason: "user_stopped",
            stderr_tail: "INFO: session stopped by user",
          };
        }
        if (cmd === "locate_fastboot") return null;
        if (cmd === "list_fastboot_devices") return [];
        if (cmd === "list_permissions") return [];
        if (cmd === "initialize_settings") {
          return {
            settings: {
              version: "1",
              language: settingsLanguage,
              mirrorPresetCount: 0,
            },
            recovery: "clean",
            legacyCleanupAllowed: false,
          };
        }
        if (cmd === "set_settings_language") {
          settingsLanguage = args.language;
          return {
            version: "1",
            language: settingsLanguage,
            mirrorPresetCount: 0,
          };
        }
        if (cmd === "get_settings_mirror_preset") return null;
        if (
          cmd === "set_settings_mirror_preset" ||
          cmd === "reset_settings_mirror_preset" ||
          cmd === "reset_settings"
        ) {
          if (cmd === "reset_settings" && args.scope !== "mirror_presets") {
            settingsLanguage = null;
          }
          return {
            version: "1",
            language: settingsLanguage,
            mirrorPresetCount: 0,
          };
        }
        if (cmd === "export_settings") {
          return {
            path: "C:/Users/QA/Desktop/droidsmith-settings-all.json",
            byteSize: 128,
            scope: args.scope,
          };
        }
        if (cmd === "has_settings_import_backup") {
          return settingsImportBackupAvailable;
        }
        if (cmd === "preview_settings_import") {
          const counts = {
            added: 1,
            updated: 0,
            removed: 0,
            unchanged: 0,
          };
          return {
            importId: "123e4567-e89b-42d3-a456-426614174012",
            version: "1",
            scope: "all",
            merge: {
              languageChanged: false,
              mirrorPresets: counts,
              logcatQueries: counts,
              wirelessEndpoints: counts,
              autoReconnectChanged: true,
            },
            replace: {
              languageChanged: false,
              mirrorPresets: counts,
              logcatQueries: counts,
              wirelessEndpoints: counts,
              autoReconnectChanged: true,
            },
            excludedMachineLocal: ["deviceFingerprints"],
            backupAvailable: settingsImportBackupAvailable,
          };
        }
        if (cmd === "apply_settings_import") {
          settingsImportBackupAvailable = true;
          return {
            settings: {
              version: "1",
              language: settingsLanguage,
              mirrorPresetCount: 1,
            },
            mode: args.mode,
            backupAvailable: true,
          };
        }
        if (cmd === "restore_settings_import_backup") {
          return {
            version: "1",
            language: settingsLanguage,
            mirrorPresetCount: 0,
          };
        }
        if (cmd === "capture_layout") {
          return {
            node_count: 4,
            density_dpi: 320,
            raw_xml:
              '<hierarchy rotation="0"><node index="0" class="android.widget.ImageButton" package="com.example.audit" text="" content-desc="" resource-id="com.example.audit:id/unlabeled" bounds="[0,0][96,96]" clickable="true" enabled="true" /><node index="1" class="android.widget.TextView" package="com.example.audit" text="First" content-desc="" resource-id="com.example.audit:id/duplicate" bounds="[0,100][200,200]" clickable="false" enabled="true" /><node index="2" class="android.widget.TextView" package="com.example.audit" text="Second" content-desc="" resource-id="com.example.audit:id/duplicate" bounds="[0,200][200,300]" clickable="false" enabled="true" /><node index="3" class="android.widget.Button" package="com.example.audit" text="Tiny" content-desc="" resource-id="com.example.audit:id/tiny" bounds="[0,300][80,360]" clickable="true" enabled="true" /></hierarchy>',
            audit_findings: [
              {
                id: "missing_accessible_label:0",
                kind: "missing_accessible_label",
                node_index: 0,
                related_node_indices: [0],
                resource_id: "com.example.audit:id/unlabeled",
                bounds: "[0,0][96,96]",
                width_px: 96,
                height_px: 96,
                width_dp_tenths: 480,
                height_dp_tenths: 480,
              },
              ...[1, 2].map((node_index) => ({
                id: `duplicate_resource_id:${node_index}`,
                kind: "duplicate_resource_id",
                node_index,
                related_node_indices: [1, 2],
                resource_id: "com.example.audit:id/duplicate",
                bounds:
                  node_index === 1 ? "[0,100][200,200]" : "[0,200][200,300]",
                width_px: 200,
                height_px: 100,
                width_dp_tenths: 1000,
                height_dp_tenths: 500,
              })),
              {
                id: "small_click_target:3",
                kind: "small_click_target",
                node_index: 3,
                related_node_indices: [3],
                resource_id: "com.example.audit:id/tiny",
                bounds: "[0,300][80,360]",
                width_px: 80,
                height_px: 60,
                width_dp_tenths: 400,
                height_dp_tenths: 300,
              },
            ],
            nodes: [
              {
                depth: 0,
                index: "0",
                class: "android.widget.ImageButton",
                package: "com.example.audit",
                text: "",
                content_desc: "",
                resource_id: "com.example.audit:id/unlabeled",
                bounds: "[0,0][96,96]",
                raw_attributes:
                  'index="0" class="android.widget.ImageButton" package="com.example.audit" text="" content-desc="" resource-id="com.example.audit:id/unlabeled" bounds="[0,0][96,96]" clickable="true" enabled="true"',
                clickable: true,
                enabled: true,
              },
              {
                depth: 0,
                index: "1",
                class: "android.widget.TextView",
                package: "com.example.audit",
                text: "First",
                content_desc: "",
                resource_id: "com.example.audit:id/duplicate",
                bounds: "[0,100][200,200]",
                raw_attributes:
                  'index="1" class="android.widget.TextView" package="com.example.audit" text="First" content-desc="" resource-id="com.example.audit:id/duplicate" bounds="[0,100][200,200]" clickable="false" enabled="true"',
                clickable: false,
                enabled: true,
              },
              {
                depth: 0,
                index: "2",
                class: "android.widget.TextView",
                package: "com.example.audit",
                text: "Second",
                content_desc: "",
                resource_id: "com.example.audit:id/duplicate",
                bounds: "[0,200][200,300]",
                raw_attributes:
                  'index="2" class="android.widget.TextView" package="com.example.audit" text="Second" content-desc="" resource-id="com.example.audit:id/duplicate" bounds="[0,200][200,300]" clickable="false" enabled="true"',
                clickable: false,
                enabled: true,
              },
              {
                depth: 0,
                index: "3",
                class: "android.widget.Button",
                package: "com.example.audit",
                text: "Tiny",
                content_desc: "",
                resource_id: "com.example.audit:id/tiny",
                bounds: "[0,300][80,360]",
                raw_attributes:
                  'index="3" class="android.widget.Button" package="com.example.audit" text="Tiny" content-desc="" resource-id="com.example.audit:id/tiny" bounds="[0,300][80,360]" clickable="true" enabled="true"',
                clickable: true,
                enabled: true,
              },
            ],
          };
        }
        if (cmd === "save_layout_export") {
          const contents = args.contents;
          if (contents.startsWith("{")) {
            const report = JSON.parse(contents);
            if (
              report.contrast_evaluated !== false ||
              report.findings.length !== 4 ||
              !report.findings[0].node.raw_attributes.includes(
                'content-desc=""',
              )
            ) {
              throw new Error("Layout JSON audit omitted required evidence");
            }
            return "C:/Users/QA/Desktop/layout-audit-QA123.json";
          }
          if (contents.startsWith("Droidsmith Layout Accessibility Audit")) {
            if (
              !contents.includes("Contrast evaluated: no") ||
              !contents.includes("Raw attributes:") ||
              !contents.includes("Privacy:")
            ) {
              throw new Error("Layout text audit omitted required evidence");
            }
            return "C:/Users/QA/Desktop/layout-audit-QA123.txt";
          }
          return "C:/Users/QA/Desktop/layout-QA123.xml";
        }
        if (cmd === "list_logcat_queries") {
          return { version: "1", global: logcatQueries.global, device: [] };
        }
        if (cmd === "save_logcat_queries") {
          if (args.scope === "global") logcatQueries.global = args.queries;
          return {
            version: "1",
            global: logcatQueries.global,
            device: args.scope === "device" ? args.queries : [],
          };
        }
        throw new Error(`Unhandled mocked command: ${cmd}`);
      },
      transformCallback(callback) {
        const id = nextCallbackId++;
        callbacks.set(id, callback);
        return id;
      },
      unregisterCallback(id) {
        callbacks.delete(id);
      },
      runCallback(id, data) {
        callbacks.get(id)?.(data);
      },
      convertFileSrc(filePath) {
        return filePath;
      },
      // getCurrentWindow()/getCurrentWebview() read these labels; without the
      // metadata block they throw "reading 'currentWindow'".
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { windowLabel: "main", label: "main" },
      },
    };

    // The event plugin's unlisten path lives on its own global; without it the
    // Apps drag-drop cleanup throws "reading 'unregisterListener'". This is a
    // no-op: `plugin:event|listen` returns a dedicated event id (nextEventId)
    // that is NOT a `callbacks` key, so deleting by it here would evict an
    // unrelated transformCallback entry (e.g. the watch_devices channel) and
    // silently break device-snapshot delivery.
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener() {},
    };

    function emitChannel(channel, message) {
      const id = channel?.id;
      const callback = callbacks.get(id);
      if (!callback) return;
      const index = channelIndexes.get(id) ?? 0;
      channelIndexes.set(id, index + 1);
      callback({ index, message });
    }

    function filterPackages(items, filter) {
      if (filter === "user") return items.filter((item) => !item.system);
      if (filter === "system") return items.filter((item) => item.system);
      if (filter === "enabled")
        return items.filter((item) => item.enabled && !item.archived);
      if (filter === "disabled")
        return items.filter((item) => !item.enabled && !item.archived);
      if (filter === "archived") return items.filter((item) => item.archived);
      return items;
    }

    function packageExportResult(
      mode,
      localPath,
      legacyContent,
      artifactCount,
    ) {
      return {
        artifact: {
          local_path: localPath,
          size_bytes: 8192,
          sha256: "d".repeat(64),
        },
        manifest: {
          format: "droidsmith_package_export",
          schema_version: 1,
          created_at: "2026-07-15T09:00:00Z",
          mode,
          package: "com.example.app",
          android_user: 0,
          device: {
            device_identity_sha256: "e".repeat(64),
            build_identity_sha256: "f".repeat(64),
          },
          eligibility: {
            device_sdk: 35,
            target_sdk: 30,
            debuggable: false,
            allow_backup: true,
            reason:
              "Package targets an API below the Android 12 exclusion threshold.",
          },
          legacy_content: legacyContent,
          artifacts: Array.from({ length: artifactCount }, (_, index) => ({
            name: index === 0 ? "base.apk" : `split-${index}.apk`,
            role: mode === "apk_export" ? "apk" : "legacy_android_backup",
            size_bytes: 4096,
            sha256: String(index + 1).repeat(64),
          })),
        },
      };
    }

    function planFor(request) {
      const action =
        request.kind === "suspend" || request.kind === "unsuspend"
          ? [
              "pm",
              request.kind,
              "--user",
              String(request.user_id),
              request.package,
            ]
          : request.kind === "enable"
            ? ["pm", "enable", request.package]
            : request.kind === "archive"
              ? [
                  "pm",
                  "archive",
                  "--user",
                  String(request.user_id),
                  request.package,
                ]
              : request.kind === "request_unarchive"
                ? [
                    "pm",
                    "request-unarchive",
                    "--user",
                    String(request.user_id),
                    request.package,
                  ]
                : ["pm", "disable-user", "--user", "0", request.package];
      return {
        request: {
          ...request,
          context: request.context ?? {
            confirmation_source: "apps_preview",
            permission: null,
            shell_argv: [],
            transport_override: null,
          },
        },
        args: action,
        description: `${request.kind} ${request.package}`,
        incident_id: `op-ui-smoke-${journalId + 1}`,
        before_state: "installed_enabled",
      };
    }

    function remoteFilePlan(request) {
      const destination = request.destination_path ?? null;
      const argv =
        request.kind === "mkdir"
          ? ["mkdir", request.source_path]
          : request.kind === "rename"
            ? ["mv", "-n", request.source_path, destination]
            : request.kind === "delete_directory"
              ? ["rm", "-rf", request.source_path]
              : ["rm", "-f", request.source_path];
      return {
        kind: request.kind,
        source_path: request.source_path,
        destination_path: destination,
        argv,
        description: `Reviewed ${request.kind} operation`,
        destructive: request.kind !== "mkdir",
      };
    }

    function fileMutationResult(plan) {
      const actionPlan = {
        request: {
          serial: device.serial,
          target: {
            serial: device.serial,
            transport_id: device.transport_id,
            connection_generation: device.connection_generation,
            transport_kind: device.transport_kind,
            untrusted_transport_override: false,
            model: device.model,
            product: device.product,
            device: device.device,
            build_fingerprint: device.build_fingerprint,
          },
          package: "",
          kind: "shell",
          user_id: 0,
          pack_context: null,
          context: {
            confirmation_source: "file_manager_review",
            permission: null,
            shell_argv: plan.argv,
            transport_override: null,
            restore_enabled_state: null,
          },
        },
        args: plan.argv,
        description: plan.description,
        incident_id: `file-ui-smoke-${journalId + 1}`,
        before_state: "present",
      };
      const stdout = "File operation completed";
      return {
        stdout,
        entry: {
          id: ++journalId,
          applied: {
            plan: actionPlan,
            stdout,
            display_stdout: stdout,
            before_state: "present",
            after_state: "present",
            applied_at: "2026-07-15T12:00:00Z",
          },
          undone_by: null,
          undoes: null,
          outcome: "succeeded",
          failure: null,
        },
      };
    }
  });
}

function startVite() {
  const command = npmCommand("dev", [
    "--",
    "--host",
    "127.0.0.1",
    "--port",
    uiSmokePort,
    "--strictPort",
  ]);
  const child = spawn(command.file, command.args, {
    cwd: repoRoot,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout.on("data", (chunk) => stdout.write(chunk));
  child.stderr.on("data", (chunk) => stdout.write(chunk));
  return child;
}

function npmCommand(scriptName, extraArgs = []) {
  if (env.npm_execpath && fs.existsSync(env.npm_execpath)) {
    return {
      file: execPath,
      args: [env.npm_execpath, "run", scriptName, ...extraArgs],
    };
  }
  if (platform === "win32") {
    const command = ["npm", "run", scriptName, ...extraArgs]
      .map((part) => (part.includes(" ") ? `"${part}"` : part))
      .join(" ");
    return { file: "cmd.exe", args: ["/d", "/s", "/c", command] };
  }
  return { file: "npm", args: ["run", scriptName, ...extraArgs] };
}

async function waitForHttp(url) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (await canReach(url)) return;
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function canReach(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(Boolean(res.statusCode && res.statusCode < 500));
    });
    req.on("error", () => resolve(false));
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

function stopServer(child) {
  if (child.exitCode !== null) return;
  if (platform === "win32" && child.pid) {
    spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
      stdio: "ignore",
    });
    return;
  }
  child.kill();
}

function findOpenPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}
