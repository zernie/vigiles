import type { ReactNode } from "react";
import { Copy, Check } from "lucide-react";
import { Term, useCopy } from "@/components/Term";

const REPO = "https://github.com/zernie/vigiles";

// Real output of `node dist/cli.js audit .`, captured 2026-12-06 on a fixture
// repo: a subagent `reviewer` listing tools Read, Grep, Bassh (typo) and a skill
// `release` whose description is "Helps.". Lines are cut, never edited: the
// header, the advisory rings and the inventory are left out. Re-capture it the
// same way; never hand-edit the numbers.
const AUDIT_OUTPUT = `$ npx vigiles audit
  ● Truthfulness   100  ██████████████████████
  ● Triggering      90  ████████████████████░░
       └ 1 skill with no usable description (can't trigger)
  ◑ Structure       92  ████████████████████░░
       └ 1 unavailable agent tool (typo / never-available)
  ● Safety          90  ████████████████████░░
       ⚠ no \`disallowed-tools:\` line, so every session tool is inherited (1 unit, one cause, charged once)
         → add \`disallowed-tools: WebFetch, WebSearch, Bash\` to close untrusted intake
         release

Harness health: C (72/100)
  = 100 − 10 Triggering − 8 Structure − 10 Safety

✗ [FIX] release
    why: "release" has no usable description  [skill-frontmatter]
    →    Add a "description:" to "release" — the selector matches on it; without one the skill has no trigger surface.
✗ [FIX] reviewer
    why: Tool "Bassh" matches no known name — the subagent never gets it. Did you mean "Bash"?  [subagent-tool-contract]
    →    In "reviewer", change the tool "Bassh" to "Bash" — as written it isn't a real tool, so it's dropped and the agent can't use it.`;

/** One output line, tinted by what it is. Colour is presentation only. */
function AuditLine({ line }: { line: string }): ReactNode {
  if (line.startsWith("$ ")) {
    return (
      <>
        <span className="t-mut">$</span>
        {line.slice(1)}
      </>
    );
  }
  if (line.includes("└")) return <span className="t-mut">{line}</span>;
  if (line.trimStart().startsWith("⚠"))
    return <span className="t-warn">{line}</span>;
  // A ring finding's fix and its owners sit nine spaces in.
  if (line.startsWith(" ".repeat(9)))
    return <span className="t-mut">{line}</span>;
  if (line.startsWith("Harness health"))
    return <b className="t-warn font-bold">{line}</b>;
  if (line.startsWith("✗")) return <span className="t-bad">{line}</span>;
  const glyph = line.match(/^ {2}([●◑])/);
  if (glyph) {
    return (
      <>
        {"  "}
        <span className={glyph[1] === "●" ? "t-ok" : "t-warn"}>{glyph[1]}</span>
        {line.slice(3)}
      </>
    );
  }
  return line;
}

const NAV_LINK =
  "ml-[22px] text-sm text-muted-foreground no-underline transition-colors hover:text-foreground";

export function Hero() {
  const cmd = useCopy("npx vigiles audit");
  return (
    <header className="mx-auto w-full max-w-[1180px] px-6">
      <nav className="flex items-center justify-between py-[22px]">
        <a href="./" className="flex items-center gap-2 no-underline">
          <img
            src="./logo.png"
            alt=""
            className="h-7 w-7 rounded-md"
            width={28}
            height={28}
          />
          <span className="text-sm font-semibold">vigiles</span>
        </a>
        <span>
          <a
            href={`${REPO}/blob/main/docs/README.md`}
            target="_blank"
            rel="noopener noreferrer"
            className={NAV_LINK}
          >
            Docs
          </a>
          <a
            href={REPO}
            target="_blank"
            rel="noopener noreferrer"
            className={NAV_LINK}
          >
            GitHub
          </a>
        </span>
      </nav>

      <div className="mx-auto max-w-[860px] pt-8 text-center sm:pt-[104px]">
        <h1 className="mb-4 text-[clamp(36px,7vw,88px)] sm:mb-6 font-bold leading-[1.02] tracking-[-0.045em]">
          Lint and test your <br />
          <span style={{ whiteSpace: "nowrap" }}>
            <span className="text-accent">Claude Code</span> setup.
          </span>
        </h1>
        <p className="mx-auto max-w-[560px] text-base sm:text-lg leading-[1.45] text-muted-foreground sm:text-[21px]">
          Rules that point at nothing. Hooks that never block. Skills that never
          fire. None of them throws an error.
        </p>
        <p className="mx-auto mb-7 mt-3 max-w-[560px] text-[15px] leading-[1.5] text-foreground sm:mb-9 sm:text-base">
          It reads your CLAUDE.md or AGENTS.md, hooks, skills and subagents, in
          a repo, a plugin or a whole marketplace.
        </p>
        <button
          type="button"
          onClick={cmd.copy}
          aria-label="Copy command: npx vigiles audit"
          className="inline-flex items-center gap-2.5 rounded-full border border-[#d9d3c5] bg-transparent px-[18px] py-3 font-mono text-[15px] text-foreground"
        >
          npx vigiles audit
          {cmd.copied ? (
            <Check className="h-3.5 w-3.5 opacity-70" aria-hidden />
          ) : (
            <Copy className="h-3.5 w-3.5 opacity-50" aria-hidden />
          )}
        </button>
        <p className="mx-auto mt-3 max-w-[640px] text-sm leading-[1.5] text-muted-foreground">
          Runs locally. No API key. Nothing uploaded, nothing executed unless
          you say yes.
          <br />
          Checks that start your MCP servers or call a model ask first, and run
          on your Claude plan, or bill your API key if one is set. · Codex:{" "}
          <a
            className="underline underline-offset-4"
            href={`${REPO}/blob/main/docs/harnesses.md#what-works-on-codex`}
          >
            experimental
          </a>
        </p>

        <div className="mx-auto mt-8 max-w-[860px] text-left sm:mt-[72px]">
          <Term copyText={AUDIT_OUTPUT}>
            {AUDIT_OUTPUT.split("\n").map((line, n) => (
              <pre key={n}>
                <AuditLine line={line} />
                {"\n"}
              </pre>
            ))}
          </Term>
          <p className="mt-4 text-[15px] leading-[1.55] text-muted-foreground">
            <b className="font-semibold text-foreground">
              Why a C when the rings read 90 and up?
            </b>{" "}
            The grade subtracts each penalty from 100 instead of averaging the
            rings, and prints the sum under it, so small problems add up instead
            of averaging out.
          </p>
        </div>
      </div>
    </header>
  );
}
