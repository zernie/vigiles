/**
 * The salvage behind `./frontmatter-read.ts`: when a `---` block is not valid
 * YAML (or holds no mapping), the few scalar and list fields testbud needs are
 * read from the raw text, so one bad line never blanks out a file's metadata.
 * Line-based on purpose: its input is a block the YAML parser has refused.
 *
 * Split out of `./frontmatter-read.ts` unchanged, so its lint suppressions in
 * `eslint-suppressions.json` are the old file's, grandfathered: they only
 * shrink, and new code here meets the rules.
 */

/** A YAML block-scalar indicator: `>`/`|` with optional chomp (`+`/`-`) + indent digit. */
const BLOCK_SCALAR_RE = /^[|>][+-]?\d*$/;

/** Old `readField`: gather a possibly multi-line scalar value from the raw block. */
export function salvageField(block: string, key: string): string | undefined {
  const lines = block.split(/\r?\n/);
  const idx = lines.findIndex((l) => new RegExp(`^${key}:`).test(l));
  if (idx === -1) return undefined;
  const keyIndent = /^(\s*)/.exec(lines[idx])?.[1].length ?? 0;
  const inline = (
    new RegExp(`^${key}:[ \\t]*(.*)$`).exec(lines[idx])?.[1] ?? ""
  ).trim();
  if (inline && !BLOCK_SCALAR_RE.test(inline)) {
    return inline.replace(/^["']|["']$/g, "").trim() || undefined;
  }
  const collected: string[] = [];
  for (let i = idx + 1; i < lines.length; i++) {
    if (lines[i].trim() === "") continue;
    const indent = /^(\s*)/.exec(lines[i])?.[1].length ?? 0;
    if (indent <= keyIndent) break;
    collected.push(lines[i].trim());
  }
  return (
    collected
      .join(" ")
      .trim()
      .replace(/^["']/, "")
      .replace(/["']$/, "")
      .trim() || undefined
  );
}

/** Salvage a list field from the raw block (single-line key only).
 *
 *  THE WRAPPER QUOTES COME OFF HERE, not in `splitList`, so both paths hand the
 *  tokenizer the SAME shape. On valid YAML js-yaml has already removed a scalar's
 *  surrounding quotes; only this regex salvage hands them through, and leaving
 *  that asymmetry in place made `tools: "Bash(git status *), Read"` tokenize as
 *  `Bash(git` · `status` · `*)` · `Read` — the opening YAML quote read as a shell
 *  quote, so the parens stopped counting as structure and the grant's own spaces
 *  split it. That is the phantom-tool failure #217 warned about, in the
 *  false-EXPOSED direction (`bashGrantIsUnbounded` answers "unbounded" when it
 *  cannot recognise a grant), and it was a REGRESSION: the older comma-only
 *  parser recovered this input correctly.
 *
 *  Only a MATCHED pair is stripped, and only when it wraps the whole value — an
 *  unbalanced leading quote is left alone rather than guessed at.
 *
 *  THE FLOW BRACKETS COME OFF HERE TOO, and only here: in raw text `[Read, Bash`
 *  is a flow list, while a value YAML (or a harness's lenient retry, #1108) has
 *  read as a STRING keeps its bracket — Claude Code 2.1.340 lists such a
 *  subagent's tools as `[Read, Grep`, so `[Read` names no tool, and stripping
 *  it would credit a fence with a deny the harness never applies. */
export function salvageList(block: string, key: string): string[] | null {
  const match = new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(block);
  if (!match) return null;
  return splitList(stripWrapperQuotes(match[1]).replace(/^\[|\]$/g, ""));
}

/** Remove ONE matched pair of quotes wrapping an entire scalar. */
function stripWrapperQuotes(raw: string): string {
  const v = raw.trim();
  const q = v[0];
  if ((q === '"' || q === "'") && v.length >= 2 && v[v.length - 1] === q) {
    return v.slice(1, -1);
  }
  return v;
}

/**
 * Split a tool-list string into trimmed, de-quoted tokens.
 *
 * WHITESPACE IS A SEPARATOR, BUT ONLY AT PAREN DEPTH 0 — and that qualifier is
 * the whole rule. Claude Code documents three equivalent spellings of
 * `allowed-tools:`/`disallowed-tools:` (a comma-separated string, a
 * SPACE-separated string, a YAML list), and its own documented example is
 * space-separated with spaces INSIDE the tokens:
 *
 *   allowed-tools: Bash(git add *) Bash(git commit *) Bash(git status *)
 *
 * Until #217 this split on `,` alone, so a space-separated fence arrived as ONE
 * token that matches no built-in name. That failed in the direction that misleads:
 * a fence the harness really enforces was reported as closing no lethal-trifecta
 * leg, so an author who wrote a correct fence was told it did nothing. Reported
 * with a reproduction by @vlad-ryzhkov, measured on a 22-skill harness where the
 * separator alone moved Safety 81 → 80 → 81.
 *
 * THE NAIVE FIX IS WORSE THAN THE BUG, which is why this is a tokenizer and not
 * `split(/[,\s]+/)`: that shreds `Bash(git push *)` into `Bash(git`, `push`, `*)`,
 * and since `bashGrantIsUnbounded()` answers "unbounded" when it cannot recognise
 * a grant, a BOUNDED grant would start reading as an unbounded one. That is the
 * false-exposed side of the trade `core/lethal-trifecta.ts` already reasons about
 * — a scarier verdict for a reason the author cannot see anywhere in their file.
 *
 * Quotes are stripped per token AFTER splitting, never treated as a delimiter:
 * `allowed-tools: "Read Write Glob"` is a YAML-quoted scalar whose VALUE is a
 * space-separated list, and Claude Code splits it. Treating the quotes as token
 * boundaries would keep exactly the bug this fixes for every skill that quotes
 * its list.
 */
export function splitList(raw: string): string[] {
  const out: string[] = [];
  let token = "";
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let escaped = false;
  const flush = (): void => {
    const t = token.trim().replace(/^["']|["']$/g, "");
    if (t.length > 0) out.push(t);
    token = "";
  };
  for (const ch of raw.trim()) {
    if (escaped) {
      escaped = false;
      token += ch;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      token += ch;
      continue;
    }
    if (quote === null && (ch === '"' || ch === "'")) quote = ch;
    else if (quote === ch) quote = null;
    // Depth tracks STRUCTURE, so a parenthesis inside a quoted string is a
    // character, not a bracket. Without this, `Bash(printf '( %s' foo) Read`
    // leaves depth at 1 after the grant closes and swallows `Read` into the
    // same token — on a subagent that denies a tool the author granted, which
    // is the exact failure this function exists to fix.
    else if (quote === null) {
      if (ch === "(") depth++;
      else if (ch === ")") depth = Math.max(0, depth - 1);
    }
    // Quotes deliberately do NOT suppress splitting: `allowed-tools: "Read
    // Write Glob"` is a YAML-quoted scalar whose VALUE is a space-separated
    // list, and Claude Code splits it. The quotes come off per token below.
    if (depth === 0 && (ch === "," || /\s/.test(ch))) {
      flush();
      continue;
    }
    token += ch;
  }
  flush();
  return out;
}
