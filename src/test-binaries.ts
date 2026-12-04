/**
 * The ONE gate a test that spawns a real harness binary (`claude`, `codex`)
 * goes through, so a missing binary is a loud skip on a laptop and a FAILURE
 * where the binary is required.
 *
 * Why: these tests are the only place some harness claims are proven (a text
 * turn through real `codex exec`, the exit-2 hook veto, skill-listing
 * delivery). Each used to hand-roll `available() ? test : test.skip`, so in the
 * required CI job a codex that installed but could not run turned four of them
 * into skips and the job stayed green.
 *
 * The setting: `VIGILES_REQUIRE_BINARIES=claude,codex` (comma-separated
 * binary names). CI's `test` job sets it; a local run without it keeps the
 * skip, whose title names the binary and the cause.
 */
import { spawnSync } from "node:child_process";
import { test } from "vitest";

/** The environment variable naming the binaries a run must have. */
export const REQUIRE_BINARIES_ENV = "VIGILES_REQUIRE_BINARIES";

/** What a probe of `<bin> --version` saw. */
export type BinaryProbe =
  | { readonly kind: "ok"; readonly version: string }
  | { readonly kind: "missing"; readonly cause: string }
  | { readonly kind: "broken"; readonly cause: string };

/** What a binary-gated test does on this machine. */
export type BinaryGate =
  | { readonly kind: "run" }
  | { readonly kind: "skip"; readonly why: string }
  | { readonly kind: "fail"; readonly why: string };

/** The binary names `env` requires, parsed once from the comma list. */
export function requiredBinaries(
  env: Readonly<Record<string, string | undefined>>,
): ReadonlySet<string> {
  return new Set(
    (env[REQUIRE_BINARIES_ENV] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  );
}

/** Run `<bin> --version` and say whether it answered. */
export function probeBinary(bin: string): BinaryProbe {
  // vigiles:free-tier — availability probe; `--version` prints and exits.
  const r = spawnSync(bin, ["--version"], {
    encoding: "utf-8",
    timeout: 30_000,
  });
  if (r.error !== undefined) {
    const code = (r.error as NodeJS.ErrnoException).code;
    return code === "ENOENT"
      ? { kind: "missing", cause: `${bin} is not on PATH` }
      : {
          kind: "broken",
          cause: `${bin} --version failed: ${r.error.message}`,
        };
  }
  if (r.status !== 0) {
    const said = (r.stderr || r.stdout).trim().split("\n")[0] ?? "";
    return {
      kind: "broken",
      cause: `${bin} --version exited ${String(r.status ?? r.signal)}${said === "" ? "" : `: ${said}`}`,
    };
  }
  return { kind: "ok", version: r.stdout.trim() };
}

/** The gate for `bin`, from its probe and the required set. Pure. */
export function decideBinaryGate(
  bin: string,
  probe: BinaryProbe,
  required: ReadonlySet<string>,
): BinaryGate {
  if (probe.kind === "ok") return { kind: "run" };
  return required.has(bin)
    ? {
        kind: "fail",
        why: `${REQUIRE_BINARIES_ENV} requires ${bin}, and ${probe.cause}`,
      }
    : { kind: "skip", why: probe.cause };
}

const probes = new Map<string, BinaryProbe>();

/** The gate for `bin` on this machine; the probe runs once per binary per file. */
export function binaryGate(
  bin: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): BinaryGate {
  const cached = probes.get(bin);
  const probe = cached ?? probeBinary(bin);
  if (cached === undefined) probes.set(bin, probe);
  return decideBinaryGate(bin, probe, requiredBinaries(env));
}

/**
 * `test`, gated on `bin`: it runs when the binary answers, skips with the
 * cause in its title when it does not, and FAILS with the cause when
 * {@link REQUIRE_BINARIES_ENV} names the binary.
 */
export function testWithBinary(bin: string): typeof test {
  const gate = binaryGate(bin);
  switch (gate.kind) {
    case "run":
      return test;
    case "skip":
      return ((name: string, ...rest: unknown[]) =>
        test.skip(
          `${name} [skipped: ${gate.why}]`,
          ...(rest as []),
        )) as typeof test;
    case "fail":
      return ((name: string, _fn?: unknown, timeout?: number) =>
        test(
          name,
          () => {
            throw new Error(gate.why);
          },
          timeout,
        )) as typeof test;
  }
}
