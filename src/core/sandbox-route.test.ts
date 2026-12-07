import { describe, expect, test } from "vitest";

import type { SandboxAvailability, SandboxOption } from "./confinement.js";
import {
  resolveRoute,
  type RouteFacts,
  type RouteSurface,
} from "./sandbox-route.js";

const USABLE: SandboxAvailability = { kind: "usable" };
const UNUSABLE: SandboxAvailability = {
  kind: "unusable",
  missing: [{ kind: "packages", names: ["bwrap"] }],
};
const facts = (
  availability: SandboxAvailability,
  extra: Partial<RouteFacts> = {},
): RouteFacts => ({
  availability,
  platform: "linux",
  release: { os: "linux", distro: "ubuntu", root: false },
  expectSandbox: false,
  githubHosted: false,
  ...extra,
});

const OWN: RouteSurface = {
  kind: "script",
  trusted: true,
  network: { kind: "none" },
  startDir: "/start",
};
const OWN_CWD: RouteSurface = { ...OWN, cwd: "/repo" };
const RECORD: RouteSurface = { ...OWN, network: { kind: "record" } };
const ALLOW: RouteSurface = {
  ...OWN,
  network: { kind: "allow", hosts: ["x"] },
};
const FOREIGN: RouteSurface = { ...OWN, trusted: false };
const BATTERY: RouteSurface = { kind: "battery", startDir: "/start" };
const INLINE: RouteSurface = {
  kind: "harness",
  extension: false,
  network: { kind: "allow", hosts: ["127.0.0.1:9"] },
  dirs: ["/w"],
};
const EXTENSION: RouteSurface = { ...INLINE, extension: true };
const EVAL: RouteSurface = {
  kind: "eval",
  env: "local/none",
  modelEgress: { kind: "hosts", hosts: ["api.anthropic.com"] },
  dirs: ["/trial"],
};
const EVAL_CLOUD: RouteSurface = {
  ...EVAL,
  modelEgress: { kind: "cannot-name", why: "model backend bedrock" },
};
const EVAL_ALL: RouteSurface = { ...EVAL, env: "local/all" };

/** A route in one word, for the table: the confinement profile, the unconfined reason, or refuse. */
function shape(
  s: RouteSurface,
  option: SandboxOption | undefined,
  f: RouteFacts,
): string {
  const r = resolveRoute(s, option, f);
  if (r.kind === "refuse") return "refuse";
  const c = r.confinement;
  return c.kind === "confined"
    ? `${c.profile}/${c.env}/${c.writable.kind}`
    : `unconfined/${c.why.kind}`;
}

interface CellRow {
  readonly name: string;
  readonly surface: RouteSurface;
  readonly usable: string;
  readonly unusable: string;
}

const CELLS: readonly CellRow[] = [
  {
    name: "own hook",
    surface: OWN,
    usable: "guarded/inherited/scratch-only",
    unusable: "refuse",
  },
  {
    name: "own hook with cwd",
    surface: OWN_CWD,
    usable: "guarded/inherited/caller-dir",
    unusable: "refuse",
  },
  {
    name: "recordEgress",
    surface: RECORD,
    usable: "guarded/built/scratch-only",
    unusable: "refuse",
  },
  {
    name: "egress allow",
    surface: ALLOW,
    usable: "guarded/built/scratch-only",
    unusable: "refuse",
  },
  {
    name: "trusted: false",
    surface: FOREIGN,
    usable: "isolated/built/fresh",
    unusable: "refuse",
  },
  {
    name: "battery",
    surface: BATTERY,
    usable: "guarded/inherited/scratch-only",
    unusable: "refuse",
  },
  {
    name: "battery over a foreign guard",
    surface: { ...BATTERY, trusted: false },
    usable: "isolated/built/fresh",
    unusable: "refuse",
  },
  {
    name: "battery over the cross-repo set",
    surface: { ...BATTERY, throwaway: ["/repos"] },
    usable: "guarded/inherited/throwaway",
    unusable: "refuse",
  },
  {
    name: "inline harness",
    surface: INLINE,
    usable: "isolated/built/throwaway",
    unusable: "unconfined/unavailable",
  },
  {
    name: "harness extension",
    surface: EXTENSION,
    usable: "isolated/built/throwaway",
    unusable: "refuse",
  },
  {
    name: "eval local/none, named hosts",
    surface: EVAL,
    usable: "isolated/built/throwaway",
    unusable: "unconfined/unavailable",
  },
  {
    name: "eval local/none, cloud backend",
    surface: EVAL_CLOUD,
    usable: "unconfined/model-hosts-unknown",
    unusable: "unconfined/model-hosts-unknown",
  },
  {
    name: "eval local/all",
    surface: EVAL_ALL,
    usable: "unconfined/opted-out",
    unusable: "unconfined/opted-out",
  },
];

describe("resolveRoute: the plan's decision table, sandbox unset", () => {
  test.each(CELLS)(
    "$name: usable → $usable, unusable → $unusable",
    ({ surface, usable, unusable }) => {
      // Guards: each cell of the plan's §1.2 table, both machine states.
      expect(shape(surface, undefined, facts(USABLE))).toBe(usable);
      expect(shape(surface, undefined, facts(UNUSABLE))).toBe(unusable);
    },
  );
});

describe("resolveRoute: options and promises", () => {
  test("{ off } opts out everywhere but the battery, which ignores it", () => {
    const off = { off: "audited" };
    for (const s of [OWN, FOREIGN, INLINE, EXTENSION, EVAL])
      expect(shape(s, off, facts(UNUSABLE))).toBe("unconfined/opted-out");
    // Guards: the battery's only bypass is unconfinedBattery.
    expect(shape(BATTERY, off, facts(UNUSABLE))).toBe("refuse");
    expect(shape(BATTERY, off, facts(USABLE))).toBe(
      "guarded/inherited/scratch-only",
    );
  });

  test("unconfinedBattery is the battery's bypass", () => {
    const s: RouteSurface = { ...BATTERY, unconfinedBattery: { reason: "VM" } };
    expect(shape(s, undefined, facts(UNUSABLE))).toBe("unconfined/opted-out");
  });

  test('"strict" refuses every unconfined run but an opt-out', () => {
    for (const s of [OWN, INLINE, EVAL, EVAL_CLOUD])
      expect(shape(s, "strict", facts(UNUSABLE))).toBe("refuse");
    expect(shape(OWN, "strict", facts(USABLE))).toBe(
      "guarded/inherited/scratch-only",
    );
  });

  test("VIGILES_EXPECT_SANDBOX refuses each unconfined cell except an opt-out", () => {
    const f = facts(UNUSABLE, { expectSandbox: true });
    // Guards: a CI that promised a sandbox cannot silently run without one.
    for (const s of [OWN, INLINE, EVAL, EVAL_CLOUD])
      expect(shape(s, undefined, f)).toBe("refuse");
    expect(shape(OWN, { off: "why" }, f)).toBe("unconfined/opted-out");
    expect(shape(EVAL_ALL, undefined, f)).toBe("unconfined/opted-out");
  });
});

describe("resolveRoute: what never steers the route", () => {
  test("CI is not an input: a GitHub-hosted runner routes the same", () => {
    for (const s of [OWN, INLINE, EVAL])
      expect(shape(s, undefined, facts(UNUSABLE, { githubHosted: true }))).toBe(
        shape(s, undefined, facts(UNUSABLE)),
      );
  });

  test("processes are contained on Linux and may outlive the run on macOS", () => {
    const linux = resolveRoute(OWN, undefined, facts(USABLE));
    const mac = resolveRoute(
      OWN,
      undefined,
      facts(USABLE, { platform: "darwin" }),
    );
    expect(
      linux.kind === "run" &&
        linux.confinement.kind === "confined" &&
        linux.confinement.processes,
    ).toBe("contained");
    expect(
      mac.kind === "run" &&
        mac.confinement.kind === "confined" &&
        mac.confinement.processes,
    ).toBe("may-outlive");
  });

  test("an eval confined to named hosts allows exactly those hosts", () => {
    const r = resolveRoute(EVAL, undefined, facts(USABLE));
    expect(
      r.kind === "run" &&
        r.confinement.kind === "confined" &&
        r.confinement.network,
    ).toEqual({
      kind: "allow",
      hosts: ["api.anthropic.com"],
    });
  });
});

describe("resolveRoute: refusal texts", () => {
  test("the battery refusal names the payloads, the cure and the bypass", () => {
    const r = resolveRoute(BATTERY, undefined, facts(UNUSABLE));
    const m = r.kind === "refuse" ? r.message : "";
    expect(m).toContain("rm -rf /");
    expect(m).toContain("sudo apt-get install -y bubblewrap");
    expect(m).toContain("unconfinedBattery");
    expect(m).not.toContain("npx vigiles test");
  });

  test("on a GitHub-hosted runner the battery refusal names `npx vigiles test`", () => {
    const r = resolveRoute(
      BATTERY,
      undefined,
      facts(UNUSABLE, { githubHosted: true }),
    );
    expect(r.kind === "refuse" ? r.message : "").toContain("npx vigiles test");
  });
});
