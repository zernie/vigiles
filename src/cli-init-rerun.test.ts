/**
 * Re-running `vigiles init` on a repo that ALREADY uses vigiles (#338) — through
 * the REAL built CLI, in a scratch repo, the way the reporter ran it.
 *
 * The defect, measured on 33.3.0: re-running `init` only to pick up the new
 * skill links also created a CI workflow, wrote nine rules at `error` plus a
 * `harnesses` block into `.vigilesrc.json`, scaffolded `vigiles.harness.mjs` and
 * `.vigiles/schema.json`, wrote specs for hand-written skills, and rewrote the
 * devDependency pin `^33.3.0` to `^33`. Every one of those had to be reverted by
 * hand.
 *
 * The contract now: on an adopted repo a bare `init` adds only what is missing
 * and is safe and local (the skill links, a missing devDependency), writes
 * nothing else, and prints what a full setup would add and the flag that does
 * it. A brand-new repo keeps the full setup.
 *
 * No network and no global install: HOME is a scratch dir and PATH holds only
 * `node`, so a Claude Code plugin step (if reached) reports "not installed".
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";

import { SHIPPED_SKILLS, STARTER_HARNESS_NAMES } from "./setup-plan.js";
import { getAdapter } from "./adapter-registry.js";
import { skillsHome } from "./core/layout.js";

const CLI = resolve(import.meta.dirname, "..", "dist", "cli.js");

const CC = "claude";

/** The Claude Code skills home, read off the layout. */
function ccSkillsHome(): string {
  const adapter = getAdapter(CC);
  const home = adapter === undefined ? null : skillsHome(adapter.layout);
  assert.ok(home !== null);
  return home;
}

interface Scratch {
  readonly root: string;
  readonly home: string;
  readonly bin: string;
}

function withScratch(fn: (s: Scratch) => void): void {
  const s: Scratch = {
    root: mkdtempSync(join(tmpdir(), "vigiles-init-rerun-")),
    home: mkdtempSync(join(tmpdir(), "vigiles-init-rerun-home-")),
    bin: mkdtempSync(join(tmpdir(), "vigiles-init-rerun-bin-")),
  };
  symlinkSync(process.execPath, join(s.bin, "node"));
  try {
    fn(s);
  } finally {
    [s.root, s.home, s.bin].forEach((d) => {
      rmSync(d, { recursive: true, force: true });
    });
  }
}

/** Run the built `init` with `args`, headless (no TTY, CI set). */
function init(s: Scratch, args: readonly string[] = []): string {
  return execFileSync(
    process.execPath,
    // `--no-install`: the package manager never runs here, so no network.
    [CLI, "init", `--harness=${CC}`, "--no-install", ...args],
    {
      cwd: s.root,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 120000,
      env: { ...process.env, HOME: s.home, PATH: s.bin, CI: "1" },
    },
  );
}

const ADOPTED_CONFIG = `${JSON.stringify({ maxRules: 200 }, null, 2)}\n`;

/**
 * The reporter's repo, reduced: vigiles pinned and installed, its own
 * `.vigilesrc.json`, a hand-written CLAUDE.md and a hand-written skill, no CI
 * workflow of vigiles's.
 */
function adoptedRepo(
  root: string,
  devDependencies: Readonly<Record<string, string>> = { vigiles: "^33.3.0" },
): void {
  mkdirSync(join(root, ".git"));
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "consumer", devDependencies }, null, 2)}\n`,
  );
  const pkg = join(root, "node_modules", "vigiles");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "vigiles" }));
  SHIPPED_SKILLS.forEach((name) => {
    mkdirSync(join(pkg, "skills", name), { recursive: true });
    writeFileSync(
      join(pkg, "skills", name, "SKILL.md"),
      `---\nname: ${name}\n---\n`,
    );
  });
  writeFileSync(join(root, ".vigilesrc.json"), ADOPTED_CONFIG);
  writeFileSync(join(root, "CLAUDE.md"), "# Project\n\nHand-written.\n");
  const mine = join(root, ccSkillsHome(), "mine");
  mkdirSync(mine, { recursive: true });
  writeFileSync(
    join(mine, "SKILL.md"),
    "---\nname: mine\ndescription: Hand-written on purpose.\n---\nBody.\n",
  );
}

/** A top-level field of a repo JSON file. */
function jsonField(root: string, rel: string, key: string): unknown {
  const parsed: unknown = JSON.parse(read(root, rel));
  assert.ok(typeof parsed === "object" && parsed !== null, rel);
  return Object.entries(parsed).find(([k]) => k === key)?.[1];
}

/** The bytes of a repo file. */
function read(root: string, rel: string): string {
  return readFileSync(join(root, rel), "utf-8");
}

test("adopted repo: a bare re-run links the skills and writes nothing else", () => {
  withScratch((s) => {
    adoptedRepo(s.root);
    const pkgBefore = read(s.root, "package.json");
    const out = init(s);

    // What it SHOULD do: the skill links.
    SHIPPED_SKILLS.forEach((name) => {
      assert.ok(
        lstatSync(join(s.root, ccSkillsHome(), name)).isSymbolicLink(),
        `${name} linked\n${out}`,
      );
    });
    // Everything #338 had to revert by hand.
    assert.equal(
      existsSync(join(s.root, ".github", "workflows", "vigiles.yml")),
      false,
      `no CI workflow\n${out}`,
    );
    assert.equal(read(s.root, ".vigilesrc.json"), ADOPTED_CONFIG, "config");
    assert.equal(
      STARTER_HARNESS_NAMES.some((n) => existsSync(join(s.root, n))),
      false,
    );
    assert.equal(existsSync(join(s.root, ".vigiles")), false, "no schema");
    assert.equal(existsSync(join(s.root, "CLAUDE.md.spec.ts")), false);
    assert.equal(
      existsSync(join(s.root, ccSkillsHome(), "mine", "SKILL.md.spec.ts")),
      false,
      "no spec for a hand-written skill",
    );
    assert.equal(read(s.root, "package.json"), pkgBefore, "pin untouched");
    // And it says what a full setup would add, and how to ask for it.
    assert.match(out, /init --full/);
    assert.match(out, /\.github\/workflows\/vigiles\.yml/);
    assert.match(out, /"extends": "vigiles:recommended"/);
  });
});

test("adopted repo with no vigiles devDependency: the re-run adds it, at the running major", () => {
  withScratch((s) => {
    adoptedRepo(s.root, {});
    init(s);
    const dev = jsonField(s.root, "package.json", "devDependencies");
    // `latest` only for an unreleased build (version 0.0.0-…), as in this repo.
    assert.match(JSON.stringify(dev), /"vigiles":"(\^\d+|latest)"/);
  });
});

test("adopted repo + --full: the full setup runs, keeping the user's own keys", () => {
  withScratch((s) => {
    adoptedRepo(s.root);
    init(s, ["--full", "--no-plugin"]);
    assert.ok(
      existsSync(join(s.root, ".github", "workflows", "vigiles.yml")),
      "the full setup wires CI",
    );
    assert.equal(
      jsonField(s.root, ".vigilesrc.json", "extends"),
      "vigiles:recommended",
    );
    assert.equal(
      jsonField(s.root, ".vigilesrc.json", "maxRules"),
      200,
      "the user's key is kept",
    );
  });
});

test("brand-new repo: a bare init is still the full setup, extending the preset", () => {
  withScratch((s) => {
    mkdirSync(join(s.root, ".git"));
    writeFileSync(
      join(s.root, "package.json"),
      JSON.stringify({ name: "fresh" }),
    );
    init(s, ["--no-plugin"]);
    // The generated workflow carries no version pin: the Action runs the
    // vigiles package.json declares, so there is one pin, not two.
    assert.doesNotMatch(
      read(s.root, ".github/workflows/vigiles.yml"),
      /^\s*version:/m,
    );
    assert.equal(
      jsonField(s.root, ".vigilesrc.json", "extends"),
      "vigiles:recommended",
    );
    assert.equal(
      jsonField(s.root, ".vigilesrc.json", "rules"),
      undefined,
      "no per-rule lines",
    );
  });
});

test("#1159: a repo whose .vigilesrc.json holds only audit's remembered no gets the full setup, keeping the answer", () => {
  withScratch((s) => {
    mkdirSync(join(s.root, ".git"));
    writeFileSync(
      join(s.root, "package.json"),
      JSON.stringify({ name: "fresh" }),
    );
    writeFileSync(
      join(s.root, ".vigilesrc.json"),
      `${JSON.stringify({ audit: { measure: false } }, null, 2)}\n`,
    );
    const out = init(s, ["--no-plugin"]);
    // Guards: #1159 audit's remembered no read as "already set up", so init wired no CI.
    assert.ok(
      existsSync(join(s.root, ".github", "workflows", "vigiles.yml")),
      `the full setup wires CI\n${out}`,
    );
    assert.equal(
      jsonField(s.root, ".vigilesrc.json", "extends"),
      "vigiles:recommended",
    );
    assert.deepEqual(jsonField(s.root, ".vigilesrc.json", "audit"), {
      measure: false,
    });
  });
});

test("new repo: bare init adopts every hand-written instruction file, nested ones too, so its first lint has no spec finding", () => {
  withScratch((s) => {
    mkdirSync(join(s.root, ".git"));
    writeFileSync(join(s.root, "CLAUDE.md"), "# Project\n\nHand-written.\n");
    mkdirSync(join(s.root, "pkg"));
    writeFileSync(join(s.root, "pkg", "CLAUDE.md"), "# Pkg\n\nNested.\n");
    const out = init(s, ["--no-plugin"]);
    assert.ok(existsSync(join(s.root, "CLAUDE.md.spec.ts")), out);
    assert.ok(existsSync(join(s.root, "pkg", "CLAUDE.md.spec.ts")), out);
    const lint = execFileSync(process.execPath, [CLI, "lint"], {
      cwd: s.root,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 120000,
      env: { ...process.env, HOME: s.home, PATH: s.bin, CI: "1" },
    });
    assert.doesNotMatch(lint, /\[require-instructions-spec\]/);
  });
});

/**
 * `lint` in the scratch repo: the files it asks a spec for. Under
 * `vigiles:recommended` each one is an error, so `lint` must exit 2 exactly
 * when there is one and 0 otherwise.
 */
function lintSpecFindings(
  s: Scratch,
  args: readonly string[] = [],
): readonly string[] {
  const r = spawnSync(process.execPath, [CLI, "lint", ...args], {
    cwd: s.root,
    encoding: "utf-8",
    timeout: 120000,
    env: { ...process.env, HOME: s.home, PATH: s.bin, CI: "1" },
  });
  const found = [
    ...r.stdout.matchAll(
      /\[require-instructions-spec\] No spec file found for "([^"]+)"/g,
    ),
  ]
    .map((m) => m[1])
    .sort((a, b) => a.localeCompare(b));
  assert.equal(r.status, found.length > 0 ? 2 : 0, r.stdout + r.stderr);
  return found;
}

/** The `*.spec.ts` files under `root`, repo-relative and sorted. */
function specsUnder(root: string, dir = ""): readonly string[] {
  return readdirSync(join(root, dir), { withFileTypes: true })
    .flatMap((e) => {
      const rel = dir === "" ? e.name : `${dir}/${e.name}`;
      if (e.isDirectory()) {
        return [".git", "node_modules", ".vigiles"].includes(e.name)
          ? []
          : specsUnder(root, rel);
      }
      return e.name.endsWith(".spec.ts") ? [rel] : [];
    })
    .sort((a, b) => a.localeCompare(b));
}

const POINTER = "@AGENTS.md\n";

/** Opt the scratch repo into the spec demand as `init` does (#766: off by default). */
function optIn(s: Scratch): void {
  writeFileSync(
    join(s.root, ".vigilesrc.json"),
    '{ "extends": "vigiles:recommended" }\n',
  );
}

test("#765: `@AGENTS.md` redirects, root and nested, owe no spec — init adopts only their targets and the first lint is clean", () => {
  withScratch((s) => {
    mkdirSync(join(s.root, ".git"));
    writeFileSync(join(s.root, "CLAUDE.md"), POINTER);
    writeFileSync(join(s.root, "AGENTS.md"), "# Root\n\nRun tests.\n");
    for (const p of ["a", "b"]) {
      mkdirSync(join(s.root, "packages", p), { recursive: true });
      // Byte-identical across packages on purpose: the dedupe merged them.
      writeFileSync(join(s.root, "packages", p, "CLAUDE.md"), POINTER);
      writeFileSync(
        join(s.root, "packages", p, "AGENTS.md"),
        "# Pkg\n\nPkg tests.\n",
      );
    }
    const owed = ["AGENTS.md", "packages/a/AGENTS.md", "packages/b/AGENTS.md"];
    // Guards: zero-config lint asks no file for a spec (#766).
    assert.deepEqual(lintSpecFindings(s), []);
    // Guards: opted in, the rule fires on exactly the real files, never a pointer.
    optIn(s);
    assert.deepEqual(lintSpecFindings(s), owed);
    // Back to the bug report's first-run state: no config written yet.
    rmSync(join(s.root, ".vigilesrc.json"));
    const out = init(s, ["--no-plugin"]);
    // Guards: init adopts exactly what lint asked for — no pointer, no target missed.
    assert.deepEqual(
      specsUnder(s.root),
      owed.map((f) => `${f}.spec.ts`),
      out,
    );
    // Guards: no spec was compiled over the root pointer.
    assert.equal(readFileSync(join(s.root, "CLAUDE.md"), "utf-8"), POINTER);
    assert.deepEqual(lintSpecFindings(s), []);
  });
});

test("#765: byte-identical hand-written files in two packages are two files — init adopts both", () => {
  withScratch((s) => {
    mkdirSync(join(s.root, ".git"));
    writeFileSync(join(s.root, "CLAUDE.md"), "# Project\n\nHand-written.\n");
    for (const p of ["a", "b"]) {
      mkdirSync(join(s.root, "packages", p), { recursive: true });
      writeFileSync(
        join(s.root, "packages", p, "CLAUDE.md"),
        "# Pkg\n\nSame text.\n",
      );
    }
    const out = init(s, ["--no-plugin"]);
    assert.deepEqual(
      specsUnder(s.root),
      [
        "CLAUDE.md.spec.ts",
        "packages/a/CLAUDE.md.spec.ts",
        "packages/b/CLAUDE.md.spec.ts",
      ],
      out,
    );
    assert.deepEqual(lintSpecFindings(s), []);
  });
});

test("#765: a pointer at a skill is not a redirect — a skill owes no instructions spec, so the pointer keeps the demand", () => {
  withScratch((s) => {
    mkdirSync(join(s.root, ".git"));
    mkdirSync(join(s.root, "skills", "foo"), { recursive: true });
    writeFileSync(join(s.root, "CLAUDE.md"), "@skills/foo/SKILL.md\n");
    writeFileSync(
      join(s.root, "skills", "foo", "SKILL.md"),
      "---\nname: foo\ndescription: Use when foo.\n---\n\nNever force-push.\n",
    );
    optIn(s);
    // Guards: lint walks the skill, yet nothing carries the obligation there.
    assert.deepEqual(lintSpecFindings(s), ["CLAUDE.md"]);
  });
});

test("#765: `lint <file>` judges a pointer by the whole repo, as plain `lint` does", () => {
  withScratch((s) => {
    mkdirSync(join(s.root, ".git"));
    writeFileSync(join(s.root, "CLAUDE.md"), POINTER);
    writeFileSync(join(s.root, "AGENTS.md"), "# Root\n\nRun tests.\n");
    optIn(s);
    // Guards: a pre-commit call naming only the pointer gets the same verdict.
    assert.deepEqual(lintSpecFindings(s, ["CLAUDE.md"]), []);
    assert.deepEqual(lintSpecFindings(s), ["AGENTS.md"]);
  });
});
