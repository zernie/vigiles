/**
 * A compiled hook's STAMP SIDECAR (`.vigiles/hooks/<basename>.json`), as ONE
 * codec: `compile` writes it with {@link hookSidecar}'s `encode`, and every scan
 * reads it with its `decode`. Before, the writer had its own `JSON.stringify` and
 * each reader picked its own field out of `JSON.parse`.
 *
 * The source a sidecar belongs to is its NAME (`a.hook.mjs.json` is
 * `.vigiles/hooks/a.hook.mjs`), never its `file` field: a field is a claim any
 * edit can make, and a name cannot point at another hook.
 *
 * The runtime does NOT import this module: zod is a per-call cost on the hook
 * path (`src/hook-runtime-graph.test.ts`), and the runtime keeps its own minimal
 * read of `stamp` (`./core/hook-stamp.ts`).
 */
import { z } from "zod";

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

/** A sidecar's text decoded; `undefined` when absent or not a sidecar. */
function decodeSidecar(text: string | undefined): HookSidecar | undefined {
  if (text === undefined) return undefined;
  const result = hookSidecar.safeDecode(text);
  return result.success ? result.data : undefined;
}

const source = (ref: string, role: DispatchKind | undefined): HookSource =>
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the one place a HookSource is made: the brand is a type, not a value
  (role === undefined ? { ref } : { ref, role }) as HookSource;

type ReadText = (ref: string) => string | undefined;

/** The hook `ref` names, with the role its own sidecar records. */
function hookAt(ref: string, readText: ReadText): HookSource {
  return source(ref, decodeSidecar(readText(hookStampRef(ref)))?.role);
}

/**
 * The hook sources a repo has, from the names in its hooks directory: every
 * hook source there, and the hook every sidecar is named for — so wiring left
 * behind by a deleted hook still plans its line, and `hook-script-exists` reports the
 * missing program. Existence is not checked here; it is that rule's question.
 * `readText` is the engine's file port (`undefined` = absent).
 */
export function hookSources(
  names: readonly string[],
  readText: ReadText,
): readonly HookSource[] {
  const found = names.flatMap((name): readonly HookSource[] => {
    const kind = classifySource(name).kind;
    if (kind === "hook") return [hookAt(`${HOOKS_DIR}/${name}`, readText)];
    const hook = name.slice(0, -".json".length);
    const isHookSidecar =
      kind === "stamp" && classifySource(hook).kind === "hook";
    return isHookSidecar ? [hookAt(`${HOOKS_DIR}/${hook}`, readText)] : [];
  });
  const byRef = new Map(found.map((s) => [s.ref, s]));
  return [...byRef.values()].sort((a, b) => a.ref.localeCompare(b.ref));
}
