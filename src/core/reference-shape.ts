/**
 * Is this markdown reference a PATH into the repository at all? The first half
 * of the dead-reference detector (`./instruction-references.ts` resolves what
 * this keeps). Pure, node-free, harness-agnostic.
 *
 * The candidates come from the PARSE (`proseRefs` in `./markdown.ts`): a link
 * or image destination, or a code span standing in prose. What this module
 * decides is the token's SHAPE, which is not a structured language — a code
 * span is free text the author typed, and a path, a MIME type, a git branch, a
 * method call and a placeholder all look alike. So it is a list of named
 * shapes, each with the reason it is not a reference, and every one has a
 * fixture that stays silent (`./reference-shape.test.ts`).
 *
 * 🔴 PRECISION OVER RECALL, and the history is why. `doc-refs` checked builder
 * calls in fenced code and found 0 true positives over 2 582 markdown files: a
 * fence in prose is a drawing of config. The same holds for a code span that
 * only LOOKS like a path. Measured on this repository's own instruction files
 * and skills: of 22 slash-less code spans with a file extension that resolved
 * nowhere, 21 named a KIND of file (`.spec.ts`, `biome.json`, `ruff.toml` in a
 * list of what a target repository might carry), one a real missing file. So
 * a code span is a candidate only when it has a directory part: `a/b.md` with
 * a known extension, or `a/b/` ending in a slash. An extensionless span
 * without the slash (`origin/main`, `tools/list`, `application/json`) is never
 * one: a branch, an RPC method and a MIME type are that shape too. And every
 * code span is {@link ReferenceCandidate.gated}: a shipped skill describes the
 * repository it is USED in (`repro/studies.json` of the paper being written),
 * so a span into a directory this repository does not have is not reported.
 */

/** How the reference was written: a link/image destination, or a code span. */
export type ReferenceVia = "link" | "code";

/** A token this module keeps: a repo-relative-looking path to resolve. */
export interface ReferenceCandidate {
  /** The reference exactly as written (the link destination, the span's text). */
  readonly token: string;
  /** The path to resolve: the token minus `./`, an anchor, a query, a `:line` suffix. */
  readonly path: string;
  readonly via: ReferenceVia;
  /**
   * A code span: resolve it only when its directory exists from some base,
   * else it points into another repository's tree, not this one's.
   * A link is never gated: it is the author's explicit pointer.
   */
  readonly gated: boolean;
}

/**
 * Extensions a file reference ends in. A slash-less code span is a candidate
 * only with one of these, because a dotted identifier is the same shape:
 * `console.log`, `process.env.X`, `foo.bar` and `e.g` all end in something
 * that would read as an extension. `log` is left out for that reason.
 */
const KNOWN_EXTENSIONS: ReadonlySet<string> = new Set([
  ...[
    "md",
    "mdx",
    "markdown",
    "txt",
    "rst",
    "adoc",
    "tex",
    "bib",
    "cls",
    "sty",
  ],
  ...["json", "jsonc", "json5", "jsonl", "yaml", "yml", "toml", "ini", "cfg"],
  ...["conf", "xml", "csv", "tsv", "lock", "env", "properties", "plist"],
  ...["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "vue", "svelte"],
  ...["py", "pyi", "ipynb", "rb", "go", "rs", "java", "kt", "kts", "scala"],
  ...["c", "h", "cc", "cpp", "hpp", "cs", "swift", "m", "php", "lua", "r"],
  ...["sh", "bash", "zsh", "fish", "ps1", "bat", "cmd", "sql", "graphql"],
  ...["proto", "tf", "hcl", "nix", "html", "htm", "css", "scss", "sass"],
  ...["svg", "png", "jpg", "jpeg", "gif", "webp", "ico", "pdf", "wasm"],
  ...["gradle", "mk", "cmake", "dockerfile", "patch", "diff", "spec"],
]);

/**
 * Directories a build, a package manager or a tool WRITES. A reference into
 * one names output: absent in a fresh checkout, present after a build, never
 * a broken pointer in the file that mentions it.
 */
export const OUTPUT_DIRS: ReadonlySet<string> = new Set([
  ...["dist", "build", "out", "coverage", "target", "node_modules"],
  ...[".next", ".nuxt", ".turbo", ".cache", ".vigiles", ".git"],
  ...["__pycache__", ".venv", "venv", ".pytest_cache", ".mypy_cache"],
]);

/** Placeholder segments: `foo/bar.md` is an example, not a file. */
const PLACEHOLDER_SEGMENT = /^(?:foo|bar|baz|qux)(?:\.[^./]+)?$/i;
/** Placeholder text anywhere in the token. */
const PLACEHOLDER_TEXT = /YYYY|NNN|xxx|XXX|\.\.\./;
/** `scheme:` — a URL, `mailto:`, `node:fs`, `npm:x`, `C:\`. Not `x.ts:12`. */
const SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d)/i;
/**
 * The characters a path in prose is made of. Anything else marks another
 * shape: `+` a MIME type, `()` a call, `=` an assignment, `,` a list, a space
 * a command. Letters of any script, so a file named in another language is a
 * path.
 */
const PATH_CHARS = /^[\p{L}\p{N}_./@-]+$/u;
/** Characters that make a token a pattern, a variable or an escape: never one file. */
const NOT_ONE_FILE = /[*?{}[\]<>$%~\\|]/;
/**
 * Words saying the line's file is MADE, not read: "writes `out/report.json`",
 * "the generated `api.md`". Such a file is absent until something runs.
 */
const PRODUCED_WORDS: ReadonlySet<string> = new Set([
  ...["generate", "generates", "generated", "generating"],
  ...["create", "creates", "created", "creating"],
  ...["write", "writes", "written", "emit", "emits", "emitted"],
  ...["output", "outputs", "produce", "produces", "produced"],
  ...["gitignored", "git-ignored"],
]);

/** Whether a word of the line is one of {@link PRODUCED_WORDS}. */
const saysProduced = (line: string): boolean =>
  line
    .toLowerCase()
    .split(/[^\p{L}-]+/u)
    .some((w) => PRODUCED_WORDS.has(w));

/** A `:12` or `:12:3` line suffix, as an editor and a stack trace write it. */
const LINE_SUFFIX = /:\d+(?::\d+)?$/;

/** The token minus what is not part of the path: an anchor, a query, a line suffix, a leading `./`. */
function pathPart(token: string, via: ReferenceVia): string | null {
  const hash = token.indexOf("#");
  const beforeHash = hash === -1 ? token : token.slice(0, hash);
  // In a code span `path.ts#symbol` is a symbol reference (`refs.ts` owns it);
  // a markdown file's `#heading` is an anchor, and the file is the reference.
  if (via === "code" && hash !== -1 && !/\.mdx?$/i.test(beforeHash))
    return null;
  const query = via === "link" ? beforeHash.indexOf("?") : -1;
  const noQuery = query === -1 ? beforeHash : beforeHash.slice(0, query);
  return noQuery.replace(LINE_SUFFIX, "").replace(/^(?:\.\/)+/, "");
}

/** The token is something other than one relative path: a URL, absolute, a pattern, a variable. */
function isNotARelativePath(token: string): boolean {
  return (
    token === "" ||
    /\s/.test(token) ||
    SCHEME.test(token) ||
    token.startsWith("/") ||
    token.startsWith("@")
  );
}

/** The path is a placeholder, a pattern, or not made of path characters. */
function isNotAConcretePath(path: string): boolean {
  if (path === "" || path === "." || path === "..") return true;
  if (NOT_ONE_FILE.test(path) || !PATH_CHARS.test(path)) return true;
  if (PLACEHOLDER_TEXT.test(path) || path.includes("path/to/")) return true;
  return path.split("/").some((s) => PLACEHOLDER_SEGMENT.test(s));
}

/**
 * A `.local` name (`settings.local.json`, `.env.local`, `CLAUDE.local.md`) is,
 * by the convention every tool that reads one follows, a file each person
 * keeps uncommitted.
 */
const LOCAL_ONLY = /\.local(?:\.|$)/;

/** The last segment of a path: its file or directory name. */
const lastSegment = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1);

/** The path runs through a directory a build or a tool writes, or names a local-only file. */
export function isUnderOutputDir(path: string): boolean {
  return (
    path.split("/").some((s) => OUTPUT_DIRS.has(s)) ||
    LOCAL_ONLY.test(lastSegment(path))
  );
}

/** Whether the last segment ends in a known file extension. */
function hasKnownExtension(path: string): boolean {
  const last = lastSegment(path);
  const dot = last.lastIndexOf(".");
  return dot > 0 && KNOWN_EXTENSIONS.has(last.slice(dot + 1).toLowerCase());
}

/**
 * A code span is a candidate when it has a directory part and either a known
 * extension or a trailing slash, and is always `gated` (see
 * {@link ReferenceCandidate.gated}). A link destination is the author's
 * explicit pointer, so any relative one counts, ungated.
 */
function shapeOf(
  path: string,
  via: ReferenceVia,
): { readonly gated: boolean } | null {
  if (via === "link") return { gated: false };
  if (!path.replace(/\/$/, "").includes("/")) return null;
  return hasKnownExtension(path) || path.endsWith("/") ? { gated: true } : null;
}

/**
 * The candidate a reference makes, or `null` when it is not a path into the
 * repository. `line` is the source line it sits on, read only for the
 * produced-file cue.
 */
export function referenceCandidate(
  value: string,
  via: ReferenceVia,
  line: string,
): ReferenceCandidate | null {
  const token = value.trim();
  if (isNotARelativePath(token) || saysProduced(line)) return null;
  const path = pathPart(token, via);
  if (path === null || isNotAConcretePath(path) || isUnderOutputDir(path))
    return null;
  const shape = shapeOf(path, via);
  return shape === null ? null : { token, path, via, gated: shape.gated };
}
