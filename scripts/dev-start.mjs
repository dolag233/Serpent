#!/usr/bin/env node
/**
 * Dev launcher for Electron Forge + Vite.
 *
 * 1. Picks a free loopback port and pins Vite to it with strictPort so the
 *    renderer URL injected into Main always matches the real server
 *    (avoids black screen when 5173 is occupied — Serpent-i6xg / Forge#3198).
 * 2. Optionally enables multi-instance via SERPENT_ALLOW_MULTI_INSTANCE=1
 *    (separate userData; do not open the same library for writes in two GUIs).
 */
import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { findFreeTcpPort } from "./free-port.mjs";
import { findDevMainPid, killStaleSerpentDevProcesses } from "./kill-stale-dev.mjs";

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

process.env.VcpkgEnabled = 'false';

// Orphan Electron after Ctrl+C is the most common black-screen restart path.
killStaleSerpentDevProcesses(projectRoot);
await new Promise((resolve) => setTimeout(resolve, 400));

if (
  process.argv.includes("--multi") ||
  process.env.SERPENT_ALLOW_MULTI_INSTANCE === "1"
) {
  process.env.SERPENT_ALLOW_MULTI_INSTANCE = "1";
}

const preferredPort = Number(process.env.SERPENT_VITE_PORT || 5173);

const port = await findFreeTcpPort(
  Number.isFinite(preferredPort) && preferredPort > 0 ? preferredPort : 5173,
);

if (port !== preferredPort) {
  console.log(
    `[serpent:dev] port ${preferredPort} busy → using ${port} for Vite (strictPort)`,
  );
} else {
  console.log(`[serpent:dev] Vite renderer on http://localhost:${port}`);
}

if (process.env.SERPENT_ALLOW_MULTI_INSTANCE === "1") {
  console.log(
    "[serpent:dev] multi-instance enabled (isolated userData). Avoid writing the same library from two GUIs.",
  );
}

if (process.env.SERPENT_DISTRIBUTION === undefined) {
  console.log(
    "[serpent:dev] app updates enabled (default installed distribution; SERPENT_DISTRIBUTION=portable|development to override).",
  );
}

const forgeBin = path.join(
  projectRoot,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "electron-forge.cmd" : "electron-forge",
);

const forgeArgs = process.argv.slice(2).filter((arg) => arg !== "--multi");

// A terminal interrupt otherwise reaches the plugin hosts and the library
// worker before Electron can tell them to stop.
const privateGroup = process.platform !== "win32";
const child = spawn(forgeBin, ["start", ...forgeArgs], {
  cwd: projectRoot,
  detached: privateGroup,
  env: {
    ...process.env,
    SERPENT_VITE_PORT: String(port),
  },
  stdio: "inherit",
  shell: process.platform === "win32",
});

let stopping = false;
let forceTimer;
function signalGroup(signal) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

child.on("exit", (code, signal) => {
  clearTimeout(forceTimer);
  if (privateGroup) signalGroup("SIGTERM");
  else killStaleSerpentDevProcesses(projectRoot);
  process.exitCode = stopping ? 0 : code ?? (signal ? 1 : 0);
});

function stop(signal) {
  if (!privateGroup) {
    killStaleSerpentDevProcesses(projectRoot);
    child.kill(signal);
    return;
  }
  if (stopping) return;
  stopping = true;
  forceTimer = setTimeout(() => signalGroup("SIGKILL"), 15_000);
  try {
    const processes = execFileSync("ps", ["-axww", "-o", "pid=,pgid=,command="], {
      encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    });
    const pid = findDevMainPid(processes, child.pid, projectRoot);
    if (pid) {
      process.kill(pid, "SIGTERM");
      return;
    }
  } catch (error) {
    if (error.code !== "ESRCH") console.warn("[serpent:dev] Could not request Electron shutdown:", error.code);
  }
  // Forge may still be compiling and have no Electron process yet.
  signalGroup("SIGTERM");
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => stop(signal));
}
