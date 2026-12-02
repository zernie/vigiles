/**
 * The proxy entry's own contract: a malformed allow list fails loudly (exit 2,
 * a stderr line, no port file) rather than silently becoming record-only. The
 * behaviour with a valid list is in `src/host/egress-proxy.io.test.ts`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const entry = [
  join(import.meta.dirname, "egress-proxy.js"),
  join(import.meta.dirname, "..", "dist", "egress-proxy.js"),
].find((p) => existsSync(p));

describe("egress-proxy entry", () => {
  it.each(["not json", '{"a":1}', "[1]", '[""]'])(
    "refuses a malformed allow list %s",
    (bad) => {
      expect(entry).toBeDefined();
      const dir = mkdtempSync(join(tmpdir(), "vigiles-egress-bad-"));
      try {
        const r = spawnSync(
          process.execPath,
          [entry ?? "", join(dir, "log"), join(dir, "port"), bad],
          { encoding: "utf-8", timeout: 10_000 },
        );
        expect(r.status).toBe(2);
        expect(r.stderr).toContain("allow list");
        expect(existsSync(join(dir, "port"))).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
