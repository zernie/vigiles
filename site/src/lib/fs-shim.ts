/**
 * Browser stand-in for `node:fs`, aliased in `vite.aliases.ts`.
 *
 * The in-browser audit runs the CLI's own scan over a file map, so the scan
 * reaches `src/local-files.ts` (through `src/coverage-artifact.ts`, for the
 * `.vigiles/` file names) and its `node:fs` import must resolve at build time.
 * A snapshot scan reads every file through the map view and writes nothing, so
 * the browser never calls these; each stub only makes such a call say what
 * happened. A binding the engine imports and this file lacks fails the build,
 * naming it.
 */
function unreachable(name: string): never {
  throw new Error(
    `the in-browser audit reached fs.${name}, which site/src/lib/fs-shim.ts does not implement`,
  );
}

export const appendFileSync = (): never => unreachable("appendFileSync");
export const mkdirSync = (): never => unreachable("mkdirSync");
export const readFileSync = (): never => unreachable("readFileSync");
export const writeFileSync = (): never => unreachable("writeFileSync");
