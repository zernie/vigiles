/**
 * What `package.json` says about scripts keeps "no file", "does not parse" and
 * "no scripts" apart, and `npmScriptRef` judges a reference the way npm would
 * run it (#742). Pure: the inputs are read outcomes, not files.
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import {
  hasScript,
  malformedReason,
  npmScriptRef,
  packageScriptsOf,
  scriptNames,
  type PackageScripts,
} from "./package-scripts.js";

const ofText = (text: string): PackageScripts =>
  packageScriptsOf({ kind: "text", text });

describe("packageScriptsOf", () => {
  it("a missing file is absent", () => {
    // Guards: absent stays distinct from malformed and from no-scripts.
    assert.equal(packageScriptsOf({ kind: "missing" }).kind, "absent");
  });

  it("a file that cannot be read is malformed, never absent", () => {
    for (const read of [
      { kind: "not-a-file" },
      { kind: "unreadable", code: "EACCES" },
    ] as const) {
      // Guards: a read failure is not folded into "no package.json".
      assert.equal(packageScriptsOf(read).kind, "malformed", read.kind);
    }
  });

  it("a trailing comma is malformed, with the parser's reason", () => {
    const pkg = ofText('{"scripts": {"test": "vitest"},}');
    // Guards: a file that does not parse is never read as "no scripts".
    assert.equal(pkg.kind, "malformed");
    assert.ok((malformedReason(pkg) ?? "").length > 0);
  });

  it("parsable JSON with a non-map scripts field is malformed", () => {
    for (const text of [
      '{"scripts": []}',
      '{"scripts": "x"}',
      '{"scripts": {"test": 1}}',
      "null",
      "[]",
    ]) {
      // Guards: the shape is checked by a schema, not only by JSON.parse.
      assert.equal(ofText(text).kind, "malformed", text);
    }
  });

  it("a malformed reason is one line", () => {
    const reason = malformedReason(ofText('{"scripts": {"a": 1, "b": 2}}'));
    // Guards: a reason is printed inside a one-line finding.
    assert.ok(reason !== null && !reason.includes("\n"));
  });

  it("a leading byte order mark parses, as npm reads it", () => {
    const pkg = ofText('\uFEFF{"scripts": {"build": "tsc"}}');
    // Guards: a manifest npm runs is never reported as one that does not parse.
    assert.deepEqual(scriptNames(pkg), ["build"]);
  });

  it("a package.json with no scripts key is no-scripts", () => {
    assert.equal(ofText('{"name": "x"}').kind, "no-scripts");
  });

  it("declared scripts are read in declaration order, other keys pass through", () => {
    const pkg = ofText(
      '{"name": "x", "scripts": {"b": "y", "a": "z"}, "type": "module"}',
    );
    assert.deepEqual(scriptNames(pkg), ["b", "a"]);
    assert.equal(malformedReason(pkg), null);
  });
});

describe("hasScript", () => {
  it("an inherited Object property is not a script", () => {
    // Guards: `scripts["constructor"]` must not read as a declared script.
    assert.equal(
      hasScript(ofText('{"scripts": {"test": "vitest"}}'), "constructor"),
      false,
    );
  });

  it("an empty command is not a script", () => {
    assert.equal(hasScript(ofText('{"scripts": {"test": ""}}'), "test"), false);
  });
});

describe("npmScriptRef", () => {
  const judge = (scripts: PackageScripts, name: string, hasServerJs = false) =>
    npmScriptRef({ scripts, hasServerJs }, name).kind;

  it("each case of the union gets its own verdict", () => {
    assert.equal(
      judge(packageScriptsOf({ kind: "missing" }), "x"),
      "no-manifest",
    );
    assert.equal(judge(ofText("{,}"), "x"), "malformed");
    // Guards: no scripts key is an empty set, so a reference is missing (npm fails too).
    assert.equal(judge(ofText('{"name": "x"}'), "test"), "missing");
    const declared = ofText('{"scripts": {"test": "vitest"}}');
    assert.equal(judge(declared, "test"), "declared");
    assert.equal(judge(declared, "nope"), "missing");
  });

  it("start with server.js and no start script is declared, as npm runs it", () => {
    const none = ofText('{"name": "x"}');
    assert.equal(judge(none, "start"), "missing");
    // Guards: npm's `node server.js` default for start is not a stale reference.
    assert.equal(judge(none, "start", true), "declared");
    assert.equal(judge(none, "test", true), "missing");
  });

  it("env is declared without a script, as npm run builds it in", () => {
    // Guards: `npm run env` succeeds on any readable manifest, so it is never stale.
    assert.equal(judge(ofText('{"name": "x"}'), "env"), "declared");
    assert.equal(judge(ofText("{,}"), "env"), "malformed");
  });

  it("a malformed manifest is malformed whatever server.js says", () => {
    // Guards: the server.js default never hides a manifest that does not parse.
    assert.equal(judge(ofText("{,}"), "start", true), "malformed");
  });
});
