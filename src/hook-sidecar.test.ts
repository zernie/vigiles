/**
 * The stamp sidecar's one codec, and the hook sources read through it. The
 * scan engines are covered through the real scans in `src/hook-inventory.test.ts`;
 * this pins the decoder itself, without a disk.
 */
import { describe, test, expect } from "vitest";

import { hookSidecar, hookSources } from "./hook-sidecar.js";
import { INIT_NUDGE_COMMANDS, hookLinePlan } from "./core/hook-command.js";

type Files = Readonly<Record<string, string>>;

/** The names a scan lists in the hooks directory, and a reader over `files`. */
function sourcesOf(files: Files) {
  const names = Object.keys(files)
    .filter((k) => k.startsWith(".vigiles/hooks/"))
    .map((k) => k.slice(".vigiles/hooks/".length));
  return hookSources(names, (ref) => files[ref]).map((s) => ({
    ref: s.ref,
    role: s.role,
  }));
}

const sidecar = (value: Readonly<Record<string, unknown>>): string =>
  JSON.stringify(value);

describe("hookSidecar", () => {
  test("encode then decode is the identity, and compile's bytes are its encode", () => {
    const value = {
      file: "hooks/a.hook.ts",
      stamp: "s",
      role: "react",
    } as const;
    // Guards: the writer and every reader agree on one wire format.
    expect(hookSidecar.decode(hookSidecar.encode(value))).toEqual(value);
    expect(hookSidecar.encode(value)).toBe(
      `${JSON.stringify(value, null, 2)}\n`,
    );
  });

  test("a field of the wrong type is dropped, never the whole sidecar", () => {
    // Guards: one bad field must not lose the others (a role, or the source).
    expect(
      hookSidecar.decode(sidecar({ file: "a.hook.ts", role: "teleport" })),
    ).toEqual({ file: "a.hook.ts" });
    expect(hookSidecar.decode(sidecar({ file: 3, role: "react" }))).toEqual({
      role: "react",
    });
  });

  test("text that is not a JSON object does not decode, and never throws", () => {
    // Guards: one sidecar must not crash the scan. `1e999` is valid JSON text
    // that parses to `Infinity`, which is not a JSON value.
    for (const text of ["{ not json", "[]", "null", '{"stamp":1e999}'])
      expect(hookSidecar.safeDecode(text).success, text).toBe(false);
  });
});

describe("hookSources", () => {
  test("a hook in the hooks directory is a source, with the role its sidecar records", () => {
    expect(
      sourcesOf({
        ".vigiles/hooks/a.hook.mjs": "",
        ".vigiles/hooks/a.hook.mjs.json": sidecar({ role: "bash-gate" }),
      }),
    ).toEqual([{ ref: ".vigiles/hooks/a.hook.mjs", role: "bash-gate" }]);
  });
});

describe("hookSources: the source a sidecar's `file` names", () => {
  test("a sidecar names its source by `file`, wherever compile was pointed", () => {
    // Guards: a hook compiled outside the hooks directory is read as compiled,
    // not as hand-written (the line compile wrote names `hooks/a.hook.ts`).
    for (const file of [
      "hooks/a.hook.ts",
      "./hooks/a.hook.ts",
      "hooks\\a.hook.ts",
    ])
      expect(
        sourcesOf({
          ".vigiles/hooks/a.hook.ts.json": sidecar({ file, role: "react" }),
        }),
      ).toEqual([{ ref: "hooks/a.hook.ts", role: "react" }]);
  });

  test("a sidecar's source is kept when the file is gone", () => {
    // Guards: wiring left by a deleted hook still plans its line, so
    // `hook-script-exists` reports the missing program instead of the line
    // reading as hand-written.
    expect(
      sourcesOf({
        ".vigiles/hooks/a.hook.ts.json": sidecar({
          file: "hooks/a.hook.ts",
          role: "bash-gate",
        }),
      }),
    ).toEqual([{ ref: "hooks/a.hook.ts", role: "bash-gate" }]);
  });

  test("a `file` that is not a repo-relative hook source falls back to the name", () => {
    // Guards: a sidecar cannot make a line that names any other file read as
    // vigiles's own (`package.json` would turn every line naming it stale).
    for (const file of [
      "package.json",
      "../outside/a.hook.ts",
      "hooks/../a.hook.ts",
      "/abs/a.hook.ts",
      "C:/abs/a.hook.ts",
      "./C:/abs/a.hook.ts",
      "hooks//a.hook.ts",
      "",
    ])
      expect(
        sourcesOf({
          ".vigiles/hooks/a.hook.ts.json": sidecar({ file, role: "react" }),
        }),
        file,
      ).toEqual([{ ref: ".vigiles/hooks/a.hook.ts", role: "react" }]);
  });
});

describe("hookSources: a sidecar belongs to one hook", () => {
  test("a sidecar cannot name another hook's source and take its role", () => {
    // Guards: a decoy `z.hook.mjs.json` naming `a.hook.mjs` must not replace
    // the role `a.hook.mjs`'s own sidecar records (a gate read as a react).
    const a = ".vigiles/hooks/a.hook.mjs";
    const files: Files = {
      [a]: "",
      [`${a}.json`]: sidecar({ file: a, role: "bash-gate" }),
      ".vigiles/hooks/z.hook.mjs.json": sidecar({ file: a, role: "react" }),
    };
    const expected = [
      { ref: a, role: "bash-gate" },
      { ref: ".vigiles/hooks/z.hook.mjs", role: "react" },
    ];
    expect(sourcesOf(files)).toEqual(expected);
    // The answer does not depend on the order the directory lists.
    const names = ["z.hook.mjs.json", "a.hook.mjs.json", "a.hook.mjs"];
    expect(
      hookSources(names, (ref) => files[ref]).map((s) => ({
        ref: s.ref,
        role: s.role,
      })),
    ).toEqual(expected);
  });

  test("a hook in the hooks directory does not take the role of a same-named hook compiled elsewhere", () => {
    // Guards: the sidecar beside it records `hooks/a.hook.mjs`, so the role is
    // that hook's; the stray copy is not given a compiled hook's plan.
    expect(
      sourcesOf({
        ".vigiles/hooks/a.hook.mjs": "",
        ".vigiles/hooks/a.hook.mjs.json": sidecar({
          file: "hooks/a.hook.mjs",
          role: "bash-gate",
        }),
      }),
    ).toEqual([
      { ref: ".vigiles/hooks/a.hook.mjs", role: undefined },
      { ref: "hooks/a.hook.mjs", role: "bash-gate" },
    ]);
  });
});

describe("hookSources: what is not a sidecar", () => {
  test("an unreadable sidecar keeps its source by name, with no role", () => {
    expect(
      sourcesOf({ ".vigiles/hooks/a.hook.ts.json": "{ not json" }),
    ).toEqual([{ ref: ".vigiles/hooks/a.hook.ts", role: undefined }]);
  });

  test("names that are neither a hook nor a hook's sidecar are not sources", () => {
    expect(
      sourcesOf({
        ".vigiles/hooks/notes.md": "",
        ".vigiles/hooks/a.harness.mjs.json": sidecar({ role: "react" }),
      }),
    ).toEqual([]);
  });
});

describe("hookLinePlan over decoded sources", () => {
  const TOKENS = ["${PROJECT_DIR}"];
  const REF = ".vigiles/hooks/x.hook.mjs";
  const read = (files: Files) => (ref: string) => files[ref];

  test("plans from the role a sidecar records and the runtime package.json names", () => {
    const files: Files = {
      [`${REF}.json`]: sidecar({ stamp: "s", role: "file-gate" }),
      "package.json": JSON.stringify({ name: "vigiles", bin: "dist/cli.js" }),
    };
    const plan = hookLinePlan(
      hookSources(["x.hook.mjs.json"], read(files)),
      read(files),
      TOKENS,
    );
    expect(plan.sources).toEqual([REF]);
    expect(plan.lines[0]?.command).toBe(
      'node "${PROJECT_DIR}/dist/cli.js" hook-runtime run-program "${PROJECT_DIR}/.vigiles/hooks/x.hook.mjs" || exit 2',
    );
  });

  test("an unreadable sidecar, or a role that is not one, plans nothing for the source", () => {
    for (const text of ["{ not json", sidecar({ role: "nope" })]) {
      const files: Files = { [`${REF}.json`]: text };
      const plan = hookLinePlan(
        hookSources(["x.hook.mjs.json"], read(files)),
        read(files),
        TOKENS,
      );
      // Guards: only the session check and init's nudges are planned.
      expect(plan.lines.length).toBe(
        1 + Object.keys(INIT_NUDGE_COMMANDS).length,
      );
    }
  });

  test("a path that was not decoded is not a plan's input", () => {
    // Guards: the plan cannot be fed a guess; `hookSources` is its one maker.
    // @ts-expect-error a bare record is not a decoded HookSource
    hookLinePlan([{ ref: REF, role: "react" }], () => undefined, TOKENS);
  });
});
