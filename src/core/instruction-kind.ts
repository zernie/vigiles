/**
 * instruction-kind.ts — is an instruction file INSTRUCTIONS, or a REDIRECT that
 * carries none of its own? The one answer `lint`, `audit` and `init` ask before
 * demanding a spec for a file (#765).
 *
 * A `CLAUDE.md` whose whole content is `@AGENTS.md` gives the harness nothing
 * but a pointer: the obligation to have a spec belongs to the file it points
 * at, which is linted on its own. Demanding a spec for the pointer made `lint`
 * fail on twelve such files in one real monorepo right after `init`.
 *
 * 🔴 EVERY DOUBT FALLS TO "INSTRUCTIONS". A file wrongly called a redirect is
 * skipped by `lint` and `init` — a silent wrong green — while a pointer wrongly
 * called instructions only costs a spec nobody needed. So a file is a redirect
 * only when ALL of these hold:
 *
 * 1. at least one harness the repo declares LOADS it at its folder (its own
 *    load model decides, so OpenCode's CLAUDE.md fallback, which an `AGENTS.md`
 *    beside it suppresses, counts only when it really loads);
 * 2. EVERY such harness follows `@` imports and reads the file as nothing but
 *    import lines (an adapter without `experimental_redirectTargets` never does: to Codex an
 *    `AGENTS.md` holding `@CLAUDE.md` is dead text), and they agree on the
 *    targets;
 * 3. every target stays inside the repository, exists, and is a file `lint`
 *    walks with the rule on, so the obligation really moves there;
 * 4. no target is itself a redirect by shape (two files pointing at each other
 *    would otherwise pass with no instructions at all). Not recursive.
 *
 * Pure: the root composes the loaders and the reads.
 */

import { isRepoRootedImport, resolveImportPath } from "./instruction-chain.js";
import type { PluginLayout } from "./layout.js";

/** What an instruction file is to the harnesses that load it. */
export type InstructionKind =
  | { readonly kind: "instructions" }
  | {
      readonly kind: "redirect";
      /** Repo-relative POSIX paths it points at, resolved from the file. */
      readonly to: readonly string[];
    };

/** The default, and the answer to every doubt. */
export const INSTRUCTIONS: InstructionKind = { kind: "instructions" };

/** One declared harness, as this check needs it. */
export interface InstructionLoader {
  /**
   * Does this harness load the file named `name` from a folder holding
   * `folder` (file name → text)? Answered by the adapter's own load model.
   */
  readonly loads: (
    folder: Readonly<Record<string, string>>,
    name: string,
  ) => boolean;
  /**
   * The import tokens (without `@`) a file consists of, or `undefined` when it
   * carries anything else. Absent: this harness does not follow imports.
   */
  readonly redirectTargets?: (text: string) => readonly string[] | undefined;
}

/** What the check reads besides the file itself. */
export interface KindContext {
  readonly loaders: readonly InstructionLoader[];
  /** A repo-relative file's text, or `undefined` when it does not exist. */
  readonly read: (path: string) => string | undefined;
  /** Is this repo-relative file walked by `lint` with the spec rule on? */
  readonly isLinted: (path: string) => boolean;
  /** The instruction file names the declared harnesses recognise. */
  readonly names: readonly string[];
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const dirOf = (path: string): string =>
  path.slice(0, path.length - nameOf(path).length);

/** The instruction files in `path`'s folder, keyed by name, as a loader sees them. */
function folderOf(
  ctx: KindContext,
  path: string,
  text: string,
): Readonly<Record<string, string>> {
  const dir = dirOf(path);
  const entries = ctx.names.flatMap((name) => {
    const own = `${dir}${name}` === path ? text : ctx.read(`${dir}${name}`);
    return own === undefined ? [] : [[name, own] as const];
  });
  return Object.fromEntries(entries);
}

/** The shared targets of every loader that loads the file, else `undefined`. */
function shapeTargets(
  owners: readonly InstructionLoader[],
  text: string,
): readonly string[] | undefined {
  const all = owners.map((o) => o.redirectTargets?.(text));
  const first = all[0];
  const key = first?.join("\u0000");
  const agree = all.every((t) => t !== undefined && t.join("\u0000") === key);
  return agree ? first : undefined;
}

/** The loaders that load `path` (with `text`) at its folder. */
function ownersOf(
  ctx: KindContext,
  path: string,
  text: string,
): readonly InstructionLoader[] {
  const folder = folderOf(ctx, path, text);
  return ctx.loaders.filter((l) => l.loads(folder, nameOf(path)));
}

/** Does the resolved target carry the obligation itself (conditions 3 and 4)? */
function carriesObligation(ctx: KindContext, target: string): boolean {
  const text = ctx.read(target);
  // Only an instruction file owes a spec: a skill or a doc is linted, yet
  // carries no instructions-spec obligation for the pointer to hand over.
  const owes = ctx.names.includes(nameOf(target)) && ctx.isLinted(target);
  if (text === undefined || !owes) return false;
  const owners = ownersOf(ctx, target, text);
  return owners.length === 0 || shapeTargets(owners, text) === undefined;
}

/** Is `path` (holding `text`) instructions or a redirect? See the module header. */
export function instructionKindOf(
  ctx: KindContext,
  path: string,
  text: string,
): InstructionKind {
  const owners = ownersOf(ctx, path, text);
  const tokens = owners.length === 0 ? undefined : shapeTargets(owners, text);
  if (tokens === undefined || !tokens.every(isRepoRootedImport)) {
    return INSTRUCTIONS;
  }
  const to = tokens.map((t) => resolveImportPath(path, t));
  const moved = to.every((t) => t !== path && carriesObligation(ctx, t));
  return moved ? { kind: "redirect", to } : INSTRUCTIONS;
}

/**
 * A harness, as {@link instructionKindOf} needs it, from its layout alone: it
 * LOADS a file when its own instruction chain lists the file as loaded at that
 * folder, and its redirect shape is its layout's `experimental_redirectTargets`.
 */
export function loaderOf(layout: PluginLayout): InstructionLoader {
  return {
    loads: (folder, name) =>
      layout.instructionChain(folder).loaded.some((f) => f.path === name),
    redirectTargets: layout.experimental_redirectTargets,
  };
}
