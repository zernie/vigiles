/**
 * The one question `audit` may ask about a harness, and the one write it may
 * make because of the answer (#1025).
 *
 * When no `--harness=`, no `.vigilesrc.json#harnesses` and no harness's own
 * files decide, a person at a terminal is asked ONCE which harness the repo is
 * for, and the answer is remembered in the CWD's `.vigilesrc.json` — the file
 * every later run reads. Anyone else (headless, `--json`, `--md`,
 * `--no-interactive`) gets the fix line instead, and so does a person auditing
 * ANOTHER directory: the config read is the cwd's, so an answer about
 * `../other` written here would decide this repository's harness for good.
 *
 * The decision is pure and the IO (the question, the write) is injected, so
 * the whole path is unit-tested without a terminal.
 */
import type { HarnessAdapter } from "./core/adapter.js";
import {
  harnessRefusal,
  normalizeHarnessName,
  type NeedsChoice,
} from "./adapter-registry.js";

/** What the run looks like, as far as asking is concerned. */
export interface HarnessPromptContext {
  /** stdin AND stdout are a terminal. */
  readonly isTTY: boolean;
  /** `--json` / `--md`: a machine read, never a prompt. */
  readonly quiet: boolean;
  /** `--no-interactive` / `--yes`. */
  readonly noInteractive: boolean;
  /** The audited directory, absolute. */
  readonly target: string;
  /** The directory whose `.vigilesrc.json` this run reads, absolute. */
  readonly cwd: string;
}

/** Ask, or refuse with the fix: asking is only for a person, about the cwd. */
export function decideHarnessPrompt(
  ctx: HarnessPromptContext,
): "ask" | "refuse" {
  return ctx.isTTY && !ctx.quiet && !ctx.noInteractive && ctx.target === ctx.cwd
    ? "ask"
    : "refuse";
}

/** The outcome: a harness to run with (and remembered), or the fix line. */
export type HarnessChoice =
  | { readonly kind: "chosen"; readonly adapter: HarnessAdapter }
  | { readonly kind: "refused"; readonly message: string };

/** The IO the choice needs. */
export interface HarnessChoiceIo {
  /** Ask one question; resolves to the trimmed answer. */
  readonly ask: (question: string) => Promise<string>;
  /** Record `harnesses: { <name>: {} }` in `<configDir>/.vigilesrc.json`. */
  readonly remember: (configDir: string, harness: string) => void;
}

/**
 * Settle a `needs-choice` selection: ask (when {@link decideHarnessPrompt}
 * says so) and remember the answer in the cwd's config, or refuse. A blank or
 * unknown answer declines: nothing is written and the fix line is returned.
 */
export async function chooseHarness(
  sel: NeedsChoice,
  ctx: HarnessPromptContext,
  io: HarnessChoiceIo,
): Promise<HarnessChoice> {
  const refused: HarnessChoice = {
    kind: "refused",
    message: harnessRefusal(sel, { target: ctx.target, cwd: ctx.cwd }),
  };
  if (decideHarnessPrompt(ctx) === "refuse") return refused;
  const names = sel.candidates.map((a) => a.name);
  const why =
    sel.reason === "shared-only"
      ? `only files several tools read (${sel.paths.join(", ")})`
      : "no harness's own files";
  const answer = normalizeHarnessName(
    await io.ask(
      `Which harness is this repo for? It has ${why}. [${names.join("/")}] (Enter = skip): `,
    ),
  );
  const adapter = sel.candidates.find((a) => a.name === answer);
  if (adapter === undefined) return refused;
  io.remember(ctx.cwd, adapter.name);
  return { kind: "chosen", adapter };
}

/**
 * `existing` with `harnesses` declaring `harness` — the one key the prompt
 * writes; every other key is kept as it was.
 */
export function withHarnessDeclared(
  existing: Readonly<Record<string, unknown>>,
  harness: string,
): Readonly<Record<string, unknown>> {
  return { ...existing, harnesses: { [harness]: {} } };
}
