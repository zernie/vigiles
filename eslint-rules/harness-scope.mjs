// A plain-JS ESLint rule: eslint.config.mjs imports it directly, without a
// TypeScript build, like every other rule in this directory.
/**
 * `local/harness-scope` — a test reaches a harness only through the suite.
 *
 * A harness-facing test that picks ONE adapter passes while every other
 * harness goes untested, and nothing says so (testbud#991). The registry-bound
 * `suite(title, cells)` (src/testing/harnesses.test-support.ts) makes the set
 * of harnesses a value the compiler checks; this rule refuses the ways a test
 * picks one harness instead, one finding per site:
 *
 *   - importing the default (`defaultAdapter`, `defaultHarnessTestAdapter`);
 *   - indexing the registry (`ADAPTERS[0]`, any index) or `ADAPTERS.at(…)`;
 *   - destructuring it (`const [first] = ADAPTERS`);
 *   - calling any method on it that does not visit every harness
 *     (`find`, `findLast`, `at`, `reduce`, `slice`, …): only `map`, `filter`,
 *     `flatMap`, `some`, `every`, `forEach` and reading `length` pass, so a
 *     picking method nobody listed is caught too, as is `for…of` passing;
 *   - importing a concrete adapter (`codexAdapter`) outside that adapter's own
 *     directory, where a test is about that one harness by definition.
 *
 * eslint.config.mjs runs it over the test files, with `adapters` naming the
 * adapter objects that block may not import (every harness outside the
 * adapters, every harness but its own inside one) — derived from
 * `src/adapters/`, not written here. The binding file is the one exemption.
 *
 * Opting out is a per-line disable that says why:
 *
 *     // eslint-disable-next-line local/harness-scope -- <why>
 */

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Forbid a test from picking one harness (the default, an index, a search, a concrete adapter); run a shared body on every harness with suite().",
    },
    schema: [
      {
        type: "object",
        properties: {
          defaults: { type: "array", items: { type: "string" } },
          registry: { type: "string" },
          adapters: { type: "array", items: { type: "string" } },
        },
        required: ["defaults", "registry", "adapters"],
        additionalProperties: false,
      },
    ],
    messages: {
      default:
        "`{{name}}` runs this test on one harness. Run a shared body on every harness with suite() from src/testing/harnesses.test-support.ts.",
      pick: "`{{text}}` picks one harness out of the registry. Run a shared body on every harness with suite() from src/testing/harnesses.test-support.ts.",
      concrete:
        "`{{name}}` is one harness's adapter, imported outside its own directory. Run a shared body on every harness with suite() from src/testing/harnesses.test-support.ts.",
    },
  },
  create(context) {
    const [{ defaults, registry, adapters }] = context.options;
    const isRegistry = (node) =>
      node?.type === "Identifier" && node.name === registry;
    // An allowlist: a denylist of picking methods misses the next one.
    const VISITS_EVERY = new Set([
      "map",
      "filter",
      "flatMap",
      "some",
      "every",
      "forEach",
      "length",
    ]);
    const text = (node) => context.sourceCode.getText(node);
    return {
      ImportSpecifier(node) {
        const name =
          node.imported.type === "Identifier"
            ? node.imported.name
            : node.imported.value;
        if (defaults.includes(name))
          context.report({ node, messageId: "default", data: { name } });
        else if (adapters.includes(name))
          context.report({ node, messageId: "concrete", data: { name } });
      },
      MemberExpression(node) {
        if (!isRegistry(node.object)) return;
        if (node.computed)
          context.report({
            node,
            messageId: "pick",
            data: { text: text(node) },
          });
        else if (!VISITS_EVERY.has(node.property.name))
          context.report({
            node,
            messageId: "pick",
            data: { text: text(node) },
          });
      },
      VariableDeclarator(node) {
        if (node.id.type === "ArrayPattern" && isRegistry(node.init))
          context.report({
            node,
            messageId: "pick",
            data: { text: `${text(node.id)} = ${registry}` },
          });
      },
    };
  },
};
