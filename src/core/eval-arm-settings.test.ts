/**
 * `refuseUndeliverableSettings` over every registered adapter's runtime: an arm's
 * `settings` pass where the runtime declares a settings flag, and are refused
 * by name where it declares none, so no arm runs without the setup it asked
 * for.
 */
import { expect, test } from "vitest";

import { ADAPTERS } from "../adapter-registry.js";
import { refuseUndeliverableSettings } from "./eval-arm-settings.js";

const WITH_FLAG = ADAPTERS.filter((a) => a.runtime.settingsFlag !== undefined);
const WITHOUT_FLAG = ADAPTERS.filter(
  (a) => a.runtime.settingsFlag === undefined,
);

test("both kinds of runtime are registered, so neither branch is vacuous", () => {
  // Guards: the cases below run over at least one adapter each.
  expect(WITH_FLAG.length).toBeGreaterThan(0);
  expect(WITHOUT_FLAG.length).toBeGreaterThan(0);
});

test.each(WITH_FLAG.map((a) => [a.name, a] as const))(
  "%s takes an arm's settings",
  (_name, adapter) => {
    // Guards: a runtime with a settings flag delivers them, so nothing refuses.
    expect(() => {
      refuseUndeliverableSettings(
        "on",
        { settings: { hooks: {} } },
        adapter.runtime,
      );
    }).not.toThrow();
  },
);

test.each(WITHOUT_FLAG.map((a) => [a.name, a] as const))(
  "%s refuses an arm's settings by the arm's name",
  (_name, adapter) => {
    const refuse = () => {
      refuseUndeliverableSettings(
        "on",
        { settings: { hooks: {} } },
        adapter.runtime,
      );
    };
    // Guards: the refusal names the arm and the runtime, so the user knows
    // which arm would have run without its setup.
    expect(refuse).toThrow(TypeError);
    expect(refuse).toThrow('arm "on"');
    expect(refuse).toThrow(adapter.runtime.name);
  },
);

test.each(ADAPTERS.map((a) => [a.name, a] as const))(
  "%s passes an arm without settings",
  (_name, adapter) => {
    // Guards: an arm that sets nothing is never refused.
    expect(() => {
      refuseUndeliverableSettings("off", {}, adapter.runtime);
    }).not.toThrow();
  },
);
