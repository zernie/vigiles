/**
 * Where a confined run starts, what it may write, what is denied inside that,
 * and which dir's writes are reported: the request's `Writable` laid out on
 * disk. Read by the srt confiner (`./srt-confiner.io.ts`).
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import type { ConfineRequest } from "../core/confine.js";
import type { Writable } from "../core/confinement.js";
import { existingDangerousPaths } from "./dangerous-paths.io.js";

/** Where a run starts, what it may write, and what is denied inside that. */
export interface Placement {
  readonly startDir: string;
  readonly writable: readonly string[];
  readonly denyWrite: readonly string[];
  /** The writable start dir whose writes are reported; none for scratch-only. */
  readonly watched: string | undefined;
  /** `caller-dir`: report dangerous paths the run created, which could not be denied. */
  readonly guardsDangerous: boolean;
}

/** A placement with no denies, watching its start dir. */
function at(
  startDir: string,
  writable: readonly string[],
  more: Partial<Placement> = {},
): Placement {
  return {
    startDir,
    writable,
    denyWrite: [],
    watched: startDir,
    guardsDangerous: false,
    ...more,
  };
}

export function place(w: Writable, ioDir: string): Placement {
  switch (w.kind) {
    case "scratch-only":
      return at(w.startDir, [], { watched: undefined });
    case "caller-dir":
      return at(w.dir, [w.dir], {
        denyWrite: existingDangerousPaths(w.dir),
        guardsDangerous: true,
      });
    case "fresh": {
      const work = join(ioDir, "work");
      mkdirSync(work, { recursive: true });
      return at(work, [work]);
    }
    case "throwaway":
      return at(w.dirs[0], w.dirs);
  }
}

/** The request's placement; an old caller's bare `cwd` is a throwaway dir, as it always was. */
export function writableOf(req: ConfineRequest): Writable {
  if (req.writable !== undefined) return req.writable;
  return req.cwd === undefined
    ? { kind: "fresh" }
    : { kind: "throwaway", dirs: [req.cwd] };
}

/** Dangerous paths in a caller dir the run created: they did not exist to be denied. */
export function createdDangerous(p: Placement): readonly string[] {
  if (!p.guardsDangerous) return [];
  const had = new Set(p.denyWrite);
  return existingDangerousPaths(p.startDir).filter((x) => !had.has(x));
}
