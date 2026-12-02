/**
 * The two arms of a paid output-style eval — the style on, the style off — built
 * from the style FILE, after one free run has shown the style reaches the model.
 *
 * Three silent failures this closes. A hand-typed arm name that misses the
 * style's name loads no style and raises no error, so the "with" arm is the
 * "without" arm and the eval compares a run with itself. A bare "without" arm
 * still loads a style the user switched on for every project, which is the same
 * comparison from the other side. And the paid tier cannot check delivery at
 * all: it drives the real API, so no request is captured. The free run here
 * uses the scripted model, where requests ARE captured, with the same fixture
 * the paid arm gets — so a style that would not load stops the eval before the
 * first billed trial. That free run uses a throwaway HOME and none of the
 * caller's environment beyond the OS essentials.
 */
import type { HarnessAdapter } from "./core/adapter.js";
import { fixture } from "./core/project.js";
import type { WorldHost } from "./core/world-host.js";
import type { EvalArm } from "./eval.js";
import { outputStyleFixture, runHarnessTestOn } from "./harness-test.js";

/**
 * The style on and the style off, ready for `defineEval({ runEval: { arms, checks } })`.
 * Each arm's project is a `fixture()`: the style file alone, or nothing.
 *
 * @public
 */
export interface OutputStyleArms {
  /** The style file at its place in the project, selected in the settings. */
  readonly with: EvalArm;
  /** Every style switched off, including one the user set for all projects. */
  readonly without: EvalArm;
}

/**
 * The with/without arms for the style at `path`, on a given adapter, after one
 * free run on `host` proved the style reaches the model. The public door is
 * `experimental_outputStyleArms` on `vigiles/eval`, which drives the default
 * harness on the real machine.
 */
export async function outputStyleArmsWith(
  path: string,
  adapter: HarnessAdapter,
  host: WorldHost,
): Promise<OutputStyleArms> {
  // Every harness-test run has a throwaway HOME: this run happens on every
  // import of an eval file (even `vigiles eval --check`), so it must not read
  // the machine's user config or run as the session that imported it.
  const preflight = await runHarnessTestOn(host, adapter, {
    project: fixture({}),
    outputStyle: path,
    prompt: "hi",
    model: [{ text: "ok" }],
  });
  preflight.cleanup();
  const { files, settings } = outputStyleFixture(path, adapter);
  const none = adapter.layout.outputStyles?.selectNone ?? {};
  const selected = settingsRecord(settings);
  return {
    with: {
      project: fixture(files),
      ...(selected === undefined ? {} : { settings: selected }),
    },
    without: { project: fixture({}), settings: none },
  };
}

/** Settings as the arm takes them: a JSON object, or none. */
function settingsRecord(
  v: unknown,
): Readonly<Record<string, unknown>> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v))
    : undefined;
}
