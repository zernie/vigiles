/**
 * Which files under the real HOME hold a harness's login, for the confiner to
 * deny. Each harness DECLARES its own on its runtime port: the auth files a
 * scrubbed run is seeded with (`runEnv.keepHomeFiles`) plus any other file
 * that holds a key or a token (`credentialFiles`). The composition root
 * collects them from EVERY registered harness, because a confined run of one
 * harness's plugin can read another harness's login just as well.
 *
 * 🔴 THE LIST IS A BRANDED VALUE, so it cannot be an empty literal. The
 * confiner shipped once with `harnessSecrets: []` and a promise to fill it,
 * and every confined run could read the login files the docs said it could
 * not. The
 * confiner's dependency now takes a {@link HarnessSecretFiles}, which only
 * {@link harnessSecretFiles} mints from the runtimes' declarations.
 *
 * Pure, and light on purpose: the adapter registry imports it, and a compiled
 * hook's path reaches the registry (`src/hook-runtime-graph.test.ts`), so this
 * file imports types only. Names no harness: the paths are the adapters'
 * declarations.
 */
import type { HarnessRuntime, KeptHomeFile } from "./runtime.js";

declare const __harnessSecrets: unique symbol;

/**
 * HOME-relative files a confined run may not read, collected from the
 * harnesses' own declarations.
 */
export type HarnessSecretFiles = readonly string[] & {
  readonly [__harnessSecrets]: "HarnessSecretFiles";
};

/** The HOME-relative paths of a harness's kept auth files. */
export function keptHomePaths(
  files: readonly KeptHomeFile[],
): readonly string[] {
  return files.map((f) => (typeof f === "string" ? f : f.path));
}

/** What a harness declares about its login files. */
export type CredentialDeclaration = Pick<
  HarnessRuntime,
  "credentialFiles" | "runEnv"
>;

/** One harness's declared login files: its kept auth files and its other credential files. */
export function declaredSecretFiles(
  runtime: CredentialDeclaration,
): readonly string[] {
  return [
    ...keptHomePaths(runtime.runEnv?.keepHomeFiles ?? []),
    ...(runtime.credentialFiles ?? []),
  ];
}

/**
 * Every login file the given harnesses declare, each once, in declaration
 * order. The root passes every registered harness's runtime.
 */
export function harnessSecretFiles(
  runtimes: readonly CredentialDeclaration[],
): HarnessSecretFiles {
  const all: readonly string[] = [
    ...new Set(runtimes.flatMap(declaredSecretFiles)),
  ];
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the one mint of the brand, from the runtimes' own declarations.
  return all as HarnessSecretFiles;
}
