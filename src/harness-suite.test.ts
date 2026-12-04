/**
 * The harness suite: the compiler demands one cell per registered harness and
 * refuses a widened registry; at run time each cell gets its own adapter, a
 * `notYet` cell is one loud skipped test, and the count of `notYet` call sites
 * only shrinks.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { globSync } from "glob";
import ts from "typescript";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import { ADAPTERS } from "./adapter-registry.js";
import type { HarnessAdapter } from "./core/adapter.js";
import {
  bindHarnessSuite,
  bindSharedSuite,
  notYet,
  type Cells,
  type TestRegistrar,
  type WidenedHarnessName,
} from "./harness-suite.js";

/** What a suite registered, in order: describes, skips, and what cells saw. */
type Event =
  | { readonly kind: "describe"; readonly title: string }
  | { readonly kind: "skip"; readonly title: string }
  | { readonly kind: "ran"; readonly name: string }
  | { readonly kind: "threw"; readonly message: string };

function recorder(): { api: TestRegistrar; events: Event[] } {
  const events: Event[] = [];
  const api: TestRegistrar = {
    describe: (title, body) => {
      events.push({ kind: "describe", title });
      try {
        body();
      } catch (e) {
        events.push({ kind: "threw", message: String(e) });
      }
    },
    skip: (title) => events.push({ kind: "skip", title }),
  };
  return { api, events };
}

// The suite reads nothing of an adapter but its `name`, so which registered
// adapter the fakes are cut from does not matter.
// eslint-disable-next-line local/harness-scope -- the fakes need any adapter's shape, not a harness under test
const anyAdapter: HarnessAdapter = ADAPTERS.reduce((first) => first);
const alpha = { ...anyAdapter, name: "alpha" as const };
const beta = { ...anyAdapter, name: "beta" as const };
const REGISTRY = [alpha, beta] as const;

describe("harness suite — the types", () => {
  it("demands one cell per harness and refuses a widened registry", () => {
    // Guards: compile-time only; `tsc --noEmit` checks every line below.
    const { api } = recorder();
    const suite = bindHarnessSuite(api, REGISTRY);
    const cell = (_a: HarnessAdapter): void => undefined;
    // Never called: the body exists for the type checker.
    const typeOnly = (): void => {
      suite("complete", { alpha: cell, beta: cell });
      suite("opt-out", { alpha: cell, beta: notYet("#991") });
      // @ts-expect-error a missing harness is a compile error
      suite("missing", { alpha: cell });
      suite("extra", {
        alpha: cell,
        beta: cell,
        // @ts-expect-error a harness the registry does not hold is refused
        gamma: cell,
      });
      // @ts-expect-error an opt-out names an issue, `#<n>`
      suite("bare", { alpha: cell, beta: notYet("991") });
      const widened: readonly HarnessAdapter[] = REGISTRY;
      const widenedSuite = bindHarnessSuite(api, widened);
      // @ts-expect-error `: HarnessAdapter` widens `name`; the message says so
      widenedSuite("widened", { alpha: cell, beta: cell });
    };
    expectTypeOf(typeOnly).toBeFunction();
    expectTypeOf<
      Cells<readonly HarnessAdapter[]>
    >().toEqualTypeOf<WidenedHarnessName>();
  });

  it("hands each cell its own adapter's type", () => {
    // Guards: a cell keyed "alpha" is typed by the alpha adapter, not the port.
    const { api } = recorder();
    bindHarnessSuite(api, REGISTRY)("typed", {
      alpha: (a) => expectTypeOf(a.name).toEqualTypeOf<"alpha">(),
      beta: (b) => expectTypeOf(b.name).toEqualTypeOf<"beta">(),
    });
  });
});

describe("harness suite — the run", () => {
  it("nests one describe per harness and runs each cell with its adapter", () => {
    const { api, events } = recorder();
    const record = (a: HarnessAdapter): void => {
      events.push({ kind: "ran", name: a.name });
    };
    bindHarnessSuite(api, REGISTRY)("shared", {
      alpha: record,
      beta: record,
    });
    // Guards: every registered harness runs, in registry order, inside the title.
    expect(events).toEqual([
      { kind: "describe", title: "shared" },
      { kind: "describe", title: "alpha" },
      { kind: "ran", name: "alpha" },
      { kind: "describe", title: "beta" },
      { kind: "ran", name: "beta" },
    ]);
  });

  it("runs a shared body once per harness, each with its own adapter", () => {
    const { api, events } = recorder();
    bindSharedSuite(api, REGISTRY)("one body", (a) => {
      events.push({ kind: "ran", name: a.name });
    });
    // Guards: no key to forget — every registered harness runs the body.
    expect(events.filter((e) => e.kind === "ran")).toEqual([
      { kind: "ran", name: "alpha" },
      { kind: "ran", name: "beta" },
    ]);
  });

  it("registers a notYet cell as one skipped test named with its issue", () => {
    const { api, events } = recorder();
    bindHarnessSuite(api, REGISTRY)("gap", {
      alpha: () => undefined,
      beta: notYet("#991"),
    });
    // Guards: an opt-out is a printed skip carrying the issue, never a pass.
    expect(events).toContainEqual({
      kind: "skip",
      title: "beta: not yet — #991",
    });
  });
});

describe("harness suite — an untyped caller", () => {
  it("fails loudly when a JavaScript caller leaves a harness out", () => {
    const { api, events } = recorder();
    // A JavaScript caller has no types: `Reflect.apply` is that call.
    Reflect.apply(bindHarnessSuite(api, REGISTRY), undefined, [
      "js caller",
      { alpha: () => undefined },
    ]);
    const threw = events.flatMap((e) =>
      e.kind === "threw" ? [e.message] : [],
    );
    // Guards: a missing cell is a failure the run shows, not a smaller suite.
    expect(threw.join("\n")).toContain('no cell for "beta"');
  });
});

/**
 * The shrink-only ratchet on `notYet` call sites across the test files.
 * Counted with the TypeScript parser (a comment or a string that says
 * `notYet(` is not a site); this file's own cases are not counted.
 */
const CEILING_FILE = join(import.meta.dirname, "harness-suite.not-yet.json");
const SELF = "src/harness-suite.test.ts";

function notYetSites(file: string): number {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf-8"),
    ts.ScriptTarget.Latest,
  );
  const count = (node: ts.Node): number =>
    (ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "notYet"
      ? 1
      : 0) + node.getChildren(source).reduce((n, c) => n + count(c), 0);
  return count(source);
}

describe("notYet ratchet", () => {
  it("the count of notYet cells only shrinks", () => {
    const root = join(import.meta.dirname, "..");
    const files = globSync("src/**/*.test.ts", { cwd: root }).filter(
      (f) => f !== SELF,
    );
    const count = files.reduce((n, f) => n + notYetSites(join(root, f)), 0);
    const { ceiling } = z
      .object({ ceiling: z.number().int().nonnegative() })
      .parse(JSON.parse(readFileSync(CEILING_FILE, "utf-8")));
    // Guards: a new opt-out fails here; a closed one must lower the ceiling.
    expect(
      count,
      count > ceiling
        ? `${count} notYet cells, ceiling ${ceiling}: cover the harness instead of opting out`
        : `${count} notYet cells, ceiling ${ceiling}: lower "ceiling" in ${CEILING_FILE} to ${count}`,
    ).toBe(ceiling);
  });
});
