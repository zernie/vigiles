/**
 * The port `runHarnessTest` builds a run's world through: every read, write,
 * copy and process it needs, so the app layer that orders the steps does no
 * I/O of its own. The host adapter is `src/host/world-host.io.ts`; a
 * composition root hands it in.
 */
import type * as Result from "effect/Result";

import type { ChildRequest, ChildRun } from "./child-run.js";
import type { Confiner } from "./confine.js";
import type { HookReads } from "./file-view.js";
import type { FileRead } from "./harness-driver.js";
import type { PlannedExtension, PlannedProject } from "./harness-world.js";
import type { EnvRouteFacts } from "./env-route-facts.js";
import type { RouteFacts } from "./sandbox-route.js";
import type { WorkspaceRefusal } from "./world-refusal.js";

/** A snapshot's tree digest, or the refusal that stopped it. */
export type CopyResult = Result.Result<string, WorkspaceRefusal>;

/** The machine a harness-test world is built on. */
export interface WorldHost {
  /** The caller's working directory: a relative project dir resolves against it. */
  readonly cwd: () => string;
  /** The raw `--version` output of `binary`, "" when it printed nothing. */
  readonly agentVersion: (binary: string) => string;
  /** Run a child process to its end: how it ended, or that it never started. */
  readonly runChild: (req: ChildRequest) => Promise<ChildRun>;
  /** A fresh, empty run directory. */
  readonly runDir: () => string;
  /** Remove a directory and everything under it. */
  readonly remove: (dir: string) => void;
  /** Write `text` at `path`, creating its parent directories. */
  readonly writeFile: (path: string, text: string) => void;
  /** Create `dir` and its parents. */
  readonly makeDir: (dir: string) => void;
  /** A reader rooted at `dir`. */
  readonly reader: (dir: string) => FileRead;
  /** The reads the hook inventory makes, on the disk. */
  readonly hookReads: (dir: string) => HookReads;
  /** Copy the planned project into `dest` and digest it. */
  // eslint-disable-next-line functional/prefer-immutable-types -- effect/Result is a library class instance; its shape is not ours to freeze.
  readonly copyProject: (project: PlannedProject, dest: string) => CopyResult;
  /** Copy an extension that lives outside the project, and digest it. */
  // eslint-disable-next-line functional/prefer-immutable-types -- effect/Result is a library class instance; its shape is not ours to freeze.
  readonly copyExtension: (ext: PlannedExtension) => CopyResult;
  /** The sandbox this machine offers; probed only when a run asks to be confined. */
  readonly confiner: () => Confiner;
  /** The machine's route facts (the OS for the cure, `VIGILES_EXPECT_SANDBOX`); absent, read off `confiner`. */
  readonly routeFacts?: () => RouteFacts;
  /** The env's own facts, read without the probe: what `sandbox: { external }` routes on. */
  readonly envFacts: () => EnvRouteFacts;
}
