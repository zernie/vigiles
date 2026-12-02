/**
 * The world of one `runHarnessTest` run, built before the agent starts, in the
 * order the refusals must come:
 *
 * 1. the binary's version (`runtime.versionCheck`): too old or unparsable is
 *    refused, since a run on an unknown binary is not a test result;
 * 2. the plan (`planHarnessWorld`, pure): every path the spec names is parsed,
 *    HOME sits beside the project copy, never inside it;
 * 3. the snapshots: byte copies of the working tree as the user's git sees
 *    it, each with a digest;
 * 4. the preflight over the COPY: a hook line whose file the copy lacks, and an
 *    extension the copy enables that no snapshot delivers;
 * 5. the adapter's `prepareWorld`: its files (trust, the user layer) and env.
 *
 * Every read and write goes through the injected {@link WorldHost}. Any
 * refusal removes the run dir and throws {@link WorkspaceRefusalError}.
 */
import * as Result from "effect/Result";

import type { HarnessAdapter } from "./core/adapter.js";
import type { DeclaredHook, HarnessTestDriver } from "./core/harness-driver.js";
import type { HarnessTestSpec } from "./core/harness-test-spec.js";
import type { Extension, Project } from "./core/project.js";
import {
  planHarnessWorld,
  type PlannedProject,
  type WorldPlan,
} from "./core/harness-world.js";
import { relPath } from "./core/project.js";
import type { WorldHost } from "./core/world-host.js";
import {
  WorkspaceRefusalError,
  type WorkspaceRefusal,
} from "./core/world-refusal.js";
import { diskHookInventory, diskHookScan } from "./hook-inventory.js";
import { scanHookScripts } from "./scan-core.js";

/**
 * One extension as the run loads it.
 *
 * @public
 */
export interface LoadedExtension {
  readonly kind: string;
  /** The snapshot dir handed to the harness. */
  readonly dir: string;
  /** The tree digest of the bytes it was loaded from. */
  readonly digest: string;
}

/** A world ready to run in. */
export interface BuiltWorld {
  readonly runDir: string;
  readonly projectDir: string;
  readonly homeDir: string;
  /** The tree digest of the project copy. */
  readonly digest: string;
  readonly extensions: readonly LoadedExtension[];
  /** The env the adapter's `prepareWorld` asked for. */
  readonly env: Readonly<Record<string, string>>;
  /** The version `versionCheck` accepted. */
  readonly version: string;
  /** The hooks the copy registers. */
  readonly declared: readonly DeclaredHook[];
}

/** Extra files and user-layer settings a run adds (an output style). */
export interface WorldAdditions {
  readonly files: Readonly<Record<string, string>>;
  readonly settings?: Readonly<Record<string, unknown>>;
}

/** The adapter, its driver and the host one world is built with. */
export interface WorldTools {
  readonly adapter: HarnessAdapter;
  readonly driver: HarnessTestDriver;
  readonly host: WorldHost;
  /** The runner a refusal names. Default `runHarnessTest`. */
  readonly runner?: string;
}

/** What a world is built from: the one project and the extensions beside it. */
export interface WorldSource {
  readonly project: Project;
  readonly extensions: readonly Extension[];
}

/** Thrown in place of a return: the first refusal, naming its runner. */
class Refused extends Error {
  constructor(readonly refusal: WorkspaceRefusal) {
    super(refusal.kind);
  }
}

const refuse = (refusal: WorkspaceRefusal): never => {
  throw new Refused(refusal);
};

/** Run `build`, turning a refusal into the {@link WorkspaceRefusalError} of `runner`. */
function naming<T>(runner: string, build: () => T): T {
  try {
    return build();
  } catch (e) {
    if (e instanceof Refused)
      throw new WorkspaceRefusalError(e.refusal, runner);
    throw e;
  }
}

/** The binary's version, or a refusal naming the minimum. */
function acceptedVersion({ driver, host }: WorldTools): string {
  const { runtime } = driver;
  const raw = host.agentVersion(runtime.agentBinary);
  const check = runtime.versionCheck(raw);
  switch (check.kind) {
    case "supported":
      return check.version;
    case "too-old":
      return refuse({
        ...check,
        kind: "harness-too-old",
        harness: runtime.name,
      });
    case "unparsable":
      return refuse({
        kind: "harness-version-unparsable",
        harness: runtime.name,
        raw,
      });
  }
}

/** The project with the run's extra files written into the copy. */
function withFiles(
  project: PlannedProject,
  files: Readonly<Record<string, string>>,
): PlannedProject {
  const extra = Object.entries(files).map(([raw, text]) => {
    const p = relPath(raw);
    return p === undefined
      ? refuse({ kind: "path-outside-copy", field: "outputStyle", path: raw })
      : ([p, text] as const);
  });
  return project.kind === "fixture"
    ? { ...project, files: [...project.files, ...extra] }
    : { ...project, overlay: [...project.overlay, ...extra] };
}

/** Each snapshot's digest, or the first refusal. */
function copyAll(
  host: WorldHost,
  plan: WorldPlan,
  files: Readonly<Record<string, string>>,
): {
  readonly digest: string;
  readonly extensions: readonly LoadedExtension[];
} {
  const project = host.copyProject(
    withFiles(plan.project, files),
    plan.layout.projectDir,
  );
  const digest = Result.isSuccess(project)
    ? project.success
    : refuse(project.failure);
  const extensions = plan.extensions.map((e): LoadedExtension => {
    if (e.placement === "in-project")
      return { kind: e.kind, dir: e.loadDir, digest };
    const own = host.copyExtension(e);
    return Result.isSuccess(own)
      ? { kind: e.kind, dir: e.loadDir, digest: own.success }
      : refuse(own.failure);
  });
  return { digest, extensions };
}

/** Refuse a hook line whose file the copy lacks; return what the copy declares. */
function preflightHooks(
  { adapter, host }: WorldTools,
  dir: string,
): readonly DeclaredHook[] {
  const reading = {
    disk: host.hookReads(dir),
    dependencies: "present" as const,
  };
  const inventory = diskHookInventory(dir, [adapter.layout], reading);
  const { hooks } = scanHookScripts(
    inventory,
    diskHookScan(dir, adapter.layout, reading),
  );
  const missing = hooks
    .filter((h) => h.status === "missing")
    .map((h) => h.script);
  if (missing.length > 0) refuse({ kind: "hook-file-missing", paths: missing });
  return inventory.map((e) => ({ event: e.event, source: e.command }));
}

/** Refuse an extension the copy enables that no snapshot delivers. */
function preflightExtensions(
  { driver, host }: WorldTools,
  projectDir: string,
  extensions: readonly LoadedExtension[],
): void {
  const undelivered = driver.declaredExtensions(
    host.reader(projectDir),
    extensions.map((e) => host.reader(e.dir)),
  );
  if (undelivered.length > 0)
    refuse({
      kind: "declared-extension-not-delivered",
      extensions: undelivered,
    });
}

/** Ask the adapter for its world files and env; write the files. */
function prepare(
  { driver, host }: WorldTools,
  plan: WorldPlan,
  world: {
    readonly extensions: readonly LoadedExtension[];
    readonly settings: Readonly<Record<string, unknown>> | undefined;
  },
): Readonly<Record<string, string>> {
  host.makeDir(plan.layout.homeDir);
  const prepared = driver.prepareWorld({
    ...plan.layout,
    extensions: world.extensions.map((e) => ({ kind: e.kind, dir: e.dir })),
    ...(world.settings === undefined ? {} : { settings: world.settings }),
  });
  if (prepared.kind === "adapter-refused") return refuse(prepared);
  prepared.writes.forEach((w) => {
    host.writeFile(w.path, w.text);
  });
  return prepared.env;
}

/** The plan of `source` in a fresh run dir, or a refusal. */
function planOf(
  host: WorldHost,
  source: WorldSource,
  runDir: string,
): WorldPlan {
  const planned = planHarnessWorld({ ...source, runDir }, host.cwd());
  return planned.kind === "plan" ? planned.plan : refuse(planned.refusal);
}

/** The spec's project and extensions; a refused extension type carries no value. */
const sourceOf = (spec: HarnessTestSpec): WorldSource => ({
  project: spec.project,
  extensions: (spec.extensions ?? []).flatMap((e) => ("kind" in e ? [e] : [])),
});

/** Everything after the version check, inside one run dir. */
function buildIn(
  tools: WorldTools,
  source: WorldSource,
  { runDir, add }: { readonly runDir: string; readonly add: WorldAdditions },
): Omit<BuiltWorld, "version"> {
  const plan = planOf(tools.host, source, runDir);
  const { digest, extensions } = copyAll(tools.host, plan, add.files);
  const { projectDir, homeDir } = plan.layout;
  const declared = preflightHooks(tools, projectDir);
  preflightExtensions(tools, projectDir, extensions);
  const settings = add.settings;
  const env = prepare(tools, plan, { extensions, settings });
  return { runDir, projectDir, homeDir, digest, extensions, env, declared };
}

/**
 * Build the world of one run. Throws {@link WorkspaceRefusalError} on the
 * first refusal, having removed the run dir.
 */
export function buildHarnessWorld(
  tools: WorldTools,
  spec: HarnessTestSpec,
  add: WorldAdditions,
): BuiltWorld {
  return naming(tools.runner ?? "runHarnessTest", () => {
    const version = acceptedVersion(tools);
    return { ...inFreshDir(tools, sourceOf(spec), add), version };
  });
}

/** {@link buildIn} in a fresh run dir, removed again when the build throws. */
function inFreshDir(
  tools: WorldTools,
  source: WorldSource,
  add: WorldAdditions,
): Omit<BuiltWorld, "version"> {
  const runDir = tools.host.runDir();
  try {
    return buildIn(tools, source, { runDir, add });
  } catch (e) {
    tools.host.remove(runDir);
    throw e;
  }
}

/**
 * Build the world of `source` in a fresh run dir, WITHOUT the binary's version
 * check: the eval tier probes its own binary (a container run checks the
 * image's). The same plan, copy, preflight and `prepareWorld` as
 * {@link buildHarnessWorld}. Throws {@link WorkspaceRefusalError} naming
 * `tools.runner` on the first refusal, having removed the run dir.
 */
export function buildWorld(
  tools: WorldTools,
  source: WorldSource,
  add: WorldAdditions,
): Omit<BuiltWorld, "version"> {
  return naming(tools.runner ?? "runHarnessTest", () =>
    inFreshDir(tools, source, add),
  );
}
