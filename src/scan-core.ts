/**
 * scan-core — the PURE, NODE-FREE detector runtime behind `vigiles audit`.
 *
 * These are the deterministic surface detectors `scanPlugin` (disk, src/scan.ts)
 * and `scanFiles` (browser, src/scan-files.ts) BOTH run — one detector, no drift.
 * They were split out of `scan.ts` so the in-browser audit engine can import them
 * WITHOUT dragging `scan.ts`'s node-only runtime deps (plugin-loader/crypto,
 * core/mcp/child_process, test-coverage/glob, node:fs) into the bundle: every
 * import below is node-free (path ops from the node-free `./posix-path.js`; all
 * filesystem IO is INJECTED by the caller, never imported here). `scan.ts`
 * re-exports everything here (`export *`) so its public surface is unchanged.
 *
 * The only edge back to `scan.ts` is TYPE-ONLY (the report shapes), elided at
 * build, so there is no runtime cycle — `scan.ts` requires `scan-core.js`, never
 * the reverse.
 */
import {
  flatMap,
  identity,
  pick,
  pipe,
  sortBy,
  unique,
  uniqueBy,
} from "remeda";
import { basename, dirname, join, relative, resolve } from "./posix-path.js";

import {
  verifyToolContract,
  agentRole,
  scoredIssues,
  advisoryIssues,
  disallowedToolIssues,
} from "./core/tool-contract.js";
import type { HookEventIssue } from "./core/hook-events.js";
import { editDistance } from "./core/edit-distance.js";
import {
  readFrontmatter,
  frontmatterAtStart,
  frontmatterScalar,
  frontmatterList,
  loadFrontmatter,
  loadedFields,
  droppedByHarness,
  type LoadVerdict,
} from "./core/frontmatter-read.js";
import { assertNever } from "./core/assert-never.js";
import {
  findDescriptionOverlaps,
  type DescribedSurface,
  type DescriptionOverlap,
} from "./core/description-overlap.js";
import {
  findDescriptionBudgetIssues,
  type DescriptionBudgetIssue,
} from "./core/skill-description-budget.js";
import { verifyMcpToolServers } from "./core/mcp-tool.js";
import {
  dialectSupportsSkillFence,
  forkTrifectaIssue,
  lethalTrifectaIssues,
  skillTrifectaIssue,
  type TrifectaFinding,
} from "./core/lethal-trifecta.js";
import type { ForkReading, SkillFileOnDisk } from "./core/skill-fence.js";
import type { TrifectaDetectors } from "./core/purity-contract.js";
import { skillResourceIssues } from "./core/skill-resources.js";
import { resolveAllowedTools } from "./core/allowed-tools.js";
import {
  readStamp,
  type StampCheck,
  type StampReading,
} from "./core/compiled-stamp.js";
import {
  commandNamesRef,
  type HookLinePlan,
  type HookLineRuns,
} from "./core/hook-command.js";
import { skillMissingFence } from "./core/skill-missing-fence.js";
import type { SkillRefSource } from "./skill-refs.js";
import {
  delegationTrifectaIssues,
  type CapabilityNode,
} from "./core/delegation-trifecta.js";
import { effectSurface } from "./core/effects.js";
import {
  AGENT_FILE_LEAF_RE,
  ruleFileRe,
  agentSurfaceName,
  type PluginLayout,
} from "./core/layout.js";
import type { AgentRole, HarnessDialect } from "./core/dialect.js";
import {
  normalizeHooks,
  type HookBlock,
  type HookOrigin,
  type HookRegistration,
} from "./core/hook-normalize.js";
import type { HookScriptEntry } from "./core/hook-block-ineffective.js";
import type { HookMatcherEntry } from "./core/hook-matcher.js";
import type {
  ScanSkill,
  ScanAgent,
  ScanHook,
  HookStatus,
  FrontmatterIssue,
  FrontmatterValueIssue,
  FrontmatterParseIssue,
  ScanTrifectaFinding,
  ScanSkillFenceFinding,
  ScanDelegationFinding,
  ScanReport,
  VocabularyNote,
} from "./scan.js";

// The scalar fields scan reads from a skill/agent `---` block, via the shared
// lenient reader (core/frontmatter-read.ts) — a real YAML parse with a regex
// salvage on malformed input, so block scalars / multi-line quoted values parse
// for free and a bad block still yields what it can. One reader, no drift.
function frontmatter(md: string): {
  name?: string;
  description?: string;
  model?: string;
  color?: string;
} {
  const fm = readFrontmatter(md);
  return {
    name: frontmatterScalar(fm, "name"),
    description: frontmatterScalar(fm, "description"),
    model: frontmatterScalar(fm, "model"),
    color: frontmatterScalar(fm, "color"),
  };
}

/**
 * Whether this unit's declared TOOL CONTRACT is unreadable — the frontmatter
 * block exists and the HARNESS drops it ({@link loadFrontmatter}, read from the
 * dialect). A block only a strict parser rejects is not this: Claude Code reads
 * it with every field (#1108), so its contract is a contract, and
 * `frontmatter-valid` warns about the strict-YAML half alone.
 *
 * 🔴 WHY SCORING MUST NOT USE THE SALVAGE. The shared reader is deliberately
 * lenient: on a block js-yaml rejects it falls back to a regex salvage, so the
 * live PreToolUse rail still has *something* to enforce and the other fields
 * keep working. That is right for a rail and wrong for a SCORE. Measured
 * 2026-08-08: `readFrontmatter(bad)` returns `{data: null, malformed: true}` —
 * the tool KNOWS the block is broken — while `frontmatterList(…, "allowed-tools")`
 * on the same block returns `["Read","Bash"]`, the narrow contract the author
 * MEANT. Strict js-yaml on it throws `bad indentation of a mapping entry`. So a
 * unit whose contract a strict loader rejects was graded as though it had
 * declared exactly that narrow contract: the Safety ring read BETTER than the
 * truth, on the optimistic branch, in the tool whose own thesis is that the
 * presence of a declaration is not the enforcement of it.
 *
 * The trifecta detector is therefore told the list is a SALVAGE, and reads it as
 * one: it can only make the verdict worse (a salvaged all-three still convicts),
 * and anything short of that falls back to what the harness really yields from a
 * block it drops — no contract, i.e. inherits-all. The finding says which happened, so the author
 * can tell a dropped grade from a real capability. Strictly one-directional, the
 * same shape as the inherits-all monotonicity fix (#119). `frontmatter-valid`
 * reports the broken block itself; this is the half that stops the SCORE
 * disagreeing with it.
 *
 * DELIBERATELY NOT WIDER. The typo / never-available / MCP-server /
 * disallowed-tools cross-references keep using the salvage: they are diagnostics,
 * and suppressing them on a malformed file DELETES findings, which moves the
 * grade the optimistic way — the direction this whole fix exists to close. A real
 * vendored plugin in `test/dogfood` proves the point: `madappgang-frontend`'s
 * `tester.md` has both a malformed description and an explicit all-three-legs
 * tool list, and its `AskUserQuestion` never-available finding is true whether or
 * not the block parses.
 */
function contractIsUnreadable(md: string, dialect: HarnessDialect): boolean {
  return droppedByHarness(loadFrontmatter(md, dialect));
}

/**
 * A tool-list field as the harness reads it: from the block it loads, even one
 * a strict parser rejects (#1108), and from the salvage of one it drops (which
 * {@link contractIsUnreadable} keeps out of the score). `null` when the key is
 * absent (inherits all), `[]` when it is present and empty.
 */
function harnessToolList(
  md: string,
  key: string,
  dialect: HarnessDialect,
): readonly string[] | null {
  return frontmatterList(loadedFields(loadFrontmatter(md, dialect)), key);
}

/**
 * The trifecta detectors this scan runs, for compile to refuse with: a skill
 * or agent compile refuses exactly what lint would report (one detector, no
 * drift). The composition root hands them to `compileSkill`/`compileAgent`,
 * and the agent scan below calls the same object.
 */
export const TRIFECTA_DETECTORS = {
  skill: skillTrifectaIssue,
  unit: lethalTrifectaIssues,
  gradesSkillPools: dialectSupportsSkillFence,
} satisfies TrifectaDetectors;

/**
 * Per-kind surface classifiers, built from the harness `PluginLayout`'s
 * `skillDir`/`agentDir`/`commandDir` — so adding a harness whose subagents live
 * somewhere other than `agents/` (OpenCode's `.opencode/agent`) needs no change
 * here. Each anchors on a real path boundary (start-of-path or a `/`), so a
 * directory whose NAME merely ends in the keyword isn't misclassified — e.g. the
 * skill `skills/dispatching-parallel-agents/SKILL.md` must NOT register as an
 * agent named "SKILL" (the `-agents/` substring), which real plugins like
 * obra/superpowers ship. See scan.test.ts for the regression cases.
 */
export interface SurfaceClassifier {
  readonly isSkill: (f: string) => boolean;
  readonly isAgent: (f: string) => boolean;
  readonly isCommand: (f: string) => boolean;
  /**
   * The subagent identity for a path `isAgent` accepts — the layout-scoped name
   * from {@link agentSurfaceName}. Lives here because the classifier is already
   * the one thing holding the layout's surface dirs; a caller deriving the name
   * itself would need the layout too, and would be free to derive a different
   * one. Null for a path this classifier does not call an agent.
   */
  readonly agentName: (f: string) => string | null;
  /**
   * A path-scoped RULES file (`<rulesDir>/<name>.md`) — an INSTRUCTION surface,
   * not an invocable one. Always false for a layout with no `rulesDir`.
   */
  readonly isRule: (f: string) => boolean;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function makeClassifier(layout: PluginLayout): SurfaceClassifier {
  // An ABSENT dir means "this harness has no such surface" → never matches.
  // (`""` used to mean the same thing; a `Partial<Record<SurfaceKind, string>>`
  // has one spelling for it, so this takes `string | undefined` and the empty
  // string is no longer a value any layout can supply.)
  const at = (dir: string | undefined): string | null =>
    dir ? `(?:^|/)${escapeRe(dir)}/` : null;
  const skillDir = layout.surfaces.skill;
  const agentDir = layout.surfaces.agent;
  const commandDir = layout.surfaces.command;
  const skill = at(skillDir);
  const agent = at(agentDir);
  const command = at(commandDir);
  const skillRe = skill ? new RegExp(`${skill}[^/]+/SKILL\\.md$`) : null;
  const agentRe = agent ? new RegExp(`${agent}${AGENT_FILE_LEAF_RE}$`) : null;
  const commandRe = command ? new RegExp(`${command}.+\\.md$`) : null;
  // 🔴 RECURSIVE, AND IT USED TO BE FLAT (`[^/]+\\.md$`) WHILE THE LOADER WALKED
  // THE DIRECTORY RECURSIVELY. A rule in a subdirectory was therefore READ and
  // never CLASSIFIED: it never became a rule entry, so it was never
  // frontmatter-checked, never counted and never weighed — zernie/vigiles#262
  // §3. The depth rule is quoted from `RULE_FILE_LEAF_RE` rather than spelled
  // here, because the instruction chain has to ask the same question and two
  // readers that each spell it disagree silently (the agent constant beside it
  // records the measurement where that happened).
  // 🔴 THE PREFIX COMES FROM `ruleFileRe` NOW, not from `at()`. `at()` is
  // deliberately loose — `(?:^|/)skills/` has to match a published plugin's
  // root AND `.claude/skills` — and rules have exactly ONE home, so the same
  // looseness let `.github/rules/policy.md` be classified as a Claude Code
  // rule here just as it was weighed as one by the chain. Sharing the leaf and
  // not the prefix is what let the two readers named above disagree.
  const ruleRe = ruleFileRe(layout);
  // A subagent lives under the plugin's `agents/` dir AT ANY DEPTH (the harness
  // reads it recursively — see AGENT_FILE_LEAF_RE for the vendor's wording and
  // the measurement), but never under ANOTHER surface dir. Two real-world
  // nesting traps are excluded as false positives:
  //   - `skills/<x>/agents/…` — skill-internal worker docs (Anthropic's skill-creator)
  //   - `commands/agents/…`   — a COMMAND namespaced `/agents:…` (ruvnet/claude-flow),
  //     incl. a `README.md`; these are commands, not dispatchable subagents.
  // Flagging either as a subagent missing frontmatter is a false positive (it
  // mis-graded a real plugin F). A genuine `agents/foo.md` — or `agents/x/foo.md`
  // — still matches. Both excluded dirs are read from the layout
  // (adapter-agnostic), and both patterns already tolerate depth on BOTH sides of
  // the `agents/` segment, so the recursion above does not leak through them.
  // See scan.test.ts for the regressions.
  const nestedUnder = agentDir
    ? [
        skillDir && `${escapeRe(skillDir)}/.+/${escapeRe(agentDir)}/`,
        commandDir && `${escapeRe(commandDir)}/(?:.+/)?${escapeRe(agentDir)}/`,
      ].filter((x): x is string => Boolean(x))
    : [];
  const nestedAgentRe =
    agentDir && nestedUnder.length
      ? new RegExp(`(?:^|/)(?:${nestedUnder.join("|")})`)
      : null;
  const isAgent = (f: string): boolean =>
    (agentRe?.test(f) ?? false) &&
    !f.endsWith(".spec.ts") &&
    !(nestedAgentRe?.test(f) ?? false);
  // The MIRROR of the rule above, and it exists because reading `agents/`
  // recursively made a new shape reachable: `agents/<x>/skills/<y>/SKILL.md` now
  // matches the agent pattern, and it always matched the skill pattern, so the
  // one file would be counted as BOTH — inflating two surface counts and grading
  // it twice. The harness resolves this the same way the existing exclusion
  // does: it reads skills from the plugin's OWN `skills/` dir, and reads every
  // `.md` under `agents/` recursively — so this file is a subagent, and is not a
  // skill. Excluding it here (rather than excluding it from agents) is what keeps
  // the two classifiers disjoint AND agreeing with the harness.
  const nestedSkillRe =
    skillDir && agentDir
      ? new RegExp(
          `(?:^|/)${escapeRe(agentDir)}/(?:.+/)?${escapeRe(skillDir)}/`,
        )
      : null;
  const isSkill = (f: string): boolean =>
    (skillRe?.test(f) ?? false) && !(nestedSkillRe?.test(f) ?? false);
  return {
    isSkill,
    isAgent,
    isCommand: (f) => commandRe?.test(f) ?? false,
    isRule: (f) => ruleRe?.test(f) ?? false,
    agentName: (f) =>
      isAgent(f) && agentDir !== undefined
        ? agentSurfaceName(f, agentDir)
        : null,
  };
}

/**
 * ONE classifier over SEVERAL layouts — a path is a skill if ANY declared
 * harness would read it as one.
 *
 * 🔴 IT EXISTS BECAUSE A MERGED FILE MAP HAS NO SINGLE LAYOUT. A repo declaring
 * `{"harnesses": {"claude-code": {…}, "codex": {}}}` is read under BOTH layouts
 * and the two file maps merge into one, at which point classifying with one
 * layout drops the other's surfaces on the floor — Codex's `prompts/x.md` is not
 * a Claude Code command, and silently counting it as nothing is the same shape of
 * bug as reading no surfaces and grading A (100).
 *
 * `agentName` answers from the FIRST layout that calls the path an agent, so the
 * name is always the one the layout that claimed it would give — never a name
 * derived under a layout that would not have read the file at all.
 *
 * A single-layout list behaves byte-identically to {@link makeClassifier}, which
 * is what lets every existing caller keep passing one layout.
 */
export function makeUnionClassifier(
  layouts: readonly PluginLayout[],
): SurfaceClassifier {
  const cs = layouts.map(makeClassifier);
  const any =
    (pick: (c: SurfaceClassifier) => (f: string) => boolean) =>
    (f: string): boolean =>
      cs.some((c) => pick(c)(f));
  return {
    isSkill: any((c) => c.isSkill),
    isAgent: any((c) => c.isAgent),
    isCommand: any((c) => c.isCommand),
    isRule: any((c) => c.isRule),
    agentName: (f) => cs.find((c) => c.isAgent(f))?.agentName(f) ?? null,
  };
}

function skillName(path: string): string {
  return (
    path
      .replace(/\/SKILL\.md$/, "")
      .split("/")
      .pop() ?? path
  );
}

/**
 * The first prose paragraph of a SKILL.md body (after the frontmatter and any
 * leading `#` headings) — Claude Code's FALLBACK skill description when the
 * frontmatter omits `description`. Used so the trigger-surface check doesn't
 * overclaim "can't trigger" for a skill that has a usable body paragraph.
 */
function firstBodyParagraph(md: string): string | undefined {
  const body = md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const para: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim();
    if (t === "" || t.startsWith("#")) {
      if (para.length > 0) break; // end of the first paragraph
      continue; // skip leading blanks / headings
    }
    para.push(t);
  }
  return para.join(" ").trim() || undefined;
}

/**
 * The body of a SKILL.md with the leading `---` frontmatter block stripped, PLUS
 * how many lines that block consumed.
 *
 * 🔴 The count is returned rather than discarded because a downstream detector
 * emits LINE NUMBERS. `markdownRefs` counts from one over whatever string it is
 * given, so a coordinate computed over the body is short by exactly the stripped
 * frontmatter — on a 5-line block, the ref on file line 11 printed as 6 (#206).
 * A struct instead of a bare string so the offset is in the caller's hand at the
 * call site, not something to remember.
 */
function skillBody(md: string): { body: string; strippedLines: number } {
  const body = md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const consumed = md.slice(0, md.length - body.length);
  // Newlines in the consumed prefix == lines before the body starts. Counts a
  // CRLF file identically (the `\r` rides along inside the line).
  return { body, strippedLines: consumed.split("\n").length - 1 };
}

/**
 * The on-disk path for a materialized file key. `loadPlugin` prefixes each
 * surface file with the layout's `materializeRoot` (e.g. `.claude/`), but the file
 * lives on disk WITHOUT that prefix (under the real surface dir), so a
 * bundled-resource existence check must strip it back off. Mirrors how
 * `resolveScript` resolves a hook path against the real plugin root.
 */
function onDiskPath(materializedKey: string, materializeRoot: string): string {
  if (!materializeRoot) return materializedKey;
  const prefix = `${materializeRoot}/`;
  return materializedKey.startsWith(prefix)
    ? materializedKey.slice(prefix.length)
    : materializedKey;
}

/** The plugin-root + materialize-root + dialect context skill scanning needs. */
export interface SkillScanContext {
  readonly root: string;
  readonly materializeRoot: string;
  readonly dialect: HarnessDialect;
  /**
   * Materialized-key → real on-disk path (from `loadPlugin`). A surface can be
   * materialized under a canonical key while living at a different root (repo-root
   * `skills/` vs project-level `.claude/skills/`), so bundled-resource resolution
   * uses the true dir from here rather than reverse-guessing from the key.
   */
  readonly sources?: Record<string, string>;
  /** OPT-IN top-level shared-resource dirs (`.vigilesrc.json` `sharedDirs`). */
  readonly sharedDirs?: readonly string[];
  /**
   * The REPO root the `sharedDirs` are declared relative to (where `.vigilesrc.json`
   * lives) — distinct from the scan `root`, which may be a scoped SUBDIR (e.g.
   * `lint packages/foo`). A shared-dir ref resolves against THIS, not the subdir,
   * so a scoped scan doesn't false-flag the top-level shared tree. Defaults to
   * `root` (unchanged when scanning the repo root itself).
   */
  readonly sharedDirsRoot?: string;
  /**
   * REQUIRED existence check for bundled-resource resolution. The disk scan
   * (`scanPlugin`) injects `node:fs` `existsSync`; the browser file-map engine
   * (`scanFiles`) a map-backed impl — so the same `scanSkills` runs on disk OR
   * in the browser with no `node:` import in this node-free module.
   */
  readonly existsSync: (p: string) => boolean;
  /**
   * Read a SKILL.md back through the harness's fence port: which agent, if
   * any, it runs in. The disk scan wires it with every agent file the port's
   * globs find; left off (the browser twin), every skill is read by its own
   * frontmatter, as before.
   */
  readonly readFork?: (skill: SkillFileOnDisk) => ForkReading;
  /**
   * The installed package a skill directory comes from, or undefined for the
   * repo's own skill (`./core/installed-package.ts`). Left off (the browser
   * twin), every skill is the repo's own and graded.
   */
  readonly installedFrom?: (skillDir: string) => string | undefined;
  /**
   * How to judge vigiles's own stamp on a compiled file. The disk scan injects
   * `sha256short` and `existsSync`; left off (the browser twin has no hash),
   * no stamp is read, so no opt-out is honoured — it fails closed.
   */
  readonly stamp?: StampCheck;
}

/**
 * The stamp reading a unit carries: only for a file vigiles stamped, and only
 * when the host can hash. An unstamped file reads the same with or without a
 * hash, so the field is left off and the two engines agree on it.
 */
function stampField(
  md: string,
  check: StampCheck | undefined,
): { readonly stamp?: StampReading } {
  if (check === undefined) return {};
  const stamp = readStamp(md, check);
  return stamp.integrity.kind === "unstamped" ? {} : { stamp };
}

/**
 * A unit's trifecta and stamp reading together, the opt-out applied — spread
 * into the scanned unit.
 */
function withStamp(
  md: string,
  check: StampCheck | undefined,
  trifecta: TrifectaFinding | null,
): {
  readonly trifecta: TrifectaFinding | null;
  readonly stamp?: StampReading;
} {
  const stamped = stampField(md, check);
  return { trifecta: afterOptOut(trifecta, stamped.stamp), ...stamped };
}

/**
 * The trifecta after the author's opt-out. An accepted
 * `dangerously-unrestricted` waives only what the SESSION supplies; a leg the
 * unit adds itself (`cause: "unit"`) or an ineffective fence stays reported.
 */
function afterOptOut(
  trifecta: TrifectaFinding | null,
  stamp: StampReading | undefined,
): TrifectaFinding | null {
  return stamp?.optOut.kind === "accepted" && trifecta?.cause === "session"
    ? null
    : trifecta;
}

/**
 * The trifecta of the tool pool a skill runs with. A FORKED skill runs in an
 * agent, so that agent's contract bounds it (vigiles#664); any other skill is
 * bounded by its own `disallowed-tools:` (see `skillTrifectaIssue`).
 */
function skillPoolTrifecta(
  md: string,
  fork: ForkReading,
  dialect: HarnessDialect,
): TrifectaFinding | null {
  if (fork.kind !== "not-forked") return forkTrifectaIssue(fork, dialect);
  return skillTrifectaIssue(
    harnessToolList(md, "disallowed-tools", dialect),
    dialect,
    {
      // Whether that list came out of a block the harness DROPS — a fence
      // inside frontmatter that does not load is no fence.
      contractUnreadable: contractIsUnreadable(md, dialect),
      // Never a bound — read only to tell whether the skill ADDS a leg tool
      // itself, which makes the finding the skill's rather than the session's.
      preApproved: harnessToolList(md, "allowed-tools", dialect),
    },
  );
}

/**
 * The Safety-ring finding for one skill. A header behind a leading comment is
 * one a strict loader may skip, so it neither hides the skill nor fences it: the
 * skill is graded as headerless. Only a model-invocable skill can be hijacked by
 * attacker content, so a user-invoked one is excluded.
 */
function skillSafetyTrifecta(
  md: string,
  skill: {
    readonly userInvoked: boolean;
    readonly fork: () => ForkReading;
    readonly dialect: HarnessDialect;
  },
): TrifectaFinding | null {
  if (!frontmatterAtStart(md)) return skillTrifectaIssue(null, skill.dialect);
  if (skill.userInvoked) return null;
  return skillPoolTrifecta(md, skill.fork(), skill.dialect);
}

/**
 * Which agent a skill runs in. Only a skill whose REAL path is known is read:
 * a materialized key does not say whether the file is the project's or a
 * plugin's, and only the project's agent name is known to resolve.
 */
function forkOf(
  ctx: SkillScanContext,
  md: string,
  onDiskDir: string | undefined,
): ForkReading {
  // A header a strict loader rejects names no agent: the skill runs in the session.
  if (
    ctx.readFork === undefined ||
    onDiskDir === undefined ||
    contractIsUnreadable(md, ctx.dialect)
  )
    return { kind: "not-forked" };
  const rel = relative(ctx.root, onDiskDir);
  if (rel === "" || rel.startsWith("..")) return { kind: "not-forked" };
  return ctx.readFork({ path: rel, content: md });
}

/**
 * The path to REPORT for a scanned surface (dogfood E1). A plugin skill/agent is
 * materialized under a SYNTHETIC canonical key (the layout's `materializeRoot`
 * prefix, e.g. `.claude/agents/x.md`) that does NOT exist on disk; `sources[key]`
 * holds the real absolute on-disk path. Report the real path made REPO-RELATIVE —
 * clickable in the terminal AND valid as a GitHub annotation `file=` — falling
 * back to the canonical key when no source is recorded (a repo-root surface whose
 * key already IS the real relative path). A source resolving OUTSIDE the scan root
 * (a `..`-escape, unusual) keeps its real absolute path rather than a phantom.
 */
function reportedSurfacePath(
  canonicalKey: string,
  onDisk: string | undefined,
  root: string,
): string {
  if (onDisk === undefined) return canonicalKey;
  const rel = relative(root, onDisk);
  return rel !== "" && !rel.startsWith("..") ? rel : onDisk;
}

/**
 * Remap a batch of path-tagged findings from the synthetic materialize key to the
 * real on-disk path (dogfood E1) — in BOTH the `path` field AND any embedded
 * `message` (the detectors interpolate the key into their message text). Applied
 * at report assembly to the frontmatter-family findings, which iterate the loaded
 * file map's canonical keys directly (unlike ScanAgent/ScanSkill, whose `.path`
 * is already remapped). No-op for a finding whose key IS the real path.
 */
export function remapFindingPaths<
  T extends { readonly path: string; readonly message?: string },
>(findings: readonly T[], sources: Record<string, string>, root: string): T[] {
  return findings.map((f) => {
    const real = reportedSurfacePath(f.path, sources[f.path], root);
    if (real === f.path) return f;
    return {
      ...f,
      path: real,
      ...(typeof f.message === "string"
        ? { message: f.message.split(f.path).join(real) }
        : {}),
    };
  });
}

/**
 * Does the repo already ship its OWN test setup — a real `package.json` `test`
 * script, or a conventional test dir? Used by `audit` to credit an existing
 * testing story as OPTIONAL (a repo isn't scolded for surfaces with no vigiles
 * test when it clearly tests some other way). Node-free + injectable so the same
 * detector runs on disk (`node:fs`) AND in the browser (map-backed), keeping the
 * disk report and the demo report byte-identical (the OUTPUT-PARITY the
 * scanFiles-vs-scanPlugin gate enforces).
 */
export function detectOwnTestSignal(
  root: string,
  io: {
    readonly readFile: (p: string) => string;
    readonly existsSync: (p: string) => boolean;
  },
): boolean {
  const pkg = io.readFile(join(root, "package.json"));
  if (pkg !== "") {
    try {
      const { scripts } = JSON.parse(pkg) as {
        scripts?: Record<string, string>;
      };
      const t = scripts?.test?.trim();
      if (t !== undefined && t !== "" && !/no test specified/i.test(t))
        return true;
    } catch {
      /* malformed package.json — ignore */
    }
  }
  return ["test", "tests", "__tests__", "spec", join("src", "test")].some((d) =>
    io.existsSync(join(root, d)),
  );
}

/** Where one skill lives, as {@link skillUnit} reads it. */
interface SkillPlace {
  readonly skillDir: string;
  readonly onDiskDir: string | undefined;
  readonly userInvoked: boolean;
}

/**
 * A skill's Safety reading. A skill an installed package ships is that
 * package's surface: its own CI grades it, and the repo that installed it
 * cannot edit it (#752). It carries no trifecta here and is named, never dropped.
 */
function skillUnit(
  ctx: SkillScanContext,
  md: string,
  at: SkillPlace,
): ReturnType<typeof withStamp> & { readonly installedFrom?: string } {
  const installedFrom = ctx.installedFrom?.(at.skillDir);
  if (installedFrom !== undefined)
    return { ...withStamp(md, ctx.stamp, null), installedFrom };
  return withStamp(
    md,
    ctx.stamp,
    skillSafetyTrifecta(md, {
      userInvoked: at.userInvoked,
      fork: () => forkOf(ctx, md, at.onDiskDir),
      dialect: ctx.dialect,
    }),
  );
}

export function scanSkills(
  files: Record<string, string>,
  cls: SurfaceClassifier,
  ctx: SkillScanContext,
): ScanSkill[] {
  const { root, materializeRoot, sharedDirs } = ctx;
  // `sharedDirs` are declared relative to the REPO root (config location), which
  // is `root` for a whole-repo scan but a PARENT when the scan is scoped to a
  // subdir. Resolve them against that, not the scoped subdir.
  const sharedDirsRoot = ctx.sharedDirsRoot ?? root;
  const out: ScanSkill[] = [];
  for (const [path, md] of Object.entries(files)) {
    if (!cls.isSkill(path)) continue;
    // Prefer the real on-disk dir (a `.claude/skills/…` skill materializes under
    // the same canonical key as a repo-root one, but lives elsewhere on disk).
    const onDiskDir = ctx.sources?.[path];
    const fm = frontmatter(md);
    // A skill's trigger surface is its frontmatter `description` OR — when that's
    // absent — Claude Code's fallback to the first body paragraph. Only when
    // NEITHER exists is the skill genuinely undescribed (can't be selected). The
    // explicit-frontmatter best-practice is the separate `skill-frontmatter` rule.
    const effectiveDesc = fm.description ?? firstBodyParagraph(md);
    // Read from the header, never the body: a body that QUOTES the key (a code
    // block, an example) must not take a skill out of the Safety ring.
    const userInvoked =
      frontmatterScalar(readFrontmatter(md), "disable-model-invocation") ===
      "true";
    // Bundled-resource refs resolve against the skill's OWN dir (resources ship
    // beside the SKILL.md), built from the plugin root + the file's ON-DISK dir
    // (the materialize-root prefix the loader added is stripped back off).
    const skillDir = onDiskDir
      ? dirname(onDiskDir)
      : resolve(root, dirname(onDiskPath(path, materializeRoot)));
    // Bundled refs resolve against the skill's OWN dir. A repo that shares a
    // top-level tree across skills (`sharedDirs` in .vigilesrc.json) ALSO resolves
    // a ref under one of those declared dirs against the repo root — OPT-IN, so a
    // repo that doesn't set it is byte-identical to before (no masking of a real
    // missing bundled resource). See feedback P1-4.
    const { body: bodyMd, strippedLines } = skillBody(md);
    const resourceIssues = skillResourceIssues(bodyMd, skillDir, {
      repoRoot: sharedDirsRoot,
      sharedDirs,
      existsSync: ctx.existsSync,
      // Findings carry a line number the author is meant to OPEN, so give the
      // detector back the frontmatter it never saw (#206).
      lineOffset: strippedLines,
    });
    // The lethal trifecta is a property of what a unit CAN do. For a SKILL that is
    // NOT its `allowed-tools:` — measured 2026-08-11, and documented by Claude Code
    // itself: that field PRE-APPROVES the tools it lists ("It does not restrict which
    // tools are available: every tool remains callable"), so a narrow list bounds
    // nothing. The one skill field measured to remove a tool from the pool is
    // `disallowed-tools:` (9 runs; it holds through the subagent boundary too). Read
    // that, and only that — see `skillTrifectaIssue` for the full measurement and for
    // why the two fence states are presented differently but graded the same.
    // Only a model-invocable skill can be hijacked by attacker content, so a
    // user-invoked one is excluded.
    const unit = skillUnit(ctx, md, { skillDir, onDiskDir, userInvoked });
    out.push({
      name: fm.name ?? skillName(path),
      // Report the real on-disk path, not the synthetic materialize key (E1).
      path: reportedSurfacePath(path, onDiskDir, root),
      hasDescription: Boolean(effectiveDesc && effectiveDesc.length >= 20),
      description: effectiveDesc?.trim(),
      userInvoked,
      resourceIssues,
      allowedTools: resolveAllowedTools(md, ctx.dialect),
      // A SKILL.md opening with `name:`/`description:` but no `---` fence loads
      // as plain body → the skill is invisible. Inspect the RAW md (not the
      // frontmatter-stripped body) so the unfenced keys are visible.
      fenceIssue: skillMissingFence(md),
      ...unit,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The `(name, reported path, content)` triples `brokenSkillRefs` reads.
 *
 * 🔴 Built from the loaded file map's CANONICAL keys, NOT from `ScanSkill.path`.
 * That field is the REAL on-disk path (the E1 remap), and in the ordinary
 * published-plugin layout — `skills/foo/SKILL.md` — it is not a key of `files`
 * at all: the loader materializes those under `.claude/skills/foo/SKILL.md`.
 * Reading `files[skill.path]` therefore returned `undefined` for EVERY skill and
 * dropped it, so the check reported nothing on the layout plugins actually ship
 * in — including this repo's own. Measured 2026-08-11 on a two-skill fixture:
 * byte-identical content found 2 broken refs under `.claude/skills/` and 0 under
 * `skills/`. A silent no-op, which is the failure class this tool exists to
 * catch in other people's harnesses.
 *
 * The path is still remapped for the MESSAGE — a finding must name a file the
 * reader can open.
 */
export function skillRefSources(
  files: Record<string, string>,
  cls: SurfaceClassifier,
  ctx: { readonly root: string; readonly sources?: Record<string, string> },
): SkillRefSource[] {
  const out: SkillRefSource[] = [];
  for (const [path, content] of Object.entries(files)) {
    if (!cls.isSkill(path)) continue;
    out.push({
      name: frontmatter(content).name ?? skillName(path),
      path: reportedSurfacePath(path, ctx.sources?.[path], ctx.root),
      content,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Near-duplicate description pairs among the MODEL-INVOCABLE skills — the ones
 * that actually compete for auto-selection (a user-invoked skill is picked by
 * explicit command, so it can't collide). Uses the same effective-description
 * logic as `scanSkills` (frontmatter `description` ← first body paragraph), then
 * the NCD precision-proxy. See description-overlap.ts.
 */
function modelInvocableSkillSurfaces(
  files: Record<string, string>,
  cls: SurfaceClassifier,
  where?: SurfacePathContext,
): DescribedSurface[] {
  const surfaces: DescribedSurface[] = [];
  for (const [path, md] of Object.entries(files)) {
    if (!cls.isSkill(path)) continue;
    if (/^\s*disable-model-invocation:\s*true\s*$/m.test(md)) continue;
    const fm = frontmatter(md);
    const description = fm.description ?? firstBodyParagraph(md);
    if (!description || description.length < 20) continue;
    surfaces.push({
      name: fm.name ?? skillName(path),
      description,
      // The NAME alone stopped identifying a surface once the loader began
      // reading both discovery levels: a repo carrying `skills/x` AND
      // `.claude/skills/x` has two skills called `x`. Report the real path
      // (never the synthetic key) so the pair is actionable.
      ...(where
        ? {
            where: reportedSurfacePath(path, where.sources?.[path], where.root),
          }
        : {}),
    });
  }
  return surfaces;
}

/** Where a materialized key really lives — for reporting a surface by path. */
export interface SurfacePathContext {
  readonly root: string;
  readonly sources?: Record<string, string>;
}

export function descriptionOverlapsFor(
  files: Record<string, string>,
  cls: SurfaceClassifier,
  where?: SurfacePathContext,
): DescriptionOverlap[] {
  return findDescriptionOverlaps(
    modelInvocableSkillSurfaces(files, cls, where),
  );
}

/**
 * Model-invocable skills whose description is so long the trigger signal is
 * buried (heuristic proxy; degrades recall + precision). Same surfaces as the
 * overlap check. See skill-description-budget.ts.
 */
export function descriptionBudgetFor(
  files: Record<string, string>,
  cls: SurfaceClassifier,
): DescriptionBudgetIssue[] {
  return findDescriptionBudgetIssues(modelInvocableSkillSurfaces(files, cls));
}

export function scanAgents(
  files: Record<string, string>,
  dialect: HarnessDialect,
  declaredServers: readonly string[],
  cls: SurfaceClassifier,
  // Source-mapping context (dogfood E1): the scan `root` + the loader's canonical
  // key → real on-disk path map, so a materialized agent reports its REAL path
  // instead of the synthetic `.claude/agents/…` key. Optional so a caller that
  // doesn't materialize (no sources) is unchanged — the canonical key is used.
  // `stamp`: how to judge vigiles's stamp on a compiled agent (see
  // `SkillScanContext.stamp`); left off, no stamp is read.
  ctx?: {
    root: string;
    sources?: Record<string, string>;
    stamp?: StampCheck;
  },
): ScanAgent[] {
  const out: ScanAgent[] = [];
  for (const [path, md] of Object.entries(files)) {
    if (!cls.isAgent(path)) continue;
    const tools = harnessToolList(md, "tools", dialect);
    // Whether that list came out of a block a strict loader REJECTS — see
    // `contractIsUnreadable`. Scoped to the trifecta (the Safety ring) on
    // purpose: the typo / MCP / disallowed-tools cross-references below are
    // DIAGNOSTICS, and dropping them on a malformed file would delete real
    // findings — moving the grade in the optimistic direction this fix exists to
    // stop. A salvage is too weak to earn a unit a clean bill of health; it is
    // plenty strong enough to convict.
    const contractUnreadable = contractIsUnreadable(md, dialect);
    // An inherits-all agent (no `tools:` line) grants access to every tool
    // including every side-effecting one — pass the wildcard sentinel so
    // effectSurface correctly classifies it as `"unrestricted"`.
    const surface = effectSurface(tools ?? ["*"], dialect);
    // Classify ONCE; the scored and advisory halves are two views of one result,
    // so they cannot disagree about what the vocabulary said.
    const vocabIssues = tools
      ? verifyToolContract(tools, dialect, agentRoleOf(md, dialect))
      : [];
    const disallowed = harnessToolList(md, "disallowedTools", dialect) ?? [];
    out.push({
      // The layout-scoped identity, NOT the basename — see `agentSurfaceName`
      // for why recursion makes a basename unsafe here. Identical to the
      // basename for a top-level agent, so no existing report moves.
      name: cls.agentName(path) ?? basename(path, ".md"),
      path: ctx
        ? reportedSurfacePath(path, ctx.sources?.[path], ctx.root)
        : path,
      tools,
      // Cross-reference the declared rail against the dialect catalog — the moat.
      // The SCORED half only: a tool the platform withholds unconditionally, or a
      // name one edit from a real one (no two real names are that close, so that
      // is a typo). Everything else the vocabulary has an opinion about goes to
      // `toolNotes` — surfaced, never graded. See core/vocabulary.ts.
      toolIssues: tools ? scoredIssues(vocabIssues) : [],
      // Advisory: a real tool the platform withholds only under a condition
      // vigiles cannot see (`Agent` at the depth limit), and a name that is
      // simply not in our capture — which may mean the catalog is stale, not
      // that the contract is wrong.
      toolNotes: tools ? advisoryIssues(vocabIssues) : [],
      // The MCP half of the moat: an `mcp__server__tool` whose server isn't in the
      // plugin's declared set can't resolve. High-precision (gated on a declared
      // set, built-ins allowlisted, plugin-namespaced form skipped). See mcp-tool.ts.
      mcpToolIssues: tools
        ? verifyMcpToolServers(tools, declaredServers, dialect)
        : [],
      // The block-list mirror: a `disallowedTools:` entry that's a typo of a real
      // tool blocks nothing (close-typo only — high-precision). See tool-contract.ts.
      disallowedToolIssues: disallowedToolIssues(disallowed, dialect),
      purity: surface.purity,
      effectBuckets: {
        readOnly: surface.readOnly,
        sideEffecting: surface.sideEffecting,
        unknown: surface.unknown,
      },
      // The lethal trifecta: a subagent whose contract grants all three legs. An
      // inherits-all agent (no `tools:` line → tools === null) is the advisory
      // case — pass the wildcard sentinel so it's distinguished from an EXPLICIT
      // empty `tools: []` (zero tools → no trifecta). One detector, no drift.
      ...withStamp(
        md,
        ctx?.stamp,
        TRIFECTA_DETECTORS.unit(tools ?? ["*"], dialect, {
          contractUnreadable,
          disallowed,
        }),
      ),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The root variables a planned hook file may be written against — a slice of `PluginLayout`. */
type RootTokens = Pick<PluginLayout, "pluginRootToken" | "projectRootTokens">;

/** The harness's root variables, braced: what a planned file may start with. */
function rootTokenList(roots: RootTokens): readonly string[] {
  return [roots.pluginRootToken, ...(roots.projectRootTokens ?? [])];
}

/**
 * Where a planned file lives on disk. A root variable is its whole first
 * segment (the plan writes it that way), so it is replaced by the scanned root
 * — the same simplification `verify-plugin-guards` makes when it has no
 * explicit `cwd`: the plugin root and the project root are different
 * directories at run time, and a static scan has one. Anything else is
 * relative to that root.
 */
function hookFilePath(file: string, root: string, roots: RootTokens): string {
  const token = rootTokenList(roots).find((t) => file.startsWith(`${t}/`));
  return token === undefined
    ? resolve(root, file)
    : join(root, file.slice(token.length + 1));
}

/**
 * What one hook line is, read by identity — never by parsing it.
 *
 * - `compiled`: the line `compile` writes; `files` are what it needs on disk
 *   and `runs` what it runs (an author's program, or vigiles's own wiring).
 * - `stale`: `compile`'s merge key assigns it to `ref`, but it is not the line
 *   `compile` writes for it.
 * - `hand-written`: anything else. vigiles cannot tell what it runs.
 */
export type HookLine =
  | {
      readonly kind: "compiled";
      readonly files: readonly string[];
      readonly runs: HookLineRuns;
    }
  | { readonly kind: "stale"; readonly ref: string }
  | { readonly kind: "hand-written" };

/**
 * A line equal to a planned line — its command AND its failure policy — is
 * `compiled`, and its files are the plan's.
 * A line `compile`'s merge key assigns to one of this repo's hook sources but
 * that is not the planned line was edited, or compiled by another version:
 * `stale`. Anything else is `hand-written`.
 */
function readHookLine(
  { command, onFailure }: Pick<HookRegistration, "command" | "onFailure">,
  scan: Pick<HookScriptScan, "plan" | "root" | "layout">,
): HookLine {
  const { plan, root } = scan;
  // The failure policy is part of the identity: before it was a key, editing a
  // gate's `|| exit 2` ending changed the command and read as stale; deleting
  // or loosening its `onFailure` must too, or a gate fails open unreported.
  const planned = plan.lines.find(
    (l) => l.command === command && l.onFailure === onFailure,
  );
  if (planned !== undefined)
    return { kind: "compiled", files: planned.files, runs: planned.runs };
  const ref = plan.sources.find((r) =>
    commandNamesRef(
      command,
      [r],
      (w) => repoRef(w, root),
      scan.layout.projectRootTokens ?? [],
    ),
  );
  return ref === undefined ? { kind: "hand-written" } : { kind: "stale", ref };
}

/**
 * The harness a hook line is registered for: its name, the root variables its
 * lines are spelled with — a compiled line names its files through them, so
 * reading one harness's line with another's would call every file missing —
 * and where it carries a hook's failure policy, which decides whether a
 * compiled line ends in `|| exit N`.
 */
export type HookHarness = Pick<
  PluginLayout,
  | "name"
  | "pluginRootToken"
  | "projectRootTokens"
  | "hookFailureWiring"
  | "initRows"
>;

/** One hook registration, the harness that reads it, and what its line is. */
export interface HookInventoryEntry {
  readonly harness: HookHarness;
  readonly source: HookOrigin;
  readonly event: string;
  readonly command: string;
  readonly line: HookLine;
}

/**
 * EVERY hook line a repo registers, for EVERY declared harness, each read by
 * identity — the one answer to "which hooks exist". The printed `Hooks` block,
 * the inventory count, the empty-surface test and hook coverage are all read
 * from it, so none of them can keep a list of its own.
 *
 * 🔴 NOT THE LOADER'S CHOICE. `loadPlugins` keeps the first declared harness's
 * hooks, because that is what a run executes. Built from that, a repo declaring
 * Codex before Claude Code lost its Claude Code hooks from the block, the count
 * and coverage, and swapping the declaration order swapped which half vanished.
 */
export type HookInventory = readonly HookInventoryEntry[];

/** One declared harness's hook blocks, and the scan its lines are read with. */
export interface HarnessHookRead {
  readonly blocks: readonly HookBlock[];
  readonly scan: Pick<HookScriptScan, "plan" | "root" | "layout">;
}

/**
 * Build the {@link HookInventory} from every declared harness's blocks. The
 * harnesses are taken in name order, so the inventory is a function of WHICH
 * harnesses are declared, never of the order they are listed in; a file two of
 * them read is one block, kept by the first. Blank lines are not hooks.
 */
export function hookInventory(
  reads: readonly HarnessHookRead[],
): HookInventory {
  return pipe(
    reads,
    sortBy((r) => r.scan.layout.name),
    flatMap((r) => r.blocks.map((block) => ({ block, scan: r.scan }))),
    uniqueBy((b) => b.block.file),
    flatMap(({ block, scan }) =>
      normalizeHooks(block.hooks)
        .filter((r) => r.command.trim() !== "")
        .map(
          (r): HookInventoryEntry => ({
            harness: pick(scan.layout, [
              "name",
              "pluginRootToken",
              "projectRootTokens",
            ]),
            source: block.origin,
            event: r.event,
            command: r.command,
            line: readHookLine(r, scan),
          }),
        ),
    ),
  );
}

/**
 * The hook sources the repo's hook lines run, repo-relative and once each — the
 * hook surfaces coverage holds to a test. A compiled line's is the plan's; a
 * stale line's is the source `compile`'s merge key assigns it to (edited, but
 * still the author's program). A hand-written line contributes nothing:
 * vigiles does not read what it runs, so its coverage is not measured.
 */
export function hookPrograms(inventory: HookInventory): readonly string[] {
  return pipe(
    inventory,
    flatMap((e) => programOf(e.line)),
    unique(),
    sortBy(identity()),
  );
}

/** The program one line runs, when vigiles knows it — never a hand-written line's. */
function programOf(line: HookLine): readonly string[] {
  switch (line.kind) {
    case "compiled":
      return programRun(line.runs);
    case "stale":
      return [line.ref];
    case "hand-written":
      return [];
  }
}

/** An author's program, or nothing for vigiles's own wiring. */
function programRun(runs: HookLineRuns): readonly string[] {
  switch (runs.kind) {
    case "program":
      return [runs.ref];
    case "vigiles-wiring":
      return [];
  }
}

/** A word naming a path, as a repo-relative ref when it lies under `root`. */
function repoRef(word: string, root: string): string {
  const abs = resolve(root, word);
  const rel = relative(root, abs);
  return rel === "" || rel.startsWith("..") ? abs : rel;
}

/**
 * The `hook-script-exists` finding text. It names WHY nobody noticed, because
 * that is the part the author cannot see: a hook wired fail-open turns "cannot
 * load" into the same silence as "nothing to say". `compile` wires every
 * reminder to fail open on purpose (`|| exit 0` on a harness with no failure
 * key, `onFailure: "continue"` on Claude Code); a hand-written line may end
 * `|| true`, which does the same. A missing file under
 * `node_modules/` is a dependency that is not installed, so the cure differs.
 */
export function hookScriptMissingMessage(script: string): string {
  const silent =
    "a fail-open ending (`|| exit 0`, `|| true`) makes a hook that cannot load " +
    "look like one with nothing to say";
  return isDependencyPath(script)
    ? `hook runner "${script}" is referenced but not installed — every hook it starts fails to load, and ${silent}. Install dependencies (npm ci), or point the hook at a runner that exists.`
    : `hook script "${script}" is referenced but missing — the hook never runs, and ${silent}.`;
}

/**
 * A hook line vigiles did not write: no line `compile` would write, so vigiles
 * cannot tell what it runs or whether it swallows its own failure.
 */
export interface HandWrittenHook {
  readonly event: string;
  readonly command: string;
}

/**
 * A line vigiles DID write that is now wrong: `compile`'s merge key says it
 * wires one of this repo's hook sources, but it is not the line `compile`
 * writes for it — edited by hand, or compiled by another version. A defect in
 * vigiles's own wiring, so `hook-script-exists` reports it, and the cure is
 * stable: recompile.
 */
export interface StaleHook {
  readonly event: string;
  readonly command: string;
  /** The hook source it wires. */
  readonly ref: string;
}

/** The `hand-written-hook` finding for one line. */
export function handWrittenHookMessage(hook: HandWrittenHook): string {
  return (
    `${hook.event} hook \`${hook.command}\`: vigiles did not write this line, ` +
    "so it cannot check what it runs or whether it swallows its own failure. " +
    "Compile it with `vigiles/hook` (docs/compiled-hooks.md); until then, " +
    "`vigiles test` (`runHook`) checks it by running it, and " +
    "`<!-- vigiles:file <path> -->` beside a rule that relies on its script " +
    "fails `lint` when the script is gone."
  );
}

/** The `hook-script-exists` finding for a compiled line that is no longer the planned one. */
export function staleHookMessage(hook: StaleHook): string {
  return (
    `${hook.event} hook \`${hook.command}\` wires ${hook.ref} but is not the ` +
    "line `vigiles compile` writes for it — its command or its failure policy " +
    "(`onFailure`): edited or stale — recompile (`vigiles compile`)."
  );
}

/** What {@link scanHookScripts} needs to know about the engine it runs in. */
export interface HookScriptScan {
  /** The directory every root token and relative path resolves against. */
  readonly root: string;
  /** The harness whose lines this scan reads, and whose plan it holds. */
  readonly layout: HookHarness;
  readonly exists: (path: string) => boolean;
  /** The lines vigiles would write here; see {@link HookLinePlan}. */
  readonly plan: HookLinePlan;
  /**
   * Whether this engine can see the file at all. The disk scan sees
   * everything; the file map is a GitHub fetch and never holds `node_modules`,
   * so there a dependency path absent from the map proves nothing.
   */
  readonly observable: (absPath: string) => boolean;
}

/** What the inventory says about lines vigiles wrote, and lines it did not. */
export interface HookLineFindings {
  /** The files compiled lines need, and whether each is on disk. */
  readonly hooks: readonly ScanHook[];
  readonly handWritten: readonly HandWrittenHook[];
  readonly stale: readonly StaleHook[];
}

/**
 * The existence check and the two line lists, read off the inventory.
 *
 * 🔴 WHY THE RUNNER IS ON THE LIST. A compiled hook is
 * `node "$CLAUDE_PROJECT_DIR/node_modules/vigiles/dist/cli.js" …`, and a reminder
 * fails open by design (`|| exit 0`, or `onFailure: "continue"`). So when the
 * runner is missing, MODULE_NOT_FOUND lets the session go on as if the reminder
 * had nothing to say, and only a path check catches it before a session does.
 * Measured 2026-10-11 on the vigiles repository itself: both of its nudges
 * dead since #260, three weeks, every gate green — the runner was never checked
 * and the file it was wired in was never read (the repo is a plugin, and the
 * loader reads the manifest's hooks instead).
 *
 * Files and stale lines are about lines vigiles wrote, so they come from every
 * registration. The hand-written list feeds `hand-written-hook`, and it stays
 * on the blocks each declared harness reads as its own: in a plugin repo the
 * hand-written hooks of the shadowed project settings are counted in the
 * inventory but not listed — widening that rule is a separate decision.
 */
export function scanHookScripts(
  inventory: HookInventory,
  scan: Pick<HookScriptScan, "root" | "exists" | "observable">,
): HookLineFindings {
  const status = (script: string): HookStatus => {
    if (scan.exists(script)) return "ok";
    return scan.observable(script) ? "missing" : "not-observable";
  };
  const scripts = inventory.flatMap((e) =>
    (e.line.kind === "compiled" ? e.line.files : []).map((file): ScanHook => {
      const script = hookFilePath(file, scan.root, e.harness);
      return {
        command: e.command,
        script,
        status: status(script),
        event: e.event,
      };
    }),
  );
  // One entry per file; the first registration that names it keeps its event,
  // so a harness's own hooks win over the settings they shadow.
  const hooks = scripts
    .filter((h, i) => scripts.findIndex((o) => o.script === h.script) === i)
    .sort((a, b) => a.script.localeCompare(b.script));
  const at = (e: HookInventoryEntry) => ({
    event: e.event,
    command: e.command,
  });
  return {
    hooks,
    handWritten: inventory.flatMap((e): readonly HandWrittenHook[] =>
      e.source === "loaded" && e.line.kind === "hand-written" ? [at(e)] : [],
    ),
    // vigiles's own wiring, wherever it sits — like the files above.
    stale: inventory.flatMap((e): readonly StaleHook[] =>
      e.line.kind === "stale" ? [{ ...at(e), ref: e.line.ref }] : [],
    ),
  };
}

/** True when `absPath` lies inside a `node_modules` directory. */
export function isDependencyPath(absPath: string): boolean {
  return absPath.split(/[\\/]/).includes("node_modules");
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Frontmatter-schema check — **subagents only**. Per the Claude Code docs, a
 * subagent (`agents/*.md`) REQUIRES `name` + `description` (no fallback) or it
 * won't register. A SKILL.md requires NOTHING: `name` falls back to the directory
 * name and `description` to the first body paragraph, so a frontmatter-less skill
 * still loads — flagging it would be a false positive (skill description QUALITY
 * is a separate, behavioral concern). See https://code.claude.com/docs/en/skills
 * and …/sub-agents.
 */
/**
 * What a harness does with an agent file missing a required field. A file with
 * a `name` and no `description` is skipped. A file with no `name` that reached
 * this check is one the harness loads (the dialect's documentation files were
 * removed from `cls` before), under its file name (#1101).
 */
function agentIssue(
  path: string,
  missing: readonly ("name" | "description")[],
  cls: SurfaceClassifier,
): string {
  const loadedAs = cls.agentName(path);
  return missing.includes("name") && loadedAs !== null
    ? `agent ${path} has no \`name\` in its frontmatter, so it loads under its file name, as \`${loadedAs}\` — name and describe it, or move it out of the agents directory if it is documentation.`
    : `agent ${path} is missing required frontmatter: ${missing.join(", ")} — it won't register.`;
}

export function frontmatterIssuesFor(
  files: Record<string, string>,
  cls: SurfaceClassifier,
): FrontmatterIssue[] {
  const out: FrontmatterIssue[] = [];
  for (const [path, md] of Object.entries(files)) {
    if (!cls.isAgent(path)) continue; // skills require no frontmatter (dir/body fallbacks)
    const fm = frontmatter(md);
    const missing: ("name" | "description")[] = [];
    if (!fm.name) missing.push("name");
    if (!fm.description) missing.push("description");
    if (missing.length === 0) continue;
    out.push({
      path,
      kind: "agent",
      missing,
      message: agentIssue(path, missing, cls),
    });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

// The canonical subagent `model:` aliases and `color:` enum (Claude Code). The
// model check skips a full/dated id (`claude-sonnet-4-5`) — that's a valid
// explicit form, not a typo — so only an alias misspelling is caught.
const MODEL_ALIASES = ["inherit", "sonnet", "opus", "haiku"];
const AGENT_COLORS = [
  "red",
  "blue",
  "green",
  "yellow",
  "purple",
  "orange",
  "pink",
  "cyan",
];

/**
 * Closest candidate by edit distance, ONLY when it's a high-confidence typo: the
 * value isn't already a candidate, and the nearest is within 2 edits. Returns
 * null otherwise — a far-off value is more likely an unknown-we-don't-know than a
 * typo (the high-precision discipline), so it's suppressed, not flagged.
 */
function closeCandidate(
  value: string,
  candidates: readonly string[],
): string | null {
  const v = value.toLowerCase();
  if (candidates.includes(v)) return null;
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const c of candidates) {
    const dist = editDistance(v, c);
    if (dist < bestDistance) {
      bestDistance = dist;
      best = c;
    }
  }
  return bestDistance > 0 && bestDistance <= 2 ? best : null;
}

/**
 * Agent frontmatter VALUE validity — a `model:` or `color:` that's a close typo
 * of a real one. A bad `model:` silently falls back; a bad `color:` is ignored.
 * High-precision (close-typo only); a full/dated model id is left alone. Folded
 * into the `subagent-frontmatter` rule. Agents only (skills have no model/color).
 */
export function frontmatterValueIssuesFor(
  files: Record<string, string>,
  cls: SurfaceClassifier,
): FrontmatterValueIssue[] {
  const out: FrontmatterValueIssue[] = [];
  for (const [path, md] of Object.entries(files)) {
    if (!cls.isAgent(path)) continue;
    const fm = frontmatter(md);
    // A model id with a digit/hyphen is an explicit form, not an alias typo.
    if (fm.model && !/[0-9-]/.test(fm.model)) {
      const near = closeCandidate(fm.model, MODEL_ALIASES);
      if (near) {
        out.push({
          path,
          field: "model",
          value: fm.model,
          suggestion: near,
          message: `agent ${path} has model "${fm.model}", not a known alias — it silently falls back. Did you mean "${near}"?`,
        });
      }
    }
    if (fm.color) {
      const near = closeCandidate(fm.color, AGENT_COLORS);
      if (near) {
        out.push({
          path,
          field: "color",
          value: fm.color,
          suggestion: near,
          message: `agent ${path} has color "${fm.color}", not a valid color — it's ignored. Did you mean "${near}"?`,
        });
      }
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** The dialect facts the `frontmatter-valid` check reads: the harness's name and how it loads a block. */
export type HarnessFrontmatterDialect = Pick<
  HarnessDialect,
  "name" | "experimental_frontmatterLoad"
>;

/**
 * Frontmatter that EXISTS but isn't valid YAML — the `frontmatter-valid` signal,
 * split by what the HARNESS does with it (#1108), because the two are different
 * defects:
 *
 * - `dropped`: the harness ignores every field, so the file runs without its
 *   name, description or tool contract.
 * - `loaded-lenient`: a strict YAML parser rejects it but the harness reads it
 *   with every field (Claude Code re-reads such a block after quoting values),
 *   so only other tools that parse the file are affected. A warning, never more.
 *
 * Skills and agents are judged by the dialect. A rule file (`.claude/rules/*.md`,
 * whose `paths:` scopes it) is judged strictly: no probe has shown how the
 * harness reads a rule's broken block, and the instruction chain reads its
 * `paths:` strictly too, so a strict-invalid rule reads as dropped.
 */
export function malformedFrontmatterFor(
  files: Record<string, string>,
  cls: SurfaceClassifier,
  dialect: HarnessFrontmatterDialect,
): FrontmatterParseIssue[] {
  const out: FrontmatterParseIssue[] = [];
  for (const [path, md] of Object.entries(files)) {
    // Rules join skills + agents here: `.claude/rules/*.md` carries a `paths:`
    // frontmatter key that SCOPES the instruction, so unparseable YAML there
    // silently changes which files the rule applies to — the same defect this
    // check exists for, on a surface no layout named until now (#175.3).
    const unit = cls.isSkill(path) || cls.isAgent(path);
    if (!unit && !cls.isRule(path)) continue;
    const verdict = loadFrontmatter(md, unit ? dialect : {});
    const issue = parseIssueOf(path, verdict, dialect.name);
    if (issue !== null) out.push(issue);
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** The `frontmatter-valid` finding for one verdict, or null when the block parses. */
function parseIssueOf(
  path: string,
  verdict: LoadVerdict,
  harness: string,
): FrontmatterParseIssue | null {
  switch (verdict.kind) {
    case "absent":
    case "loaded-strict":
      return null;
    case "loaded-lenient": {
      const { strictError } = verdict;
      const message = `${path}: strict YAML parsers reject this frontmatter (${strictError}); ${harness} reads it, other tools may not — quoting the value makes it valid YAML.`;
      return { kind: "loaded-lenient", path, strictError, message };
    }
    case "dropped": {
      const message = `${path}: frontmatter is not valid YAML — fields may not parse as intended (a colon, quote, or bracket likely needs escaping/quoting).`;
      return { kind: "dropped", path, message };
    }
    default:
      return assertNever(verdict);
  }
}

/**
 * Skill-metadata RECOMMENDATION (not a correctness check): a `SKILL.md` loads
 * fine without frontmatter (`name` ← dir, `description` ← first body paragraph),
 * but relying on those fallbacks is fragile — the dir name may be unclear and the
 * first paragraph is often a heading or boilerplate, making a weak trigger
 * surface. Best practice is an EXPLICIT `name` + `description`. Flags skills
 * missing either; surfaced as a soft note in scan (NOT a structural defect, NOT
 * scored) and gated by the `skill-frontmatter` lint rule (warn by default).
 */
export function skillMetaIssuesFor(
  files: Record<string, string>,
  cls: SurfaceClassifier,
): FrontmatterIssue[] {
  const out: FrontmatterIssue[] = [];
  for (const [path, md] of Object.entries(files)) {
    if (!cls.isSkill(path)) continue;
    const fm = frontmatter(md);
    const missing: ("name" | "description")[] = [];
    if (!fm.name) missing.push("name");
    if (!fm.description) missing.push("description");
    if (missing.length === 0) continue;
    out.push({
      path,
      kind: "skill",
      missing,
      message: `skill ${path} has no explicit frontmatter ${missing.join(" / ")} — recommended for a reliable trigger surface (it still loads via the dir-name / first-paragraph fallback).`,
    });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Flatten the per-surface lethal-trifecta and skill-fence findings into the
 * path-tagged report lists the `audit` report AND the lint rules both consume
 * (one detector, no drift).
 * Shared by the disk scan and the browser twin, and keyed by the report's own
 * field names, so both engines spread the same lists.
 */
export function collectSurfaceFindings(
  agents: readonly ScanAgent[],
  skills: readonly ScanSkill[],
): Pick<ScanReport, "trifectaFindings" | "skillFenceIssues"> {
  const trifectaFindings: ScanTrifectaFinding[] = [];
  for (const a of agents) {
    if (a.trifecta) {
      trifectaFindings.push({
        path: a.path,
        kind: "subagent",
        name: a.name,
        finding: a.trifecta,
      });
    }
  }
  for (const s of skills) {
    if (s.trifecta) {
      trifectaFindings.push({
        path: s.path,
        kind: "skill",
        name: s.name,
        finding: s.trifecta,
      });
    }
  }
  const skillFenceIssues: ScanSkillFenceFinding[] = skills.flatMap((s) =>
    s.fenceIssue ? [{ path: s.path, name: s.name, finding: s.fenceIssue }] : [],
  );
  return { trifectaFindings, skillFenceIssues };
}

/**
 * Build the subagent delegation graph and flag a lethal trifecta that EMERGES
 * across an edge (own ∪ delegated-to capability) though no single unit trips it.
 *
 * Edge source (deterministic, audit-available): a subagent that lists the `Task`
 * tool can dispatch any sibling subagent, so it `delegatesTo` every OTHER agent.
 * An inherits-all agent (`tools === null`) carries the wildcard, which the
 * detector's FP-safe guard skips (that maximal-blast case is the per-unit
 * advisory's job). One detector, no drift. (Richer edge sources — a typed
 * railway's `delegate()` chain, a Flue subagent inheritance tree — plug in here.)
 */
export function collectDelegationTrifecta(
  agents: readonly ScanAgent[],
  dialect: HarnessDialect,
): ScanDelegationFinding[] {
  const allNames = agents.map((a) => a.name);
  const nodes: CapabilityNode[] = agents.map((a) => {
    const canDispatch =
      a.tools === null ||
      a.tools.some((t) => t === "Task" || t.startsWith("Task("));
    return {
      name: a.name,
      kind: "agent",
      tools: a.tools ?? ["*"],
      delegatesTo: canDispatch ? allNames.filter((n) => n !== a.name) : [],
    };
  });
  // 🔴 A NAME IS NOT AN IDENTITY HERE, and this map used to assume it was.
  // `new Map(agents.map((a) => [a.name, a.path]))` keeps the LAST entry for a
  // repeated key, so when the same agent name exists in two discovery scopes —
  // `agents/foo.md` and `.claude/agents/foo.md`, which Claude registers in
  // DIFFERENT namespaces — a finding about the first was reported against the
  // second's file. A lethal-trifecta finding that names the wrong file is worse
  // than one that names none: it sends the reader to audit innocent code and
  // leaves the real surface unexamined.
  //
  // Until identity is scope-qualified through the whole delegation pipeline (the
  // proper fix, and a larger one — `finding.name` itself carries only the bare
  // name), an ambiguous name resolves to NO path rather than to an arbitrary one.
  // Nothing changes for the overwhelmingly common case of distinct names.
  const pathByName = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const a of agents) {
    if (pathByName.has(a.name)) ambiguous.add(a.name);
    else pathByName.set(a.name, a.path);
  }
  return delegationTrifectaIssues(nodes, dialect).map((finding) => ({
    path: ambiguous.has(finding.name)
      ? ""
      : (pathByName.get(finding.name) ?? ""),
    finding,
  }));
}

/**
 * Build `hookBlockIssues` entries PER REGISTRATION — so a hook registered under
 * several events is inspected under EACH. A compiled line's planned files that
 * are on disk are inspected; any other line is inspected as its command text
 * (scriptPath null): vigiles does not read a hand-written line to find a script.
 */
export function collectHookBlockEntries(
  regs: readonly HookRegistration[],
  scan: Pick<HookScriptScan, "root" | "layout" | "exists" | "plan">,
): HookScriptEntry[] {
  return regs.flatMap((reg): HookScriptEntry[] => {
    const { event, command } = reg;
    const line = readHookLine(reg, scan);
    const files = (line.kind === "compiled" ? line.files : [])
      .map((f) => hookFilePath(f, scan.root, scan.layout))
      .filter(scan.exists);
    return files.length > 0
      ? files.map((scriptPath) => ({ event, command, scriptPath }))
      : [{ event, command, scriptPath: null }];
  });
}

/** Extract (event, matcher) pairs from the normalized hook registrations. */
export function collectHookMatchers(
  regs: readonly HookRegistration[],
): HookMatcherEntry[] {
  const seen = new Set<string>();
  const out: HookMatcherEntry[] = [];
  for (const { event, matcher } of regs) {
    if (matcher === null) continue;
    const key = `${event}\u0000${matcher}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ event, matcher });
  }
  return out;
}

/** Tally how many scanned agents fall into each purity rung (effectSurface). */
export function summarizePurity(agents: readonly ScanAgent[]): {
  pure: number;
  bounded: number;
  unrestricted: number;
} {
  return agents.reduce(
    (acc, a) => {
      acc[a.purity]++;
      return acc;
    },
    { pure: 0, bounded: 0, unrestricted: 0 },
  );
}

// ---------------------------------------------------------------------------
// Vocabulary notes — the advisory half of the findings
// ---------------------------------------------------------------------------
// These live HERE, not in scan.ts, because both engines produce them and only
// this module is node-free. Importing them from scan.ts pulled the node-only
// graph (down to `@ast-grep/napi`'s native .node binding) into the browser
// bundle and broke the site build — the gate that owns this invariant.

/**
 * Gather the advisory half of the vocabulary findings for the report. Kept in
 * one place so hook events and subagent tools present identically — the two used
 * to answer the same question with different policies.
 */
export function collectVocabularyNotes(
  hookEventIssues: readonly HookEventIssue[],
  agents: readonly ScanAgent[],
): VocabularyNote[] {
  return [
    ...advisoryIssues(hookEventIssues).map((i) => ({
      where: `hook event "${i.event}"`,
      message: i.message,
    })),
    ...agents.flatMap((a) => groupAgentToolNotes(a)),
  ];
}

/** The role an agent file is written for, read from its own frontmatter keys. */
function agentRoleOf(md: string, dialect: HarnessDialect): AgentRole {
  const { data } = loadedFields(loadFrontmatter(md, dialect));
  return agentRole(Object.keys(data ?? {}), dialect);
}

/**
 * One agent's advisory tool notes, with the `conditional` ones GROUPED by the
 * condition they share. A delegating subagent legitimately declares eight
 * foreground-only tools; printing the same sentence eight times is noise, and
 * noise is what this whole change exists to stop producing. Unrecognised names
 * stay one-per-tool — each carries its own did-you-mean.
 */
function groupAgentToolNotes(agent: ScanAgent): VocabularyNote[] {
  const notes = advisoryIssues(agent.toolNotes ?? []);
  const byCondition = new Map<string, string[]>();
  const out: VocabularyNote[] = [];
  for (const i of notes) {
    if (i.verdict === "conditional" && i.condition !== undefined) {
      const at = byCondition.get(i.condition) ?? [];
      at.push(i.tool);
      byCondition.set(i.condition, at);
      continue;
    }
    out.push({ where: agent.path, message: i.message });
  }
  for (const [condition, tools] of byCondition)
    out.push({
      where: agent.path,
      message:
        `${tools.join(", ")} ${tools.length === 1 ? "is a real tool" : "are real tools"}, ` +
        `but the platform removes ${tools.length === 1 ? "it" : "them"} ${condition}. ` +
        `vigiles cannot see that condition from the file, so this is a note, not a defect.`,
    });
  return out;
}
