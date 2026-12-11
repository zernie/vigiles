import { z } from "zod";

/**
 * Entries renamed since a base that still carries their old key, new -> old.
 * A renamed entry keeps its row's history, so it is compared against the old
 * row instead of looking like a brand-new entry (which must start with no
 * grandfathered names). Only a real rename belongs here: `./hook/testing` is a
 * MERGE of two entries (both with empty lists), so it is deliberately absent and
 * is judged as new, which is the right verdict. Added in v51; delete the rows
 * once a release has shipped with the new keys.
 */
export const RENAMED_ENTRIES = Object.freeze({
  "./harness/claude-code": "./claude-code",
  "./harness/codex": "./codex",
  "./harness/kit": "./adapter",
});

/**
 * A deliberate raise, recorded on its row so the reason is in the diff. For a
 * ceiling (`raise`), a move of exports between entries is the case it exists
 * for: one entry's ceiling falls while another's rises. For an unnameable
 * count (`unnameableRaise`), a signature that must name a type another entry
 * owns, since a name may be exported from one entry only.
 */
const raiseSchema = z
  .object({
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
    reason: z.string().trim().min(1, "a raise needs a non-empty reason"),
  })
  .strict();

const rowSchema = z
  .object({
    ceiling: z.number().int().nonnegative(),
    grandfathered: z.array(z.string()),
    raise: raiseSchema.optional(),
    /**
     * Types a public signature of this entry uses but no entry exports (the
     * `ae-forgotten-export` lines of its `.api.md`): a user sees them and cannot
     * name them. A count that may only fall.
     */
    unnameable: z.number().int().nonnegative().optional(),
    unnameableRaise: raiseSchema.optional(),
  })
  .strict();

/** The shape of `api-surface/budget.json`; parsed once, here. */
export const budgetSchema = z.object({
  $comment: z.string().optional(),
  entries: z.record(z.string(), rowSchema),
});

/**
 * The shrink-only half of the function budget (`api-surface/budget.json`).
 *
 * `scripts/export-gates.test.ts` checks the budget against the CURRENT exports,
 * but it cannot tell a grandfathered name that was always there from one a PR
 * added in the same commit as the export it excuses: both pass the count. Only
 * the base branch's copy of the file can say which names were grandfathered
 * before. This compares the two.
 *
 * A ceiling may rise only when its row records that exact raise
 * (`raise: { from, to, reason }`); a grandfather list may never grow.
 *
 * @param {unknown} baseInput the base branch's budget.json
 * @param {unknown} headInput this branch's budget.json
 * @returns {string[]} one line per violation; empty when the budget only shrank
 * @throws {z.ZodError} when either file does not have the budget's shape
 */
export function budgetShrinkViolations(baseInput, headInput) {
  const base = budgetSchema.parse(baseInput);
  const head = budgetSchema.parse(headInput);
  const out = [];
  for (const [entry, row] of Object.entries(head.entries)) {
    const before =
      base.entries[entry] ?? base.entries[RENAMED_ENTRIES[entry] ?? ""];
    if (!before) {
      if (row.grandfathered.length > 0) {
        out.push(
          `${entry}: a new entry starts with no grandfathered names (got ${row.grandfathered.join(", ")})`,
        );
      }
      continue;
    }
    const added = row.grandfathered.filter(
      (name) => !before.grandfathered.includes(name),
    );
    if (added.length > 0) {
      out.push(
        `${entry}: grandfathered may only shrink, but ${added.join(", ")} ${added.length === 1 ? "was" : "were"} added`,
      );
    }
    if (before.unnameable !== undefined) {
      const was = String(before.unnameable);
      if (row.unnameable === undefined) {
        out.push(
          `${entry}: "unnameable" was ${was} on the base; keep the count`,
        );
      } else if (
        row.unnameable > before.unnameable &&
        !(
          row.unnameableRaise?.from === before.unnameable &&
          row.unnameableRaise.to === row.unnameable
        )
      ) {
        const to = String(row.unnameable);
        out.push(
          `${entry}: unnameable types rose from ${was} to ${to}; export the new type from the entry whose signature uses it, or, when another entry owns it, record it on the row as "unnameableRaise": { "from": ${was}, "to": ${to}, "reason": "..." }`,
        );
      }
    }
    const recorded =
      row.raise?.from === before.ceiling && row.raise.to === row.ceiling;
    if (row.ceiling > before.ceiling && !recorded) {
      const from = String(before.ceiling);
      const to = String(row.ceiling);
      out.push(
        `${entry}: ceiling rose from ${from} to ${to}; record it on the row as "raise": { "from": ${from}, "to": ${to}, "reason": "..." }`,
      );
    }
  }
  return out;
}
