/**
 * The loader over paths a plugin manifest lists (#1098, #1103): a listed path
 * follows the same `exclude` and link policy as the default surface directory
 * it stands in for. Split from plugin-loader.test.ts for its size; the pure
 * path rules are in manifest-surfaces.test.ts.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { loadPlugin } from "./plugin-loader.js";
import type { PluginLayout } from "./core/layout.js";
import { excludeSet } from "./exclude.js";
import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";
import { diskView } from "./host/disk-view.io.js";
import { sharedSuite } from "./testing/harnesses.test-support.js";

/** Write a plugin whose manifest lists `listing` under the layout's key for `kind`. */
function listedPlugin(
  at: { readonly root: string; readonly layout: PluginLayout },
  kind: "agent" | "skill",
  listing: readonly string[],
): boolean {
  const { root, layout } = at;
  const key = layout.manifestSurfaces?.[kind]?.key;
  mkdirSync(join(root, layout.manifestPath, ".."), { recursive: true });
  writeFileSync(
    join(root, layout.manifestPath),
    JSON.stringify(
      key === undefined ? { name: "p" } : { name: "p", [key]: listing },
    ),
  );
  return key !== undefined;
}

sharedSuite(
  "loadPlugin: a manifest-listed path the user excluded",
  ({ layout }) => {
    test("is not read", () => {
      const root = makeTmpDir("plugin-exclude-listed");
      try {
        const reads = listedPlugin({ root, layout }, "agent", [
          "./kept.md",
          "./vendor/theirs.md",
        ]);
        mkdirSync(join(root, "vendor"));
        const agent = (n: string) =>
          `---\nname: ${n}\ndescription: d\n---\nbody\n`;
        writeFileSync(join(root, "kept.md"), agent("kept"));
        writeFileSync(join(root, "vendor", "theirs.md"), agent("theirs"));
        const keys = Object.keys(
          loadPlugin(diskView(root), layout, excludeSet(root, ["vendor"]))
            .files,
        );
        // Guards: listing a file in the manifest slipping it past `exclude`.
        assert.equal(
          keys.some((k) => k.endsWith("kept.md")),
          reads,
          keys.join(),
        );
        assert.ok(!keys.some((k) => k.endsWith("theirs.md")), keys.join());
      } finally {
        cleanupTmpDir(root);
      }
    });
  },
);

sharedSuite("loadPlugin: a manifest-listed skills folder", ({ layout }) => {
  test("keeps a linked skill", () => {
    const root = makeTmpDir("plugin-listed-link");
    try {
      const reads = listedPlugin({ root, layout }, "skill", ["./pack"]);
      mkdirSync(join(root, "elsewhere", "linked"), { recursive: true });
      writeFileSync(
        join(root, "elsewhere", "linked", "SKILL.md"),
        "---\nname: linked\ndescription: d\n---\nbody\n",
      );
      mkdirSync(join(root, "pack"));
      symlinkSync(
        join("..", "elsewhere", "linked"),
        join(root, "pack", "linked"),
      );
      const keys = Object.keys(loadPlugin(diskView(root), layout).files);
      // Guards: a listed skills folder walked without the skill surface's link
      // hop, so a linked skill the default folder keeps vanishes here.
      assert.equal(
        keys.some((k) => k.endsWith(join("linked", "SKILL.md"))),
        reads,
        keys.join(),
      );
    } finally {
      cleanupTmpDir(root);
    }
  });
});

sharedSuite(
  "loadPlugin: a manifest-listed folder linking back",
  ({ layout }) => {
    test("into the plugin is not walked", () => {
      const root = makeTmpDir("plugin-listed-loop");
      try {
        listedPlugin({ root, layout }, "skill", ["./loop"]);
        writeFileSync(join(root, "README.md"), "not a skill\n");
        symlinkSync(".", join(root, "loop"));
        const keys = Object.keys(loadPlugin(diskView(root), layout).files);
        // Guards: a listed link to the plugin's own root read as a surface,
        // pulling every file of the plugin in under it.
        assert.ok(!keys.some((k) => k.endsWith("README.md")), keys.join());
      } finally {
        cleanupTmpDir(root);
      }
    });
  },
);

sharedSuite("loadPlugin: language servers", ({ layout }) => {
  test("declared only by their config file still count", () => {
    const root = makeTmpDir("plugin-lsp-file");
    try {
      const file = layout.lspServers?.configFile;
      if (file !== undefined)
        writeFileSync(
          join(root, file),
          JSON.stringify({ ts: { command: "t" } }),
        );
      // Guards: an LSP-only plugin read as an empty folder because its servers
      // sit in the config file, not the manifest (#1098).
      assert.equal(
        loadPlugin(diskView(root), layout).lspServers,
        file !== undefined,
      );
    } finally {
      cleanupTmpDir(root);
    }
  });
});

sharedSuite(
  "loadPlugin: a manifest-listed folder the layout also reads",
  ({ layout }) => {
    test("yields each skill file once", () => {
      const root = makeTmpDir("plugin-listed-twice");
      try {
        const skills = layout.surfaces.skill;
        if (skills === undefined) return;
        const dir = join(layout.userSurfaceRoot ?? ".", skills);
        listedPlugin({ root, layout }, "skill", [`./${dir}/`]);
        mkdirSync(join(root, dir, "one"), { recursive: true });
        writeFileSync(
          join(root, dir, "one", "SKILL.md"),
          "---\nname: one\ndescription: d\n---\nbody\n",
        );
        const { sources } = loadPlugin(diskView(root), layout);
        const onDisk = Object.values(sources);
        // Guards: one SKILL.md materialized under two keys (#1121), which made
        // the overlap check compare a skill with itself and doubled its counts.
        assert.equal(new Set(onDisk).size, onDisk.length, onDisk.join());
      } finally {
        cleanupTmpDir(root);
      }
    });
  },
);

sharedSuite("loadPlugin: inline manifest commands", ({ layout }) => {
  test("keeps every inline command, though all share the manifest as origin", () => {
    const root = makeTmpDir("plugin-inline-commands");
    try {
      const key = layout.manifestSurfaces?.command?.key;
      if (key === undefined) return;
      mkdirSync(join(root, layout.manifestPath, ".."), { recursive: true });
      writeFileSync(
        join(root, layout.manifestPath),
        JSON.stringify({
          name: "p",
          [key]: { about: { content: "a" }, build: { content: "b" } },
        }),
      );
      const { files } = loadPlugin(diskView(root), layout);
      const bodies = Object.values(files).sort((a, b) => a.localeCompare(b));
      // Guards: the one-file-one-surface dedupe (#1121) keying on the origin, so
      // a second inline command, whose origin is the same manifest, was dropped.
      assert.deepEqual(bodies, ["a", "b"]);
    } finally {
      cleanupTmpDir(root);
    }
  });
});

sharedSuite(
  "loadPlugin: one file listed as two surface kinds",
  ({ layout }) => {
    test("keeps it as an agent and as a command", () => {
      const root = makeTmpDir("plugin-two-kinds");
      try {
        const agents = layout.manifestSurfaces?.agent?.key;
        const commands = layout.manifestSurfaces?.command?.key;
        if (agents === undefined || commands === undefined) return;
        mkdirSync(join(root, layout.manifestPath, ".."), { recursive: true });
        writeFileSync(
          join(root, "review.md"),
          "---\nname: review\ndescription: d\n---\nbody\n",
        );
        writeFileSync(
          join(root, layout.manifestPath),
          JSON.stringify({
            name: "p",
            [agents]: ["./review.md"],
            [commands]: ["./review.md"],
          }),
        );
        const { sources } = loadPlugin(diskView(root), layout);
        const routes = Object.values(sources).filter((s) =>
          s.endsWith("review.md"),
        );
        // Guards: a dedupe keyed on the file alone folding an agent and a command
        // that share a source, two things the harness runs, into one.
        assert.equal(routes.length, 2, Object.keys(sources).join());
      } finally {
        cleanupTmpDir(root);
      }
    });
  },
);
