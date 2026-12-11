/**
 * The caller's `sandbox` option, parsed once at every door
 * (`parseSandboxOption`), the battery's own bypass (`batteryConsent`), and the
 * spawn that needs a consent: only the caller's own `{ dangerouslyUnsandboxed }`
 * or `{ external }`, or the battery's `unconfinedBattery`, mints one, and the
 * unconfined spawn refuses to type-check, or to run, without it.
 */
import { expect, test } from "vitest";

import { harnessSecretFiles } from "./harness-secrets.js";
import { whilePolluted } from "../polluted-prototype.test-support.js";
import {
  batteryConsent,
  parseSandboxOption,
  parseScriptSandbox,
  sandboxOptionProblem,
} from "./script-options.js";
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

test("each spelling parses to its tagged member; unset is auto", () => {
  // Guards: one parse, one tag per spelling, the statement kept verbatim.
  expect(parseSandboxOption(undefined, "t")).toEqual({ kind: "auto" });
  expect(parseSandboxOption("auto", "t")).toEqual({ kind: "auto" });
  expect(parseSandboxOption("strict", "t")).toEqual({ kind: "strict" });
  expect(parseSandboxOption({ dangerouslyUnsandboxed: "my VM" }, "t")).toEqual({
    kind: "unsandboxed",
    consent: "my VM",
  });
  expect(parseSandboxOption({ external: "the CI container" }, "t")).toEqual({
    kind: "external",
    consent: "the CI container",
  });
});

test("a removed spelling is refused by its replacement, never dropped", () => {
  for (const [raw, removed] of [
    [false, "sandbox: false was removed"],
    [{ off: "my VM" }, "sandbox: { off } was renamed"],
    [{ off: "" }, "sandbox: { off } was renamed"],
  ] as const) {
    // Guards: a JS caller's old key raises a TypeError that names the door and
    // the new spelling, before anything runs.
    expect(() => parseSandboxOption(raw, "runHook")).toThrow(TypeError);
    expect(() => parseSandboxOption(raw, "runHook")).toThrow(
      `runHook: ${removed}`,
    );
    expect(sandboxOptionProblem(raw)).toContain("dangerouslyUnsandboxed");
  }
});

test("a blank statement, a typo, an extra key or no option at all is refused", () => {
  for (const raw of [
    { dangerouslyUnsandboxed: "" },
    { dangerouslyUnsandboxed: "  " },
    { external: " " },
    { dangerouslyUnsanboxed: "typo" },
    { external: "a VM", dangerouslyUnsandboxed: "both" },
    { external: "a VM", extra: 1 },
    {},
    null,
    true,
    "off",
  ]) {
    // Guards: an opt-out states its reason; anything else is a TypeError
    // before a run, never a consent.
    expect(() => parseSandboxOption(raw, "t")).toThrow(TypeError);
    expect(sandboxOptionProblem(raw)).toBeDefined();
  }
  // Guards: what parses has no problem.
  expect(sandboxOptionProblem({ external: "a VM" })).toBeUndefined();
});

/** An empty object whose prototype carries `proto`'s keys. */
function inheriting(proto: Readonly<object>): unknown {
  return Object.create(proto);
}

test("an opt-out inherited from a prototype is refused, never a consent", () => {
  // Guards: only the caller's own key is an answer; a key a prototype carries
  // (a polluted Object.prototype, a class default) is not.
  for (const raw of [
    inheriting({ dangerouslyUnsandboxed: "x" }),
    inheriting({ external: "x" }),
  ])
    expect(() => parseSandboxOption(raw, "t")).toThrow(TypeError);
  expect(() =>
    Reflect.apply(batteryConsent, undefined, [
      { unconfinedBattery: inheriting({ reason: "x" }) },
    ]),
  ).toThrow(TypeError);
});

test("an opt-out every object inherits is refused, never a consent", async () => {
  // Guards: a polluted Object.prototype answers for no caller (P1-2).
  await whilePolluted("dangerouslyUnsandboxed", "polluted", () => {
    expect(() => parseSandboxOption({}, "t")).toThrow(TypeError);
  });
  await whilePolluted("reason", "polluted", () => {
    expect(() =>
      Reflect.apply(batteryConsent, undefined, [{ unconfinedBattery: {} }]),
    ).toThrow(TypeError);
  });
});

test("the battery's bypass mints a consent only from a reason that says something", () => {
  expect(batteryConsent({})).toBeUndefined();
  expect(batteryConsent({ unconfinedBattery: { reason: "a CI VM" } })).toBe(
    "a CI VM",
  );
  // Guards: a blank reason is a TypeError, never a consent.
  expect(() => batteryConsent({ unconfinedBattery: { reason: " " } })).toThrow(
    TypeError,
  );
  // Guards: `sandbox` does not move the battery, but a removed spelling of
  // it is refused, not ignored.
  expect(() => batteryConsent({ sandbox: false })).toThrow(
    "runGuardrail: sandbox: false was removed",
  );
});

test("the battery's bypass beside an option that needs the sandbox is a TypeError naming both", () => {
  const bypass = { unconfinedBattery: { reason: "a CI VM" } };
  const clashes = [
    [{ sandbox: "strict" }, /^door: sandbox: "strict" refuses/],
    [{ recordEgress: true }, /^door: recordEgress needs the sandbox's proxy/],
    [{ egress: { allow: ["a.example"] } }, /^door: egress needs/],
    [{ writable: ["/tmp/x"] }, /^door: writable widens/],
  ] as const;
  for (const [clash, message] of clashes)
    // Guards: no consent is minted beside an option the bypass cannot honour.
    expect(() => batteryConsent({ ...bypass, ...clash }, "door")).toThrow(
      message,
    );
  // Guards: the same options without the bypass, or a false recordEgress, stand.
  for (const [clash] of clashes)
    expect(batteryConsent(clash, "door")).toBeUndefined();
  expect(batteryConsent({ ...bypass, recordEgress: false })).toBe("a CI VM");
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
  const parsed = parseSandboxOption({ dangerouslyUnsandboxed: "my VM" }, "t");
  if (parsed.kind !== "unsandboxed") throw new Error("no consent minted");
  deps.direct("x", "", { consent: parsed.consent });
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
    opts: { sandbox: { dangerouslyUnsandboxed: "built inside" } },
  } as const;
  // Guards: library code that builds an opt-out itself, past the door's
  // parse, is confined where a sandbox works…
  expect(runScriptUncounted(run, deps(true)).confinement.kind).toBe("confined");
  // …and refused where none does: it never reaches the unconfined spawn.
  expect(() => runScriptUncounted(run, deps(false))).toThrow(Error);
  expect(ran).toEqual({ direct: 0, confined: 1 });
  const sandbox = parseSandboxOption({ dangerouslyUnsandboxed: "my VM" }, "t");
  runScriptUncounted({ ...run, sandbox }, deps(false));
  // Guards: with the caller's consent it runs direct, once.
  expect(ran.direct).toBe(1);
});

/** Plan `input` beside an opt-out, as a door does after its parse. */
function besideOptOut(input: object, sandbox: object): unknown {
  return parseScriptSandbox(input, parseSandboxOption(sandbox, "t"), {
    home: "/home/u",
    credentialFiles: harnessSecretFiles([]),
  });
}

test("an opt-out beside writable, recordEgress or egress is a TypeError", () => {
  for (const sandbox of [
    { dangerouslyUnsandboxed: "x" },
    { external: "the CI container" },
  ]) {
    // Guards: an unconfined run has no write list to extend, so the pair is
    // refused, never a silently dropped list.
    expect(() => besideOptOut({ writable: ["/opt/out"] }, sandbox)).toThrow(
      /writable/,
    );
    // Guards: the record and the allowlist need the sandbox's proxy.
    expect(() => besideOptOut({ recordEgress: true }, sandbox)).toThrow(
      TypeError,
    );
    expect(() => besideOptOut({ egress: { allow: ["x"] } }, sandbox)).toThrow(
      TypeError,
    );
  }
});
