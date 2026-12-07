@echo off
rem Runner for `tauri build --runner`: cargo-auditable refuses to start unless
rem cargo calls it as the `auditable` subcommand, so hand the build to cargo.
cargo auditable %*
