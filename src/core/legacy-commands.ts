/**
 * Whether a hand-written command still runs the vigiles package: a
 * `package.json` script or a workflow step's `run`, and how it reads under the
 * testbud name. The command is split on whitespace, not parsed (testbud parses
 * no command it did not write), so a rewrite changes only the words
 * {@link runsLegacy} recognises, and every file edit here is a targeted
 * replacement that is kept only when the file, parsed again, reads exactly as
 * expected: anything else leaves the file untouched.
 */
import { load } from "js-yaml";
import { isDeepEqual, mapValues } from "remeda";
import { z } from "zod";

import { LEGACY_REPO, LEGACY_NAME } from "./legacy-names.js";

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

const CURRENT = "testbud";

/**
 * One word under the testbud name. A pinned `vigiles@<version>` is kept: no
 * testbud release carries that version, so it stays for the user to pin.
 */
function currentWord(word: string): string {
  if (word === LEGACY_NAME || word === `${LEGACY_NAME}@latest`)
    return word.replace(LEGACY_NAME, CURRENT);
  if (word.endsWith(`/.bin/${LEGACY_NAME}`))
    return `${word.slice(0, -LEGACY_NAME.length)}${CURRENT}`;
  return word.replace(
    `node_modules/${LEGACY_NAME}/`,
    `node_modules/${CURRENT}/`,
  );
}

/** A command with each word that runs the old package renamed; every other byte kept. */
export const currentCommand = (command: string): string =>
  command.split(/(\s+)/).map(currentWord).join("");

/** Whether a step's `uses` names the Action (or a path in it) under the old repository. */
const usesLegacy = (uses: string): boolean =>
  uses.startsWith(`${LEGACY_REPO}@`) || uses.startsWith(`${LEGACY_REPO}/`);

/** A step's `uses` under the new repository name, the ref kept. */
const currentUses = (uses: string): string =>
  usesLegacy(uses)
    ? `zernie/${CURRENT}${uses.slice(LEGACY_REPO.length)}`
    : uses;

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

/** What {@link yamlOf} returns for text that is not YAML. */
const NOT_YAML: unique symbol = Symbol("not YAML");

/** YAML text parsed, or {@link NOT_YAML}. */
function yamlOf(text: string): unknown {
  try {
    return load(text);
  } catch {
    return NOT_YAML;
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
    (step) => step.uses !== undefined && usesLegacy(step.uses),
  );
}

/** What {@link migrateWorkflow} made of a workflow file. */
export type WorkflowEdit =
  /** It does not parse as YAML: left as it is. */
  | { readonly kind: "not-yaml" }
  /** No step names the old package or Action (or it is not a workflow). */
  | { readonly kind: "unchanged" }
  /** A step does, but no targeted edit reads back as expected: left as it is. */
  | { readonly kind: "unverified" }
  | { readonly kind: "rewritten"; readonly text: string };

/** A parsed workflow with each step's `uses` and `run` renamed. */
function expectedOf(
  parsed: Readonly<z.infer<typeof workflow>>,
): Readonly<z.infer<typeof workflow>> {
  return {
    ...parsed,
    jobs: mapValues(parsed.jobs, (job) =>
      job.steps === undefined
        ? job
        : {
            ...job,
            steps: job.steps.map((step) => ({
              ...step,
              ...(step.uses === undefined
                ? {}
                : { uses: currentUses(step.uses) }),
              ...(step.run === undefined
                ? {}
                : { run: currentCommand(step.run) }),
            })),
          },
    ),
  };
}

/** The `uses:` value at the start of a line, as written (`- uses: "zernie/vigiles@v1"`). */
const USES_VALUE = new RegExp(
  `^(\\s*(?:-\\s+)?uses:\\s*["']?)${LEGACY_REPO}(?=[@/])`,
);

/**
 * One line of a workflow with the candidate edits made: a `uses:` value's
 * repository and the legacy words before any ` #` comment. A comment line is
 * kept whole.
 */
function candidateLine(line: string): string {
  if (line.trimStart().startsWith("#")) return line;
  const cut = line.indexOf(" #");
  const [code, comment] =
    cut === -1 ? [line, ""] : [line.slice(0, cut), line.slice(cut)];
  const renamed = code.replace(USES_VALUE, `$1zernie/${CURRENT}`);
  return `${currentCommand(renamed)}${comment}`;
}

/**
 * A workflow file with each step's `uses: zernie/vigiles…` and each `run`
 * word that runs the old package renamed, by targeted replacement: every other
 * byte (comments, quoting, indentation, key order) is kept. The edit is kept
 * only when the new text parses to exactly the old workflow with those steps
 * renamed; otherwise the file is reported, not touched.
 */
export function migrateWorkflow(text: string): WorkflowEdit {
  const raw = yamlOf(text);
  if (raw === NOT_YAML) return { kind: "not-yaml" };
  const parsed = workflow.safeParse(raw);
  if (!parsed.success) return { kind: "unchanged" };
  const expected = expectedOf(parsed.data);
  if (isDeepEqual(expected, parsed.data)) return { kind: "unchanged" };
  const next = text.split("\n").map(candidateLine).join("\n");
  const reread = workflow.safeParse(yamlOf(next));
  return reread.success && isDeepEqual(reread.data, expected)
    ? { kind: "rewritten", text: next }
    : { kind: "unverified" };
}
