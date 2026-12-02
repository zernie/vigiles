/**
 * What a standalone MCP config file (`.mcp.json`) says about servers (#742).
 *
 * "No file", "a file that does not parse" and "a file with no `mcpServers`" are
 * different facts, so they are different cases instead of one `{}`: a `{}` made
 * a broken `.mcp.json` read as "no servers declared", and every check downstream
 * either passed silently or blamed a server for not being declared. Pure: the
 * caller hands in what reading the file gave and the syntax its harness reads
 * the file in (the layout's `mcpFileSyntax`).
 *
 * Only a file its harness reads as strict JSON can be called malformed. A JSONC
 * file (comments, trailing commas) that strict JSON cannot read is `unjudged`:
 * vigiles has no JSONC reader on this path, and calling a valid file broken is
 * worse than not reading it.
 */
import * as Result from "effect/Result";
import { z } from "zod";
import type { ReadOutcome } from "./file-view.js";
import type { PluginLayout } from "./layout.js";

/** How a harness reads its MCP config file: the layout's own field. */
export type McpFileSyntax = NonNullable<PluginLayout["mcpFileSyntax"]>;

/** What an MCP config file says about servers, one case per distinct fact. */
export type McpServersFile =
  | { readonly kind: "absent" }
  /** Cannot be read, or is strict JSON that does not parse or has the wrong shape. */
  | { readonly kind: "malformed"; readonly reason: string }
  /** A JSONC file strict JSON cannot read: not judged, no servers read. */
  | { readonly kind: "unjudged"; readonly reason: string }
  | { readonly kind: "no-servers" }
  | {
      readonly kind: "servers";
      readonly servers: Readonly<Record<string, unknown>>;
    };

// Only the part vigiles reads is checked; every other key passes through.
const McpJson = z.looseObject({
  mcpServers: z.record(z.string(), z.unknown()).optional(),
});

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

// eslint-disable-next-line functional/prefer-immutable-types -- effect/Result is a library class instance; its shape is not ours to freeze.
function parseJson(text: string): Result.Result<unknown, string> {
  try {
    const value: unknown = JSON.parse(text);
    return Result.succeed(value);
  } catch (e) {
    return Result.fail(messageOf(e));
  }
}

// A leading byte order mark is stripped: no reader is known to reject one, so
// it is not called malformed (a miss toward silence, never a false finding).
const BOM = "\uFEFF";
const withoutBom = (text: string): string =>
  text.startsWith(BOM) ? text.slice(BOM.length) : text;

/** The servers in parsed JSON, or why the shape is wrong. */
// eslint-disable-next-line functional/prefer-immutable-types -- effect/Result, as above.
function serversOf(value: unknown): Result.Result<McpServersFile, string> {
  const parsed = McpJson.safeParse(value);
  if (!parsed.success) {
    // One line: the prettified issue list spans several.
    return Result.fail(z.prettifyError(parsed.error).split("\n").join(" "));
  }
  const { mcpServers } = parsed.data;
  return Result.succeed(
    mcpServers === undefined
      ? { kind: "no-servers" }
      : { kind: "servers", servers: mcpServers },
  );
}

function configOfText(text: string, syntax: McpFileSyntax): McpServersFile {
  const got = Result.flatMap(parseJson(withoutBom(text)), serversOf);
  if (Result.isSuccess(got)) return got.success;
  return syntax === "json"
    ? { kind: "malformed", reason: got.failure }
    : { kind: "unjudged", reason: got.failure };
}

/** What reading an MCP config file gave, as servers. */
export function mcpServersFileOf(
  read: ReadOutcome,
  syntax: McpFileSyntax,
): McpServersFile {
  switch (read.kind) {
    case "missing":
      return { kind: "absent" };
    case "not-a-file":
      return { kind: "malformed", reason: "not a file" };
    case "unreadable":
      return { kind: "malformed", reason: `could not read (${read.code})` };
    case "text":
      return configOfText(read.text, syntax);
  }
}

/** The servers a config file declares; empty unless it is `servers`. */
export function serversIn(
  file: McpServersFile,
): Readonly<Record<string, unknown>> {
  return file.kind === "servers" ? file.servers : {};
}

/** The one message for a config file that does not parse, shared by every surface. */
export function malformedConfigMessage(file: string, reason: string): string {
  return `${file} does not parse (${reason}): its MCP servers were not read.`;
}
