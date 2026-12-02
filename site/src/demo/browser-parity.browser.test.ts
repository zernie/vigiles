/**
 * BROWSER-PARITY firewall — the in-browser demo grades exactly as the CLI does.
 *
 * `runAudit` runs the built engine in the browser through the shims in
 * `vite.aliases.ts` (fs, path, crypto, module). If a shim behaved differently from
 * the Node builtin it replaces, the report — and thus the GRADE — would drift.
 * This test computes the report IN A REAL BROWSER over the sample repo and asserts
 * equality with the EXPECTED report generated in Node (`scripts/gen-parity-expected.mjs`).
 *
 * If it fails: the browser engine and the Node engine disagree on this input —
 * do NOT paper over it; report it. (Regenerate the expected only after an intentional engine change:
 * `node site/scripts/gen-parity-expected.mjs`.)
 *
 * That instruction used to be correct for only ONE of the two states this test
 * could be in. Vite's dependency prebundle (`site/node_modules/.vite`) survived
 * `npm run build`, so the browser could compute against a PREVIOUS engine and
 * fail with a field-level diff indistinguishable from a real divergence —
 * sending the reader after a pako bug that did not exist (observed 2026-08-07).
 * `site/vitest.config.ts` now keys the prebundle cache DIRECTORY on a fingerprint
 * of `dist/`, so "the browser ran an older engine than Node" is no longer a
 * reachable state, and the instruction above is true again for every way this
 * test can fail. See site/vite.engine-stamp.ts.
 */
import { describe, it, expect } from "vitest";
import { runAudit } from "./runAudit";
import files from "@fixtures/sample-repo.files.json";
import expected from "./__fixtures__/sample-repo.expected.json";

describe("browser audit parity (browser === Node)", () => {
  it("produces the identical AuditReport in-browser as Node does", () => {
    const got = runAudit(files as Record<string, string>, "acme/widgets");
    expect(
      got,
      "in-browser AuditReport differs from the Node-generated expected. The " +
        "prebundle cache is keyed to dist/, so this should be a REAL browser-vs-" +
        "Node divergence or an intentional engine change (regenerate with " +
        "`node site/scripts/gen-parity-expected.mjs`) — not a stale cache.",
    ).toEqual(expected);
  });

  it("the sample actually exercises the NCD overlap path (non-A grade)", () => {
    // Guards the guard: a fixture that graded a clean A wouldn't test overlap.
    expect(expected.score.grade).not.toBe("A");
    expect(expected.recommendations.length).toBeGreaterThan(0);
  });
});
