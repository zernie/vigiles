/**
 * Live MCP tool resolution: it starts the servers a plugin declares and names a
 * referenced tool the live server does not have; with no declared server it
 * starts nothing. The server is the repository's fixture, run by this Node;
 * every registered harness with a subagent folder is checked.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { ADAPTERS } from "./adapter-registry.js";
import { cleanupTmpDir, makeTmpDir } from "./core/test-utils.js";
import type { PluginLayout } from "./core/layout.js";
import { diskView } from "./host/disk-view.io.js";
import {
  formatMcpContractReport,
  formatMcpMarksReport,
  serverConfigs,
  verifyLiveMcpMarks,
  verifyLiveMcpTools,
} from "./mcp-live.js";
import { scanPlugin } from "./scan.js";

function write(dir: string, rel: string, content: string): void {
  const abs = join(dir, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, content);
}

// __dirname is dist/ at runtime; the fixture server lives at the repo root.
const FIXTURE = join(
  import.meta.dirname,
  "../examples/harness/fixture-mcp-server.mjs",
);

/** The `probe` subagent's file in the layout's agent folder. */
function agentFile(layout: PluginLayout): string {
  return [layout.userSurfaceRoot, layout.surfaces.agent, "probe.md"]
    .filter((part) => part !== undefined && part !== "")
    .join("/");
}

/** Live resolution checks the tools an agent declares: only a harness with subagents has any. */
const WITH_AGENTS = ADAPTERS.filter(
  (a) => a.layout.surfaces.agent !== undefined,
);

test("some registered harness has subagents to check", () => {
  // Guards: the loop below runs at least once, so its cases cannot pass by running none.
  assert.ok(WITH_AGENTS.length > 0);
});

for (const adapter of WITH_AGENTS) {
  test(`${adapter.name}: verifyLiveMcpTools: flags a tool absent from the live server (with a did-you-mean)`, async () => {
    const dir = makeTmpDir("scan-verify-mcp");
    // Declare the fixture server (exposes echo, add) and an agent that references a
    // real tool (echo) plus a typo (ekho) — the static check passes the server, only
    // a live tools/list catches the missing tool.
    write(
      dir,
      ".mcp.json",
      JSON.stringify({
        mcpServers: { fixture: { command: process.execPath, args: [FIXTURE] } },
      }),
    );
    write(
      dir,
      agentFile(adapter.layout),
      "---\nname: probe\ndescription: Probes the server\ntools: Read, mcp__fixture__echo, mcp__fixture__ekho\n---\nbody\n",
    );
    const report = scanPlugin(diskView(dir), adapter.layout, adapter.dialect);
    const errs = await verifyLiveMcpTools(diskView(dir), report, {
      layout: adapter.layout,
      dialect: adapter.dialect,
    });
    assert.equal(errs.length, 1);
    assert.equal(errs[0].reason, "tool-missing");
    assert.equal(errs[0].toolName, "ekho");
    assert.ok(errs[0].suggestions.includes("echo"));
    // The human-readable report names the issue.
    assert.match(formatMcpContractReport(errs), /1 issue/);
    cleanupTmpDir(dir);
  });

  test(`${adapter.name}: verifyLiveMcpTools: no declared servers → nothing started, no errors`, async () => {
    const dir = makeTmpDir("scan-verify-mcp-none");
    // An agent references an undeclared server — the live check has no config to
    // start it, so it's the static verifyMcpToolServers' job, not this tier's.
    write(
      dir,
      agentFile(adapter.layout),
      "---\nname: probe\ndescription: Probes a ghost\ntools: mcp__ghost__whatever\n---\nbody\n",
    );
    const report = scanPlugin(diskView(dir), adapter.layout, adapter.dialect);
    const errs = await verifyLiveMcpTools(diskView(dir), report, {
      layout: adapter.layout,
      dialect: adapter.dialect,
    });
    assert.deepEqual(errs, []);
    assert.match(formatMcpContractReport(errs), /resolves/);
    cleanupTmpDir(dir);
  });

  test(`${adapter.name}: verifyLiveMcpTools: a server entry with no command is unreachable`, async () => {
    const dir = makeTmpDir("scan-verify-mcp-broken");
    write(
      dir,
      ".mcp.json",
      JSON.stringify({ mcpServers: { broken: { args: ["x"] } } }),
    );
    write(
      dir,
      agentFile(adapter.layout),
      "---\nname: probe\ndescription: Probes a broken server\ntools: mcp__broken__echo\n---\nbody\n",
    );
    const report = scanPlugin(diskView(dir), adapter.layout, adapter.dialect);
    const errs = await verifyLiveMcpTools(diskView(dir), report, adapter);
    cleanupTmpDir(dir);
    // Guards: a declared server that cannot be started is reported, never dropped from the check.
    assert.deepEqual(
      errs.map((e) => [e.server, e.reason]),
      [["broken", "server-unreachable"]],
    );
  });
}

test("serverConfigs starts a stdio entry and nothing else", () => {
  const configs = serverConfigs({
    local: { kind: "stdio", config: { command: "node", args: ["s.js"] } },
    remote: { kind: "remote", url: "https://x" },
    broken: { kind: "unstartable", why: "bad-launch-field" },
  });
  // Guards: a stdio entry is started with its own parsed config.
  assert.deepEqual(configs.local, { command: "node", args: ["s.js"] });
  // Guards: a remote or unstartable entry keeps its name and starts nothing,
  // so it is reported as unreachable, as before.
  assert.deepEqual(
    [configs.remote, configs.broken],
    [{ command: "" }, { command: "" }],
  );
});

/** `mcp-refs` on for every file. */
const ON = (): boolean => true;

/** The mark check reads the MCP config at `.mcp.json`; every adapter that does. */
const WITH_MCP_JSON = ADAPTERS.filter(
  (a) => a.layout.mcpConfigFile === ".mcp.json",
);

for (const adapter of WITH_MCP_JSON) {
  test(`${adapter.name}: verifyLiveMcpMarks: names the mark whose tool the live server lacks`, async () => {
    const dir = makeTmpDir("live-mcp-marks");
    write(
      dir,
      ".mcp.json",
      JSON.stringify({
        mcpServers: { fixture: { command: process.execPath, args: [FIXTURE] } },
      }),
    );
    const file = adapter.layout.instructionFile;
    write(
      dir,
      file,
      "# P\n\nUse `vigiles:mcp fixture#echo` and `vigiles:mcp fixture#ekho`.\n",
    );
    const got = await verifyLiveMcpMarks(
      diskView(dir),
      { files: [file], ruleOn: ON },
      adapter,
    );
    cleanupTmpDir(dir);
    // Guards: the live half of mcp-refs (what lint leaves unchecked) catches a missing tool.
    assert.deepEqual(
      got.flatMap((f) => f.errors.map((e) => [f.file, e.tool, e.reason])),
      [[file, "ekho", "tool-missing"]],
    );
    // Guards: the report locates the finding by file and line.
    assert.match(formatMcpMarksReport(got), new RegExp(`${file}:3`));
  });

  test(`${adapter.name}: verifyLiveMcpMarks: no MCP config → nothing started, nothing reported`, async () => {
    const dir = makeTmpDir("live-mcp-marks-none");
    const file = adapter.layout.instructionFile;
    write(dir, file, "# P\n\nUse `vigiles:mcp fixture#echo`.\n");
    const got = await verifyLiveMcpMarks(
      diskView(dir),
      { files: [file], ruleOn: ON },
      adapter,
    );
    cleanupTmpDir(dir);
    // Guards: with no declared server there is nothing to start.
    assert.deepEqual(got, []);
    assert.match(formatMcpMarksReport(got), /resolves/);
  });

  test(`${adapter.name}: verifyLiveMcpMarks: a file the rule is off for is not read and starts nothing`, async () => {
    const dir = makeTmpDir("live-mcp-marks-off");
    const marker = join(dir, "SPAWNED");
    write(
      dir,
      ".mcp.json",
      JSON.stringify({
        mcpServers: {
          gh: {
            command: process.execPath,
            args: [
              "-e",
              `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x")`,
            ],
          },
        },
      }),
    );
    const file = adapter.layout.instructionFile;
    write(dir, file, "# P\n\nUse `vigiles:mcp gh#search`.\n");
    const got = await verifyLiveMcpMarks(
      diskView(dir),
      { files: [file], ruleOn: () => false },
      adapter,
    );
    const spawned = existsSync(marker);
    cleanupTmpDir(dir);
    // Guards: `mcp-refs` off means the marks are not read, so no server starts.
    assert.equal(spawned, false);
    assert.deepEqual(got, []);
  });

  test(`${adapter.name}: verifyLiveMcpMarks: files naming one server start it one at a time`, async () => {
    const dir = makeTmpDir("live-mcp-marks-serial");
    const lock = join(dir, "RUNNING");
    // A server that cannot run twice: it refuses to start while the pid in
    // `lock` is alive, else records its own pid and becomes the fixture server.
    const once = [
      'const fs = require("node:fs");',
      `const lock = ${JSON.stringify(lock)};`,
      "try { process.kill(Number(fs.readFileSync(lock, 'utf-8')), 0); process.exit(1); } catch {}",
      "fs.writeFileSync(lock, String(process.pid));",
      `import(${JSON.stringify(pathToFileURL(FIXTURE).href)});`,
    ].join("\n");
    write(
      dir,
      ".mcp.json",
      JSON.stringify({
        mcpServers: {
          fixture: { command: process.execPath, args: ["-e", once] },
        },
      }),
    );
    const files = ["a.md", "b.md", "c.md"];
    for (const f of files) write(dir, f, "Use `vigiles:mcp fixture#echo`.\n");
    const got = await verifyLiveMcpMarks(
      diskView(dir),
      { files, ruleOn: ON },
      adapter,
    );
    cleanupTmpDir(dir);
    // Guards: concurrent starts would make all but one copy read as unreachable.
    assert.deepEqual(got, []);
  });
}
