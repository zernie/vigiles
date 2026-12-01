/**
 * The stamp reader every surface shares: whether a compiled skill or agent
 * file still matches its stamp, and whether it carries the author's
 * `dangerously-unrestricted` opt-out in the one place compile writes it.
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import {
  stampIntegrity,
  unrestrictedOptOut,
  UNRESTRICTED_MARKER,
  type StampCheck,
} from "./compiled-stamp.js";
import { addHash } from "./compile.js";
import { sha256short } from "./hash.js";

const SPEC = "agents/a.md.spec.ts";
const FM = "---\nname: a\ndescription: An agent.\n---\n";

/** A body as compile writes it: frontmatter, then the marker, then sections. */
function body(marker: string | null): string {
  const head = marker === null ? "" : marker + "\n\n";
  return `${FM}${head}Do the work.\n`;
}

function check(specs: readonly string[] = [SPEC]): StampCheck {
  return {
    hashOf: (b) => sha256short(b),
    specExists: (f) => specs.includes(f),
  };
}

describe("stampIntegrity", () => {
  it("reads a compiled file as intact, a hand-edited one as tampered", () => {
    const stamped = addHash(body(null), SPEC);
    // Guards: the verdict names the spec the stamp names.
    assert.deepEqual(stampIntegrity(stamped, check().hashOf), {
      kind: "intact",
      specFile: SPEC,
    });
    // Guards: any byte changed under the stamp is a tamper.
    assert.equal(
      stampIntegrity(`${stamped}more\n`, check().hashOf).kind,
      "tampered",
    );
  });

  it("reads a file with no stamp as unstamped", () => {
    // Guards: a hand-written file is neither intact nor tampered.
    assert.equal(stampIntegrity(body(null), check().hashOf).kind, "unstamped");
  });
});

describe("unrestrictedOptOut", () => {
  it("accepts the marker right after a verified stamp whose spec exists", () => {
    // Guards: the one shape compile writes is honoured.
    assert.deepEqual(
      unrestrictedOptOut(addHash(body(UNRESTRICTED_MARKER), SPEC), check()),
      { kind: "accepted", specFile: SPEC },
    );
  });

  it("is not declared without the marker", () => {
    // Guards: a stamped file without the marker opts out of nothing.
    assert.equal(
      unrestrictedOptOut(addHash(body(null), SPEC), check()).kind,
      "not-declared",
    );
  });

  it("ignores a marker that is not right after the stamp", () => {
    const later = `${FM}Do the work.\n\n${UNRESTRICTED_MARKER}\n`;
    // Guards: a marker elsewhere in the body (a quote, an example) is not the opt-out.
    assert.equal(
      unrestrictedOptOut(addHash(later, SPEC), check()).kind,
      "not-declared",
    );
  });

  it("does not honour a marker without a verified stamp or without its spec", () => {
    const stamped = addHash(body(UNRESTRICTED_MARKER), SPEC);
    // Guards: a hand-written marker with no stamp is ignored.
    assert.deepEqual(unrestrictedOptOut(body(UNRESTRICTED_MARKER), check()), {
      kind: "not-verified",
      why: "unstamped",
    });
    // Guards: a stamp that no longer verifies does not vouch for the marker.
    assert.deepEqual(unrestrictedOptOut(`${stamped}edit\n`, check()), {
      kind: "not-verified",
      why: "tampered",
    });
    // Guards: a stamp naming a spec that does not exist is a forgery shape.
    assert.deepEqual(unrestrictedOptOut(stamped, check([])), {
      kind: "not-verified",
      why: "spec-missing",
    });
  });

  it("reads a marker of another level as no opt-out", () => {
    const pure = addHash(body("<!-- vigiles:purity:pure -->"), SPEC);
    // Guards: only the unrestricted marker is the author's acceptance.
    assert.equal(unrestrictedOptOut(pure, check()).kind, "not-declared");
  });
});
