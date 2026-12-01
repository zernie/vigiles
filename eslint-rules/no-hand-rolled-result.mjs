/**
 * An ESLint check on vigiles' OWN source code: a union type whose members say
 * "it worked" / "it failed" is a hand-rolled Result, and a new one is refused.
 * Registered as `local/no-hand-rolled-result`.
 *
 * The codebase grew one success/failure shape per module — `{ ok: true } |
 * { ok: false }` here, `{ kind: "ok" } | { kind: "invalid" }` there — each with
 * its own field names, its own narrowing and its own way of being dropped on the
 * floor. `effect/Result` is the one Result type: import it by that subpath
 * (`import * as Result from "effect/Result"`), never through the `effect`
 * barrel, and unwrap it to a plain value at an exported edge so no Effect type
 * reaches a public signature. Today's hand-rolled unions are grandfathered in
 * eslint-suppressions.json and shrink as modules move.
 *
 * WHAT FIRES: a TypeScript union with
 *   - a member `ok: true` AND a member `ok: false`, or
 *   - a member `kind: "ok"` next to any other member.
 * A member counts when it is an inline type literal, or a NAME of an interface
 * or type literal declared in the same file (`type Ok = { ok: true }`).
 *
 * WHAT STAYS SILENT, by design:
 *   - a domain union with no "ok" member (`{ kind: "file" } | { kind: "dir" }`):
 *     a choice between two things is not a success or a failure;
 *   - a single object type with `ok: boolean` (not a union): out of scope — it
 *     cannot be narrowed at all, which is a different defect than this rule's;
 *   - a member declared in ANOTHER file and imported by name: the rule reads one
 *     file and has no type information, so such a union is a declared miss.
 *
 * A dedicated rule rather than `no-restricted-syntax` selectors: flat config
 * REPLACES that rule's options per file group, so a selector added to one block
 * would silently drop from the others; and a selector cannot pair two members.
 */

/** The property `name` of a type-literal member list, as its literal type's value. */
function literalOf(members, name) {
  const prop = members.find(
    (m) =>
      m.type === "TSPropertySignature" &&
      m.key.type === "Identifier" &&
      m.key.name === name,
  );
  const type = prop?.typeAnnotation?.typeAnnotation;
  return type?.type === "TSLiteralType" ? type.literal.value : undefined;
}

/** The members of a same-file interface or type literal, by name. */
function declaredShapes(program) {
  const shapes = new Map();
  for (const stmt of program.body) {
    const decl =
      stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
    if (decl?.type === "TSInterfaceDeclaration") {
      shapes.set(decl.id.name, decl.body.body);
    } else if (
      decl?.type === "TSTypeAliasDeclaration" &&
      decl.typeAnnotation.type === "TSTypeLiteral"
    ) {
      shapes.set(decl.id.name, decl.typeAnnotation.members);
    }
  }
  return shapes;
}

/** A union member's property list, or undefined when the rule cannot see it. */
function membersOf(node, shapes) {
  if (node.type === "TSTypeLiteral") return node.members;
  if (node.type === "TSTypeReference" && node.typeName.type === "Identifier") {
    return shapes.get(node.typeName.name);
  }
  return undefined;
}

/** Whether a union's members discriminate as success/failure. */
function isResultUnion(members) {
  const oks = members.map((m) => literalOf(m, "ok"));
  const okPair = oks.includes(true) && oks.includes(false);
  const kindOk = members.some((m) => literalOf(m, "kind") === "ok");
  return okPair || kindOk;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Forbid a hand-rolled success/failure union; use effect/Result.",
    },
    schema: [],
    messages: {
      result:
        "This union is a hand-rolled Result (an `ok` member beside a failure). " +
        'Use `import * as Result from "effect/Result"` (the subpath, not the ' +
        "`effect` barrel) and unwrap it to a plain value at an exported edge.",
    },
  },
  create(context) {
    const unions = [];
    return {
      TSUnionType(node) {
        unions.push(node);
      },
      "Program:exit"(program) {
        const shapes = declaredShapes(program);
        for (const union of unions) {
          const members = union.types
            .map((t) => membersOf(t, shapes))
            .filter((m) => m !== undefined);
          if (isResultUnion(members)) {
            context.report({ node: union, messageId: "result" });
          }
        }
      },
    };
  },
};
