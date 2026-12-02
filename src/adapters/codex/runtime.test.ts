/**
 * The Codex runtime port's declarations that decide what an eval may ask of
 * it. Its mock-model wiring is tested in `mock-model.test.ts`.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { codexRuntime } from "./runtime.js";

test("Codex declares no container image, so a container eval of it is refused at plan time", () => {
  // Guards: `planExecution` refuses a runtime without this declaration, so a
  // Codex eval asking for `env: { kind: "docker" }` fails loudly
  // instead of running on the host — without the core naming the harness.
  assert.equal(codexRuntime.containerImage, undefined);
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
