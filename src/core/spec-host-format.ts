/**
 * Which spec FORMATS the process loading a spec understands.
 *
 * WHY. A spec imports `vigiles/spec` from the repo's own install, while the CLI
 * that loads it may be an older copy (a global install, an npx cache). An older
 * CLI does not know a newer field and ignores it — for most fields that is
 * harmless, but for a fenced skill (`purity` with `harnesses`) it means writing it WITHOUT the fence it
 * promises, exit 0. A field the reader ignores cannot make the reader refuse, so
 * the refusal has to come from the newer side: the CLI's spec host declares the
 * formats it reads before importing any spec, and a builder making a value in a
 * newer format throws when its format is not declared. The old CLI then fails
 * to load the spec, loudly, and writes nothing.
 *
 * `Symbol.for`, not a module-level value: the spec's copy of vigiles and the
 * CLI's copy may be two different installs, and the global symbol registry is
 * the one place both see.
 */

/**
 * A format a builder may produce only when the loading host reads it.
 *
 * - `skill-access-1`: the first fence shape (`access` + `harnesses`). This CLI
 *   still declares it, so a spec built by an older `vigiles/spec` loads and
 *   compile refuses `access` with the rewrite, instead of failing to import.
 * - `skill-purity-1`: `purity: "pure"` + `harnesses` entries carrying
 *   `context`/`agent`/`model`. A CLI that only knows `skill-access-1` would
 *   drop the new entry options, so it must refuse.
 */
export type SpecHostFormat = "skill-access-1" | "skill-purity-1";

const KEY = Symbol.for("vigiles.spec-host.formats");

/** Every format this version's spec host reads. */
export const SPEC_HOST_FORMATS: readonly SpecHostFormat[] = [
  "skill-access-1",
  "skill-purity-1",
];

/** Declare, for this process, the formats its spec host reads. */
export function declareSpecHostFormats(
  formats: readonly SpecHostFormat[] = SPEC_HOST_FORMATS,
): void {
  // The one write: a process-wide fact, set once before any spec is imported.
  Reflect.set(globalThis, KEY, formats);
}

/** Throw unless the loading host declared `format`. */
export function requireSpecHostFormat(
  format: SpecHostFormat,
  what: string,
): void {
  const declared: unknown = Reflect.get(globalThis, KEY);
  if (Array.isArray(declared) && declared.includes(format)) return;
  throw new Error(
    `${what} needs a vigiles CLI that reads spec format "${format}", and the one loading this spec does not. ` +
      "Run the CLI from the same vigiles install as the spec imports (e.g. `npx vigiles` inside the repo), or upgrade it.",
  );
}
