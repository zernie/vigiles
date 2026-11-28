/** `once` — the thunk runs its function on the first read only, and not before. */
import { describe, expect, it, vi } from "vitest";

import { once } from "./once.js";

describe("once", () => {
  it("is not run until read, then runs one time however often it is read", () => {
    const f = vi.fn(() => ({ walked: true }));
    const value = once(f);
    // Guards: building the thunk costs nothing.
    expect(f).toHaveBeenCalledTimes(0);
    const first = value();
    // Guards: a second read returns the first result and does not run it again.
    expect([value() === first, f.mock.calls.length]).toEqual([true, 1]);
  });

  it("an undefined result is kept too, not recomputed", () => {
    const f = vi.fn((): undefined => undefined);
    const value = once(f);
    value();
    value();
    expect(f).toHaveBeenCalledTimes(1);
  });
});
