/**
 * Tests for `ownFields` (src/core/own-fields.ts): the copy every public
 * options parse makes first, so a field reads from the caller's own object and
 * never from a prototype.
 */
import { expect, test } from "vitest";
import { ownFields } from "./own-fields.js";
import { whilePolluted } from "../polluted-prototype.test-support.js";

class Inherited {
  get reason(): string {
    return "proto";
  }
}
class Given extends Inherited {
  readonly kind = "own";
}

test("keeps the own fields and drops the prototype", async () => {
  const copy = ownFields(new Given());
  // Guards: an inherited field is not a field of the copy.
  expect(copy.reason).toBeUndefined();
  expect(copy.kind).toBe("own");
  await whilePolluted("reason", "polluted", () => {
    // Guards: a polluted Object.prototype does not reach the copy either.
    expect(ownFields({})).not.toHaveProperty("reason");
  });
});

test("reads each getter once, so a later read cannot see another value", () => {
  let reads = 0;
  const copy = ownFields({
    get reason() {
      reads += 1;
      return `read ${String(reads)}`;
    },
  });
  // Guards: the value checked is the value used.
  expect([copy.reason, copy.reason]).toEqual(["read 1", "read 1"]);
});

test("passes a value that is not a field bag through unchanged", () => {
  const list = ["a"];
  // Guards: only plain objects are copied; the parse still judges the rest.
  expect(ownFields(list)).toBe(list);
  expect(ownFields(null)).toBeNull();
  expect(ownFields("x")).toBe("x");
});
