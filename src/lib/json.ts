/** Plain-JSON helpers. Mirrors the `serde_json` accessors the Rust engines used. */

export type JsonObject = { [key: string]: unknown };

/** A JSON object (not null, not an array). */
export function isObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** `obj[key]` when it is an own property of an object, else undefined. */
export function get(v: unknown, key: string): unknown {
  return isObject(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : undefined;
}

/** A string value (empty allowed), else undefined. */
export function strOf(v: unknown, key: string): string | undefined {
  const x = get(v, key);
  return typeof x === "string" ? x : undefined;
}

/** A finite-or-not number value, else undefined. */
export function numOf(v: unknown, key: string): number | undefined {
  const x = get(v, key);
  return typeof x === "number" ? x : undefined;
}

const FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const INT = /^[+-]?\d+$/;

/** Strict float parse like Rust's `str::parse::<f32>()` (no whitespace, no trailing junk), rounded to f32. */
export function parseF32(s: string): number | undefined {
  return FLOAT.test(s) ? Math.fround(Number(s)) : undefined;
}

/** Strict integer parse like Rust's `str::parse::<i32>()`. */
export function parseInt32(s: string): number | undefined {
  if (!INT.test(s)) return undefined;
  const n = Number(s);
  return n >= -2147483648 && n <= 2147483647 ? n : undefined;
}
