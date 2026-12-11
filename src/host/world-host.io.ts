/**
 * The disk and process half of core's `WorldHost` port: the run directory,
 * the binary's `--version`, the agent's own run, file writes, and the two
 * snapshots.
 */
import { realEnvRouteFacts } from "./env-route-facts.io.js";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { hookDiskOf } from "../core/file-view.js";
import { makeTmpDir } from "../core/tmp-root.js";
import type { WorldHost } from "../core/world-host.js";
import { runChild } from "./child-run.io.js";
import { diskView } from "./disk-view.io.js";
import { realConfiner, realRouteFacts } from "./real-confiner.io.js";
import { snapshotExtension, snapshotProject } from "./snapshot.io.js";

/** The text at `dir/rel`, or undefined when it cannot be read. */
const readAt = (dir: string, rel: string): string | undefined => {
  try {
    return readFileSync(join(dir, rel), "utf-8");
  } catch {
    return undefined;
  }
};

/** The real machine. */
export const worldHost: WorldHost = {
  cwd: () => process.cwd(),
  agentVersion: (binary) => {
    // vigiles:free-tier — `--version` prints and exits; no model is reached.
    const out = spawnSync(binary, ["--version"], { encoding: "utf-8" });
    return typeof out.stdout === "string" ? out.stdout.trim() : "";
  },
  runChild,
  runDir: () => makeTmpDir("harness"),
  remove: (dir) => {
    rmSync(dir, { recursive: true, force: true });
  },
  writeFile: (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  },
  makeDir: (dir) => {
    mkdirSync(dir, { recursive: true });
  },
  reader: (dir) => (rel) => readAt(dir, rel),
  hookReads: (dir) => hookDiskOf(diskView(dir)),
  copyProject: snapshotProject,
  copyExtension: snapshotExtension,
  confiner: realConfiner,
  routeFacts: realRouteFacts,
  envFacts: realEnvRouteFacts,
};
