/**
 * The first step of every parse of a public options object: copy its OWN
 * enumerable fields into an object with no prototype. A field a prototype
 * carries (`Object.create({ reason })`, a class default, a polluted
 * `Object.prototype.reason`) is not the caller's answer, and after the copy it
 * cannot be read as one: a read of a missing field on the copy is `undefined`,
 * never a value inherited from somewhere else. Pure.
 */

/** A value whose fields a parse reads: an object that is not an array. */
function isFieldBag(v: unknown): v is object {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * `raw`'s own enumerable fields, each read once, in a prototype-less object;
 * or `raw` itself when it is not an object with fields (a primitive, `null`,
 * an array), for the schema after it to refuse. Every door that reads an
 * opt-out (`sandbox`, `unconfinedBattery`, an eval's `env` and
 * `unconfinedSh`) goes through it.
 */
export function ownFields<T>(raw: T): T {
  if (!isFieldBag(raw)) return raw;
  // Each getter runs once here, so a later read cannot see another value.
  const snapshot = Object.fromEntries(Object.entries(raw));
  const fields = Object.getOwnPropertyDescriptors(snapshot);
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the same own fields as `raw`, without its prototype.
  return Object.create(null, fields) as T;
}
