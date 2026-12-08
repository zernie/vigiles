/**
 * The local eval's sandbox texts: the `sandbox` option's parse, the report
 * line, and the refusal that names the hop a model host failed at.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import type { ConfinedEgress } from "./confine.js";
import {
  evalSandboxReportLines,
  parseEvalSandbox,
  parsePreflight,
  preflightRefusal,
  unconfinedReport,
  type PreflightAnswer,
} from "./eval-sandbox.js";

test("parseEvalSandbox parses every spelling the other doors take, and keeps unset apart", () => {
  // Guards: unset stays undefined, so a docker env can refuse only a set one.
  assert.equal(parseEvalSandbox(undefined, "runEval"), undefined);
  assert.deepEqual(parseEvalSandbox("auto", "runEval"), { kind: "auto" });
  assert.deepEqual(parseEvalSandbox("strict", "runEval"), { kind: "strict" });
  assert.deepEqual(
    parseEvalSandbox({ dangerouslyUnsandboxed: "gpu" }, "runEval"),
    { kind: "unsandboxed", consent: "gpu" },
  );
  assert.deepEqual(parseEvalSandbox({ external: "a VM" }, "runEval"), {
    kind: "external",
    consent: "a VM",
  });
  // Guards: a typo, a removed spelling, an empty reason or a stray key is
  // refused before a token is spent, never read as the default.
  for (const bad of [
    "Strict",
    false,
    { off: "gpu" },
    { dangerouslyUnsandboxed: " " },
    { dangerouslyUnsandboxed: "x", y: 1 },
  ])
    assert.throws(() => parseEvalSandbox(bad, "runEval"), TypeError);
});

test("the report lines name the egress a sandboxed run had, or why it had none", () => {
  const srt = evalSandboxReportLines({
    kind: "srt",
    egress: ["api.example.test"],
    processes: "contained",
  });
  // Guards: the hosts a run could reach are on the one line.
  assert.equal(srt.length, 1);
  assert.ok(srt.join("").includes("api.example.test"), srt.join(""));
  const none = evalSandboxReportLines(
    unconfinedReport({ kind: "model-hosts-unknown", why: "cloud hosts vary" }),
  );
  // Guards: an unconfined run says why on the same line.
  assert.ok(none.join("").includes("cloud hosts vary"), none.join(""));
  assert.notDeepEqual(srt, none);
});

test("an external run prints its statement, plus one line when nothing confirms it", () => {
  const lines = (confirmed: boolean) =>
    evalSandboxReportLines(
      unconfinedReport({ kind: "external", reason: "a VM", confirmed }),
    );
  // Guards: the statement is on the sandbox line either way.
  assert.deepEqual(lines(true), ["sandbox: external (a VM)"]);
  // Guards: the extra line appears exactly when no marker confirmed it.
  assert.equal(lines(false).length, 2);
  assert.ok(lines(false)[1]?.includes("could not be confirmed"));
});

const run = (
  answers: readonly PreflightAnswer[],
  egress: readonly ConfinedEgress[] = [],
  hosts: readonly string[] = ["api.example.test"],
) => ({
  hosts,
  launched: true,
  stdout: answers.map((a) => JSON.stringify(a)).join("\n") + "\nnoise\n",
  stderr: "",
  egress,
});

const at = (over: Partial<ConfinedEgress>): ConfinedEgress => ({
  host: "api.example.test",
  port: 443,
  ts: 1,
  allowed: true,
  ...over,
});

/** The refusal for `r`, which must exist. */
function refusal(r: Parameters<typeof preflightRefusal>[0]): string {
  const line = preflightRefusal(r);
  assert.ok(line !== undefined);
  // Guards: one line, with the way out.
  assert.ok(!line.includes("\n"), line);
  assert.ok(line.includes("sandbox: { dangerouslyUnsandboxed:"), line);
  return line;
}

test("every host through: no refusal", () => {
  // Guards: a reachable model lets the run go on.
  assert.equal(
    preflightRefusal(run([{ host: "api.example.test", stage: "ok" }])),
    undefined,
  );
});

const host = "api.example.test";
/** One run per hop that can fail, and the words its refusal must carry. */
const HOP_CASES: readonly [Parameters<typeof preflightRefusal>[0], string][] = [
  [
    { ...run([]), launched: false, stderr: "bwrap: denied\nmore" },
    "did not start (bwrap: denied)",
  ],
  [run([]), "printed no answer"],
  [run([{ host, stage: "no-proxy" }]), "set no proxy"],
  [
    run([{ host, stage: "proxy", detail: "ECONNREFUSED" }]),
    "own proxy did not answer (ECONNREFUSED)",
  ],
  [
    run([{ host, stage: "refused", detail: "HTTP/1.1 502" }], []),
    "before vigiles's egress proxy saw it",
  ],
  [
    run([{ host, stage: "refused" }], [at({ allowed: false })]),
    "not on the allow list",
  ],
  [
    run(
      [{ host, stage: "refused" }],
      [
        at({
          failed: { hop: "upstream-proxy", detail: "p:3128 answered 407" },
        }),
      ],
    ),
    "your HTTPS proxy refused it (p:3128 answered 407)",
  ],
  [
    run(
      [{ host, stage: "refused" }],
      [at({ failed: { hop: "target", detail: "ENOTFOUND" } })],
    ),
    "could not reach it directly (ENOTFOUND)",
  ],
  [
    run([{ host, stage: "refused", detail: "HTTP/1.1 503" }], [at({})]),
    "refused (HTTP/1.1 503)",
  ],
  [
    run([{ host, stage: "tls", detail: "SELF_SIGNED_CERT_IN_CHAIN" }]),
    "NODE_EXTRA_CA_CERTS",
  ],
  [run([{ host, stage: "timeout" }]), "did not answer within"],
];

test("each failing hop is named for what failed", () => {
  for (const [r, said] of HOP_CASES) {
    const line = refusal(r);
    // Guards: the refusal names the hop, so the user fixes the right thing.
    assert.ok(line.includes(said), `${said}: ${line}`);
  }
});

test("a host with a port is matched to its own egress record", () => {
  const line = refusal(
    run(
      [{ host: "gw.test:8443", stage: "refused" }],
      [
        at({ host: "gw.test", port: 443, failed: undefined }),
        at({
          host: "gw.test",
          port: 8443,
          failed: { hop: "target", detail: "ECONNRESET" },
        }),
      ],
      ["gw.test:8443"],
    ),
  );
  // Guards: the record for another port of the same host is not read.
  assert.ok(line.includes("ECONNRESET"), line);
  assert.ok(line.includes("gw.test:8443"), line);
});

test("parsePreflight keeps only well-formed answers", () => {
  // Guards: stray output from the sandbox never becomes an answer.
  assert.deepEqual(
    parsePreflight('{"host":"h","stage":"ok"}\n{"host":"h","stage":"bad"}\nx'),
    [{ host: "h", stage: "ok" }],
  );
});
