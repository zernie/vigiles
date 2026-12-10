import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  normalizeHarnessName,
  normalizeHarnessList,
  resolveHarnessSelection,
  resolveHarnessAdapters,
  adapterForInstructionFile,
  harnessRefusal,
  selectedAdapter,
  type HarnessAdapterSet,
  type HarnessSelection,
  type NeedsChoice,
} from "./adapter-registry.js";
import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";
import type { HarnessAdapter } from "./core/adapter.js";
import type { PluginLayout } from "./core/layout.js";

/** Narrow a selection to its `several` variant (asserts the discriminant). */
function noticeOf(sel: HarnessSelection): string {
  assert.equal(sel.kind, "several");
  // The union makes `notice` reachable only on the "several" variant.
  return sel.kind === "several" ? sel.notice : "";
}

/** The adapter a selection runs with; fails the test on `needs-choice`. */
function adapterOf(sel: HarnessSelection): HarnessAdapter {
  const adapter = selectedAdapter(sel);
  assert.ok(adapter, `a harness was chosen, got ${sel.kind}`);
  return adapter;
}

/** Narrow a selection to `needs-choice` (asserts the discriminant). */
function needsChoiceOf(sel: HarnessSelection | HarnessAdapterSet): NeedsChoice {
  assert.equal(sel.kind, "needs-choice");
  if (sel.kind !== "needs-choice") throw new Error("unreachable");
  return sel;
}

/** The adapter names an install fans out to; fails the test on `needs-choice`. */
function namesOf(set: HarnessAdapterSet): string[] {
  assert.equal(set.kind, "chosen");
  return set.kind === "chosen" ? set.adapters.map((a) => a.name) : [];
}

test("normalizeHarnessName lowercases, trims, and aliases claude → claude-code", () => {
  assert.equal(normalizeHarnessName("claude"), "claude-code");
  assert.equal(normalizeHarnessName("  Claude "), "claude-code");
  assert.equal(normalizeHarnessName("Codex"), "codex");
  assert.equal(normalizeHarnessName("claude-code"), "claude-code");
});

test("normalizeHarnessList normalizes string | string[] | undefined", () => {
  assert.deepEqual(normalizeHarnessList(undefined), []);
  assert.deepEqual(normalizeHarnessList("codex"), ["codex"]);
  assert.deepEqual(normalizeHarnessList(["claude", "codex"]), [
    "claude-code",
    "codex",
  ]);
  assert.deepEqual(normalizeHarnessList(["", "  "]), []);
  // Idempotent — already-canonical input is unchanged (the parse-once guarantee).
  assert.deepEqual(normalizeHarnessList(["claude-code", "codex"]), [
    "claude-code",
    "codex",
  ]);
});

test("adapterForInstructionFile maps a target filename to its harness", () => {
  assert.equal(adapterForInstructionFile("CLAUDE.md")?.name, "claude-code");
  assert.equal(adapterForInstructionFile("AGENTS.md")?.name, "codex");
  assert.equal(adapterForInstructionFile("DOCS.md"), undefined); // not an instruction file
});

test("resolveHarnessSelection: --harness flag wins over config, kind=ok", () => {
  const dir = makeTmpDir();
  try {
    const sel = resolveHarnessSelection({
      root: dir,
      flag: "codex",
      configHarness: "claude-code",
    });
    assert.equal(sel.kind, "one");
    assert.equal(adapterOf(sel).name, "codex");
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessSelection: flag alias (claude) resolves to claude-code", () => {
  const dir = makeTmpDir();
  try {
    const sel = resolveHarnessSelection({ root: dir, flag: "claude" });
    assert.equal(adapterOf(sel).name, "claude-code");
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessSelection: unknown flag throws (no silent fallback)", () => {
  const dir = makeTmpDir();
  try {
    assert.throws(
      () => resolveHarnessSelection({ root: dir, flag: "nope" }),
      /Unknown harness/,
    );
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessSelection: single config harness used, kind=ok (alias ok)", () => {
  const dir = makeTmpDir();
  try {
    const sel = resolveHarnessSelection({ root: dir, configHarness: "claude" });
    assert.equal(sel.kind, "one");
    assert.equal(adapterOf(sel).name, "claude-code");
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessSelection: single-element array behaves like a string", () => {
  const dir = makeTmpDir();
  try {
    const sel = resolveHarnessSelection({
      root: dir,
      configHarness: ["codex"],
    });
    assert.equal(sel.kind, "one");
    assert.equal(adapterOf(sel).name, "codex");
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessSelection: multiple config harnesses → first + loud notice", () => {
  const dir = makeTmpDir();
  try {
    const sel = resolveHarnessSelection({
      root: dir,
      configHarness: ["claude-code", "codex"],
    });
    assert.equal(adapterOf(sel).name, "claude-code");
    const notice = noticeOf(sel);
    assert.match(notice, /claude-code, codex/);
    assert.match(notice, /--harness=/);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessSelection: an empty harnesses list declares nothing — an empty repo needs a choice among every harness", () => {
  const dir = makeTmpDir();
  try {
    const sel = needsChoiceOf(
      resolveHarnessSelection({ root: dir, configHarness: [] }),
    );
    // Guards: an empty repo is never silently read as the first registered harness (#1025).
    assert.equal(sel.reason, "none");
    assert.ok(sel.candidates.length > 1);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessSelection: no config on an empty repo → needs-choice (none), not a default", () => {
  const dir = makeTmpDir();
  try {
    const sel = needsChoiceOf(resolveHarnessSelection({ root: dir }));
    assert.equal(sel.reason, "none");
    assert.deepEqual(sel.paths, []);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessSelection: an AGENTS.md-only repo needs a choice — a shared file never decides (#1025)", () => {
  const dir = makeTmpDir();
  try {
    writeFileSync(join(dir, "AGENTS.md"), "# x\n");
    const sel = needsChoiceOf(resolveHarnessSelection({ root: dir }));
    // Guards: the cross-tool instruction file alone is not a declaration of any one harness.
    assert.equal(sel.reason, "shared-only");
    assert.deepEqual(sel.paths, ["AGENTS.md"]);
    assert.ok(sel.candidates.includes(harnessOf("AGENTS.md")));
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessSelection: --harness= and a harnesses key beat the repo's own files", () => {
  const dir = makeTmpDir();
  try {
    const mdReader = harnessOf("CLAUDE.md");
    const agentsReader = harnessOf("AGENTS.md");
    assert.ok(mdReader.layout.settingsPath);
    put(dir, mdReader.layout.settingsPath, "{}");
    const byFlag = resolveHarnessSelection({
      root: dir,
      flag: agentsReader.name,
    });
    const byConfig = resolveHarnessSelection({
      root: dir,
      configHarness: [agentsReader.name],
    });
    // Guards: precedence flag > config > evidence (#1025 plan §2).
    assert.equal(adapterOf(byFlag), agentsReader);
    assert.deepEqual(byFlag.kind === "one" && byFlag.basis, { kind: "flag" });
    assert.equal(adapterOf(byConfig), agentsReader);
    assert.deepEqual(byConfig.kind === "one" && byConfig.basis, {
      kind: "config",
    });
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessSelection: own files of two harnesses → several, the stronger one, with the harnesses snippet", () => {
  const dir = makeTmpDir();
  try {
    const mdReader = harnessOf("CLAUDE.md");
    const agentsReader = harnessOf("AGENTS.md");
    assert.ok(mdReader.layout.settingsPath);
    put(dir, mdReader.layout.settingsPath, "{}");
    put(dir, agentsReader.layout.manifestPath, "");
    const sel = resolveHarnessSelection({ root: dir });
    // Guards: a manifest outranks settings whatever the registry order (v2 R#2).
    assert.equal(adapterOf(sel), agentsReader);
    const notice = noticeOf(sel);
    assert.match(notice, /"harnesses"/);
    assert.match(notice, /--harness=/);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("harnessRefusal: the fix names the candidates, and for another root says to run from there", () => {
  const dir = makeTmpDir();
  try {
    writeFileSync(join(dir, "AGENTS.md"), "# x\n");
    const sel = needsChoiceOf(resolveHarnessSelection({ root: dir }));
    const names = sel.candidates.map((a) => a.name).join("|");
    const here = harnessRefusal(sel, { target: dir, cwd: dir });
    const there = harnessRefusal(sel, { target: dir, cwd: "/elsewhere" });
    // Guards: the config read is the cwd's, so a target elsewhere is fixed by running there (v2 R#5).
    assert.ok(here.includes(`--harness=${names}`));
    assert.match(here, /"harnesses" to \.testbudrc\.json/);
    assert.ok(there.includes(`run testbud from ${dir}`));
    assert.doesNotMatch(there, /\.testbudrc\.json/);
  } finally {
    cleanupTmpDir(dir);
  }
});

/** The harness that reads `file` as its instruction file; fails the test when none does. */
function harnessOf(file: string): HarnessAdapter {
  const adapter = adapterForInstructionFile(file);
  assert.ok(adapter, `a registered harness reads ${file}`);
  return adapter;
}

/** Write `rel` under `dir`, creating its parents. */
function put(dir: string, rel: string, content: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), content);
}

/** A plugin marketplace root as #1011 found it: a listing and one vendored plugin, no root plugin manifest. */
function writeMarketplace(dir: string, layout: PluginLayout): void {
  assert.ok(
    layout.marketplacePath,
    `${layout.name} declares a marketplace listing`,
  );
  put(
    dir,
    layout.marketplacePath,
    JSON.stringify({
      name: "m",
      plugins: [{ name: "team", source: "./plugins/team" }],
    }),
  );
  put(
    dir,
    join("plugins", "team", layout.manifestPath),
    JSON.stringify({ name: "team" }),
  );
}

test("resolveHarnessSelection: a marketplace root with an AGENTS.md is read by the harness whose marketplace it is (#1011)", () => {
  const dir = makeTmpDir();
  try {
    const listing = harnessOf("CLAUDE.md");
    writeMarketplace(dir, listing.layout);
    writeFileSync(join(dir, "AGENTS.md"), "# Agents\n");
    const sel = resolveHarnessSelection({ root: dir });
    // Guards: one cross-tool instruction file must not outrank a plugin-marketplace listing.
    assert.equal(sel.kind, "one");
    assert.equal(adapterOf(sel), listing);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessSelection: another harness's own config still outranks a marketplace listing", () => {
  const dir = makeTmpDir();
  try {
    const own = harnessOf("AGENTS.md");
    writeMarketplace(dir, harnessOf("CLAUDE.md").layout);
    put(dir, own.layout.manifestPath, "");
    const sel = resolveHarnessSelection({ root: dir });
    // Guards: a repo with its own harness config that also publishes a listing keeps its harness (no tie, no flip);
    // both are own files, so it says so (#1025).
    assert.equal(sel.kind, "several");
    assert.equal(adapterOf(sel), own);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessSelection: CLAUDE.md + a DIFFERENT AGENTS.md is the CLAUDE.md harness — the shared file adds no second harness", () => {
  const dir = makeTmpDir();
  try {
    writeFileSync(join(dir, "CLAUDE.md"), "# claude rules\n");
    writeFileSync(join(dir, "AGENTS.md"), "# agents rules — different\n");
    const sel = resolveHarnessSelection({ root: dir });
    // Guards: only own files count, so the shared AGENTS.md raises no ambiguity (#1025).
    assert.equal(sel.kind, "one");
    assert.equal(adapterOf(sel), harnessOf("CLAUDE.md"));
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessSelection: a CLAUDE.md⇄AGENTS.md MIRROR collapses to Claude Code (no false 'both')", () => {
  const dir = makeTmpDir();
  try {
    // Byte-identical mirror (the Anthropic-sanctioned bridge) — ONE logical config,
    // not two harnesses; AGENTS.md is a cross-tool standard, not a Codex target.
    writeFileSync(join(dir, "CLAUDE.md"), "# shared rules\n");
    writeFileSync(join(dir, "AGENTS.md"), "# shared rules\n");
    const sel = resolveHarnessSelection({ root: dir });
    assert.equal(sel.kind, "one"); // not a "matches both" notice
    assert.equal(adapterOf(sel).name, "claude-code");
  } finally {
    cleanupTmpDir(dir);
  }
});

// 🔴 BOTH SYMLINK DIRECTIONS, because a draft of the mirror-collapse read the
// direction as intent and silently reversed one of them. A repository whose
// `CLAUDE.md` is a link to `AGENTS.md` was resolved to the AGENTS-reading
// harness, and the audit then went looking for that harness's surfaces —
// `.claude/skills` vanished from a repo that has them. The link is a BRIDGE an
// AGENTS-first repository adds so Claude Code works, so its direction is not a
// statement about which harness was meant; the collapse breaks the tie by
// registry order either way. These two cases are what pins that down.
for (const [name, link, target] of [
  ["AGENTS.md -> CLAUDE.md", "AGENTS.md", "CLAUDE.md"],
  ["CLAUDE.md -> AGENTS.md", "CLAUDE.md", "AGENTS.md"],
] as const) {
  test(`resolveHarnessSelection: a SYMLINK mirror (${name}) collapses to Claude Code`, () => {
    const dir = makeTmpDir();
    try {
      writeFileSync(join(dir, target), "# shared rules\n");
      symlinkSync(join(dir, target), join(dir, link));
      const sel = resolveHarnessSelection({ root: dir });
      assert.equal(sel.kind, "one"); // not a "matches both" notice
      assert.equal(adapterOf(sel).name, "claude-code");
    } finally {
      cleanupTmpDir(dir);
    }
  });
}

// resolveHarnessAdapters — the FULL fan-out set (unlike resolveHarnessSelection's
// single pick): an install writes the same artifact into EVERY enabled harness.
test("resolveHarnessAdapters: config harness list → ALL of them (the fan-out)", () => {
  const dir = makeTmpDir();
  try {
    const adapters = resolveHarnessAdapters({
      root: dir,
      configHarness: ["claude", "codex"],
    });
    assert.deepEqual(namesOf(adapters), ["claude-code", "codex"]);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessAdapters: --harness flag → just that one (explicit override is singular)", () => {
  const dir = makeTmpDir();
  try {
    const adapters = resolveHarnessAdapters({
      root: dir,
      flag: "codex",
      configHarness: ["claude", "codex"],
    });
    assert.deepEqual(namesOf(adapters), ["codex"]);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessAdapters: no config → the harness of the repo's own files", () => {
  const dir = makeTmpDir();
  try {
    const agentsReader = harnessOf("AGENTS.md");
    put(dir, agentsReader.layout.manifestPath, "");
    writeFileSync(join(dir, "AGENTS.md"), "# x\n");
    assert.deepEqual(namesOf(resolveHarnessAdapters({ root: dir })), [
      agentsReader.name,
    ]);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessAdapters: an AGENTS.md-only repo passes needs-choice on, so an install writes nothing", () => {
  const dir = makeTmpDir();
  try {
    writeFileSync(join(dir, "AGENTS.md"), "# x\n");
    const set = needsChoiceOf(resolveHarnessAdapters({ root: dir }));
    // Guards: hook install never fans out to a harness a shared file merely suggests (#1025 P0).
    assert.equal(set.reason, "shared-only");
  } finally {
    cleanupTmpDir(dir);
  }
});

test("resolveHarnessAdapters: de-dupes an alias + its canonical (claude + claude-code → one)", () => {
  const dir = makeTmpDir();
  try {
    const adapters = resolveHarnessAdapters({
      root: dir,
      configHarness: ["claude", "claude-code", "codex"],
    });
    assert.deepEqual(namesOf(adapters), ["claude-code", "codex"]);
  } finally {
    cleanupTmpDir(dir);
  }
});
