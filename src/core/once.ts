/**
 * A value computed on its first read and never again — for a detector a scan
 * carries but only one rule reads. The scan hands the thunk over; the rule
 * calls it only when it is on, so a detector that costs a walk of the tree is
 * paid for by the run that asked for it, once.
 */

/** `f`, run on the first call only; every later call returns that first result. */
export function once<T>(f: () => T): () => T {
  // eslint-disable-next-line functional/prefer-immutable-types -- the one cell this helper exists to fill.
  const box: { value?: { readonly v: T } } = {};
  return () => {
    // eslint-disable-next-line functional/immutable-data -- the box above, private to this closure.
    box.value ??= { v: f() };
    return box.value.v;
  };
}
