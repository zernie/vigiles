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

test("options that opt out without the caller's consent run nothing", () => {
  let spawned = 0;
  const deps: RunScriptDeps = {
    direct: () => {
      spawned += 1;
      return EXITED;
    },
    confiner: () => ({ kind: "unusable", reason: "none here" }),
  };
  // Guards: library code that builds `{ off }` itself cannot reach the spawn.
  expect(() =>
    runScriptUncounted(
      { command: "x", stdin: "", opts: { sandbox: { off: "built inside" } } },
      deps,
    ),
  ).toThrow(/internal error/);
  expect(spawned).toBe(0);
  const consent = callerConsent({ sandbox: { off: "my VM" } });
  runScriptUncounted(
    { command: "x", stdin: "", opts: { sandbox: { off: "my VM" } }, consent },
    deps,
  );
  // Guards: with the caller's consent it runs direct, once.
  expect(spawned).toBe(1);
});
