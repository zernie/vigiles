/**
 * The `lint` output contract, from four adopter reports (#181, #182, #183, #185).
 *
 * They arrived as separate issues and share one root: what `lint` REPORTS could
 * not be trusted as a complete, tierable, machine-readable account of the run.
 * Nested bundles were scored by nobody and announced by nobody; two findings fed
 * the exit code with no rule id to address them; the log and the JSON gave
 * different totals with nothing explaining the gap; and getting both artefacts
 * meant scanning the repo twice.
 *
 * 🔴 EVERY CASE HAS BOTH HALVES — it fires on the defect AND stays silent next
 * door. A reporting gate whose success looks like silence cannot be noticed
 * broken.
 *
 * Driven through the REAL built CLI: every one of these is about what the
 * command PRINTS, WRITES or RETURNS, which no unit test of the detectors sees.
 */
import { test, beforeEach, afterEach, afterAll } from "vitest";
import assert from "node:assert/strict";
import {
  writeFileSync,
  mkdirSync,
  readFileSync,
  existsSync,
  rmSync,
  readdirSync,
  cpSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { z } from "zod";

import { makeTmpDir, cleanupTmpDir, humanCliEnv } from "./core/test-utils.js";
import { RULES } from "./rules/index.js";
import { runCliInProcess } from "./host/cli-in-process.io.js";
import { adapterForInstructionFile } from "./adapter-registry.js";

/** The human log's summary line: findings, errors, warnings. */
const SUMMARY = /(\d+) finding\(s\): (\d+) error, (\d+) warning/;

const CLI = resolve(import.meta.dirname, "..", "dist", "cli.js");

let dir: string;

/** `humanCliEnv` as an overlay: the keys it drops, unset. */
const humanOverlay = () =>
  Object.fromEntries(
    Object.keys(process.env)
      .filter((k) => !(k in humanCliEnv(process.env)))
      .map((k) => [k, undefined]),
  );

/**
 * Run the CLI. `lint` with no extra env runs in this process
 * (`runCliInProcess`): one Node start per file, not per case. Everything else
 * spawns the real bin: `compile` (the spec host it starts would outlive the
 * run), a run with `extraEnv` (`ci-info` reads the env once, at import), and
 * `lintJson` below, which keeps a spawned `lint` in this file.
 */
async function run(
  args: string[],
  cwd = dir,
  extraEnv: Readonly<Record<string, string>> = {},
): Promise<{ code: number; out: string }> {
  if (args[0] === "lint" && Object.keys(extraEnv).length === 0) {
    const r = await runCliInProcess(args, { cwd, env: humanOverlay() });
    return { code: r.exitCode, out: `${r.stdout}${r.stderr}` };
  }
  try {
    const out = execFileSync("node", [CLI, ...args], {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...humanCliEnv(process.env), ...extraEnv },
    });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return {
      code: err.status ?? 1,
      out: `${err.stdout ?? ""}${err.stderr ?? ""}`,
    };
  }
}

/** A skill whose description is deliberately over the 500-char budget. */
function skill(root: string, name: string, long: boolean): void {
  const d = join(root, "skills", name);
  mkdirSync(d, { recursive: true });
  const desc = long
    ? "Use this when you need to do the thing and also the other thing in a very specific situation. ".repeat(
        7,
      )
    : "Short and fine.";
  writeFileSync(
    join(d, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${desc}\n---\n\nBody.\n`,
  );
}

/** A nested plugin bundle with its own manifest and skills. */
function bundle(root: string, name: string, long: boolean): void {
  const b = join(root, "plugins", name);
  mkdirSync(join(b, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(b, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name, version: "0.0.0" }),
  );
  skill(b, `${name}-skill`, long);
}

/**
 * These repos are plugins of the harness that reads `CLAUDE.md`; its empty
 * settings file says so, since `lint` never guesses a harness from generic
 * plugin dirs (#1025).
 */
function ownSettings(root: string): void {
  const settings = adapterForInstructionFile("CLAUDE.md")?.layout.settingsPath;
  assert.ok(settings);
  mkdirSync(join(root, settings, ".."), { recursive: true });
  writeFileSync(join(root, settings), "{}\n");
}

beforeEach(() => {
  dir = makeTmpDir();
  ownSettings(dir);
  writeFileSync(
    join(dir, ".testbudrc.json"),
    JSON.stringify({ rules: { "skill-description-budget": "warn" } }),
  );
});
afterEach(() => {
  cleanupTmpDir(dir);
});

// --- #185: nested bundles ------------------------------------------------

test("nested bundles are ANNOUNCED when they are not scored (#185)", async () => {
  // The defect was silence, not scope: the counters looked complete while whole
  // surfaces were never read, so a repo reads green-with-N while more skills
  // carry the same defect.
  skill(dir, "root-a", true);
  bundle(dir, "alpha", true);

  const r = await run(["lint", "."]);
  assert.match(r.out, /nested bundle\(s\) discovered but NOT scored/);
  assert.match(r.out, /plugins\/alpha/);
});

test("--bundles=all scores them, and the count reaches ground truth", async () => {
  skill(dir, "root-a", true);
  skill(dir, "root-b", true);
  bundle(dir, "alpha", true);
  bundle(dir, "beta", true);

  const over = async (args: string[]) =>
    ((await run(args)).out.match(/budget 500/g) ?? []).length;
  const rootOnly = await over(["lint", "."]);
  const all = await over(["lint", ".", "--bundles=all"]);

  assert.equal(rootOnly, 2, "root run sees only the root bundle's skills");
  assert.equal(all, 4, "every over-budget skill in the repo is scored");
});

test("a repo with NO nested bundle says nothing about bundles", async () => {
  // The other half: the announcement must not become permanent noise on the
  // ordinary single-bundle repo, which is most of them.
  skill(dir, "root-a", true);
  const r = await run(["lint", "."]);
  assert.equal(r.out.includes("nested bundle"), false);
});

// --- #181: tierable orphan / duplicate findings ---------------------------

test("orphan-docs honours its severity: error exits 2 like every error, warn 0 (#181)", async () => {
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(
    join(dir, "docs", "orphan.md"),
    "# Orphan\n\nNothing links here.\n",
  );
  skill(dir, "demo", false);

  const cfg = (rules: Record<string, unknown>): void => {
    writeFileSync(
      join(dir, ".testbudrc.json"),
      JSON.stringify({ orphans: { include: ["docs/**/*.md"] }, rules }),
    );
  };

  cfg({ "orphan-docs": "error" });
  // Guards: an orphan at error exits 2, the code every other lint error uses.
  assert.equal(
    (await run(["lint", "."])).code,
    2,
    "error blocks with the lint-error code",
  );

  cfg({ "orphan-docs": "warn" });
  const warned = await run(["lint", "."]);
  assert.equal(warned.code, 0, "warn reports without failing the build");
  assert.match(warned.out, /orphan/i, "…and it is still REPORTED, not hidden");

  cfg({ "orphan-docs": false });
  assert.equal((await run(["lint", "."])).code, 0, "off skips the check");
});

// --- #183: one total, and the JSON agrees --------------------------------

test("the run ends with a total, and --json carries the same numbers (#183)", async () => {
  skill(dir, "root-a", true);
  skill(dir, "root-b", true);

  const human = await run(["lint", "."]);
  const m = SUMMARY.exec(human.out);
  assert.ok(m, "the human-readable run states a total");

  const parsed = JSON.parse((await run(["lint", ".", "--json"])).out) as {
    totals: { findings: number; errors: number; warnings: number };
  };
  assert.equal(
    Number(m[1]),
    parsed.totals.findings,
    "the log and the JSON cannot disagree — they read one computed total",
  );
  assert.equal(Number(m[2]), parsed.totals.errors);
  assert.equal(Number(m[3]), parsed.totals.warnings);
});

test("the total counts findings, not output lines", async () => {
  // The gap that made two right numbers look wrong: some checks print one line
  // per finding, others one line carrying a count. 19 + 34 + 35 findings showed
  // as 21 `⚠` lines on the reporter's repo.
  skill(dir, "a", true);
  skill(dir, "b", true);
  skill(dir, "c", true);
  const out = (await run(["lint", "."])).out;
  const warnLines = (out.match(/⚠/g) ?? []).length;
  const total = Number(/(\d+) finding\(s\)/.exec(out)?.[1] ?? "0");
  assert.ok(total > 0);
  assert.notEqual(
    total,
    warnLines,
    "if these ever match by construction the test proves nothing — the point is that the total is computed, not counted",
  );
});

// --- #767: the summary counts the finding lines it printed -----------------

/** Lines whose first visible character is `glyph` — what a reader counts. */
function glyphLines(out: string, glyph: "✗" | "⚠"): number {
  return out.split("\n").filter((l) => l.trimStart().startsWith(glyph)).length;
}

/** A rule's id, read off the rule set by its detector (and surface). */
function ruleId(detector: string, surface?: string): string {
  const rule = RULES.find(
    (r) =>
      r.detector === detector &&
      (surface === undefined || r.surface.some((x: string) => x === surface)),
  );
  assert.ok(rule, detector);
  return rule.id;
}

/**
 * Mixed findings, every one on its own line: two hand-written instruction files
 * with `require-instructions-spec` at "error" and one skill over its
 * description budget at "warn". The rules whose single line carries a count
 * (untested, lethal-trifecta) are off, so lines and findings are one-to-one.
 */
function mixedFixture(): void {
  writeFileSync(
    join(dir, ".testbudrc.json"),
    JSON.stringify({
      rules: {
        [ruleId("spec-presence (cli)", "instruction")]: "error",
        [ruleId("findDescriptionBudgetIssues")]: "warn",
        [ruleId("findUntestedSurfaces", "skill")]: false,
        [ruleId("lethalTrifectaIssues")]: false,
      },
    }),
  );
  writeFileSync(join(dir, "CLAUDE.md"), "# Project\n\nUse pnpm.\n");
  mkdirSync(join(dir, "pkg"), { recursive: true });
  writeFileSync(join(dir, "pkg", "AGENTS.md"), "# Pkg\n\nRules.\n");
  skill(dir, "long", true);
}

test("every ✗ line is an error and every ⚠ line a warning in the summary (#767)", async () => {
  mixedFixture();
  const r = await run(["lint", "."]);
  const m = SUMMARY.exec(r.out);
  assert.ok(m, r.out);
  const errors = glyphLines(r.out, "✗");
  const warnings = glyphLines(r.out, "⚠");
  // Guards: the fixture really is mixed — both kinds printed.
  assert.ok(errors > 0 && warnings > 0, r.out);
  // Guards: twelve `✗` lines summed as "1 error" and printed `⚠` lines summed
  // as "0 warning" — the summary is the printed lines, not a side counter.
  assert.equal(Number(m[2]), errors, r.out);
  assert.equal(Number(m[3]), warnings, r.out);
  assert.equal(Number(m[1]), errors + warnings);
  // Guards: the exit code still reads the errors (unchanged semantics).
  assert.equal(r.code, 2);
});

test("--json counts its own findings list, and matches the log (#767)", async () => {
  mixedFixture();
  const human = (await run(["lint", "."])).out;
  const finding = z.object({
    rule: z.string(),
    kind: z.enum(["error", "warning", "unchecked"]),
    message: z.string(),
    count: z.number().int().positive(),
  });
  const parsed = z
    .object({
      findings: z.array(finding),
      totals: z.object({
        findings: z.number(),
        errors: z.number(),
        warnings: z.number(),
        unchecked: z.number(),
      }),
    })
    .parse(JSON.parse((await run(["lint", ".", "--json"])).out));
  const sum = (kind: string): number =>
    parsed.findings
      .filter((f) => f.kind === kind)
      .reduce((n, f) => n + f.count, 0);
  // Guards: the JSON totals are its findings list, folded.
  assert.equal(parsed.totals.errors, sum("error"));
  assert.equal(parsed.totals.warnings, sum("warning"));
  assert.equal(parsed.totals.findings, sum("error") + sum("warning"));
  // Guards: a silent run records what the printed run shows.
  assert.equal(parsed.totals.errors, glyphLines(human, "✗"));
  assert.equal(parsed.totals.warnings, glyphLines(human, "⚠"));
});

test("a hand-written file is one info line and never 'intact' (#767)", async () => {
  writeFileSync(join(dir, "CLAUDE.md"), "# Project\n\nUse pnpm.\n");
  mkdirSync(join(dir, "pkg"), { recursive: true });
  writeFileSync(join(dir, "pkg", "AGENTS.md"), "# Pkg\n\nRules.\n");
  const out = (await run(["lint", "."])).out;
  // Guards: no per-file "no hash" line — one line carries the count.
  assert.doesNotMatch(out, /CLAUDE\.md — no testbud hash/);
  assert.match(out, /\b2 hand-written instruction file\(s\)/);
  // Guards: integrity says nothing is compiled rather than listing and
  // vouching for files that carry no hash.
  assert.doesNotMatch(out, /All compiled files intact/);
  assert.doesNotMatch(out, /✓ CLAUDE\.md/);
  // Guards: no `✗`/`⚠` on a clean run (nothing counted, nothing marked).
  assert.equal(glyphLines(out, "✗") + glyphLines(out, "⚠"), 0, out);
});

/**
 * The compiled pair, built once per file and copied into each test's repo:
 * a `compile` spawns the CLI and its spec host, ~3 s a run, and the pair does
 * not depend on the repo it lands in (the stamp is a hash of the bytes).
 */
let template: string | undefined;
async function compiledTemplate(): Promise<string> {
  if (template !== undefined) return template;
  const t = makeTmpDir();
  ownSettings(t);
  const specEntry = join(dirname(CLI), "core", "spec.js");
  writeFileSync(
    join(t, "CLAUDE.md.spec.ts"),
    `import { instructionFile, guidance } from ${JSON.stringify(specEntry)};\n` +
      `export default instructionFile({ rules: { a: guidance("Be brief.") } });\n`,
  );
  const made = await run(["compile", "CLAUDE.md.spec.ts"], t);
  assert.equal(made.code, 0, made.out);
  template = t;
  return t;
}
afterAll(() => {
  if (template !== undefined) cleanupTmpDir(template);
});

/** A compiled CLAUDE.md with its spec beside it, under `rules`. */
async function compiledFixture(
  rules: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const t = await compiledTemplate();
  for (const f of ["CLAUDE.md.spec.ts", "CLAUDE.md"])
    cpSync(join(t, f), join(dir, f));
  writeFileSync(join(dir, ".testbudrc.json"), JSON.stringify({ rules }));
}

/** Append a line to the compiled CLAUDE.md: a hand edit under its stamp. */
function editByHand(): void {
  writeFileSync(
    join(dir, "CLAUDE.md"),
    readFileSync(join(dir, "CLAUDE.md"), "utf-8") + "\nEdited by hand.\n",
  );
}

const LintJson = z.object({
  findings: z.array(
    z.object({
      rule: z.string(),
      kind: z.enum(["error", "warning", "unchecked"]),
      count: z.number(),
    }),
  ),
  fatal: z.array(z.object({ message: z.string() })),
  totals: z.object({
    findings: z.number(),
    errors: z.number(),
    fatal: z.number(),
  }),
});

/** A run with its two streams kept apart: the JSON is stdout alone. */
function runStreams(args: readonly string[]): {
  code: number;
  stdout: string;
  stderr: string;
} {
  const r = spawnSync("node", [CLI, ...args], {
    cwd: dir,
    encoding: "utf-8",
    env: humanCliEnv(process.env),
  });
  return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
}

/** A `lint --json` run: its exit code, parsed report and stderr. */
function lintJson(
  args: readonly string[] = ["."],
): { code: number; stderr: string } & z.infer<typeof LintJson> {
  const r = runStreams(["lint", ...args, "--json"]);
  return {
    code: r.code,
    stderr: r.stderr,
    ...LintJson.parse(JSON.parse(r.stdout)),
  };
}

// Spawned (`lintJson`): the retired key's line is printed once per process.
test("a hand edit is fatal at every setting, and a retired key only warns", async () => {
  const verdicts: ReturnType<typeof lintJson>[] = [];
  for (const level of ["off", "warn", "error"] as const) {
    // A config written for the old `integrity` rule.
    await compiledFixture({ integrity: level });
    editByHand();
    verdicts.push(lintJson());
  }
  verdicts.forEach((json) => {
    // Guards: no setting lowers a hand edit — it exits 2, as a fatal result
    // that is not a finding and names no rule.
    assert.equal(json.code, 2, json.stderr);
    assert.equal(json.totals.fatal, 1);
    assert.equal(json.totals.findings, 0);
    // Guards: the old key is ONE stderr line, not a schema error or a crash.
    assert.equal(json.stderr.trim().split("\n").length, 1, json.stderr);
    assert.match(json.stderr, /"integrity"/);
  });
});

test("an intact compiled file is the ONE ✓, and nothing is fatal", async () => {
  await compiledFixture();
  const clean = await run(["lint", "."]);
  // Guards: a file actually checked gets its ✓, and nothing is counted.
  assert.match(clean.out, /✓ CLAUDE\.md/);
  assert.equal(clean.code, 0, clean.out);
  assert.equal(lintJson().totals.fatal, 0);
});

test("a repo with no stamped file prints no ✓ at all", async () => {
  writeFileSync(join(dir, "CLAUDE.md"), "# Project\n\nUse pnpm.\n");
  const out = (await run(["lint", "."])).out;
  // Guards: ✓ means "checked and passed"; nothing here was checked.
  assert.doesNotMatch(out, /✓ CLAUDE\.md/);
});

test("a path argument that does not exist is fatal, not a finding", () => {
  const json = lintJson(["missing.md"]);
  // Guards: a typo'd path never exits clean, whatever the rules say.
  assert.equal(json.code, 2);
  assert.equal(json.totals.fatal, 1);
  assert.equal(json.totals.findings, 0);
});

// --- #182: one pass, both artefacts --------------------------------------

test("--json-out writes JSON while stdout stays human-readable (#182)", async () => {
  skill(dir, "root-a", true);
  const dest = join(dir, "out", "lint.json");

  const r = await run(["lint", ".", `--json-out=${dest}`]);

  assert.match(r.out, /finding\(s\)/, "stdout is still the human-readable run");
  assert.equal(existsSync(dest), true, "and the JSON landed on disk");
  const parsed = JSON.parse(readFileSync(dest, "utf-8")) as {
    totals: { findings: number };
  };
  assert.ok(parsed.totals.findings > 0, "the file is the real report");
});

test("--json still replaces stdout, unchanged", async () => {
  // The new flag must not alter the old one's contract.
  skill(dir, "root-a", true);
  const out = (await run(["lint", ".", "--json"])).out;
  assert.doesNotMatch(out, /finding\(s\):/);
  JSON.parse(out); // throws if stdout is not pure JSON
});

// --- #173 (residual): a committed artifact whose refs went dead -----------

test("lint catches a committed artifact whose spec refs died (#173 residual)", async () => {
  // The half deleting the write-on-error did not close. An artifact committed
  // while its refs were live stays hash-valid forever; delete the target and
  // `compile` errors while `lint` said "✓ hash valid — All compiled files
  // intact" and exited 0. A hash is an integrity claim, not a reference claim.
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "f", version: "0.0.0", scripts: {} }),
  );
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, "docs", "guide.md"), "# Guide\n");
  const specEntry = resolve(
    import.meta.dirname,
    "..",
    "dist",
    "core",
    "spec.js",
  );
  writeFileSync(
    join(dir, "CLAUDE.md.spec.ts"),
    `import { instructionFile, file } from ${JSON.stringify(specEntry)};\n` +
      `export default instructionFile({\n` +
      `  sections: { Overview: \`x\`, Routing: [file("docs/guide.md")] },\n` +
      `  rules: {},\n` +
      `});\n`,
  );

  assert.equal(
    (await run(["compile", "CLAUDE.md.spec.ts"])).code,
    0,
    "compiles clean",
  );
  assert.equal(
    (await run(["lint", "."])).code,
    0,
    "and lints clean while the ref lives",
  );

  // The reference dies AFTER the artifact was committed.
  rmSync(join(dir, "docs", "guide.md"));

  const after = await run(["lint", "."]);
  assert.equal(after.code, 2, "a dead ref fails the gate");
  assert.match(after.out, /docs\/guide\.md/, "…and names the reference");
});

test("spec-refs is tierable, and silent when every ref is alive", async () => {
  // Both halves: it must not fire on a healthy repo, and `warn` must report
  // without failing — the property #181 was filed about, applied to a new rule
  // so it does not repeat the untierable mistake.
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "f", version: "0.0.0", scripts: {} }),
  );
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, "docs", "guide.md"), "# Guide\n");
  const specEntry = resolve(
    import.meta.dirname,
    "..",
    "dist",
    "core",
    "spec.js",
  );
  writeFileSync(
    join(dir, "CLAUDE.md.spec.ts"),
    `import { instructionFile, file } from ${JSON.stringify(specEntry)};\n` +
      `export default instructionFile({\n` +
      `  sections: { Overview: \`x\`, Routing: [file("docs/guide.md")] },\n` +
      `  rules: {},\n` +
      `});\n`,
  );
  await run(["compile", "CLAUDE.md.spec.ts"]);

  const healthy = await run(["lint", "."]);
  assert.equal(healthy.code, 0);
  assert.equal(healthy.out.includes("Spec reference check"), false);

  rmSync(join(dir, "docs", "guide.md"));
  writeFileSync(
    join(dir, ".testbudrc.json"),
    JSON.stringify({ rules: { "spec-refs": "warn" } }),
  );
  const warned = await run(["lint", "."]);
  assert.equal(warned.code, 0, "warn does not fail the build");
  assert.match(warned.out, /guide\.md/, "…but still reports");
});

// --- #570: every finding line names its rule ------------------------------

/** The rule ids a user can configure: each has its own page in docs/rules/. */
function documentedRuleIds(): ReadonlySet<string> {
  const docs = resolve(import.meta.dirname, "..", "docs", "rules");
  return new Set(
    readdirSync(docs)
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.slice(0, -".md".length)),
  );
}

const MIXED = resolve(
  import.meta.dirname,
  "..",
  "test",
  "fixtures",
  "lint-mixed-findings",
);

/** The rule id at the start of a finding's text, if there is one. */
function idOf(text: string): string | undefined {
  return /^\[([a-z0-9-]+)\] /.exec(text)?.[1];
}

test("every finding line and annotation names a documented rule (#570)", async () => {
  cpSync(MIXED, dir, { recursive: true });
  const planted = Object.keys(
    z
      .object({ rules: z.record(z.string(), z.unknown()) })
      .parse(JSON.parse(readFileSync(join(MIXED, ".testbudrc.json"), "utf-8")))
      .rules,
  );
  const { out } = await run(["lint", "."], dir, { GITHUB_ACTIONS: "true" });
  const known = documentedRuleIds();

  const lines = out.split("\n");
  const marked = lines
    .map((l) => l.trim())
    .filter((l) => l.startsWith("✗") || l.startsWith("⚠"));
  const annotations = lines
    .filter((l) => /^::(error|warning)\b/.test(l))
    .map((l) => l.slice(l.indexOf("::", 2) + 2));

  const named = new Set<string>();
  for (const line of marked) {
    const id = idOf(line.slice(2)) ?? "";
    // Guards: a finding line the reader cannot trace to a rule to configure.
    assert.ok(known.has(id), `no rule id: ${line}`);
    named.add(id);
  }
  for (const note of annotations) {
    // Guards: an annotation on a PR that does not say which rule raised it.
    assert.ok(known.has(idOf(note) ?? ""), `no rule id: ${note}`);
  }
  // Guards: the filters above saw the planted findings, not an empty output.
  for (const id of planted) {
    assert.ok(named.has(id), `planted ${id} finding not printed with its id`);
  } // Guards: the JSON names the same documented rule on every finding.
  const json = lintJson();
  assert.ok(json.findings.length > 0);
  json.findings.forEach((f) => {
    assert.ok(known.has(f.rule), `no rule id in --json: ${f.rule}`);
  });
});
