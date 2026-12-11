/**
 * A file the harness reads as documentation is not a surface anywhere the CLI
 * lists surfaces (#1149): `lint` does not ask for a test of it, `audit` does
 * not offer it for adoption, and `init` does not adopt it. The scan already
 * leaves it out (#1123); these three walked the agents directory themselves.
 * Since #1161 `audit` and `init` adopt no subagent at all (its spec needs a
 * `purity` only its author chooses), so neither file is offered.
 *
 * Driven through the built CLI, since the defect was in its wiring.
 * Deterministic, model-free, offline → the free unit tier.
 */
import { test, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { z } from "zod";

import { makeTmpDir, cleanupTmpDir } from "../../core/test-utils.js";
import { claudeCodeLayout as layout } from "./layout.js";

const CLI = resolve(import.meta.dirname, "..", "..", "..", "dist", "cli.js");
const AGENTS = `${layout.userSurfaceRoot}/${layout.surfaces.agent}`;
const DOC = `${AGENTS}/README.md`;
const AGENT = `${AGENTS}/real-one.md`;

/** What a failed run carries: its stdout, parsed rather than cast. */
const failedRun = z.object({ stdout: z.string() });

/** The part of `audit --json` this test reads. */
const adoptableReport = z.object({
  adoptable: z
    .object({ surfaces: z.array(z.object({ path: z.string() })) })
    .optional(),
});

let dir: string;

function write(rel: string, body: string): void {
  const abs = join(dir, rel);
  mkdirSync(resolve(abs, ".."), { recursive: true });
  writeFileSync(abs, body);
}

/** The CLI's stdout; a verb that exits non-zero on findings still prints. */
function cli(...args: string[]): string {
  try {
    return execFileSync("node", [CLI, ...args], {
      cwd: dir,
      encoding: "utf-8",
      stdio: "pipe",
      timeout: 60000,
      env: { ...process.env, CI: "1" },
    });
  } catch (e) {
    return failedRun.safeParse(e).data?.stdout ?? "";
  }
}

beforeEach(() => {
  dir = makeTmpDir("cli-agent-docs");
  write("package.json", JSON.stringify({ name: "demo-repo" }));
  write(DOC, "# Agents in this folder\n\nprose\n");
  write(
    AGENT,
    "---\nname: real-one\ndescription: Reviews a diff for missing tests\ntools: Read, Grep\n---\nbody\n",
  );
});

afterEach(() => {
  cleanupTmpDir(dir);
});

test("lint asks for a test of the agent, not of the documentation file", () => {
  // Guards: lint told the author to write a harness test for a README.
  // Only the untested-surface lines: the harness line may name any file in
  // Claude Code's own directory as its evidence, the README included.
  const out = cli("lint");
  const asked = out.split("\n").filter((l) => l.includes(" — add e.g. "));
  assert.ok(
    asked.some((l) => l.includes(AGENT)),
    out,
  );
  assert.ok(!asked.some((l) => l.includes(DOC)), out);
});

test("audit offers neither the agent nor the documentation file for adoption", () => {
  const report = adoptableReport.parse(JSON.parse(cli("audit", "--json")));
  const paths = (report.adoptable?.surfaces ?? []).map((s) => s.path);
  // Guards: #1161 audit offering `init --target=<agent>`, which attested purity.
  assert.ok(!paths.includes(AGENT), JSON.stringify(paths));
  // Guards: audit offered `init --target=.claude/agents/README.md`.
  assert.ok(!paths.includes(DOC), JSON.stringify(paths));
});

test("init --dry-run plans no spec for the agent or the documentation file", () => {
  const out = cli("init", "--dry-run", `--harness=${layout.name}`);
  // Guards: #1161 bare init writing a subagent spec, attesting its purity.
  assert.ok(!out.includes(`${AGENT}.spec.ts`), out);
  // Guards: bare init adopted a README into a subagent spec.
  assert.ok(!out.includes(DOC), out);
});
