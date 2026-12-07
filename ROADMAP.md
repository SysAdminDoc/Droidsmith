# Droidsmith Roadmap

Actionable work only. Historical and completed roadmap material is archived in CHANGELOG.md; blocked work is kept in Roadmap_Blocked.md.

## Actionable Items

- **R-075 (P1): auto-update through tauri-plugin-updater.** Settled on
  2026-12-07:
  - Updates get their own Ed25519 key, separate from the minisign release
    key, kept the same way (offline, never in the repo). Only its public half
    goes in `tauri.conf.json`.
  - The manifest is a `latest.json` asset on each GitHub release, fetched from
    `releases/latest/download/latest.json`.
  - The check is disclosed in the README and can be turned off in Settings and
    in the installer. The request carries nothing about the user. The README's
    "doesn't check for or install application updates" sentence and the
    release-policy check that requires it (`validateTrackedDocumentation`)
    change in the same commit.
  - `npm run release:stage` signs the installers for the updater and writes
    `latest.json` next to the other assets.
  - Pick a plugin release whose `tauri` requirement fits the pinned 2.11 line
    before adding it (the window-state plugin's 2.5 line would have pulled
    tauri 2.13).
- **i18next 27 and react-i18next 18 (P3).** 26.7 closes the open i18next
  advisory. 27 changes defaults (`fallbackLng`, `returnEmptyString`, language
  code casing) and gives each instance its own formatter and logger, and
  react-i18next 18 requires it. The move needs a pass over the formatter module
  in `src/lib/i18n.ts` and a full `ui:smoke` run.
