/**
 * The files under an agents directory that the harness reads as documentation
 * rather than registering as subagents, and the classifier that leaves them
 * out — so no check downstream counts, charges or grades a file the harness
 * never loads (#1123).
 *
 * Which files those are is the dialect's fact (`core/agent-files.ts`); this
 * module supplies what the fact needs: WHICH declared harness claims the file
 * (the first whose layout reads it as an agent), and its SCOPE, read from where
 * the file sits on disk. The file-map key cannot tell the scope: the loader
 * keys a project's agents and a plugin's under the same materialized prefix.
 */
import { join, relative } from "node:path";
import {
  agentFileScope,
  agentFileVerdict,
  describeAgentNotLoaded,
} from "./core/agent-files.js";
import type { HarnessDialect } from "./core/dialect.js";
import type { PluginLayout } from "./core/layout.js";
import { makeClassifier, type SurfaceClassifier } from "./scan-core.js";

/** A file in an agents directory the harness does not register, and why. */
export interface UnregisteredAgentFile {
  /** The file-map key, as every other check names the file before remapping. */
  readonly path: string;
  /** One line naming the file and why it is not loaded. */
  readonly message: string;
}

/** What the scan already holds: the file map and each key's on-disk path. */
interface LoadedFiles {
  readonly files: Readonly<Record<string, string>>;
  readonly sources: Readonly<Record<string, string>>;
}

/** A declared harness, as far as this module reads it. */
interface Harness {
  readonly layout: PluginLayout;
  readonly dialect: HarnessDialect;
}

/** Every agents-directory file the harness that claims it does not register. */
export function unregisteredAgentFiles(
  { files, sources }: LoadedFiles,
  harnesses: readonly Harness[],
  root: string,
): readonly UnregisteredAgentFile[] {
  const judges = harnesses.map((h) => ({
    ...h,
    cls: makeClassifier(h.layout),
  }));
  return Object.entries(files).flatMap(([key, markdown]) => {
    const owner = judges.find((j) => j.cls.isAgent(key));
    if (owner === undefined) return [];
    const onDisk = relative(root, sources[key] ?? join(root, key));
    const scope = agentFileScope(onDisk, owner.layout);
    return agentFileVerdict(markdown, scope, owner.dialect).kind === "agent"
      ? []
      : [{ path: key, message: describeAgentNotLoaded(key) }];
  });
}

/** The classifier with `paths` no longer agents. Every other answer is kept. */
export function withoutAgents(
  cls: SurfaceClassifier,
  paths: readonly string[],
): SurfaceClassifier {
  if (paths.length === 0) return cls;
  const gone = new Set(paths);
  return {
    ...cls,
    isAgent: (f) => !gone.has(f) && cls.isAgent(f),
    agentName: (f) => (gone.has(f) ? null : cls.agentName(f)),
  };
}
