/**
 * A compiled hook's STAMP SIDECAR (`.vigiles/hooks/<basename>.json`), as ONE
 * codec: `compile` writes it with {@link hookSidecar}'s `encode`, and every scan
 * reads it with its `decode`. Before, the writer had its own `JSON.stringify` and
 * three readers each picked their own field out of `JSON.parse`, so a fact
 * compile recorded (where the source is) was guessed from a path instead.
 *
 * 🔴 THE GUESS IT REPLACES. `hookSourceRefs` turned every sidecar name back into
 * `.vigiles/hooks/<name>`. A hook compiled from anywhere else (`hooks/x.hook.ts`)
 * then planned its line for a file that does not exist, the line compile really
 * wrote matched nothing, and `lint` read vigiles's own hook as hand-written —
 * with none of the checks a compiled hook gets.
 *
 * The runtime does NOT import this module: zod is a per-call cost on the hook
 * path (`src/hook-runtime-graph.test.ts`), and the runtime keeps its own minimal
 * read of `stamp` (`./core/hook-stamp.ts`).
 */
import { z } from "zod";
import { dropWhile } from "remeda";

import { HOOKS_DIR, hookStampRef } from "./core/hook-paths.js";
import type { DispatchKind } from "./core/hook-program.js";
import type { HookSource } from "./core/hook-command.js";
import { classifySource } from "./source-kinds.js";

/** Every role a compiled hook can have, as an enum-like object: a new kind is a tsc error here. */
const ROLES: { readonly [K in DispatchKind]: K } = {
  "bash-gate": "bash-gate",
  "file-gate": "file-gate",
  "prompt-gate": "prompt-gate",
  "stop-gate": "stop-gate",
  inject: "inject",
  react: "react",
};

/**
 * What a sidecar holds. Each field is optional and a field of the wrong type is
 * dropped on its own (`.catch`), so one bad field never loses the others: an
 * older vigiles wrote no `role`, and `{}` is the documented manual clear.
 */
const sidecarValue = z.object({
  /** The hook source as compile was pointed at it. */
  file: z.string().optional().catch(undefined),
  stamp: z.string().optional().catch(undefined),
  role: z.enum(ROLES).optional().catch(undefined),
});

export type HookSidecar = Readonly<z.infer<typeof sidecarValue>>;

/** Whether `text` parses as JSON: the codec's input check, so `JSON.parse` in the decode never throws. */
function isJsonText(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * JSON text ⇄ a JSON value, in the bytes compile has always written (two-space
 * indent, a final newline). The decode only parses: whether the result is a JSON
 * value (`1e999` parses to `Infinity`, which is not) is the output schema's
 * question, so `safeDecode` reports it as a failure instead of throwing.
 */
const jsonFile = z.codec(z.string().refine(isJsonText, "not JSON"), z.json(), {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-return -- the output schema checks it
  decode: (text) => JSON.parse(text),
  encode: (value) => `${JSON.stringify(value, null, 2)}\n`,
});

/** The sidecar's text ⇄ its value. Text that is not a JSON object does not decode. */
export const hookSidecar = jsonFile.pipe(sidecarValue);

/**
 * A sidecar's `file` as a repo-relative hook source, or `undefined` when it is
 * not one. Separators are POSIX and a leading `./` goes, as compile's own
 * canonical ref (`normalizeHookRef`). An absolute path, a `..` step, or a file
 * that is not a hook source is refused, so a sidecar cannot claim an arbitrary
 * file as vigiles's own.
 */
function sourceRef(file: string | undefined): string | undefined {
  if (file === undefined) return undefined;
  const segments = dropWhile(
    file.replaceAll("\\", "/").split("/"),
    (s) => s === ".",
  );
  // An empty segment is a root (`/abs`) or `a//b`; a colon is a drive (`C:`).
  const relative = segments.every(
    (s) => s !== "" && s !== "." && s !== ".." && !s.includes(":"),
  );
  const name = segments.at(-1) ?? "";
  return relative && classifySource(name).kind === "hook"
    ? segments.join("/")
    : undefined;
}

/** A sidecar's text decoded; `undefined` when absent or not a sidecar. */
function decodeSidecar(text: string | undefined): HookSidecar | undefined {
  if (text === undefined) return undefined;
  const result = hookSidecar.safeDecode(text);
  return result.success ? result.data : undefined;
}

/**
 * The source a sidecar names: its `file`, else the hook beside it in the hooks
 * directory. A `file` counts only when this sidecar is ITS sidecar — compile
 * writes `hookStampRef(file)` and nowhere else — so `z.hook.mjs.json` cannot
 * name `a.hook.mjs` and take over that hook's role.
 */
function sourceOfSidecar(
  sidecarRef: string,
  value: HookSidecar | undefined,
): string {
  const named = sourceRef(value?.file);
  return named !== undefined && hookStampRef(named) === sidecarRef
    ? named
    : sidecarRef.slice(0, -".json".length);
}

const source = (ref: string, role: DispatchKind | undefined): HookSource =>
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the one place a HookSource is made: the brand is a type, not a value
  (role === undefined ? { ref } : { ref, role }) as HookSource;

type ReadText = (ref: string) => string | undefined;

/**
 * A hook in the hooks directory, with the role its sidecar records — unless
 * that sidecar records a same-named hook compiled elsewhere: then the role is
 * that hook's, not this one's.
 */
function hookInDir(name: string, readText: ReadText): HookSource {
  const ref = `${HOOKS_DIR}/${name}`;
  const stampRef = hookStampRef(ref);
  const value = decodeSidecar(readText(stampRef));
  const own = sourceOfSidecar(stampRef, value) === ref;
  return source(ref, own ? value?.role : undefined);
}

/** The source a hook's sidecar names, with the role it records. */
function hookOfSidecar(name: string, readText: ReadText): HookSource {
  const sidecarRef = `${HOOKS_DIR}/${name}`;
  const value = decodeSidecar(readText(sidecarRef));
  return source(sourceOfSidecar(sidecarRef, value), value?.role);
}

/**
 * The hook sources a repo has, from the names in its hooks directory: every
 * hook source there, and every source a sidecar names — so wiring left behind
 * by a deleted hook still plans its line, and `hook-script-exists` reports the
 * missing program. Existence is not checked here; it is that rule's question.
 * `readText` is the engine's file port (`undefined` = absent).
 */
export function hookSources(
  names: readonly string[],
  readText: ReadText,
): readonly HookSource[] {
  const found = names.flatMap((name): readonly HookSource[] => {
    const kind = classifySource(name).kind;
    if (kind === "hook") return [hookInDir(name, readText)];
    const isHookSidecar =
      kind === "stamp" && classifySource(name.slice(0, -5)).kind === "hook";
    return isHookSidecar ? [hookOfSidecar(name, readText)] : [];
  });
  const byRef = new Map(found.map((s) => [s.ref, s]));
  return [...byRef.values()].sort((a, b) => a.ref.localeCompare(b.ref));
}
