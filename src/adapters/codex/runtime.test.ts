/**
 * The Codex runtime port's declarations that decide what an eval may ask of
 * it. Its mock-model wiring is tested in `mock-model.test.ts`.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { registeredHarnessSecrets } from "../../adapter-registry.js";
import { codexMockArgs, codexRuntime } from "./runtime.js";

test("Codex declares no container image, so a container eval of it is refused at plan time", () => {
  // Guards: `planExecution` refuses a runtime without this declaration, so a
  // Codex eval asking for `env: { kind: "docker" }` fails loudly
  // instead of running on the host — without the core naming the harness.
  assert.equal(codexRuntime.containerImage, undefined);
});

test("Codex names no model hosts, so a sandboxed eval of it goes unconfined and says why", () => {
  // Guards: an adapter without this declaration routes `cannot-name` (the
  // reason names the adapter, tested in eval-container.test.ts): never an
  // empty allowlist that blocks its model, never a silent unconfined run.
  assert.equal(codexRuntime.modelEgress, undefined);
  assert.equal(codexRuntime.confinedEnv, undefined);
});

test("codexRuntime.versionCheck refuses a codex older than the measured hook status lines (0.153.0)", () => {
  // Guards: hook observation reads stderr lines measured on 0.153.0; an older
  // binary is refused, a newer one runs (trusted from 0.153.0 up).
  assert.equal(codexRuntime.versionCheck("codex-cli 0.152.0").kind, "too-old");
  assert.deepEqual(codexRuntime.versionCheck("codex-cli 0.153.0"), {
    kind: "supported",
    version: "0.153.0",
  });
  assert.equal(
    codexRuntime.versionCheck("codex-cli 0.199.4").kind,
    "supported",
  );
  assert.equal(codexRuntime.versionCheck("").kind, "unparsable");
});

test("codexMockArgs: the mock provider never retries, so a script overrun fails at once", () => {
  const args = codexMockArgs("http://127.0.0.1:1");
  // Guards: codex retries a failed model request by default; against the
  // scripted mock a retry would replay a 400 (script overrun) until the
  // timeout instead of failing the run on the first one.
  assert.ok(args.includes("model_providers.mock.request_max_retries=0"));
  assert.ok(args.includes("model_providers.mock.stream_max_retries=0"));
});

test("Codex's login file is denied to every confined run", () => {
  // Guards: the confiner collects each adapter's declared login files from
  // the registry; Codex's API key or ChatGPT tokens live in this one file.
  assert.ok(codexRuntime.credentialFiles?.includes(".codex/auth.json"));
  assert.ok(registeredHarnessSecrets().includes(".codex/auth.json"));
});
