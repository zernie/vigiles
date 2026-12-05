// @ts-check
// .mjs, not .ts: CI runs these scripts on Node 20, which cannot strip types, like every
// sibling under scripts/. The test beside it (`platform-skips-shrink.test.ts`) is TypeScript.
/**
 * The shrink-only half of `test/platform-skips/*.json`.
 *
 * `check-platform-skips.mjs` keeps each list honest against one run: every skip
 * is listed and every listed skip happened. It cannot see growth: a new entry
 * makes a new skip pass that check by construction. Only the base branch's copy
 * can say what was listed before, so this compares the two. An entry is the test
 * it names (list, file, test name): rewording its reason is not growth, and the
 * same test listed on another platform is. A growth a PR means is declared with
 * a `Platform-Skips-Grow: <reason>` trailer on one of its commits.
 */

/** @typedef {{ readonly file: string, readonly name: string }} Listed */
/** @typedef {Readonly<Record<string, readonly Listed[]>>} SkipLists  list path → entries */
/** @typedef {{ list: string, file: string, name: string }} NewEntry */

/** The commit trailer that declares a deliberate growth. */
export const GROW_TRAILER = "Platform-Skips-Grow";

/**
 * @param {string} list
 * @param {Listed} e
 */
const keyOf = (list, e) => JSON.stringify([list, e.file, e.name]);

/**
 * Every entry at `head` that `base` does not list in the same list. A list new
 * at `head` counts from empty.
 *
 * @param {SkipLists} base
 * @param {SkipLists} head
 * @returns {NewEntry[]}
 */
export function newSkipEntries(base, head) {
  const before = new Set(
    Object.entries(base).flatMap(([list, entries]) =>
      entries.map((e) => keyOf(list, e)),
    ),
  );
  return Object.entries(head).flatMap(([list, entries]) =>
    entries
      .filter((e) => !before.has(keyOf(list, e)))
      .map((e) => ({ list, file: e.file, name: e.name })),
  );
}

/**
 * The failure lines for `added`, or none when it is empty or a commit declared
 * the growth (`reasons`, the trailer's values).
 *
 * @param {readonly NewEntry[]} added
 * @param {readonly string[]} reasons
 * @returns {string[]}
 */
export function shrinkProblems(added, reasons) {
  if (added.length === 0 || reasons.length > 0) return [];
  return [
    ...added.map((e) => `  + ${e.list}: ${e.file} :: ${e.name}`),
    `  Make the test run on that platform instead of listing it as a skip ` +
      `(a harness gap is a notYet expected failure, not a skip). If the skip is ` +
      `meant, add a "${GROW_TRAILER}: <reason>" trailer to a commit.`,
  ];
}
