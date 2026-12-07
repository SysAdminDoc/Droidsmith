#!/usr/bin/env node
// Stage a Windows release: copy the built installers, the portable exe and the
// SBOM into one folder under their published names, write SHA256SUMS, and sign
// every file with the project's minisign key.
//
// The secret key never touches the repo. It arrives in the environment:
// DROIDSMITH_MINISIGN_KEY holds the secret key file text (extra lines around
// it are ignored) and DROIDSMITH_MINISIGN_PASSWORD unlocks it. The key is
// written to a private temp folder for the signing run and deleted afterwards.
// Every signature is checked against the committed minisign.pub before the
// script reports success, so a key that doesn't match the published one fails
// here instead of on a user's machine.
//
// Usage: node scripts/stage-release-assets.mjs [--no-sign]
// Output: src-tauri/target/release-assets/v<version>/

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { argv, env, exit, stderr, stdout } from "node:process";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), "..");
const minisign = env.DROIDSMITH_MINISIGN || "minisign";
const publicKeyPath = path.join(repoRoot, "minisign.pub");

if (path.resolve(argv[1] ?? "") === scriptPath) {
  try {
    main();
  } catch (error) {
    stderr.write(`stage-release-assets: ${error.message}\n`);
    exit(1);
  }
}

/** The published asset set: where each file is built and its release name. */
export function releaseAssets(root, version) {
  const target = path.join(root, "src-tauri", "target", "release");
  return [
    {
      source: path.join(
        target,
        "bundle",
        "nsis",
        `Droidsmith_${version}_x64-setup.exe`,
      ),
      name: `Droidsmith_${version}_x64-setup.exe`,
    },
    {
      source: path.join(
        target,
        "bundle",
        "msi",
        `Droidsmith_${version}_x64_en-US.msi`,
      ),
      name: `Droidsmith_${version}_x64_en-US.msi`,
    },
    {
      source: path.join(target, "droidsmith.exe"),
      name: `Droidsmith_${version}_x64_portable.exe`,
    },
    {
      source: path.join(root, "provenance", "SBOM.cdx.json"),
      name: `Droidsmith_${version}_SBOM.cdx.json`,
    },
  ];
}

/** Pull the two-line secret key out of a key file or a note that holds one. */
export function secretKeyFromText(text) {
  const lines = text.replace(/\r\n/gu, "\n").split("\n");
  const start = lines.findIndex((line) =>
    /^untrusted comment: .*secret key/u.test(line),
  );
  const body = start >= 0 ? lines[start + 1]?.trim() : "";
  if (!body) {
    throw new Error(
      "DROIDSMITH_MINISIGN_KEY does not contain a minisign secret key",
    );
  }
  return `${lines[start]}\n${body}\n`;
}

function main() {
  const sign = !argv.includes("--no-sign");
  const version = JSON.parse(
    readFileSync(path.join(repoRoot, "package.json"), "utf8"),
  ).version;
  const outDir = path.join(
    repoRoot,
    "src-tauri",
    "target",
    "release-assets",
    `v${version}`,
  );
  const assets = releaseAssets(repoRoot, version);
  const missing = assets.filter((asset) => !existsSync(asset.source));
  if (missing.length > 0) {
    throw new Error(
      `missing build output:\n- ${missing.map((asset) => asset.source).join("\n- ")}\n` +
        "Run npm run tauri:build:release first.",
    );
  }

  // Signing inputs are checked before anything is copied, so a missing key
  // never leaves a half-staged folder behind.
  const key = sign ? signingKey() : null;

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const sums = [];
  for (const asset of assets) {
    const destination = path.join(outDir, asset.name);
    copyFileSync(asset.source, destination);
    sums.push(`${sha256(destination)}  ${asset.name}`);
  }
  writeFileSync(path.join(outDir, "SHA256SUMS"), `${sums.join("\n")}\n`);
  const files = [...assets.map((asset) => asset.name), "SHA256SUMS"];
  updateScoopManifest(version, sha256(path.join(outDir, assets[0].name)));

  if (!key) {
    stdout.write(`Staged ${files.length} files in ${outDir} (unsigned)\n`);
    return;
  }

  const keyDir = mkdtempSync(path.join(tmpdir(), "droidsmith-sign-"));
  try {
    const keyFile = path.join(keyDir, "minisign.key");
    writeFileSync(keyFile, key.secret, { mode: 0o600 });
    for (const name of files) {
      const file = path.join(outDir, name);
      const result = run(
        minisign,
        [
          "-S",
          "-s",
          keyFile,
          "-m",
          file,
          "-x",
          `${file}.minisig`,
          "-t",
          `Droidsmith v${version} ${name}`,
        ],
        `${key.password}\n`,
      );
      if (result.status !== 0) {
        throw new Error(
          `minisign could not sign ${name} (exit ${result.status}); check the password`,
        );
      }
    }
  } finally {
    rmSync(keyDir, { recursive: true, force: true });
  }

  for (const name of files) {
    const file = path.join(outDir, name);
    const result = run(minisign, [
      "-V",
      "-p",
      publicKeyPath,
      "-m",
      file,
      "-x",
      `${file}.minisig`,
    ]);
    if (result.status !== 0) {
      throw new Error(
        `${name}.minisig does not verify against minisign.pub (exit ${result.status})`,
      );
    }
  }
  stdout.write(
    `Staged and signed ${files.length} files in ${outDir}; every signature verifies against minisign.pub\n`,
  );
}

function signingKey() {
  const text = env.DROIDSMITH_MINISIGN_KEY ?? "";
  const password = env.DROIDSMITH_MINISIGN_PASSWORD ?? "";
  if (!text || !password) {
    throw new Error(
      "set DROIDSMITH_MINISIGN_KEY and DROIDSMITH_MINISIGN_PASSWORD, or pass --no-sign for a local dry run",
    );
  }
  if (!existsSync(publicKeyPath)) {
    throw new Error("minisign.pub is missing from the repo root");
  }
  return { secret: secretKeyFromText(text), password };
}

/**
 * Put the staged NSIS installer's hash into the tracked Scoop manifest, so the
 * manifest installs the file this release publishes. The manifest must already
 * be at this version (npm run packaging:generate).
 */
function updateScoopManifest(version, installerHash) {
  const file = path.join(repoRoot, "packaging", "scoop", "droidsmith.json");
  if (!existsSync(file)) return;
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  if (manifest.version !== version) {
    throw new Error(
      `packaging/scoop/droidsmith.json is at ${manifest.version}, not ${version}; run npm run packaging:generate first`,
    );
  }
  manifest.architecture["64bit"].hash = installerHash;
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
}

function run(command, args, input) {
  const result = spawnSync(command, args, {
    input,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.error) {
    throw new Error(`could not run ${command}: ${result.error.message}`);
  }
  return result;
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}
