import { useCallback, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { formatBytes } from "../../lib/format";
import {
  errorMessage,
  callListDropboxEntries,
  callReadDropboxEntry,
  type DeviceTarget,
  type DropboxEntry,
  type DropboxEntryKind,
  type DropboxEntryText,
  type DropboxListing,
} from "../../lib/tauri";
import { useTargetOperation } from "../../lib/targetOperation";
import { Badge, Button, Card, EmptyState, FieldInput } from "../common";

const CRASH_KINDS: ReadonlySet<DropboxEntryKind> = new Set([
  "app_crash",
  "app_not_responding",
  "native_crash",
]);
const KIND_TONE: Record<
  DropboxEntryKind,
  "danger" | "warning" | "info" | "neutral"
> = {
  app_crash: "danger",
  native_crash: "danger",
  app_not_responding: "warning",
  wtf: "info",
  other: "neutral",
};
const MAX_ROWS = 200;

function entryKey(entry: DropboxEntry): string {
  return `${entry.timestamp}|${entry.tag ?? ""}|${entry.occurrence}`;
}

/** Read-only view of the crash, ANR and other reports Android's DropBoxManager
 *  keeps (`dumpsys dropbox`, R-102). Entries open one at a time with
 *  `dumpsys dropbox --print`; nothing is saved. */
export function CrashLog({ target }: { target: DeviceTarget }) {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const listOperation = useTargetOperation(target, "crash-log");
  const entryOperation = useTargetOperation(target, "crash-log-entry");
  const [listing, setListing] = useState<DropboxListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [crashesOnly, setCrashesOnly] = useState(true);
  const [search, setSearch] = useState("");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [entryText, setEntryText] = useState<DropboxEntryText | null>(null);
  const [entryError, setEntryError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">(
    "idle",
  );

  useEffect(() => {
    setListing(null);
    setLoading(false);
    setError(null);
    setSearch("");
    setOpenKey(null);
    setEntryText(null);
    setEntryError(null);
    setCopyStatus("idle");
  }, [target.connection_generation, target.serial, target.transport_id]);

  const refresh = useCallback(async () => {
    const lease = listOperation.begin();
    setLoading(true);
    setError(null);
    try {
      const next = await callListDropboxEntries(target);
      lease.commit(() => setListing(next));
    } catch (e) {
      lease.commit(() => {
        setListing(null);
        setError(errorMessage(e));
      });
    } finally {
      lease.commit(() => setLoading(false));
    }
  }, [listOperation, target]);

  const openEntry = useCallback(
    async (entry: DropboxEntry) => {
      if (!entry.tag) return;
      const key = entryKey(entry);
      const lease = entryOperation.begin();
      setOpenKey(key);
      setEntryText(null);
      setEntryError(null);
      setCopyStatus("idle");
      try {
        const text = await callReadDropboxEntry(
          target,
          entry.timestamp,
          entry.tag,
          entry.occurrence,
        );
        lease.commit(() => setEntryText(text));
      } catch (e) {
        lease.commit(() => setEntryError(errorMessage(e)));
      }
    },
    [entryOperation, target],
  );

  const closeEntry = useCallback(() => {
    entryOperation.begin();
    setOpenKey(null);
    setEntryText(null);
    setEntryError(null);
    setCopyStatus("idle");
  }, [entryOperation]);

  const copyEntry = useCallback(async () => {
    if (!entryText) return;
    try {
      await navigator.clipboard.writeText(entryText.text);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
    window.setTimeout(() => setCopyStatus("idle"), 2000);
  }, [entryText]);

  const entries = listing?.entries ?? [];
  const needle = search.trim().toLowerCase();
  const visible = entries
    .filter((entry) => !crashesOnly || CRASH_KINDS.has(entry.kind))
    .filter((entry) =>
      needle
        ? [entry.tag, entry.process, entry.excerpt, entry.timestamp].some(
            (field) => field?.toLowerCase().includes(needle) ?? false,
          )
        : true,
    )
    .reverse();

  return (
    <Card
      className="overflow-hidden p-0"
      role="region"
      aria-labelledby={headingId}
    >
      <div className="flex flex-col gap-3 border-b border-white/10 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 id={headingId} className="text-sm font-semibold text-anvil-50">
            {t("devices.crashLog.title")}
          </h3>
          <p className="mt-1 text-xs text-anvil-400">
            {t("devices.crashLog.body")} <code>dumpsys dropbox</code>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <FieldInput
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("devices.controls.filter")}
            aria-label={t("devices.crashLog.filterLabel")}
            className="h-8 w-40 px-2 font-mono text-xs"
          />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-pressed={!crashesOnly}
            onClick={() => setCrashesOnly((value) => !value)}
          >
            {crashesOnly
              ? t("devices.crashLog.showAll")
              : t("devices.crashLog.showCrashes")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="primary"
            onClick={() => void refresh()}
            disabled={loading}
          >
            {loading
              ? t("devices.controls.loading")
              : listing
                ? t("devices.controls.refresh")
                : t("devices.controls.load")}
          </Button>
        </div>
      </div>
      {error && (
        <div className="border-b border-red-500/20 bg-red-500/10 px-4 py-3 text-xs text-red-200">
          {t("devices.crashLog.readFailed", { message: error })}
        </div>
      )}
      {listing && listing.unparsed_lines > 0 && (
        <div className="border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-xs text-amber-100">
          {t("devices.crashLog.unparsed", { count: listing.unparsed_lines })}
        </div>
      )}
      {!listing && !loading && !error && (
        <EmptyState title={t("devices.crashLog.empty")}>
          <p>{t("devices.crashLog.emptyBody")}</p>
        </EmptyState>
      )}
      {listing && visible.length === 0 && (
        <EmptyState
          title={
            needle
              ? t("devices.crashLog.noMatches")
              : crashesOnly
                ? t("devices.crashLog.noCrashes")
                : t("devices.crashLog.noEntries")
          }
        >
          <p>
            {needle
              ? t("devices.crashLog.noMatchesBody")
              : crashesOnly
                ? t("devices.crashLog.noCrashesBody")
                : t("devices.crashLog.noEntriesBody")}
          </p>
        </EmptyState>
      )}
      {visible.length > 0 && (
        <div className="max-h-80 overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead className="sticky top-0 bg-anvil-900">
              <tr>
                <th className="px-3 py-2 text-start font-semibold text-anvil-400">
                  {t("devices.crashLog.colTime")}
                </th>
                <th className="px-3 py-2 text-start font-semibold text-anvil-400">
                  {t("devices.crashLog.colType")}
                </th>
                <th className="px-3 py-2 text-start font-semibold text-anvil-400">
                  {t("devices.crashLog.colSource")}
                </th>
                <th className="px-3 py-2 text-end font-semibold text-anvil-400">
                  {t("devices.crashLog.colSize")}
                </th>
                <th className="px-3 py-2 text-end font-semibold text-anvil-400">
                  <span className="sr-only">
                    {t("devices.controls.colActions")}
                  </span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {visible.slice(0, MAX_ROWS).map((entry) => {
                const key = entryKey(entry);
                const readable =
                  entry.tag !== null &&
                  (entry.payload === "text" ||
                    entry.payload === "compressed_text");
                return (
                  <tr
                    key={key}
                    className={
                      openKey === key
                        ? "bg-white/[0.05]"
                        : "hover:bg-white/[0.03]"
                    }
                  >
                    <td className="whitespace-nowrap px-3 py-1.5 font-mono text-anvil-300">
                      {entry.timestamp}
                    </td>
                    <td className="px-3 py-1.5">
                      <Badge tone={KIND_TONE[entry.kind]}>
                        {t(`devices.crashLog.kind.${entry.kind}`)}
                      </Badge>
                    </td>
                    <td className="px-3 py-1.5">
                      <p className="font-mono text-anvil-100">
                        {entry.process ??
                          entry.tag ??
                          t("devices.crashLog.noTag")}
                      </p>
                      {entry.process && entry.tag && (
                        <p className="font-mono text-[11px] text-anvil-500">
                          {entry.tag}
                        </p>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-1.5 text-end text-anvil-400">
                      {entry.size_bytes !== null
                        ? formatBytes(entry.size_bytes, i18n.language)
                        : ""}
                    </td>
                    <td className="whitespace-nowrap px-3 py-1.5 text-end">
                      {readable ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => void openEntry(entry)}
                          aria-label={t("devices.crashLog.viewEntry", {
                            tag: entry.tag,
                            time: entry.timestamp,
                          })}
                        >
                          {t("devices.crashLog.view")}
                        </Button>
                      ) : (
                        <span className="text-anvil-500">
                          {entry.payload === "contents_lost" ||
                          entry.payload === "no_file"
                            ? t("devices.crashLog.contentsLost")
                            : t("devices.crashLog.binary")}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {visible.length > MAX_ROWS && (
            <p className="px-3 py-2 text-xs text-anvil-500">
              {t("devices.crashLog.showing", {
                shown: MAX_ROWS,
                count: visible.length,
              })}
            </p>
          )}
        </div>
      )}
      {openKey && (
        <div className="border-t border-white/10 p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="font-mono text-xs text-anvil-300">
              {openKey.split("|").slice(0, 2).reverse().join(" · ")}
            </p>
            <div className="flex items-center gap-2">
              {entryText && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => void copyEntry()}
                >
                  {copyStatus === "copied"
                    ? t("devices.controls.copied")
                    : copyStatus === "failed"
                      ? t("devices.controls.copyFailed")
                      : t("devices.controls.copyTable")}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={closeEntry}
              >
                {t("devices.crashLog.close")}
              </Button>
            </div>
          </div>
          {entryError && (
            <p className="text-xs text-red-200">
              {t("devices.crashLog.entryFailed", { message: entryError })}
            </p>
          )}
          {!entryText && !entryError && (
            <p className="text-xs text-anvil-400">
              {t("devices.crashLog.opening")}
            </p>
          )}
          {entryText && (
            <>
              {entryText.truncated && (
                <p className="mb-2 text-xs text-amber-100">
                  {t("devices.crashLog.truncated")}
                </p>
              )}
              <pre className="max-h-96 overflow-auto whitespace-pre rounded-md bg-black/40 p-3 font-mono text-[11px] leading-relaxed text-anvil-100">
                {entryText.text}
              </pre>
            </>
          )}
        </div>
      )}
    </Card>
  );
}
