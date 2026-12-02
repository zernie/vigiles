/**
 * What a standalone MCP config file says about servers (#742): every case of
 * the union from what reading the file gave, and the strict-vs-JSONC split that
 * keeps a valid JSONC file from being called malformed.
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import {
  malformedConfigMessage,
  mcpServersFileOf,
  serversIn,
} from "./mcp-servers-file.js";

const text = (t: string) => ({ kind: "text", text: t }) as const;

describe("mcpServersFileOf: a file it cannot read", () => {
  it("reads no file as absent, not as an empty config", () => {
    // Guards: "no file" stays apart from "a file with no servers".
    assert.deepEqual(mcpServersFileOf({ kind: "missing" }, "json"), {
      kind: "absent",
    });
  });

  it("calls a directory or an unreadable file malformed, with the reason", () => {
    // Guards: a path that cannot be read is a finding, never "no servers".
    assert.deepEqual(mcpServersFileOf({ kind: "not-a-file" }, "json"), {
      kind: "malformed",
      reason: "not a file",
    });
    // Guards: the read error's code reaches the reason.
    assert.deepEqual(
      mcpServersFileOf({ kind: "unreadable", code: "EACCES" }, "jsonc"),
      { kind: "malformed", reason: "could not read (EACCES)" },
    );
  });

  it("calls strict JSON that does not parse malformed", () => {
    const got = mcpServersFileOf(text('{"mcpServers": {},}'), "json");
    // Guards: a broken strict-JSON file is malformed, not an empty server list.
    assert.equal(got.kind, "malformed");
    // Guards: the reason carries the parser's message, not a fixed string.
    assert.ok(got.kind === "malformed" && got.reason.length > 0);
  });

  it("leaves a JSONC file strict JSON cannot read unjudged", () => {
    const jsonc = '{\n  // a comment\n  "mcpServers": {},\n}';
    // Guards: a valid JSONC file is never reported as broken (the P0 false finding).
    assert.equal(mcpServersFileOf(text(jsonc), "jsonc").kind, "unjudged");
  });

  it("calls a wrong shape malformed under strict JSON", () => {
    const got = mcpServersFileOf(text('{"mcpServers": []}'), "json");
    // Guards: `mcpServers` that is not an object is a finding.
    assert.equal(got.kind, "malformed");
    // Guards: the reason names the field and stays on one line.
    assert.ok(
      got.kind === "malformed" &&
        got.reason.includes("mcpServers") &&
        !got.reason.includes("\n"),
    );
  });
});

describe("mcpServersFileOf: what a file declares", () => {
  it("accepts a leading byte order mark", () => {
    // Guards: a BOM is a miss toward silence, never a false "does not parse".
    assert.deepEqual(
      mcpServersFileOf(text('﻿{"mcpServers": {"a": {}}}'), "json"),
      { kind: "servers", servers: { a: {} } },
    );
  });

  it("tells a file with no mcpServers key from one with servers", () => {
    // Guards: other keys pass through; no key means no servers, not malformed.
    assert.deepEqual(mcpServersFileOf(text('{"other": 1}'), "json"), {
      kind: "no-servers",
    });
    // Guards: the servers come through as written.
    assert.deepEqual(
      mcpServersFileOf(
        text('{"mcpServers": {"gh": {"command": "x"}}}'),
        "json",
      ),
      { kind: "servers", servers: { gh: { command: "x" } } },
    );
  });
});

describe("serversIn", () => {
  it("is empty unless the file declares servers", () => {
    // Guards: only `servers` yields entries.
    assert.deepEqual(
      serversIn({ kind: "servers", servers: { a: { url: "u" } } }),
      { a: { url: "u" } },
    );
    // Guards: a malformed file contributes no servers.
    assert.deepEqual(serversIn({ kind: "malformed", reason: "r" }), {});
  });
});

describe("malformedConfigMessage", () => {
  it("names the file and the reason", () => {
    const msg = malformedConfigMessage(".mcp.json", "Unexpected token");
    // Guards: the message names the file it is about and why.
    assert.ok(msg.includes(".mcp.json") && msg.includes("Unexpected token"));
  });
});
