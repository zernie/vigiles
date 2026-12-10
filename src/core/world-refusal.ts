/**
 * Why a runner refuses a world before the agent starts, and the one line that
 * names what to change. Shared by `paid_runEval`'s repo workspace
 * (`./workspace.ts`, which re-exports it) and `runHarnessTest`'s project world
 * (`./harness-world.ts`, `src/host/snapshot.io.ts`). Pure.
 */

/**
 * Why a runner refuses a world before the agent starts: `paid_runEval`'s
 * workspace, or a `runHarnessTest` project and its extensions. Every kind is
 * harness-neutral; a harness-specific refusal is the adapter's data
 * (`adapter-refused`), so a third-party adapter adds its own without core.
 *
 * @public
 */
export type WorkspaceRefusal =
  | { readonly kind: "workspace-with-repo-project" }
  | { readonly kind: "cache-not-supported-with-workspace" }
  | {
      readonly kind: "harness-not-driven";
      readonly declared: readonly string[];
      readonly driven: string;
    }
  | { readonly kind: "ref-not-a-commit"; readonly ref: string }
  | { readonly kind: "not-a-git-work-tree"; readonly dir: string }
  | { readonly kind: "trial-dir-inside-repo"; readonly dir: string }
  | {
      readonly kind: "link-outside-world";
      readonly links: readonly string[];
    }
  | {
      readonly kind: "not-enough-disk";
      readonly neededBytes: number;
      readonly freeBytes: number;
    }
  | {
      /** A fixture key, overlay key or `includeIgnored` entry that is not a path inside the copy. */
      readonly kind: "path-outside-copy";
      readonly field: string;
      readonly path: string;
    }
  | {
      /** An `includeIgnored` entry that git tracks (already copied) or that is not there. */
      readonly kind: "include-ignored-invalid";
      readonly path: string;
      readonly why: "tracked" | "missing" | "no-git";
    }
  | {
      readonly kind: "extension-not-supported";
      readonly extension: string;
      readonly harness: string;
      readonly supported: readonly string[];
    }
  | {
      /** Commit mode, and a filter (LFS) owns these paths: their stored bytes are pointers. */
      readonly kind: "filtered-content-in-commit";
      readonly paths: readonly string[];
    }
  | { readonly kind: "submodule-not-checked-out"; readonly path: string }
  | {
      /** The project enables extensions the clean HOME does not have, so they would silently not load. */
      readonly kind: "declared-extension-not-delivered";
      readonly extensions: readonly string[];
    }
  | {
      /** A hook line in the copy runs a file the copy does not hold. */
      readonly kind: "hook-file-missing";
      readonly paths: readonly string[];
    }
  | {
      readonly kind: "harness-too-old";
      readonly harness: string;
      readonly version: string;
      readonly minimum: string;
      readonly cure: string;
    }
  | {
      readonly kind: "harness-version-unparsable";
      readonly harness: string;
      readonly raw: string;
    }
  | {
      readonly kind: "adapter-refused";
      readonly harness: string;
      readonly why: string;
      readonly cure: string;
    }
  | {
      readonly kind: "spec-invalid";
      readonly issues: readonly {
        readonly kind: string;
        readonly path: string;
        readonly message: string;
      }[];
    };

/** One line per refusal, naming what to change. */
export function describeWorkspaceRefusal(r: WorkspaceRefusal): string {
  return describeWorldRefusal(r) ?? describeEvalRefusal(r);
}

/** The refusals the eval workspace raised before the harness-test world joined it. */
function describeEvalRefusal(r: WorkspaceRefusal): string {
  switch (r.kind) {
    case "workspace-with-repo-project":
      return "experimental_workspace is set and an arm's project is a `{ dir }` copy: a trial's world is the workspace, so an arm's project must be `{ files }`, written over it";
    case "cache-not-supported-with-workspace":
      return 'experimental_workspace needs cache: "off" (a replayed trial has no git tree to score)';
    case "harness-not-driven":
      return `the workspace declares ${r.declared.join(", ")} in .testbudrc.json; paid_runEval drives ${r.driven} only`;
    case "ref-not-a-commit":
      return `experimental_workspace.ref ${r.ref} is not a commit in the repository`;
    case "not-a-git-work-tree":
      return `${r.dir} is not a git work tree; a project { dir } and experimental_workspace.dir are copied as git sees them (use { files } for a folder git does not track)`;
    case "trial-dir-inside-repo":
      return `the temp dir for trials (${r.dir}) is inside the workspace repository; set TMPDIR outside it`;
    case "link-outside-world":
      return `links that leave the repository, so a trial would write outside its copy: ${r.links.join(", ")}`;
    case "not-enough-disk":
      return `not enough disk for the trial copies: need ${mb(r.neededBytes)}, ${mb(r.freeBytes)} free`;
    default:
      return describeRunRefusal(r) ?? r.kind;
  }
}

function describeIgnoredRefusal(
  path: string,
  why: "tracked" | "missing" | "no-git",
): string {
  switch (why) {
    case "tracked":
      return `includeIgnored "${path}" is tracked by git, so it is already in the copy; drop it from includeIgnored`;
    case "missing":
      return `includeIgnored "${path}" is not in the work tree; build or install it first, or drop it`;
    case "no-git":
      return `includeIgnored "${path}" names an ignored path, but its folder is not a git work tree, so nothing is ignored and the whole folder is copied; drop it`;
  }
}

/** The project-copy refusals, or undefined for another kind. */
function describeWorldRefusal(r: WorkspaceRefusal): string | undefined {
  switch (r.kind) {
    case "path-outside-copy":
      return `${r.field} path "${r.path}" is not a relative path inside the copy (absolute, empty, or it leaves through ..)`;
    case "include-ignored-invalid":
      return describeIgnoredRefusal(r.path, r.why);
    case "filtered-content-in-commit":
      return `a filter (LFS) owns ${r.paths.join(", ")}, so the commit holds pointers, not the bytes; use the working tree: drop ref`;
    case "submodule-not-checked-out":
      return `submodule ${r.path} is not checked out, so its files cannot be copied; run git submodule update --init ${r.path}`;
    default:
      return undefined;
  }
}

/** The run-time refusals of a harness test, or undefined for another kind. */
function describeRunRefusal(r: WorkspaceRefusal): string | undefined {
  switch (r.kind) {
    case "extension-not-supported":
      return `extension kind "${r.extension}": ${r.harness} loads ${loads(r.supported)} in a test run`;
    case "declared-extension-not-delivered":
      return `the project enables ${r.extensions.join(", ")}, which the clean HOME does not have, so the run would silently load none of it; deliver each with extensions: [{ kind, dir }]`;
    case "hook-file-missing":
      return `hook lines run files the copy does not hold: ${r.paths.join(", ")}; if git ignores them (build output, dependencies), name them in project: { dir, includeIgnored }`;
    case "harness-too-old":
      return `${r.harness} ${r.version} is older than ${r.minimum}, the minimum a harness test needs; ${r.cure}`;
    case "harness-version-unparsable":
      return `cannot read a version from ${r.harness} --version ("${r.raw}"), and a run on an unknown binary is not a test result`;
    case "adapter-refused":
      return `${r.harness}: ${r.why}; ${r.cure}`;
    case "spec-invalid":
      return r.issues
        .map((i) => (i.path === "" ? i.message : `${i.path}: ${i.message}`))
        .join("; ");
    default:
      return undefined;
  }
}

const loads = (kinds: readonly string[]): string =>
  kinds.length === 0 ? "no extension" : "only " + kinds.join(", ");

const mb = (bytes: number): string => `${Math.ceil(bytes / 1_048_576)} MB`;

/** The thrown form, so a caller can read `refusal` instead of the message. */
export class WorkspaceRefusalError extends Error {
  constructor(
    readonly refusal: WorkspaceRefusal,
    runner = "paid_runEval",
  ) {
    super(`${runner}: ${describeWorkspaceRefusal(refusal)}`);
    this.name = "WorkspaceRefusalError";
  }
}
