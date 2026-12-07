#!/usr/bin/env sh
# Runner for `tauri build --runner`: cargo-auditable refuses to start unless
# cargo calls it as the `auditable` subcommand, so hand the build to cargo.
exec cargo auditable "$@"
