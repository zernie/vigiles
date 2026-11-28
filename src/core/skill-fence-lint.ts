/**
 * What `lint` re-checks about a fence `compile` wrote: both halves of the pair
 * against what the spec compiles to today, and, when the spec cannot be
 * compiled any more, which files on disk it fenced. Pure: the composition root
 * reads the disk (src/host/skill-fence.io.ts) and passes the bytes in. The plan
 * itself is ./skill-fence.ts.
 */
import { frontmatterScalar, readFrontmatter } from "./frontmatter-read.js";
import { parseIntegrityHeader } from "./integrity.js";
import { stampedFrom, type AgentFileOnDisk } from "./skill-fence.js";

/** A compiled file and the bytes compile produced for it. */
export interface CompiledFile {
  readonly path: string;
  readonly markdown: string;
}

/**
 * What `lint` reports about a compiled companion against the file on disk
 * (`null` = absent). The agent a skill names must be there and be what the spec
 * compiles to today, or the skill runs with other tools than it promises.
 */
export function companionDrift(
  companion: CompiledFile,
  onDisk: string | null,
): readonly string[] {
  return drift(companion, onDisk, {
    missing: `fence agent ${companion.path} is missing, so the skill runs with every tool.`,
    differs: `fence agent ${companion.path} differs from what the spec compiles to, so its tools may not be the ones the skill promises.`,
  });
}

/**
 * The fenced SKILL.md itself against the file on disk. The fence is the PAIR:
 * a skill whose `context:` or `agent:` line was edited away runs as an agent
 * with every tool, however intact its companion is.
 */
export function skillDrift(
  skill: CompiledFile,
  onDisk: string | null,
): readonly string[] {
  return drift(skill, onDisk, {
    missing: `${skill.path} is missing.`,
    differs: `${skill.path} differs from what the spec compiles to, so it may no longer start its fence agent.`,
  });
}

/** Compared WITHOUT the stamp line, whose hash is the only part allowed to move. */
function drift(
  file: CompiledFile,
  onDisk: string | null,
  say: { readonly missing: string; readonly differs: string },
): readonly string[] {
  const cure = " Run `vigiles compile`.";
  if (onDisk === null) return [say.missing + cure];
  return bodyOf(onDisk) === bodyOf(file.markdown) ? [] : [say.differs + cure];
}

function bodyOf(markdown: string): string {
  return parseIntegrityHeader(markdown)?.body ?? markdown;
}

/**
 * The agent a SKILL.md compiled from `specFile` names, or null. Read when the
 * spec cannot be compiled any more: the skill still starts that agent, and
 * nothing re-checks either half.
 */
export function skillNamesFence(
  content: string,
  specFile: string,
): string | null {
  if (stampedFrom(content) !== specFile) return null;
  return frontmatterScalar(readFrontmatter(content), "agent") ?? null;
}

/**
 * Agent files stamped as compiled from `specFile`. When a skill spec stops
 * loading it can no longer be re-checked, and a fence it wrote would sit on
 * disk unverified, so `lint` names each one instead of staying silent.
 */
export function agentsStampedFrom(
  agents: readonly AgentFileOnDisk[],
  specFile: string,
): readonly string[] {
  return agents
    .filter((a) => stampedFrom(a.content) === specFile)
    .map((a) => a.path);
}
