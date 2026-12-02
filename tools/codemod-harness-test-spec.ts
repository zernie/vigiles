/**
 * Codemod for the adapter-typed harness-test API (#770, #771, #808). Human-run,
 * once per tree that still uses the old shapes; never in CI.
 *
 *   node tools/codemod-harness-test-spec.ts            # dry run: what would change
 *   node tools/codemod-harness-test-spec.ts --write    # rewrite the files
 *
 * Two passes over the TypeScript compiler API (no new dependency), each a list of
 * text edits applied back to front so formatting and comments survive:
 *
 * 1. Syntax (src/, examples/, test/, bench/, and the ts/js code blocks of
 *    docs/, skills/ and README.md): `runHarnessTest(spec, { adapter })` becomes
 *    `runHarnessTest(adapter, spec)`; `files` becomes `project: fixture(files)`
 *    (`fixture({})` when absent); `plugin` / `pluginDir` become
 *    `extensions: [{ kind: "plugin", dir }]`; `transcript` is dropped; the
 *    import moves to the entry that exports the new function.
 * 2. Types (program files only, after pass 1 is written): `CheckResult.pass`
 *    reads become `verdict` reads, `{ pass, score, message }` literals typed as
 *    a `CheckResult` get a `verdict`, `HookFacts` array reads go through
 *    `firedHooks()` (which throws when the run could not show hooks), and
 *    `hooks: [...]` / `exitCode` literals typed as `HookFacts` / `HookFire`
 *    take the new shapes.
 *
 * A site it cannot rewrite without guessing (a spread in the spec, a spec held
 * in a variable, `skillsDir`, `cwd`, `home`, options other than `adapter`) is
 * left alone and listed, file:line and why. Vendored code (`test/dogfood/`) is
 * never touched.
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import MarkdownIt from "markdown-it";

const ROOT = resolve(import.meta.dirname, "..");
const WRITE = process.argv.includes("--write");

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}
interface Skip {
  readonly file: string;
  readonly line: number;
  readonly why: string;
}
const skipped: Skip[] = [];
const changed = new Set<string>();

// ---------------------------------------------------------------- files

const CODE = new Set([".ts", ".mts", ".cts", ".mjs", ".cjs", ".js"]);
const JS = new Set([".mjs", ".cjs", ".js"]);
const NEVER = new Set(["node_modules", "dist", "dogfood", ".git"]);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (NEVER.has(name)) return [];
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return walk(p);
    return CODE.has(extname(name)) && !name.endsWith(".d.ts") ? [p] : [];
  });
}

const codeFiles = ["src", "examples", "test", "bench"].flatMap((d) =>
  walk(join(ROOT, d)),
);
const mdFiles = [
  ...walk2(join(ROOT, "docs")),
  ...walk2(join(ROOT, "skills")),
  join(ROOT, "README.md"),
];

function walk2(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return walk2(p);
    return name.endsWith(".md") ? [p] : [];
  });
}

// ---------------------------------------------------------------- edits

function applyEdits(text: string, edits: readonly Edit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  const kept: Edit[] = [];
  for (const e of sorted) {
    const overlaps = kept.some((k) => e.start < k.end && k.start < e.end);
    if (!overlaps) kept.push(e);
  }
  return kept.reduce(
    (t, e) => t.slice(0, e.start) + e.text + t.slice(e.end),
    text,
  );
}

const rel = (file: string): string => relative(ROOT, file);
const lineOf = (sf: ts.SourceFile, pos: number): number =>
  sf.getLineAndCharacterOfPosition(pos).line + 1;

function skip(
  sf: ts.SourceFile,
  node: ts.Node,
  why: string,
  file = sf.fileName,
  lineBase = 0,
): void {
  skipped.push({
    file: rel(file),
    line: lineBase + lineOf(sf, node.getStart(sf)),
    why,
  });
}

// ---------------------------------------------------------------- pass 1: call sites

/** Where the new `runHarnessTest` and `fixture` come from, and the default adapter. */
interface Imports {
  readonly entry: string;
  readonly adapterName: string;
  readonly adapterFrom: string;
}

/** A relative module specifier from `file` to `target`. */
function specifier(file: string, target: string): string {
  const r = relative(dirname(file), target).split(sep).join("/");
  return r.startsWith(".") ? r : `./${r}`;
}

/** The imports a rewritten file needs, by where it lives and how it imported. */
function importsFor(file: string, oldFrom: string | undefined): Imports {
  if (file.endsWith(".md") || oldFrom === "vigiles")
    return {
      entry: "vigiles",
      adapterName: "claudeCodeAdapter",
      adapterFrom: "vigiles/harness/claude-code",
    };
  const inSrc = file.startsWith(join(ROOT, "src") + sep);
  if (!inSrc)
    return {
      entry: specifier(file, join(ROOT, "dist/entries/index.js")),
      adapterName: "claudeCodeAdapter",
      adapterFrom: specifier(
        file,
        join(ROOT, "dist/entries/harness/claude-code.js"),
      ),
    };
  const entry = specifier(file, join(ROOT, "src/entries/index.js"));
  for (const [dir, name] of [
    ["claude-code", "claudeCodeAdapter"],
    ["codex", "codexAdapter"],
  ] as const) {
    const adapterDir = join(ROOT, "src/adapters", dir);
    if (file.startsWith(adapterDir + sep))
      return {
        entry,
        adapterName: name,
        adapterFrom: specifier(file, join(adapterDir, "adapter.js")),
      };
  }
  return {
    entry,
    adapterName: "defaultHarnessTestAdapter",
    adapterFrom: specifier(file, join(ROOT, "src/adapter-registry.js")),
  };
}

const RETIRED_UNSAFE = new Map([
  [
    "skillsDir",
    "skillsDir: write the skills at the harness's skills path inside fixture({ … })",
  ],
  [
    "cwd",
    "cwd: the agent starts in the project copy; decide the project by hand",
  ],
  [
    "home",
    "home: HOME is always a throwaway; move user settings into `settings`",
  ],
]);

const propName = (p: ts.ObjectLiteralElementLike): string | undefined =>
  p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
    ? p.name.text
    : undefined;

const valueText = (
  p: ts.ObjectLiteralElementLike,
  sf: ts.SourceFile,
): string =>
  ts.isShorthandPropertyAssignment(p)
    ? p.name.text
    : ts.isPropertyAssignment(p)
      ? p.initializer.getText(sf)
      : "";

/** The range of a property plus its trailing comma, for deletion. */
function propRange(
  obj: ts.ObjectLiteralExpression,
  i: number,
  sf: ts.SourceFile,
): Edit {
  const p = obj.properties[i];
  const next = obj.properties[i + 1];
  const end = next
    ? next.getStart(sf)
    : obj.properties.hasTrailingComma
      ? obj.properties.end + 1
      : p.end;
  return { start: p.getStart(sf), end, text: "" };
}

/** The adapter expression from the old options argument, or why not. */
function adapterOf(
  opts: ts.Expression | undefined,
  sf: ts.SourceFile,
): { readonly expr?: string; readonly why?: string } {
  if (opts === undefined) return {};
  if (!ts.isObjectLiteralExpression(opts))
    return { why: "options are not an object literal" };
  const names = opts.properties.map(propName);
  if (names.length !== 1 || names[0] !== "adapter")
    return { why: `options other than adapter: ${names.join(", ")}` };
  return { expr: valueText(opts.properties[0], sf) };
}

interface CallPlan {
  readonly edit: Edit;
  readonly usedDefaultAdapter: boolean;
}

/** Plan the rewrite of one old-shape call, or record why it is left alone. */
function planCall(
  call: ts.CallExpression,
  sf: ts.SourceFile,
  adapterName: string,
  note: (n: ts.Node, why: string) => void,
): CallPlan | undefined {
  const [spec, opts, ...rest] = call.arguments;
  if (spec === undefined || rest.length > 0) return undefined;
  if (!ts.isObjectLiteralExpression(spec)) {
    // Already new-shape: the adapter comes first.
    if (
      opts !== undefined &&
      ts.isObjectLiteralExpression(opts) &&
      opts.properties.some((p) => propName(p) === "project")
    )
      return undefined;
    note(
      call,
      "spec is not an object literal: rewrite its declaration by hand",
    );
    return undefined;
  }
  const names = spec.properties.map(propName);
  if (names.includes("project")) return undefined;
  if (spec.properties.some(ts.isSpreadAssignment)) {
    note(
      call,
      "spread in the spec: it may carry files/plugin/pluginDir; rewrite by hand",
    );
    return undefined;
  }
  const unsafe = names.find((n) => n !== undefined && RETIRED_UNSAFE.has(n));
  if (unsafe !== undefined) {
    note(call, RETIRED_UNSAFE.get(unsafe) ?? unsafe);
    return undefined;
  }
  const adapter = adapterOf(opts, sf);
  if (adapter.why !== undefined) {
    note(call, adapter.why);
    return undefined;
  }
  const at = (n: string): number => names.indexOf(n);
  const files =
    at("files") >= 0 ? valueText(spec.properties[at("files")], sf) : "{}";
  const dirs = ["plugin", "pluginDir"]
    .filter((n) => at(n) >= 0)
    .map((n) => valueText(spec.properties[at(n)], sf));
  const drops = ["files", "plugin", "pluginDir", "transcript"]
    .filter((n) => at(n) >= 0)
    .map((n) => propRange(spec, at(n), sf));
  const inner = spec.getText(sf);
  const base = spec.getStart(sf);
  const body = applyEdits(
    inner,
    drops.map((d) => ({ start: d.start - base, end: d.end - base, text: "" })),
  );
  const ext =
    dirs.length === 0
      ? ""
      : ` extensions: [${dirs.map((d) => `{ kind: "plugin", dir: ${d} }`).join(", ")}],`;
  const rest2 = body.slice(1).trimStart();
  const newSpec = `{ project: fixture(${files}),${ext}${rest2.startsWith("}") ? " " : " "}${rest2}`;
  const adapterExpr = adapter.expr ?? adapterName;
  const end = (opts ?? spec).end;
  return {
    edit: { start: spec.getStart(sf), end, text: `${adapterExpr}, ${newSpec}` },
    usedDefaultAdapter: adapter.expr === undefined,
  };
}

/** The import declaration that brings `runHarnessTest` in, if any. */
function harnessImport(sf: ts.SourceFile):
  | {
      readonly decl: ts.ImportDeclaration;
      readonly from: string;
      readonly el: ts.ImportSpecifier;
    }
  | undefined {
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier))
      continue;
    const nb = st.importClause?.namedBindings;
    if (!nb || !ts.isNamedImports(nb)) continue;
    const el = nb.elements.find((e) => e.name.text === "runHarnessTest");
    if (el) return { decl: st, from: st.moduleSpecifier.text, el };
  }
  return undefined;
}

/** Edits that make `names` importable from `from`: merged into an import of it, or a new line. */
function addImport(
  sf: ts.SourceFile,
  from: string,
  names: readonly string[],
  after: number,
): Edit[] {
  const existing = sf.statements.find(
    (s): s is ts.ImportDeclaration =>
      ts.isImportDeclaration(s) &&
      ts.isStringLiteral(s.moduleSpecifier) &&
      s.moduleSpecifier.text === from &&
      !s.importClause?.isTypeOnly,
  );
  const nb = existing?.importClause?.namedBindings;
  if (existing && nb && ts.isNamedImports(nb)) {
    const have = new Set(nb.elements.map((e) => e.name.text));
    const missing = names.filter((n) => !have.has(n));
    if (missing.length === 0) return [];
    const last = nb.elements[nb.elements.length - 1];
    return [
      { start: last.end, end: last.end, text: `, ${missing.join(", ")}` },
    ];
  }
  return [
    {
      start: after,
      end: after,
      text: `\nimport { ${names.join(", ")} } from "${from}";`,
    },
  ];
}

/** Pass 1 over one source text: the call sites and the imports they need. */
function rewriteCalls(
  text: string,
  file: string,
  kind: ts.ScriptKind,
  lineBase = 0,
  reportFile = file,
): string {
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  const imp = harnessImport(sf);
  const want = importsFor(file, imp?.from);
  const plans: CallPlan[] = [];
  const note = (n: ts.Node, why: string): void =>
    skip(sf, n, why, reportFile, lineBase);
  const visit = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "runHarnessTest"
    ) {
      const plan = planCall(n, sf, want.adapterName, note);
      if (plan) plans.push(plan);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (plans.length === 0) return text;
  const edits: Edit[] = plans.map((p) => p.edit);
  const anchor = imp?.decl.end ?? 0;
  const movesEntry = imp !== undefined && imp.from !== want.entry;
  if (movesEntry && imp) edits.push(...dropSpecifier(sf, imp.decl, imp.el));
  const entryNames =
    movesEntry || imp === undefined
      ? ["fixture", "runHarnessTest"]
      : ["fixture"];
  edits.push(...addImport(sf, want.entry, entryNames, anchor));
  if (plans.some((p) => p.usedDefaultAdapter))
    edits.push(...addImport(sf, want.adapterFrom, [want.adapterName], anchor));
  return applyEdits(text, edits);
}

/** Remove one named import (or the whole declaration when it was the only one). */
function dropSpecifier(
  sf: ts.SourceFile,
  decl: ts.ImportDeclaration,
  el: ts.ImportSpecifier,
): Edit[] {
  const nb = decl.importClause?.namedBindings;
  if (!nb || !ts.isNamedImports(nb)) return [];
  if (nb.elements.length === 1 && !decl.importClause?.name)
    return [{ start: decl.getFullStart(), end: decl.end, text: "" }];
  const i = nb.elements.indexOf(el);
  const next = nb.elements[i + 1];
  return [
    {
      start: el.getStart(sf),
      end: next ? next.getStart(sf) : el.end,
      text: "",
    },
  ];
}

const kindOf = (file: string): ts.ScriptKind =>
  JS.has(extname(file)) ? ts.ScriptKind.JS : ts.ScriptKind.TS;

function pass1(): void {
  for (const file of codeFiles) {
    const text = readFileSync(file, "utf-8");
    if (!text.includes("runHarnessTest(")) continue;
    const out = rewriteCalls(text, file, kindOf(file));
    if (out !== text) {
      changed.add(rel(file));
      if (WRITE) writeFileSync(file, out);
    }
  }
  const md = new MarkdownIt();
  for (const file of mdFiles) {
    const text = readFileSync(file, "utf-8");
    if (!text.includes("runHarnessTest(")) continue;
    const lines = text.split("\n");
    const blocks = md
      .parse(text, {})
      .filter(
        (t) =>
          t.type === "fence" &&
          t.map &&
          /^(ts|js|typescript|javascript|mjs|tsx)\b/.test(t.info.trim()) &&
          t.content.includes("runHarnessTest("),
      );
    const edits: Edit[] = [];
    const offsets = lines.reduce<number[]>(
      (acc, l, i) => [...acc, (acc[i] ?? 0) + l.length + 1],
      [0],
    );
    for (const b of blocks) {
      const [open, close] = b.map ?? [0, 0];
      const start = offsets[open + 1];
      const end = offsets[close - 1];
      const body = text.slice(start, end);
      const out = rewriteCalls(body, file, ts.ScriptKind.TS, open + 1, file);
      if (out !== body) edits.push({ start, end, text: out });
    }
    const out = applyEdits(text, edits);
    if (out !== text) {
      changed.add(rel(file));
      if (WRITE) writeFileSync(file, out);
    }
  }
}

// ---------------------------------------------------------------- pass 2: types

function program(): ts.Program {
  const cfg = ts.readConfigFile(join(ROOT, "tsconfig.json"), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, ROOT);
  return ts.createProgram(codeFiles, {
    ...parsed.options,
    allowJs: true,
    checkJs: false,
    noEmit: true,
    rootDir: ROOT,
  });
}

const has = (t: ts.Type, name: string): boolean =>
  t.getProperty(name) !== undefined;

/** The vigiles `CheckResult` union: verdict and message on every arm, no pass. */
const isCheckResult = (t: ts.Type | undefined): boolean =>
  t !== undefined && has(t, "verdict") && has(t, "message") && !has(t, "pass");
/** `HookFacts`: observable and declared on every arm. */
const isHookFacts = (t: ts.Type | undefined): boolean =>
  t !== undefined && has(t, "observable") && has(t, "declared");
/** `HookFire`: event, blocked and exit. */
const isHookFire = (t: ts.Type | undefined): boolean =>
  t !== undefined && has(t, "event") && has(t, "blocked") && has(t, "exit");

const ARRAY_READS = new Set([
  "some",
  "every",
  "find",
  "filter",
  "map",
  "flatMap",
  "length",
  "forEach",
  "findIndex",
  "includes",
  "at",
  "slice",
  "reduce",
]);
const NEW_FACT_READS = new Set([
  "observable",
  "declared",
  "fired",
  "harness",
  "why",
]);

/** `cond ? "pass" : "fail"` for a boolean expression's text. */
function verdictOf(expr: ts.Expression | undefined, text: string): string {
  if (expr?.kind === ts.SyntaxKind.TrueKeyword) return '"pass"';
  if (expr?.kind === ts.SyntaxKind.FalseKeyword) return '"fail"';
  const simple =
    expr === undefined ||
    ts.isIdentifier(expr) ||
    ts.isPropertyAccessExpression(expr) ||
    ts.isCallExpression(expr) ||
    ts.isPrefixUnaryExpression(expr);
  return `${simple ? text : `(${text})`} ? "pass" : "fail"`;
}

const isBool = (e: ts.Node | undefined): e is ts.Expression =>
  e?.kind === ts.SyntaxKind.TrueKeyword ||
  e?.kind === ts.SyntaxKind.FalseKeyword;
const EQUALITY = new Set([
  "equal",
  "strictEqual",
  "deepEqual",
  "deepStrictEqual",
]);
const TO_BE = new Set(["toBe", "toEqual", "toStrictEqual"]);

/**
 * The `true`/`false` literal a `.pass` read is compared to, in
 * `assert.equal(x.pass, bool)` or `expect(x.pass).toBe(bool)`; else undefined.
 */
function comparedTo(
  read: ts.PropertyAccessExpression,
): ts.Expression | undefined {
  const call = read.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== read)
    return undefined;
  const callee = call.expression;
  if (
    ts.isPropertyAccessExpression(callee) &&
    EQUALITY.has(callee.name.text) &&
    isBool(call.arguments[1])
  )
    return call.arguments[1];
  const chain = call.parent;
  if (
    ts.isIdentifier(callee) &&
    callee.text === "expect" &&
    ts.isPropertyAccessExpression(chain) &&
    TO_BE.has(chain.name.text)
  ) {
    const outer = chain.parent;
    if (ts.isCallExpression(outer) && isBool(outer.arguments[0]))
      return outer.arguments[0];
  }
  return undefined;
}

/** The edits pass 2 makes in one program file. */
function typeEdits(
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
  helperFrom: string | undefined,
): { edits: Edit[]; needsHelper: boolean } {
  const edits: Edit[] = [];
  let needsHelper = false;
  const typeOf = (n: ts.Node): ts.Type => checker.getTypeAtLocation(n);
  const visit = (n: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(n) &&
      n.name.text === "pass" &&
      isCheckResult(typeOf(n.expression))
    ) {
      const x = n.expression.getText(sf);
      const parent = n.parent;
      const compared = comparedTo(n);
      if (compared !== undefined)
        // `assert.equal(r.pass, false)` → `assert.equal(r.verdict, "fail")`, and
        // `expect(r.pass).toBe(true)` → `expect(r.verdict).toBe("pass")`: an
        // `unknown` must fail the assertion, never satisfy "not pass".
        edits.push(
          { start: n.getStart(sf), end: n.end, text: `${x}.verdict` },
          {
            start: compared.getStart(sf),
            end: compared.end,
            text:
              compared.kind === ts.SyntaxKind.TrueKeyword ? '"pass"' : '"fail"',
          },
        );
      else if (
        ts.isPrefixUnaryExpression(parent) &&
        parent.operator === ts.SyntaxKind.ExclamationToken
      )
        edits.push({
          start: parent.getStart(sf),
          end: parent.end,
          text: `${x}.verdict !== "pass"`,
        });
      else {
        const tight =
          ts.isPropertyAccessExpression(parent) ||
          ts.isElementAccessExpression(parent) ||
          ts.isBinaryExpression(parent);
        const t = `${x}.verdict === "pass"`;
        edits.push({
          start: n.getStart(sf),
          end: n.end,
          text: tight ? `(${t})` : t,
        });
      }
    }
    if (
      ts.isObjectLiteralExpression(n) &&
      isCheckResult(checker.getContextualType(n))
    ) {
      const p = n.properties.find((q) => propName(q) === "pass");
      if (
        p &&
        (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))
      ) {
        const init = ts.isPropertyAssignment(p) ? p.initializer : undefined;
        edits.push({
          start: p.getStart(sf),
          end: p.end,
          text: `verdict: ${verdictOf(init, valueText(p, sf))}`,
        });
      }
    }
    if (
      ts.isPropertyAccessExpression(n) &&
      n.name.text === "hooks" &&
      isHookFacts(typeOf(n))
    ) {
      const parent = n.parent;
      const readsArray =
        (ts.isPropertyAccessExpression(parent) &&
          parent.expression === n &&
          ARRAY_READS.has(parent.name.text)) ||
        (ts.isElementAccessExpression(parent) && parent.expression === n) ||
        ts.isSpreadElement(parent) ||
        (ts.isForOfStatement(parent) && parent.expression === n);
      const readsNew =
        ts.isPropertyAccessExpression(parent) &&
        NEW_FACT_READS.has(parent.name.text);
      if (readsArray && !readsNew && helperFrom !== undefined) {
        edits.push({
          start: n.getStart(sf),
          end: n.end,
          text: `firedHooks(${n.getText(sf)})`,
        });
        needsHelper = true;
      }
    }
    if (
      ts.isPropertyAssignment(n) &&
      propName(n) === "hooks" &&
      ts.isObjectLiteralExpression(n.parent)
    ) {
      const want = checker.getContextualType(n.initializer);
      if (isHookFacts(want) && !isHookFacts(typeOf(n.initializer)))
        edits.push({
          start: n.initializer.getStart(sf),
          end: n.initializer.end,
          text: `{ observable: true, declared: [], fired: ${n.initializer.getText(sf)} }`,
        });
    }
    if (
      ts.isObjectLiteralExpression(n) &&
      isHookFire(checker.getContextualType(n))
    ) {
      const p = n.properties.find((q) => propName(q) === "exitCode");
      if (p && ts.isPropertyAssignment(p)) {
        const v = p.initializer;
        const text =
          v.kind === ts.SyntaxKind.UndefinedKeyword ||
          (ts.isIdentifier(v) && v.text === "undefined")
            ? "exit: { reported: false }"
            : `exit: { reported: true, code: ${v.getText(sf)} }`;
        edits.push({ start: p.getStart(sf), end: p.end, text });
      }
    }
    if (
      ts.isPropertyAccessExpression(n) &&
      n.name.text === "exitCode" &&
      isHookFire(typeOf(n.expression))
    ) {
      const x = n.expression.getText(sf);
      edits.push({
        start: n.getStart(sf),
        end: n.end,
        text: `(${x}.exit.reported ? ${x}.exit.code : undefined)`,
      });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { edits, needsHelper };
}

/** Where `firedHooks` is imported from, for a program file. */
function helperFor(file: string): string | undefined {
  if (file.startsWith(join(ROOT, "src") + sep))
    return specifier(file, join(ROOT, "src/harness-test.js"));
  return specifier(file, join(ROOT, "dist/harness-test.js"));
}

function pass2(): void {
  const prog = program();
  const checker = prog.getTypeChecker();
  for (const file of codeFiles) {
    const sf = prog.getSourceFile(file);
    if (sf === undefined) continue;
    const helperFrom = helperFor(file);
    const { edits, needsHelper } = typeEdits(sf, checker, helperFrom);
    if (edits.length === 0) continue;
    if (needsHelper && helperFrom !== undefined) {
      const lastImport = [...sf.statements]
        .reverse()
        .find(ts.isImportDeclaration);
      edits.push(
        ...addImport(sf, helperFrom, ["firedHooks"], lastImport?.end ?? 0),
      );
    }
    const text = sf.getFullText();
    const out = applyEdits(text, edits);
    if (out !== text) {
      changed.add(rel(file));
      if (WRITE) writeFileSync(file, out);
    }
  }
}

// ---------------------------------------------------------------- main

pass1();
if (WRITE) pass2();
else
  console.log(
    "(dry run: pass 2 reads the types pass 1 writes, so it runs only with --write)",
  );
console.log(`changed ${changed.size} file(s)${WRITE ? "" : " (dry run)"}:`);
for (const f of [...changed].sort()) console.log(`  ${f}`);
console.log(`skipped ${skipped.length} site(s):`);
for (const s of skipped) console.log(`  ${s.file}:${s.line}  ${s.why}`);
