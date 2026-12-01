/**
 * Tests for the ESLint check that refuses a new hand-rolled success/failure
 * union in vigiles' own source (`local/no-hand-rolled-result`): both success
 * shapes fire (an `ok: true`/`ok: false` pair, a `kind: "ok"` beside anything),
 * inline or through a same-file name, and the shapes that are not a Result stay
 * silent — a domain union, a lone `ok: boolean` object, an `ok` with only one
 * side, and a member imported from another file (the declared miss).
 */
import { RuleTester } from "eslint";
import tsparser from "@typescript-eslint/parser";
import { describe, it } from "vitest";

import rule from "./no-hand-rolled-result.mjs";

RuleTester.describe = describe as never;
RuleTester.it = it as never;
RuleTester.itOnly = it.only as never;

const tester = new RuleTester({
  languageOptions: {
    parser: tsparser as never,
    ecmaVersion: 2022,
    sourceType: "module",
  },
});

const result = [{ messageId: "result" }];

tester.run("no-hand-rolled-result", rule as never, {
  valid: [
    {
      name: "a domain union with no ok member",
      code: 'type Entry = { kind: "file" } | { kind: "dir" };',
    },
    {
      name: "out of scope: a single object with ok: boolean is not a union",
      code: "type Gate = { readonly ok: boolean; readonly output: string };",
    },
    {
      name: "only one side of ok is not a success/failure pair",
      code: "type A = { ok: true; v: 1 } | { ok: true; v: 2 };",
    },
    {
      name: "a lone kind: ok member is not a union",
      code: 'type Only = { kind: "ok" };',
    },
    {
      name: "a field NAMED ok whose type is not a literal",
      code: "type B = { ok: string } | { ok: number };",
    },
    {
      name: "declared miss: members imported from another file are unseen",
      code: 'import type { Ok, Err } from "./result"; type R = Ok | Err;',
    },
    {
      name: "a string literal union is not an object union",
      code: 'type Track = "ok" | "err";',
    },
  ],
  invalid: [
    {
      name: "an inline ok: true / ok: false pair",
      code: "type R = { readonly ok: true; value: 1 } | { readonly ok: false };",
      errors: result,
    },
    {
      name: "a kind: ok beside any other member",
      code: 'type R = { kind: "ok"; v: 1 } | { kind: "invalid"; message: string };',
      errors: result,
    },
    {
      name: "an inline return-type union",
      code: "function f(): { ok: true } | { ok: false } { return { ok: false }; }",
      errors: result,
    },
    {
      name: "members named through same-file interfaces",
      code: "interface Pass { ok: true } interface Fail { ok: false } type R = Pass | Fail;",
      errors: result,
    },
    {
      name: "members named through exported same-file type literals",
      code: 'export type Ok = { kind: "ok" }; export type Bad = { kind: "bad" }; export type R = Ok | Bad;',
      errors: result,
    },
    {
      name: "a generic three-way union with kind: ok",
      code: 'type P<S> = { kind: "ok"; value: S } | { kind: "err" } | { kind: "malformed" };',
      errors: result,
    },
  ],
});
