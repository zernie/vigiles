/**
 * `dist/hook-entry.js <harness> <kind>` — the process a repo's OWN hooks config
 * runs on an edit or at session start, as
 *
 *     node "$CLAUDE_PROJECT_DIR"/node_modules/vigiles/dist/hook-entry.js claude-code pre-edit || true
 *
 * A file under `dist/`, like the plugin's scripts: not a CLI verb and not a
 * package export. The three kinds port `hooks/pre-edit.sh`, `post-edit.sh` and
 * `session-start.sh`; post-edit also runs the `refs` and `eval-lock-nudge`
 * checks in this process, so one edit costs one process, not four.
 *
 * THE EXIT-CODE CONTRACT, which is the whole safety argument of the row:
 *
 * - An intentional block (pre-edit on a compiled file; refs at
 *   `unmarked-refs: error`) is the harness's JSON decision on stdout at exit 0,
 *   so the row's `|| true` can never erase a gate. stdout carries that ONE JSON
 *   line and nothing else: compile and generate-types write to stderr.
 * - An unknown harness or kind exits 0 with one stderr line: a hooks config
 *   written by a NEWER vigiles never blocks an older one.
 * - Its own failure (stdin it cannot read, a throw, an invalid config) exits 1
 *   with one stderr line naming the fix. Never 2: a failure is not a verdict.
 *
 * HOT PATH. Nothing but Node built-ins is imported at the top: the harness
 * table names each adapter's hook protocol by module, and every other module is
 * imported inside the kind that needs it — the CLI barrel (`cli-main.js`) only
 * for an edit the refs or test-reminder checks answer, compile and
 * generate-types as a child process only for a file they answer. A broken
 * install therefore fails inside the `try` below, as one line, rather than as a
 * module-load stack. `src/hook-runtime-graph.test.ts` pins the graph.
 *
 * A composition root (`CLI_ROOT` in eslint.config.mjs): it wires named adapters.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { HarnessName } from "./adapter-registry.js";
import type { HookProtocol } from "./core/hook-protocol.js";
import type { EditNudge, PostEditStep } from "./core/edit-hook.js";

type Kind = "pre-edit" | "post-edit" | "session-start";
const KINDS_ALL: readonly Kind[] = ["pre-edit", "post-edit", "session-start"];

interface Harness {
  /** The adapter's hook protocol, imported by name and only when needed. */
  readonly protocol: () => Promise<HookProtocol>;
  readonly kinds: readonly Kind[];
  readonly postEdit: readonly PostEditStep[];
}

/** The two post-edit checks every harness with a post-edit hook runs. */
const NUDGES: readonly PostEditStep[] = ["refs", "eval-lock-nudge"];

/**
 * One row per registered adapter — keyed by `HarnessName`, so registering an
 * adapter without a row here does not compile (a type-only import: the
 * registry itself is never loaded on this path).
 */
const HARNESSES: Readonly<Record<HarnessName, Harness>> = {
  "claude-code": {
    protocol: async () =>
      (await import("./adapters/claude-code/hook-protocol.js"))
        .claudeCodeHookProtocol,
    kinds: KINDS_ALL,
    postEdit: ["compile", "generate-types", ...NUDGES],
  },
  codex: {
    protocol: async () =>
      (await import("./adapters/codex/hook-protocol.js")).codexHookProtocol,
    // Codex edits through `apply_patch`: it has no pre-edit or compile entry
    // point, and plain SessionStart stdout is unconfirmed there
    // (`src/setup-plan.ts`). Its post-edit is today's two nudges, no compile.
    kinds: ["post-edit"],
    postEdit: NUDGES,
  },
};

/** The built CLI beside this file, run as a child so its output stays off stdout. */
const CLI = fileURLToPath(new URL("./cli.js", import.meta.url));

/** A failure of this entry itself: the cause and what makes it right. */
class EntryFailure extends Error {
  constructor(
    message: string,
    readonly fix: string,
  ) {
    super(message);
  }
}

const REINSTALL = "reinstall vigiles (npm ci), or report the line above";
const CONFIG_FIX =
  "if it names .vigilesrc.json, correct that file (npx vigiles lint lists every problem); otherwise reinstall vigiles";

interface Answer {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: 0 | 1;
}

/** What argv asks for: a hook this vigiles runs, or one it skips. */
type Target =
  | {
      readonly kind: "run";
      readonly name: HarnessName;
      readonly hook: Kind;
    }
  | { readonly kind: "skip"; readonly line: string };

/** Text on one line: a thrown message (Node's "Require stack:") folded in. */
const oneLine = (text: string): string =>
  text
    .split("\n")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join(" ");

/** A message without its closing period, so the line adds its own. */
const bare = (why: string): string =>
  why.endsWith(".") ? why.slice(0, -1) : why;

const isKind = (value: string): value is Kind =>
  KINDS_ALL.some((kind) => kind === value);

const isHarnessName = (value: string): value is HarnessName =>
  Object.hasOwn(HARNESSES, value);

/** A hook this version does not run: one line, and exit 0 (forward skew). */
const skip = (what: string): Target => ({
  kind: "skip",
  line: `vigiles: hook-entry ${what}; skipped (if the hooks config is newer than vigiles, upgrade vigiles).`,
});

/** The `<harness> <kind>` arguments, resolved against what this version runs. */
function targetOf(args: readonly string[]): Target {
  const [name = "", hook = ""] = args.filter((a) => !a.startsWith("--"));
  if (!isHarnessName(name)) {
    return skip(`does not know the harness "${name}"`);
  }
  const harness = HARNESSES[name];
  if (!isKind(hook) || !harness.kinds.includes(hook)) {
    return skip(`has no "${hook}" hook for ${name}`);
  }
  return { kind: "run", name, hook };
}

async function answer(
  args: readonly string[],
  stdin: () => string,
): Promise<Answer> {
  const target = targetOf(args);
  switch (target.kind) {
    case "skip":
      return { stdout: "", stderr: `${target.line}\n`, code: 0 };
    case "run":
      return runTarget(target, stdin);
  }
}

async function runTarget(
  target: Extract<Target, { kind: "run" }>,
  stdin: () => string,
): Promise<Answer> {
  try {
    const harness = HARNESSES[target.name];
    const stdout = await runKind(harness, target.hook, stdin());
    return { stdout, stderr: "", code: 0 };
  } catch (e) {
    const fix = e instanceof EntryFailure ? e.fix : REINSTALL;
    const why = e instanceof Error ? e.message : String(e);
    const line = oneLine(
      `vigiles: hook-entry ${target.name} ${target.hook} failed — ${bare(why)}. Fix: ${fix}.`,
    );
    return { stdout: "", stderr: `${line}\n`, code: 1 };
  }
}

/** The pure edit-hook decisions; one import site, loaded on first use. */
const editHook = (): Promise<typeof import("./core/edit-hook.js")> =>
  import("./core/edit-hook.js");

async function runKind(
  harness: Harness,
  kind: Kind,
  raw: string,
): Promise<string> {
  const { parseEditEvent } = await editHook();
  const { runtimeRoot } = await import("./runtime-root.js");
  const event = parseEditEvent(raw);
  if (event.kind === "malformed") {
    throw new EntryFailure(
      `the hook event could not be read: ${event.why}`,
      "upgrade vigiles if the harness is newer; otherwise report it",
    );
  }
  const root = runtimeRoot(event, process.env, process.cwd());
  switch (kind) {
    case "pre-edit":
      return preEdit(harness, event.filePath, root);
    case "post-edit":
      return postEdit(harness, event.filePath, root);
    case "session-start":
      return sessionStart(root);
  }
}

async function preEdit(
  harness: Harness,
  file: string | undefined,
  root: string,
): Promise<string> {
  if (file === undefined) return "";
  const { compiledArtifactDenial, decisionJson } = await editHook();
  const reason = compiledArtifactDenial(file, () =>
    readFile(resolve(root, file)),
  );
  if (reason === undefined) return "";
  return decisionJson(
    "PreToolUse",
    { kind: "block", reason },
    await harness.protocol(),
  );
}

function readFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return undefined;
  }
}

async function postEdit(
  harness: Harness,
  file: string | undefined,
  root: string,
): Promise<string> {
  if (file === undefined) return "";
  const hook = await editHook();
  const { isEvalInputFile } = await import("./eval-lock.js");
  const run = hook.postEditSteps(harness.postEdit, file, {
    nodeProject: existsSync(resolve(root, "package.json")),
    evalInput: isEvalInputFile(file),
  });
  if (run.has("compile")) runCli(root, ["compile"]);
  if (run.has("generate-types")) runCli(root, ["generate", "types"]);
  const nudge = await postEditNudge(run, file, root);
  return hook.decisionJson("PostToolUse", nudge, await harness.protocol());
}

/** The refs check and the test reminders, as one answer. */
async function postEditNudge(
  run: ReadonlySet<PostEditStep>,
  file: string,
  root: string,
): Promise<EditNudge> {
  const refs = run.has("refs");
  const reminders = run.has("eval-lock-nudge");
  if (!refs && !reminders) return { kind: "none" };
  // The CLI barrel, for an edit one of its checks answers — never otherwise.
  const cli = await import("./cli-main.js");
  const { mergeNudges } = await editHook();
  return mergeNudges(
    await guarded("refs", refs, () => cli.refsEditNudge(file, root, "throw")),
    await guarded("eval-lock-nudge", reminders, () =>
      Promise.resolve(cli.evalLockEditNudge(file, root, "throw")),
    ),
  );
}

/** A check that runs only when `wanted`; its throw becomes this entry's failure. */
async function guarded(
  step: PostEditStep,
  wanted: boolean,
  check: () => Promise<EditNudge>,
): Promise<EditNudge> {
  if (!wanted) return { kind: "none" };
  try {
    return await check();
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new EntryFailure(`the ${step} check failed: ${why}`, CONFIG_FIX);
  }
}

/** Run a CLI verb in `root`; its stdout and stderr both go to OUR stderr. */
function runCli(root: string, args: readonly string[]): void {
  // The exit code is not ours to report: a failed compile is the compiler's
  // message, already on stderr, exactly as `|| true` treated it in the script.
  spawnSync(process.execPath, [CLI, ...args], {
    cwd: root,
    stdio: ["ignore", 2, 2],
  });
}

/**
 * The one-line lint summary at session start, for a project that uses vigiles.
 * SessionStart stdout reaches the agent's context, so when the summary cannot
 * be produced (an invalid `.vigilesrc.json`, say) the reason goes there too.
 */
async function sessionStart(root: string): Promise<string> {
  const { usesVigiles } = await editHook();
  if (!usesVigiles(readFile(resolve(root, "package.json")))) return "";
  const run = spawnSync(process.execPath, [CLI, "lint", "--summary"], {
    cwd: root,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const summary = run.stdout.trim();
  if (summary !== "") return `${summary}\n`;
  if (run.status === 0) return "";
  const why = oneLine(run.stderr.trim().split("\n").at(-1) ?? "");
  const line = `vigiles: the lint summary could not run — ${why} (run npx vigiles lint to see it)`;
  return `${line}\n`;
}

async function main(): Promise<void> {
  const a = await answer(process.argv.slice(2), () => readFileSync(0, "utf-8"));
  // Exit only once both streams have flushed: a pipe write is async on macOS.
  process.stdout.write(a.stdout, () =>
    process.stderr.write(a.stderr, () => process.exit(a.code)),
  );
}

void main().catch((e: unknown) => {
  const why = e instanceof Error ? e.message : String(e);
  const line = oneLine(
    `vigiles: hook-entry failed — ${why}. Fix: ${REINSTALL}.`,
  );
  process.stderr.write(`${line}\n`, () => process.exit(1));
});
