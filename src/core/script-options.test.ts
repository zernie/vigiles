/**
 * The caller's consent to run unconfined (`callerConsent`) and the spawn that
 * needs it: only the caller's own `sandbox: { off }`, the deprecated `false`,
 * or the battery's `unconfinedBattery` mints one, and the unconfined spawn
 * refuses to type-check, or to run, without it.
 */
import { expect, test } from "vitest";

import { callerConsent, SANDBOX_FALSE_REASON } from "./script-options.js";
import {
  runScriptUncounted,
  type RunScriptDeps,
  type ScriptSpawnResult,
} from "../run-script.js";

const EXITED: ScriptSpawnResult = {
  status: 0,
  signal: null,
  stdout: "",
  stderr: "",
};

const CONFINED_EXIT = {
  launched: true,
  status: 0,
  signal: null,
  stdout: "",
  stderr: "",
  filesWritten: [],
  createdDangerous: [],
  timedOut: false,
  egress: [],
} as const;

test("only the caller's own opt-out mints a consent", () => {
  // Guards: no option short of an explicit opt-out yields consent.
  expect(callerConsent({})).toBeUndefined();
  expect(callerConsent({ sandbox: "auto" })).toBeUndefined();
  expect(callerConsent({ sandbox: "strict" })).toBeUndefined();
  // Guards: the consent carries the caller's own reason.
  expect(callerConsent({ sandbox: { off: "my VM" } })).toBe("my VM");
  expect(callerConsent({ sandbox: false })).toBe(SANDBOX_FALSE_REASON);
  expect(callerConsent({ unconfinedBattery: { reason: "a CI VM" } })).toBe(
    "a CI VM",
  );
});

test("a blank reason, or a shape that is no option, is refused rather than minted", () => {
  for (const input of [
    { sandbox: { off: "" } },
    { sandbox: { off: "  " } },
    { unconfinedBattery: { reason: "" } },
    { sandbox: {} },
    { sandbox: null },
  ]) {
    // Guards: an opt-out states its reason; anything else is a TypeError
    // before a run, never a consent. A JavaScript caller has no types:
    // `Reflect.apply` is that call.
    expect(() => {
      Reflect.apply(callerConsent, undefined, [input]);
    }).toThrow(TypeError);
  }
});

/** An empty object whose prototype carries `proto`'s keys. */
function inheriting(proto: Readonly<object>): unknown {
  return Object.create(proto);
}

test("an opt-out inherited from a prototype is refused, never a consent", () => {
  for (const input of [
    { sandbox: inheriting({ off: "x" }) },
    { unconfinedBattery: inheriting({ reason: "x" }) },
  ]) {
    // Guards: only the caller's own `off` / `reason` is an answer; a key a
    // prototype carries (a polluted Object.prototype, a class default) is not.
    expect(() => {
      Reflect.apply(callerConsent, undefined, [input]);
    }).toThrow(TypeError);
  }
});

test("the unconfined spawn needs a minted consent, not a bare value", () => {
  const seen: string[] = [];
  const deps: RunScriptDeps = {
    direct: (_c, _s, o) => {
      seen.push(o.consent);
      return EXITED;
    },
    confiner: () => ({ kind: "unusable", reason: "none here" }),
  };
  // @ts-expect-error a bare string is not the caller's consent
  deps.direct("x", "", { consent: "my own reason" });
  // @ts-expect-error nor is an omitted one
  deps.direct("x", "", {});
  const consent = callerConsent({ sandbox: { off: "my VM" } });
  if (consent === undefined) throw new Error("no consent minted");
  deps.direct("x", "", { consent });
  expect(seen).toContain("my VM");
});

test("options that opt out without the caller's consent are confined, never run direct", () => {
  const ran = { direct: 0, confined: 0 };
  const deps = (usable: boolean): RunScriptDeps => ({
    direct: () => {
      ran.direct += 1;
      return EXITED;
    },
    confiner: () =>
      usable
        ? {
            kind: "usable",
            name: "fake",
            runSync: () => {
              ran.confined += 1;
              return CONFINED_EXIT;
            },
            run: () => Promise.reject(new Error("sync only")),
          }
        : { kind: "unusable", reason: "none here" },
  });
  const run = {
    command: "x",
    stdin: "",
    opts: { sandbox: { off: "built inside" } },
  } as const;
  // Guards: library code that builds `{ off }` itself is confined where a
  // sandbox works…
  expect(runScriptUncounted(run, deps(true)).confinement.kind).toBe("confined");
  // …and refused where none does: it never reaches the unconfined spawn.
  expect(() => runScriptUncounted(run, deps(false))).toThrow(Error);
  expect(ran).toEqual({ direct: 0, confined: 1 });
  const consent = callerConsent({ sandbox: { off: "my VM" } });
  runScriptUncounted({ ...run, consent }, deps(false));
  // Guards: with the caller's consent it runs direct, once.
  expect(ran.direct).toBe(1);
});
