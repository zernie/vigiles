/**
 * Test support: run a check while every plain object inherits one field from
 * a polluted `Object.prototype`, the attack a door must not read as the
 * caller's own answer. The field is removed afterwards, also when the check
 * throws.
 */

/** Run `check` while `Object.prototype[key]` is `value`, then delete it. */
export async function whilePolluted<T>(
  key: string,
  value: unknown,
  check: () => T | Promise<T>,
): Promise<T> {
  Object.defineProperty(Object.prototype, key, {
    value,
    configurable: true,
    enumerable: true,
    writable: true,
  });
  try {
    return await check();
  } finally {
    Reflect.deleteProperty(Object.prototype, key);
  }
}
