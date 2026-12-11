/**
 * The pure half of `testbud migrate`: how one vigiles-era file reads under the
 * testbud names. No file is read or written here; `src/migrate.ts` walks the
 * repository and hands each text in.
 *
 * Three kinds of text change, each recognised the way testbud recognises its
 * own output everywhere else, never by reading it loosely:
 *
 * - a module specifier (`vigiles`, `vigiles/spec`) through the TypeScript
 *   parser, so a string that merely says vigiles is never touched;
 * - a compiled markdown file by its stamp: re-minted by {@link addHash} only
 *   when the OLD stamp still verifies, so a hand edit is never blessed;
 * - a hook command line by string equality with the line the old release
 *   wrote ({@link legacyHookLines}), never by parsing it.
 */
import { extname } from "node:path";
import { sortBy } from "remeda";
import type TS from "typescript";
import { ts } from "./typescript-lazy.js";
import { sha256short } from "./hash.js";
import { addHash } from "./compile.js";
import { findLegacyIntegrityHeader } from "./integrity-header.js";
import { readFrontmatter } from "./frontmatter-read.js";
import type { IgnoreTest } from "./file-view.js";
import {
  LEGACY_NAME,
  hasLegacyMarkers,
  withCurrentMarkers,
} from "./legacy-names.js";

/** The name everything is moved to. */
export const CURRENT_NAME = "testbud";

/** The disk `migrate` reads and writes, handed in by the composition root. */
export interface MigrateDisk {
  readonly exists: (path: string) => boolean;
  readonly read: (path: string) => string;
  readonly write: (path: string, text: string) => void;
  readonly rename: (from: string, to: string) => void;
  /** A directory's entry names, sorted. */
  readonly list: (path: string) => readonly string[];
  /** A symbolic link's target (a dangling link included), or null when `path` is not a link. */
  readonly linkTarget: (path: string) => string | null;
  /** Point the link at `path` to `target` instead. */
  readonly relink: (path: string, target: string) => void;
  /** Files under `root` matching `pattern` (dot files included), `/`-separated, sorted. */
  readonly files: (
    root: string,
    pattern: string,
    ignore: IgnoreTest,
  ) => readonly string[];
}

/** The repository a run works on. */
export interface MigrateContext {
  readonly root: string;
  readonly disk: MigrateDisk;
}

/** One line of a run's report: a change it made, or something left for the user. */
export interface MigrateLine {
  readonly kind: "changed" | "todo";
  readonly text: string;
  /** A hook line was renamed, so the session check must be regenerated. */
  readonly rewired?: true;
}

/** A change made. */
export const changed = (text: string): MigrateLine => ({
  kind: "changed",
  text,
});

/** Something left for the user. */
export const todo = (text: string): MigrateLine => ({ kind: "todo", text });

/** `line` when `condition` holds, else nothing. */
export const when = (
  condition: boolean,
  line: MigrateLine,
): readonly MigrateLine[] => (condition ? [line] : []);

/** Write `next` at `path` (under the root) when it differs from `previous`; whether it did. */
export function writeIfChanged(
  ctx: MigrateContext,
  file: Readonly<{ path: string; next: string; previous: string }>,
): boolean {
  if (file.next === file.previous) return false;
  ctx.disk.write(file.path, file.next);
  return true;
}

/** JSON text parsed, or undefined when it is not JSON. */
export function jsonOf(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
}

/** `vigiles` → `testbud`, `vigiles/spec` → `testbud/spec`; any other specifier → undefined. */
export function currentModuleSpecifier(specifier: string): string | undefined {
  if (specifier === LEGACY_NAME) return CURRENT_NAME;
  return specifier.startsWith(`${LEGACY_NAME}/`)
    ? `${CURRENT_NAME}${specifier.slice(LEGACY_NAME.length)}`
    : undefined;
}

/** The script kind of each extension; anything else parses as JavaScript. */
const SCRIPT_KINDS: Readonly<Partial<Record<string, "TS" | "TSX" | "JSX">>> = {
  ".ts": "TS",
  ".mts": "TS",
  ".cts": "TS",
  ".tsx": "TSX",
  ".jsx": "JSX",
};

/** The script kind a file name parses as. */
function scriptKindOf(fileName: string): TS.ScriptKind {
  const kind = SCRIPT_KINDS[extname(fileName)];
  return kind === undefined ? ts.ScriptKind.JS : ts.ScriptKind[kind];
}

/** A string literal a node may name a module with. */
type Literal = Readonly<TS.StringLiteralLike>;

/** One syntactic place a module or rule is named in, read off one node. */
type LiteralAt = (node: Readonly<TS.Node>) => Literal | undefined;

/** `node` itself when it is a string literal. */
const literal = (node: Readonly<TS.Node> | undefined): Literal | undefined =>
  node !== undefined && ts.isStringLiteralLike(node) ? node : undefined;

/** `import … from "x"`, `export … from "x"`. */
const declarationLiteral: LiteralAt = (node) =>
  ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
    ? literal(node.moduleSpecifier)
    : undefined;

/** `import x = require("x")`. */
const referenceLiteral: LiteralAt = (node) =>
  ts.isExternalModuleReference(node) ? literal(node.expression) : undefined;

/** `declare module "x"`. */
const ambientLiteral: LiteralAt = (node) =>
  ts.isModuleDeclaration(node) ? literal(node.name) : undefined;

/** `import("x").T` in a type position. */
const importTypeLiteral: LiteralAt = (node) =>
  ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
    ? literal(node.argument.literal)
    : undefined;

/** `import("x")` and `require("x")`. */
const callLiteral: LiteralAt = (node) => {
  if (!ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  const loads =
    callee.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(callee) && callee.text === "require");
  return loads ? literal(node.arguments.at(0)) : undefined;
};

/** The name a call is made by: `f(…)` and `x.f(…)`. */
function calleeName(callee: Readonly<TS.Expression>): string | undefined {
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return ts.isIdentifier(callee) ? callee.text : undefined;
}

/**
 * The rule reference testbud proves itself (`enforce("vigiles/orphan-docs")`),
 * renamed: only the first argument of a call to `enforce`, so a string that
 * merely starts with the old name elsewhere is never touched.
 */
const enforceLiteral: LiteralAt = (node) => {
  if (!ts.isCallExpression(node) || calleeName(node.expression) !== "enforce")
    return undefined;
  const first = literal(node.arguments.at(0));
  return first?.text.startsWith(`${LEGACY_NAME}/`) === true ? first : undefined;
};

/** Every place a module or rule reference is read from. */
const LITERALS: readonly LiteralAt[] = [
  declarationLiteral,
  referenceLiteral,
  ambientLiteral,
  importTypeLiteral,
  callLiteral,
  enforceLiteral,
];

/** One replacement in a source text. */
interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** The edit one node needs: the characters between its quotes, renamed. */
function editAt(
  node: Readonly<TS.Node>,
  source: Readonly<TS.SourceFile>,
): readonly Edit[] {
  const found = LITERALS.map((at) => at(node)).find((l) => l !== undefined);
  const renamed =
    found === undefined ? undefined : currentModuleSpecifier(found.text);
  return found === undefined || renamed === undefined
    ? []
    : [
        {
          start: found.getStart(source) + 1,
          end: found.end - 1,
          text: renamed,
        },
      ];
}

/** The edits a node and everything under it need. */
function editsIn(
  node: Readonly<TS.Node>,
  source: Readonly<TS.SourceFile>,
): readonly Edit[] {
  return [
    ...editAt(node, source),
    ...node.getChildren(source).flatMap((child) => editsIn(child, source)),
  ];
}

/**
 * The source with every vigiles module specifier and `enforce("vigiles/…")`
 * reference renamed, or the same text when it names none. Only the characters
 * between the quotes change.
 */
export function withCurrentModuleSpecifiers(
  fileName: string,
  text: string,
): string {
  if (!text.includes(LEGACY_NAME)) return text;
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKindOf(fileName),
  );
  return sortBy(editsIn(source, source), [(e) => e.start, "desc"]).reduce(
    (out, e) => out.slice(0, e.start) + e.text + out.slice(e.end),
    text,
  );
}

/** What migrating one markdown file does. */
export type MarkdownMigration =
  | { readonly kind: "unchanged" }
  /** Hand-written: only its markers were renamed. */
  | { readonly kind: "markers"; readonly text: string }
  /** Compiled, and the old stamp verified: re-stamped under testbud. */
  | { readonly kind: "restamped"; readonly text: string }
  /**
   * Compiled, but edited by hand after the old compile: renamed, and the old
   * hash kept, so `testbud lint` still reports the edit.
   */
  | { readonly kind: "edited-since-compile"; readonly text: string };

/** One markdown file under the testbud names. */
export function migrateMarkdown(text: string): MarkdownMigration {
  const header = findLegacyIntegrityHeader(text);
  if (header === null)
    return hasLegacyMarkers(text)
      ? { kind: "markers", text: withCurrentMarkers(text) }
      : { kind: "unchanged" };
  if (sha256short(header.withoutHeader) !== header.hash)
    return { kind: "edited-since-compile", text: withCurrentMarkers(text) };
  return {
    kind: "restamped",
    text: addHash(withCurrentMarkers(header.withoutHeader), header.specFile),
  };
}

/** The command that removes a dependency, per package manager. */
const REMOVE_COMMAND: Readonly<Record<string, string>> = {
  npm: "npm uninstall",
  pnpm: "pnpm remove",
  yarn: "yarn remove",
  bun: "bun remove",
  deno: "deno remove",
};

/** The command that removes the old package, as `manager` spells it. */
export function removeLegacyPackageCommand(manager: string): string {
  return `${REMOVE_COMMAND[manager] ?? REMOVE_COMMAND.npm} ${manager === "deno" ? "npm:" : ""}${LEGACY_NAME}`;
}

/**
 * Whether markdown declares rules in a top-level `vigiles:` frontmatter key.
 * Reported, not rewritten: re-emitting YAML would lose the author's layout.
 */
export function hasLegacyFrontmatterKey(markdown: string): boolean {
  const { data } = readFrontmatter(markdown);
  return data !== null && Object.hasOwn(data, LEGACY_NAME);
}

/** A config `extends` value with each `vigiles:<preset>` renamed. */
export function currentExtends(value: unknown): unknown {
  const one = (v: unknown): unknown =>
    typeof v === "string" && v.startsWith(`${LEGACY_NAME}:`)
      ? `${CURRENT_NAME}:${v.slice(LEGACY_NAME.length + 1)}`
      : v;
  return Array.isArray(value) ? value.map(one) : one(value);
}
