/**
 * Whether a hand-written command still runs the vigiles package: a
 * `package.json` script or a workflow step's `run`. Only reported, never
 * rewritten, so a near miss costs one `!` line; the command is split on
 * whitespace, not parsed (testbud parses no command it did not write).
 */
import { load } from "js-yaml";
import { z } from "zod";

import { LEGACY_NAME } from "./legacy-names.js";

/**
 * Whether one word of a command runs the old package: `vigiles`,
 * `vigiles@<version>`, its `.bin` link or a file inside it. The Action's slug
 * (`zernie/vigiles@v1`) is none of these.
 */
const runsLegacyWord = (word: string): boolean =>
  word === LEGACY_NAME ||
  word.startsWith(`${LEGACY_NAME}@`) ||
  word.endsWith(`/.bin/${LEGACY_NAME}`) ||
  word.includes(`node_modules/${LEGACY_NAME}/`);

/** Whether a command runs the old package, word by word. */
export const runsLegacy = (command: string): boolean =>
  command.split(/\s+/).some(runsLegacyWord);

/** A workflow: only its steps' `run` commands are read. */
const workflow = z.looseObject({
  jobs: z.record(
    z.string(),
    z.looseObject({
      steps: z.array(z.looseObject({ run: z.string().optional() })).optional(),
    }),
  ),
});

/** YAML text parsed, or undefined when it is not YAML. */
function yamlOf(text: string): unknown {
  try {
    return load(text);
  } catch {
    return undefined;
  }
}

/** Whether a workflow file has a step whose `run` runs the old package. */
export function workflowRunsLegacy(text: string): boolean {
  const parsed = workflow.safeParse(yamlOf(text));
  return (
    parsed.success &&
    Object.values(parsed.data.jobs)
      .flatMap((job) => job.steps ?? [])
      .some((step) => step.run !== undefined && runsLegacy(step.run))
  );
}
