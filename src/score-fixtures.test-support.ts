/**
 * Hand-built scan reports for the scoring tests: a clean report, and one
 * builder per graded deduction that adds `n` findings of that kind. Test data,
 * kept out of the tests so `audit-score.test.ts`, `audit-verdict.test.ts` and
 * `leaderboard.test.ts` sweep the same cases; nothing in the library imports it.
 *
 * Keyed by `DeductionId`, so a new row in the scoring table without a builder
 * here does not compile, and the sweeps cover it the day it lands.
 *
 * The findings are placeholders: the scorer reads their count and the few
 * fields set here, never the rest of the scanner's shape. So the builders
 * return plain records, and `asReport` is the one place they become a
 * `ScanReport`.
 */
import { keys, times } from "remeda";
import type { ScanReport } from "./scan.js";
import type { DeductionId } from "./score-core.js";

/** Part of a scan report, as plain data. */
export type Fragment = Readonly<Partial<Record<keyof ScanReport, unknown>>>;

/** The one conversion from placeholder data to the scanner's type. */
function asReport(fields: Fragment): ScanReport {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- placeholder scanner output: the scorer reads only the counts and the fields the builders set
  return fields as ScanReport;
}

/** The lists a clean report holds empty. */
const EMPTY_LISTS = [
  "agents",
  "hooks",
  "hookInventory",
  "handWrittenHooks",
  "staleHooks",
  "hookEventIssues",
  "frontmatterIssues",
  "frontmatterValueIssues",
  "skillMetaIssues",
  "mcpIssues",
  "mcpHookIssues",
  "descriptionOverlaps",
  "descriptionBudgetIssues",
  "trifectaFindings",
  "skillFenceIssues",
  "instructionImportIssues",
  "pluginLayoutIssues",
  "unclaimedSurfaces",
  "delegationTrifecta",
  "hookBlockFindings",
  "hookMatcherFindings",
  "malformedFrontmatter",
  "warnings",
] as const;

/** A clean, loaded report: one user-invoked skill and one command. */
export const CLEAN_REPORT: Fragment = {
  ...Object.fromEntries(EMPTY_LISTS.map((k) => [k, []])),
  dir: "/x",
  instructions: null,
  skills: [
    {
      name: "clean",
      hasDescription: true,
      allowedTools: [],
      userInvoked: true,
    },
  ],
  commands: 1,
  mcp: false,
  untested: 0,
  puritySummary: { pure: 0, bounded: 0, unrestricted: 0 },
};

/** One agent carrying `n` issues in one of its issue lists. */
const agentWith =
  (field: "toolIssues" | "mcpToolIssues" | "disallowedToolIssues") =>
  (n: number): Fragment => ({
    agents: [
      {
        name: `agent-${field}`,
        path: `agents/${field}.md`,
        tools: ["Read"],
        toolIssues: [],
        mcpToolIssues: [],
        disallowedToolIssues: [],
        [field]: times(n, (i) => ({
          tool: `T${String(i)}`,
          server: `s${String(i)}`,
          suggestion: "X",
        })),
      },
    ],
  });

/** `n` trifecta findings of one cause. */
const trifecta =
  (cause: "unit" | "session") =>
  (n: number): Fragment => ({
    trifectaFindings: times(n, (i) => ({
      path: `skills/${cause}-${String(i)}`,
      kind: "skill",
      name: `${cause}-${String(i)}`,
      finding: {
        severity: cause === "unit" ? "hard" : "advisory",
        cause,
        problem: `${cause} problem`,
        edit: `${cause} edit`,
        message: `${cause} problem → ${cause} edit`,
      },
    })),
  });

/** `n` skills with one defect each. */
const skills = (
  n: number,
  over: Readonly<Record<string, unknown>>,
): readonly unknown[] =>
  times(n, (i) => ({
    name: `s-${String(i)}`,
    path: `skills/s-${String(i)}`,
    hasDescription: true,
    allowedTools: [],
    userInvoked: true,
    ...over,
  }));

/** `n` empty placeholders in one list. */
const blanks =
  (field: keyof ScanReport) =>
  (n: number): Fragment => ({ [field]: times(n, () => ({})) });

/** One builder per graded deduction: `n` findings of that kind. */
export const FINDINGS: Readonly<Record<DeductionId, (n: number) => Fragment>> =
  {
    "trifecta-unit": trifecta("unit"),
    "trifecta-session": trifecta("session"),
    "missing-hook": (n) => ({
      hooks: times(n, (i) => ({
        script: `h${String(i)}.sh`,
        status: "missing",
      })),
    }),
    "hook-event": blanks("hookEventIssues"),
    import: (n) => ({
      instructionImportIssues: times(n, (i) => ({
        path: `missing-${String(i)}.md`,
        seenIn: "committed",
      })),
    }),
    "skill-ref": (n) => ({
      skillRefIssues: times(n, (i) => `a names b${String(i)}`),
    }),
    "no-description": (n) => ({ skills: skills(n, { hasDescription: false }) }),
    overlap: (n) => ({
      descriptionOverlaps: times(n, (i) => ({ a: `a${String(i)}`, b: "b" })),
    }),
    "dead-tool": agentWith("toolIssues"),
    "disallowed-typo": agentWith("disallowedToolIssues"),
    "allowed-tools-typo": (n) => ({
      skills: skills(1, {
        allowedTools: times(n, () => ({
          tool: "Raed",
          resolution: { kind: "unknown", nearest: "Read" },
        })),
      }),
    }),
    frontmatter: blanks("frontmatterIssues"),
    "frontmatter-value": blanks("frontmatterValueIssues"),
    "mcp-server": blanks("mcpIssues"),
    "mcp-hook": blanks("mcpHookIssues"),
    fence: blanks("skillFenceIssues"),
    "plugin-layout": (n) => ({
      pluginLayoutIssues: times(n, (i) => ({
        dir: `d${String(i)}`,
        message: "m",
      })),
    }),
    unclaimed: blanks("unclaimedSurfaces"),
    "hook-block": blanks("hookBlockFindings"),
    "dead-matcher": blanks("hookMatcherFindings"),
  };

/** A base holding an instruction file at `path` and nothing else a harness loads. */
export const instructionsOnly = (path: string): Fragment => ({
  ...CLEAN_REPORT,
  instructions: { path },
  skills: [],
  commands: 0,
});

const isList = (x: unknown): x is readonly unknown[] => Array.isArray(x);

/** Two fragments as one; a list both carry is concatenated. */
function merge(acc: Fragment, part: Fragment): Fragment {
  const joined = Object.entries(part).map(
    ([k, v]): readonly [string, unknown] => {
      const prev = Object.entries(acc).find(([key]) => key === k)?.[1];
      return [k, isList(prev) && isList(v) ? [...prev, ...v] : v];
    },
  );
  return { ...acc, ...Object.fromEntries(joined) };
}

/**
 * `base` (a clean report unless given) with these fragments added in order.
 * Pass a base to take something away, e.g. `{ ...CLEAN_REPORT, skills: [] }`.
 */
export function reportWith(
  parts: readonly Fragment[],
  base: Fragment = CLEAN_REPORT,
): ScanReport {
  return asReport(parts.reduce(merge, base));
}

/**
 * The sweep both scoring suites run: every builder alone and with every
 * other, at one finding and at thirteen (past every per-ring clamp), named.
 */
export function scoringSweep(): readonly {
  readonly name: string;
  readonly report: ScanReport;
}[] {
  const ids = keys(FINDINGS);
  const pairs = ids.flatMap((a, i) =>
    ids.slice(i).map((b) => (a === b ? [a] : [a, b])),
  );
  return [1, 13].flatMap((n) =>
    pairs.map((ps) => ({
      name: `${ps.join(" + ")} ×${String(n)}`,
      report: reportWith(ps.map((id) => FINDINGS[id](n))),
    })),
  );
}
