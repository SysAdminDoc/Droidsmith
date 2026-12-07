// Release build with the crate list embedded in the binary (R-110). Runs
// `tauri build` through cargo-auditable, then fails unless the built
// executable carries the dependency section and passes `cargo audit bin`
// with the same exceptions as the lockfile gate (src-tauri/.cargo/audit.toml).
// Extra arguments go to `tauri build` (for example `--debug --no-bundle`).
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { argv, execPath, exit, platform, stderr, stdout } from "node:process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcTauri = join(root, "src-tauri");

/** Section cargo-auditable writes the compressed dependency list into. */
export const AUDIT_SECTION_MARKERS = [".dep-v0", "__dep_v0"];

/** Whether an executable carries cargo-auditable's dependency section. */
export function hasAuditableSection(bytes) {
  return AUDIT_SECTION_MARKERS.some((marker) =>
    bytes.includes(Buffer.from(marker, "latin1")),
  );
}

function run(command, args, options = {}) {
  return spawnSync(command, args, { stdio: "inherit", ...options });
}

function main() {
  const version = spawnSync("cargo", ["auditable", "--version"], {
    encoding: "utf8",
  });
  if (version.status !== 0) {
    stderr.write(
      "cargo-auditable is not installed. Install it with:\n" +
        "  cargo install cargo-auditable --locked\n",
    );
    exit(1);
  }

  const extra = argv.slice(2);
  const runner = join(
    root,
    "scripts",
    platform === "win32" ? "cargo-auditable.cmd" : "cargo-auditable.sh",
  );
  const tauri = join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
  const build = run(execPath, [tauri, "build", "--runner", runner, ...extra], {
    cwd: root,
  });
  if (build.status !== 0) exit(build.status ?? 1);

  const profile = extra.includes("--debug") ? "debug" : "release";
  const binary = join(
    srcTauri,
    "target",
    profile,
    platform === "win32" ? "droidsmith.exe" : "droidsmith",
  );
  if (!hasAuditableSection(readFileSync(binary))) {
    stderr.write(
      `${binary} has no cargo-auditable dependency section; the build did not go through cargo auditable.\n`,
    );
    exit(1);
  }
  // --deny is an option of `cargo audit` itself; `bin` rejects it.
  const audit = run("cargo", ["audit", "--deny", "warnings", "bin", binary], {
    cwd: srcTauri,
  });
  if (audit.status !== 0) exit(audit.status ?? 1);
  stdout.write(
    `${binary} carries its dependency list and passed cargo audit bin.\n`,
  );
}

if (argv[1] && resolve(argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
