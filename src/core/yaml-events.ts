/**
 * Where a js-yaml parse took the one shape js-yaml 4.3 began to load that a
 * harness's YAML parser refuses — a pure fold over the parser's own `open` and
 * `close` events, read by `loadYaml` in `core/frontmatter-read.ts`.
 */
import type { EventType } from "js-yaml";

/** One js-yaml parse event: a node opened or closed at a place in the parser's input. */
export interface ParseEvent {
  readonly type: EventType;
  readonly line: number;
  readonly position: number;
  /** The node's kind (`mapping`, `sequence`, `scalar`); meaningful on close only. */
  readonly kind: string | null;
  /** The text the parser reads (the block, BOM dropped): what `position` counts in. */
  readonly input: string;
}

/** A node still open while the events are folded. */
interface OpenNode {
  readonly line: number;
  readonly position: number;
  /** The open line of the sibling closed just before it in its parent (a value's key), or null. */
  readonly afterLine: number | null;
  /** Where its first child opened, or null. */
  readonly first: { readonly line: number; readonly position: number } | null;
  /** The open line of its last closed child, or null. */
  readonly lastLine: number | null;
}

interface EventFold {
  readonly open: readonly OpenNode[];
  readonly refusedLine: number | null;
}

const NO_NODES: EventFold = { open: [], refusedLine: null };

/**
 * The 0-based line of the first block mapping that opens on the line of the
 * key it is the value of (`d: &x a: b`; without the property js-yaml refuses
 * it itself), or null when the parse holds none.
 */
export function valueLineMappingLine(
  events: readonly ParseEvent[],
): number | null {
  return events.reduce(foldEvent, NO_NODES).refusedLine;
}

function foldEvent(fold: EventFold, event: ParseEvent): EventFold {
  return event.type === "open" ? openNode(fold, event) : closeNode(fold, event);
}

function openNode(fold: EventFold, event: ParseEvent): EventFold {
  const node: OpenNode = {
    line: event.line,
    position: event.position,
    afterLine: fold.open.at(-1)?.lastLine ?? null,
    first: null,
    lastLine: null,
  };
  return { ...fold, open: [...fold.open, node] };
}

/** Pop the node, tell its parent a child closed, and keep the first refusal. */
function closeNode(fold: EventFold, event: ParseEvent): EventFold {
  const node = fold.open.at(-1);
  if (node === undefined) return fold;
  const rest = fold.open.slice(0, -1);
  const parent = rest.at(-1);
  const open =
    parent === undefined
      ? rest
      : [...rest.slice(0, -1), childClosed(parent, node)];
  const refused = isValueLineMapping(node, event) ? node.line : null;
  return { open, refusedLine: fold.refusedLine ?? refused };
}

function childClosed(parent: OpenNode, child: OpenNode): OpenNode {
  return {
    ...parent,
    first: parent.first ?? { line: child.line, position: child.position },
    lastLine: child.line,
  };
}

/**
 * A block mapping whose first key opens on the line of the key it is the value
 * of, with nothing but blanks before that first key (a `{` would make it flow).
 */
function isValueLineMapping(node: OpenNode, event: ParseEvent): boolean {
  return (
    event.kind === "mapping" &&
    node.afterLine === node.line &&
    node.first?.line === node.line &&
    onlyBlanks(event.input.slice(node.position, node.first.position))
  );
}

/** YAML's separation blanks are the space and the tab, nothing else. */
const onlyBlanks = (text: string): boolean =>
  text.replaceAll(" ", "").replaceAll("\t", "") === "";
