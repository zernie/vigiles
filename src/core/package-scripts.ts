/**
 * What a project's `package.json` says about npm scripts (#742).
 *
 * "No file", "a file that does not parse" and "a file with no `scripts`" are
 * three different facts, so they are three cases of a union instead of one
 * `null` that each caller read its own way (compile passed every `npm run x`,
 * doc-refs failed every one). Pure: the caller hands in what reading the file
 * gave (`readNpmProject` in `./compile.ts` on disk), and `npmScriptRef` is the
 * one place that turns it into a verdict on a single reference.
 */
import * as Result from "effect/Result";
import { z } from "zod";
import type { ReadOutcome } from "./file-view.js";

/** What `package.json` says about scripts, one case per distinct fact. */
export type PackageScripts =
  | { readonly kind: "absent" }
  | { readonly kind: "malformed"; readonly reason: string }
  | { readonly kind: "no-scripts" }
  | {
      readonly kind: "scripts";
      readonly scripts: Readonly<Record<string, string>>;
    };

/** The project facts an `npm run <x>` / `npm <x>` reference is judged against. */
export interface NpmProject {
  readonly scripts: PackageScripts;
  /** npm runs `node server.js` for `start` when no `start` script is declared. */
  readonly hasServerJs: boolean;
}

// Only the part vigiles reads is checked; every other key passes through.
// A `scripts` that is not a string→string map is malformed even though the
// JSON parses (`"scripts": []`, `"scripts": {"test": 1}`).
const PackageJson = z.looseObject({
  scripts: z.record(z.string(), z.string()).optional(),
});

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

// eslint-disable-next-line functional/prefer-immutable-types -- effect/Result is a library class instance; its shape is not ours to freeze.
function parseJson(text: string): Result.Result<unknown, string> {
  try {
    const value: unknown = JSON.parse(text);
    return Result.succeed(value);
  } catch (e) {
    return Result.fail(messageOf(e));
  }
}

// npm strips a leading UTF-8 byte order mark before parsing (its
// json-parse-even-better-errors), so a manifest that starts with one works.
const BOM = "\uFEFF";
const withoutBom = (text: string): string =>
  text.startsWith(BOM) ? text.slice(BOM.length) : text;

function scriptsOfText(text: string): PackageScripts {
  const json = parseJson(withoutBom(text));
  if (Result.isFailure(json))
    return { kind: "malformed", reason: json.failure };
  const parsed = PackageJson.safeParse(json.success);
  if (!parsed.success) {
    // One line: the prettified issue list spans several.
    const reason = z.prettifyError(parsed.error).split("\n").join(" ");
    return { kind: "malformed", reason };
  }
  const { scripts } = parsed.data;
  return scripts === undefined
    ? { kind: "no-scripts" }
    : { kind: "scripts", scripts };
}

/** What reading `package.json` gave, as scripts. */
export function packageScriptsOf(read: ReadOutcome): PackageScripts {
  switch (read.kind) {
    case "missing":
      return { kind: "absent" };
    case "not-a-file":
      return { kind: "malformed", reason: "package.json is not a file" };
    case "unreadable":
      return { kind: "malformed", reason: `could not read (${read.code})` };
    case "text":
      return scriptsOfText(read.text);
  }
}

/** The script names `package.json` declares, in its order; empty unless `scripts`. */
export function scriptNames(pkg: PackageScripts): readonly string[] {
  return pkg.kind === "scripts" ? Object.keys(pkg.scripts) : [];
}

/** Why `package.json` could not be read, or null when it was (or is absent). */
export function malformedReason(pkg: PackageScripts): string | null {
  return pkg.kind === "malformed" ? pkg.reason : null;
}

/** Whether `package.json` declares a non-empty script `name`. */
export function hasScript(pkg: PackageScripts, name: string): boolean {
  return (
    pkg.kind === "scripts" &&
    Object.hasOwn(pkg.scripts, name) &&
    pkg.scripts[name] !== ""
  );
}

/** The verdict on one `npm run <name>` / `npm <name>` reference. */
export type NpmScriptVerdict =
  | { readonly kind: "declared" }
  /** No `package.json`: nothing to check the reference against. */
  | { readonly kind: "no-manifest" }
  | { readonly kind: "malformed"; readonly reason: string }
  | { readonly kind: "missing" };

/** A verdict that is a finding: npm could not run the reference, or it could not be checked. */
export type UnrunnableVerdict = Extract<
  NpmScriptVerdict,
  { readonly kind: "malformed" | "missing" }
>;

/** The one message for a reference that is a finding, shared by every surface. */
export function unrunnableMessage(
  name: string,
  verdict: UnrunnableVerdict,
): string {
  return verdict.kind === "malformed"
    ? `Script "${name}" could not be checked: package.json does not parse (${verdict.reason})`
    : `Script "${name}" not found in package.json`;
}

/**
 * Whether npm would find something to run for `name` in a readable manifest:
 * a declared script, `env` (built into `npm run`, it prints the script
 * environment), or `start` with a `server.js` (npm runs `node server.js`).
 */
function runnable(project: NpmProject, name: string): boolean {
  return (
    hasScript(project.scripts, name) ||
    name === "env" ||
    (name === "start" && project.hasServerJs)
  );
}

/** Judge a reference to script `name` the way npm would run it. */
export function npmScriptRef(
  project: NpmProject,
  name: string,
): NpmScriptVerdict {
  const pkg = project.scripts;
  switch (pkg.kind) {
    case "absent":
      return { kind: "no-manifest" };
    case "malformed":
      return { kind: "malformed", reason: pkg.reason };
    case "no-scripts":
    case "scripts":
      return runnable(project, name)
        ? { kind: "declared" }
        : { kind: "missing" };
  }
}
