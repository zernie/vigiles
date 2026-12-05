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
 * reference and the gap it stands for: it registers ONE test, named with the
 * issue, that RUNS the cell's bodies on that harness and passes only while each
 * still fails for the gap's reason. It is an expected failure, not a skip: the
 * gap is exercised on every run, the test turns red the day a body passes (the
 * gap closed, so the marker must go) or fails for another reason, and the
 * markers are counted by a shrink-only ratchet beside this module's test.
 *
 * The test framework is a port ({@link TestRegistrar}), not an import: this
 * module is app code and knows only `HarnessAdapter`; the binding to vitest and
 * to this repository's registry is `src/testing/harnesses.test-support.ts`.
 */
import type { HarnessAdapter } from "./core/adapter.js";

/** An issue reference, `#123`: what a {@link NotYet} cell must point at. */
export type IssueRef = `#${number}`;

/**
 * The gap a {@link notYet} cell stands for: the bodies the harness cannot pass
 * yet, and how to tell their failure is THAT gap and not an unrelated one.
 */
export interface Gap<A extends HarnessAdapter = HarnessAdapter> {
  /** The cell's test bodies; each must fail on the harness while the gap holds. */
  readonly bodies: readonly ((adapter: A) => unknown)[];
  /** True when a body's error is the gap's reason (a refusal kind, an error type). */
  readonly because: (error: unknown) => boolean;
}

/** A harness this suite does not cover yet, the issue that tracks it, and its gap. */
export interface NotYet<A extends HarnessAdapter = HarnessAdapter> {
  readonly kind: "not-yet";
  readonly issue: IssueRef;
  readonly gap: Gap<A>;
}

/**
 * Leave one harness out of one suite, loudly: the run shows a test named
 * `<harness>: not yet — <issue>` that passes while every body in `gap` still
 * fails for its reason, and fails once one passes or breaks another way.
 */
export function notYet<A extends HarnessAdapter>(
  issue: IssueRef,
  gap: Gap<A>,
): NotYet<A> {
  return { kind: "not-yet", issue, gap };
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
    : { readonly [A in R[number] as A["name"]]-?: Cell<A> | NotYet<A> };

/** The two calls a suite makes into a test framework (vitest, jest, node:test). */
export interface TestRegistrar {
  readonly describe: (title: string, body: () => void) => void;
  /** One test: passes when `body` resolves, fails when it rejects. */
  readonly test: (title: string, body: () => Promise<void>) => void;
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

/** A notYet cell's one test: green while its gap holds, red once it does not. */
function registerNotYet(
  api: TestRegistrar,
  adapter: HarnessAdapter,
  cell: NotYet,
): void {
  const title = `${adapter.name}: not yet — ${cell.issue}`;
  api.test(title, () => provesGap(adapter, cell, title));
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
      registerNotYet(api, adapter, cell);
      return;
    case "missing":
      api.describe(`${adapter.name}: no cell`, () => {
        throw new Error(
          `harness suite: no cell for "${adapter.name}" — add one, or notYet("#<issue>", gap)`,
        );
      });
      return;
    default: {
      const never: never = cell;
      return never;
    }
  }
}

/** How one body ended: it resolved, or it threw `error`. */
type Outcome =
  | { readonly kind: "passed" }
  | { readonly kind: "threw"; readonly error: unknown };

async function settle(run: () => unknown): Promise<Outcome> {
  try {
    await run();
    return { kind: "passed" };
  } catch (error) {
    return { kind: "threw", error };
  }
}

const bodyName = (body: (adapter: never) => unknown, i: number): string =>
  body.name === "" ? `body ${String(i + 1)}` : body.name;

/** Run one body of the gap; throw unless it failed for the gap's reason. */
async function provesOne(
  run: () => unknown,
  cell: NotYet,
  label: string,
): Promise<void> {
  const outcome = await settle(run);
  switch (outcome.kind) {
    case "passed":
      throw new Error(
        `${label} passed: the gap is closed — replace notYet("${cell.issue}") with the cell, and lower the notYet ceiling`,
      );
    case "threw":
      if (cell.gap.because(outcome.error)) return;
      throw new Error(`${label} failed, but not for the gap of ${cell.issue}`, {
        cause: outcome.error,
      });
    default: {
      const never: never = outcome;
      return never;
    }
  }
}

/**
 * Run every body of `cell`'s gap on `adapter`, in order: each must fail, for
 * the gap's reason. An empty gap proves nothing, so it fails too.
 */
async function provesGap(
  adapter: HarnessAdapter,
  cell: NotYet,
  title: string,
): Promise<void> {
  if (cell.gap.bodies.length === 0)
    throw new Error(`${title}: the gap names no body, so it proves nothing`);
  const none: Promise<void> = Promise.resolve();
  await cell.gap.bodies.reduce(
    (prev, body, i) =>
      prev.then(() =>
        provesOne(() => body(adapter), cell, `${title}: ${bodyName(body, i)}`),
      ),
    none,
  );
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
