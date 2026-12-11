/**
 * The project-level plugin DECLARATION that `testbud init` used to write into a
 * repo's `.claude/settings.json` (`extraKnownMarketplaces.testbud` plus
 * `enabledPlugins["testbud@testbud"]`), and its removal now that `init` wires
 * testbud's hooks into the repo itself (#751).
 *
 * The declaration installed nothing: Claude Code only PROMPTED a collaborator
 * to install the plugin, whose hooks then ran beside the repo's own. With the
 * repo's own rows in place, a declaration left behind would run every hook
 * twice for whoever accepts the prompt, so `init` removes it, by exact value.
 *
 * Pure over the parsed settings object, and never a clobber: this file holds
 * the user's hooks, permissions and other plugins.
 */

/** The marketplace name testbud registers under. */
export const TESTBUD_MARKETPLACE_NAME = "testbud";

/** The plugin id `claude plugin install` records — `<plugin>@<marketplace>`. */
export const TESTBUD_PLUGIN_ID = "testbud@testbud";

/** The marketplace entry `init` wrote (a reference, not vendored content). */
export const TESTBUD_MARKETPLACE_ENTRY = {
  source: { source: "github", repo: "zernie/testbud" },
} as const;

/** The result of an edit: the new settings, whether anything moved, and why. */
export interface DeclarationEdit {
  /** A NEW object — the input is never mutated. */
  readonly settings: Record<string, unknown>;
  /** False when the file already said what we wanted it to say. */
  readonly changed: boolean;
  /** Human-readable notes for the CLI to print (never invented state). */
  readonly notes: readonly string[];
}

/** Structural equality of two JSON values. */
const sameJson = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** A shallow object clone, or a fresh object when the value isn't one. */
function objectAt(
  settings: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const v = settings[key];
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? { ...(v as Record<string, unknown>) }
    : {};
}

/** A copy of `obj` without `key`. Pure — the input is untouched. */
function omit(
  obj: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key));
}

/** Is `key` an own property of the object at `settings[parent]`? */
function has(
  settings: Record<string, unknown>,
  parent: string,
  key: string,
): boolean {
  const v = settings[parent];
  return (
    typeof v === "object" &&
    v !== null &&
    Object.prototype.hasOwnProperty.call(v, key)
  );
}

/**
 * Remove exactly what `init` wrote, and nothing else. Pure. The marketplace
 * entry goes only when it is the exact value `init` wrote (one pointed at a
 * fork is the user's); the enabled flag, `true` or `false`, goes only with it.
 * Other marketplaces and plugins are never touched; a parent object left empty
 * is dropped so the file isn't littered with `{}`.
 *
 * Note what this deliberately does NOT do: uninstall the global plugin. That
 * install is shared by every repo on the machine, so one project cannot speak
 * for the others.
 */
export function removeTestbudDeclaration(
  settings: Record<string, unknown>,
): DeclarationEdit {
  const notes: string[] = [];
  let next = { ...settings };
  let changed = false;

  // Each removal is a pure rebuild: drop our key from the child, then either
  // keep the trimmed child or drop the parent when we emptied it (so the file
  // isn't littered with `{}` we introduced).
  const strip = (parent: string, key: string, note: string): void => {
    if (!has(settings, parent, key)) return;
    const kept = omit(objectAt(settings, parent), key);
    next =
      Object.keys(kept).length === 0
        ? omit(next, parent)
        : { ...next, [parent]: kept };
    changed = true;
    notes.push(note);
  };

  const ours = sameJson(
    objectAt(settings, "extraKnownMarketplaces")[TESTBUD_MARKETPLACE_NAME],
    TESTBUD_MARKETPLACE_ENTRY,
  );
  if (!ours) {
    if (has(settings, "extraKnownMarketplaces", TESTBUD_MARKETPLACE_NAME))
      notes.push(
        "kept the testbud marketplace entry: it is not the one init wrote",
      );
    return { settings, changed: false, notes };
  }
  strip(
    "extraKnownMarketplaces",
    TESTBUD_MARKETPLACE_NAME,
    "removed the testbud marketplace entry",
  );
  strip("enabledPlugins", TESTBUD_PLUGIN_ID, `removed ${TESTBUD_PLUGIN_ID}`);
  return { settings: next, changed, notes };
}
