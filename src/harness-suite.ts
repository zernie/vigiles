/**
 * One shared test body, run on every registered harness — RSpec's
 * `shared_examples`, typed so a harness cannot be left out (vigiles#991).
 *
 * A harness-facing test written for the default harness alone passes while the
 * other harnesses are never asked. `harnessSuite` makes "which harnesses does
 * this run on" a value the compiler checks: `cells` must have one key per
 * adapter in the registry, keyed by the adapter's `name`, and each cell is
 * handed its OWN adapter. A missing key is a compile error; so is an extra one.
 *
 * The only typed way to leave a harness out is {@link notYet} with an issue
 * reference: it registers ONE skipped test whose name carries the issue, so the
 * gap is printed on every run and counted by a shrink-only ratchet beside this
 * module's test, never a silent green.
 *
 * The test framework is a port ({@link TestRegistrar}), not an import: this
 * module is app code and knows only `HarnessAdapter`; the binding to vitest and
 * to this repository's registry is `src/testing/harnesses.test-support.ts`.
 */
import type { HarnessAdapter } from "./core/adapter.js";

/** An issue reference, `#123`: what a {@link NotYet} cell must point at. */
export type IssueRef = `#${number}`;

/** A harness this suite does not cover yet, and the issue that tracks it. */
export interface NotYet {
  readonly kind: "not-yet";
  readonly issue: IssueRef;
}

/**
 * Leave one harness out of one suite, loudly: the run shows a skipped test
 * named `<harness>: not yet — <issue>`.
 */
export function notYet(issue: IssueRef): NotYet {
  return { kind: "not-yet", issue };
}

/** Registers the `it`s of one harness's cell, given that harness's adapter. */
export type Cell<A extends HarnessAdapter> = (adapter: A) => void;

/**
 * What a registry whose names widened to `string` gets instead of a cell map.
 * A string type in parameter position, so the compiler prints this sentence.
 */
export type WidenedHarnessName =
  "a registry adapter's `name` is `string`: declare each adapter with `satisfies HarnessAdapter`, not `: HarnessAdapter`, so the suite can require one cell per harness";

/**
 * One cell per adapter in `R`, keyed by its literal `name`. A registry whose
 * names widened to `string` would make every key optional and every map valid,
 * so it is refused with {@link WidenedHarnessName}.
 */
export type Cells<R extends readonly HarnessAdapter[]> =
  string extends R[number]["name"]
    ? WidenedHarnessName
    : { readonly [A in R[number] as A["name"]]-?: Cell<A> | NotYet };

/** The two calls a suite makes into a test framework (vitest, jest, node:test). */
export interface TestRegistrar {
  readonly describe: (title: string, body: () => void) => void;
  /**
   * A skipped test: printed in the run, tallied as skipped. `issue` is the
   * gap's tracking issue, for the binding to hand to a reporter, so a platform
   * job can tell a declared gap from an unexplained skip.
   */
  readonly skip: (title: string, issue: IssueRef) => void;
}

/** A cell as read back at run time, where a JavaScript caller can pass anything. */
type ReadCell =
  | { readonly kind: "cell"; readonly run: Cell<HarnessAdapter> }
  | NotYet
  | { readonly kind: "missing" };

function isNotYet(value: unknown): value is NotYet {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "not-yet"
  );
}

/**
 * A function under an adapter's key. The key pairs the cell with the adapter of
 * that name, so its parameter type is that adapter's: calling it with the
 * adapter of that name, as {@link bindHarnessSuite} does, is sound.
 */
function isCell(value: unknown): value is Cell<HarnessAdapter> {
  return typeof value === "function";
}

/** Read the cell for `name`; the types guarantee it, a JS caller may not. */
function readCell(cells: unknown, name: string): ReadCell {
  if (typeof cells !== "object" || cells === null) return { kind: "missing" };
  const value: unknown = Reflect.get(cells, name);
  if (isNotYet(value)) return value;
  if (isCell(value)) return { kind: "cell", run: value };
  return { kind: "missing" };
}

function registerCell(
  api: TestRegistrar,
  adapter: HarnessAdapter,
  cell: ReadCell,
): void {
  switch (cell.kind) {
    case "cell":
      cell.run(adapter);
      return;
    case "not-yet":
      api.skip(`${adapter.name}: not yet — ${cell.issue}`, cell.issue);
      return;
    case "missing":
      api.describe(`${adapter.name}: no cell`, () => {
        throw new Error(
          `harness suite: no cell for "${adapter.name}" — add one, or notYet("#<issue>")`,
        );
      });
      return;
    default: {
      const never: never = cell;
      return never;
    }
  }
}

/**
 * The suite function for one test framework and one registry. `suite(title,
 * cells)` registers `title` with one nested `describe` per adapter in
 * `registry`, each running that adapter's cell; usually every cell is the SAME
 * shared body, parameterised by the adapter. A repository binds its registry
 * ONCE (this one: `src/testing/harnesses.test-support.ts`).
 */
export function bindHarnessSuite<const R extends readonly HarnessAdapter[]>(
  api: TestRegistrar,
  registry: R,
): (title: string, cells: Cells<R>) => void {
  return (title, cells) => {
    api.describe(title, () => {
      registry.forEach((adapter) => {
        describeAdapter(api, adapter, readCell(cells, adapter.name));
      });
    });
  };
}

/** One adapter's nested `describe`, running its cell. */
function describeAdapter(
  api: TestRegistrar,
  adapter: HarnessAdapter,
  cell: ReadCell,
): void {
  api.describe(adapter.name, () => {
    registerCell(api, adapter, cell);
  });
}

/**
 * The common case, with no keys to write: ONE body that takes any adapter of
 * the registry, registered as every adapter's cell. A harness added to the
 * registry runs every shared body at once, and goes red where it lacks the
 * capability. When one harness must opt out, write the cells out with
 * {@link bindHarnessSuite} and give that harness {@link notYet}.
 */
export function bindSharedSuite<const R extends readonly HarnessAdapter[]>(
  api: TestRegistrar,
  registry: R,
): (title: string, body: Cell<R[number]>) => void {
  return (title, body) => {
    api.describe(title, () => {
      registry.forEach((adapter) => {
        describeAdapter(api, adapter, {
          kind: "cell",
          run: body.bind(null, adapter),
        });
      });
    });
  };
}
