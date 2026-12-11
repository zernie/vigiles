/**
 * Whether a hand-written command still runs the vigiles package: a
 * `package.json` script or a workflow step's `run`. Only reported, never
 * rewritten, so a near miss costs one `!` line; the command is split on
 * whitespace, not parsed (testbud parses no command it did not write).
 */
import { load } from "js-yaml";
import { z } from "zod";

import { LEGACY_ACTION_REPO, LEGACY_NAME } from "./legacy-names.js";

/**
 * Whether one word of a command runs the old package: `vigiles`,
 * `vigiles@<version>`, its `.bin` link or a file inside it. The old Action's
 * slug (`zernie/vigiles@v1`) is none of these: {@link workflowUsesLegacyAction}
 * reports it.
 */
const runsLegacyWord = (word: string): boolean =>
  word === LEGACY_NAME ||
  word.startsWith(`${LEGACY_NAME}@`) ||
  word.endsWith(`/.bin/${LEGACY_NAME}`) ||
  word.includes(`node_modules/${LEGACY_NAME}/`);

/** Whether a command runs the old package, word by word. */
export const runsLegacy = (command: string): boolean =>
  command.split(/\s+/).some(runsLegacyWord);

/** A workflow: only its steps' `run` commands and `uses` refs are read. */
const workflow = z.looseObject({
  jobs: z.record(
    z.string(),
    z.looseObject({
      steps: z
        .array(
          z.looseObject({
            run: z.string().optional(),
            uses: z.string().optional(),
          }),
        )
        .optional(),
    }),
  ),
});

/** One step of a workflow job, as far as {@link workflow} reads it. */
type Step = NonNullable<
  z.infer<typeof workflow>["jobs"][string]["steps"]
>[number];

/** Every step of a workflow file; none when it is not a workflow. */
function stepsOf(text: string): readonly Step[] {
  const parsed = workflow.safeParse(yamlOf(text));
  return parsed.success
    ? Object.values(parsed.data.jobs).flatMap((job) => job.steps ?? [])
    : [];
}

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
  return stepsOf(text).some(
    (step) => step.run !== undefined && runsLegacy(step.run),
  );
}

/**
 * Whether a workflow file has a step that `uses:` the Action under its old
 * repository name. GitHub does not redirect an Action across a repository
 * rename, so such a step fails with "repository not found".
 */
export function workflowUsesLegacyAction(text: string): boolean {
  return stepsOf(text).some(
    (step) => step.uses?.startsWith(`${LEGACY_ACTION_REPO}@`) === true,
  );
}
