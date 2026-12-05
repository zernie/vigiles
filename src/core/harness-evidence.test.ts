/**
 * What a repository's own files say about its harness (#1025): the table of
 * repositories the plan and its two refutations named, each judged against the
 * registered adapters through an in-memory filesystem. Paths are read off each
 * adapter's layout, so the table holds no harness name; the CLAUDE.md and
 * AGENTS.md readers stand for "the two registered harnesses".
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { dirname } from "node:path";

import { ADAPTERS, adapterForInstructionFile } from "../adapter-registry.js";
import type { HarnessAdapter } from "./adapter.js";
import {
  harnessEvidence,
  type EvidenceReader,
  type HarnessEvidence,
} from "./harness-evidence.js";

/** The registered harness that reads `file` as its instruction file. */
function harnessOf(file: string): HarnessAdapter {
  const adapter = adapterForInstructionFile(file);
  assert.ok(adapter, `a registered harness reads ${file}`);
  return adapter;
}

const mdReader = harnessOf("CLAUDE.md");
const agentsReader = harnessOf("AGENTS.md");

/** A layout path the test needs; fails when the layout does not declare it. */
function declared(path: string | undefined, what: string): string {
  assert.ok(path, `the layout declares ${what}`);
  return path;
}

const md = {
  manifest: mdReader.layout.manifestPath,
  settings: declared(mdReader.layout.settingsPath, "settings"),
  marketplace: declared(mdReader.layout.marketplacePath, "a marketplace"),
};
/** A file in the CLAUDE.md reader's own dot-directory. */
const inMdDir = (rel: string): string => `${dirname(md.settings)}/${rel}`;
const agents = {
  manifest: agentsReader.layout.manifestPath,
  skill: `${declared(agentsReader.layout.surfaces.skill, "a skill dir")}/foo/SKILL.md`,
};

/** An in-memory repository holding exactly `files` (a directory exists when a file is under it). */
function repo(...files: string[]): EvidenceReader {
  const under = (dir: string) => (f: string) => f.startsWith(`${dir}/`);
  return {
    exists: (rel) => files.includes(rel) || files.some(under(rel)),
    listFiles: (dir) =>
      [...files.filter(under(dir))].sort((a, b) => a.localeCompare(b)),
  };
}

const evidence = (...files: string[]): HarnessEvidence =>
  harnessEvidence<HarnessAdapter>(ADAPTERS, repo(...files));

test("the AGENTS.md reader ALONE still treats AGENTS.md as shared: the layout declares it", () => {
  // Guards: with one adapter nothing is derived-shared, so only `sharedPaths` keeps AGENTS.md from deciding.
  assert.equal(
    harnessEvidence([agentsReader], repo("AGENTS.md")).kind,
    "shared-only",
  );
});

/** The harness the evidence names first; fails unless it is own evidence. */
function winner(ev: HarnessEvidence): HarnessAdapter {
  assert.equal(ev.kind, "own");
  if (ev.kind !== "own") throw new Error("unreachable");
  return ev.found[0].adapter;
}

test("a plugin manifest, a settings file, a marketplace listing are each own evidence", () => {
  for (const file of [md.manifest, md.settings, md.marketplace])
    assert.equal(winner(evidence(file)), mdReader, file);
  assert.equal(winner(evidence(agents.manifest)), agentsReader);
});

test("a file under a harness's dot-directory is own evidence — a skill with no settings counts (v1 R#3)", () => {
  const ev = evidence(inMdDir("skills/x/SKILL.md"));
  assert.equal(winner(ev), mdReader);
  assert.equal(winner(evidence(agents.skill, "AGENTS.md")), agentsReader);
});

test("an empty dot-directory is not evidence (v2 P2)", () => {
  const reader: EvidenceReader = {
    exists: (rel) => rel === dirname(md.settings),
    listFiles: () => [],
  };
  assert.deepEqual(harnessEvidence<HarnessAdapter>(ADAPTERS, reader), {
    kind: "none",
  });
});

test("an AGENTS.md-only repo is shared-only: a cross-tool file never decides", () => {
  const ev = evidence("AGENTS.md");
  // Guards: the shared instruction file alone never names a harness (#1025).
  assert.equal(ev.kind, "shared-only");
  assert.ok(ev.kind === "shared-only" && ev.candidates.includes(agentsReader));
  assert.deepEqual(ev.kind === "shared-only" && ev.paths, ["AGENTS.md"]);
});

test("a file read by more than one registered harness is shared without being declared (v2 R#3)", () => {
  const ev = evidence(".mcp.json");
  assert.equal(ev.kind, "shared-only");
  assert.ok(ev.kind === "shared-only" && ev.candidates.length > 1);
});

test("CLAUDE.md + AGENTS.md, and a marketplace + AGENTS.md, are the CLAUDE.md harness alone", () => {
  for (const files of [
    ["CLAUDE.md", "AGENTS.md"],
    [md.marketplace, "AGENTS.md"],
  ]) {
    const ev = evidence(...files);
    assert.equal(winner(ev), mdReader, files.join(" + "));
    assert.equal(ev.kind === "own" && ev.found.length, 1);
  }
});

test("generic plugin-root dirs are never evidence: AGENTS.md + commands/ + hooks/ stays shared-only (v2 R#1)", () => {
  const ev = evidence("AGENTS.md", "commands/deploy.md", "hooks/hooks.json");
  // Guards: a directory any harness's repo may have does not make it the CLAUDE.md harness's repo.
  assert.equal(ev.kind, "shared-only");
});

test("strength decides, not registry order: a harness manifest beats CLAUDE.md and a settings.local.json (v2 R#2)", () => {
  for (const other of ["CLAUDE.md", inMdDir("settings.local.json")]) {
    const ev = evidence(agents.manifest, other);
    // Guards: the manifest (strength 3) outranks any other own file (1), whichever harness is registered first.
    assert.equal(winner(ev), agentsReader, other);
    assert.equal(ev.kind === "own" && ev.found.length, 2);
  }
});

test("a harness's skill dir + .mcp.json + AGENTS.md is that harness — the shared files add nothing (v2 fixture c)", () => {
  const ev = evidence(agents.skill, ".mcp.json", "AGENTS.md");
  assert.equal(winner(ev), agentsReader);
  assert.equal(ev.kind === "own" && ev.found.length, 1);
});

test("an empty repository has no evidence", () => {
  assert.deepEqual(evidence(), { kind: "none" });
});

test("without a directory reader only the files a layout names count", () => {
  const files = [inMdDir("skills/x/SKILL.md")];
  const ev = harnessEvidence<HarnessAdapter>(ADAPTERS, {
    exists: (rel) => files.includes(rel),
  });
  assert.deepEqual(ev, { kind: "none" });
});
