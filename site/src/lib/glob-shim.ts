/**
 * Browser stand-in for the `glob` package, aliased in `vite.aliases.ts`.
 *
 * The scan's coverage pass imports `src/core/glob-ignore.ts`, which builds a
 * glob `Ignore` only when the repository's exclude arrives as one; a snapshot
 * scan has no exclude and globs through the map view, so the browser never
 * constructs it. The import must still resolve at build time; the stub only
 * makes a construction say what happened.
 */
export class Ignore {
  constructor() {
    throw new Error(
      "the in-browser audit reached glob's Ignore, which site/src/lib/glob-shim.ts does not implement",
    );
  }
}
