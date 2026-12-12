/** Plain-JSON helpers: typed, missing-safe reads from parsed API responses. */
import { crypto } from "hondana";

export type JsonObject = { [key: string]: unknown };

/** A JSON object (not null, not an array). */
export function isObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** `obj[key]` when it is an own property of an object, else undefined. */
export function get(v: unknown, key: string): unknown {
  return isObject(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : undefined;
}

/** Follows a path of object keys. */
export function at(v: unknown, path: string[]): unknown {
  let cur = v;
  for (const k of path) {
    cur = get(cur, k);
    if (cur === undefined) return undefined;
  }
  return cur;
}

/** A string value (empty allowed), else undefined. */
export function strOf(v: unknown, key: string): string | undefined {
  const x = get(v, key);
  return typeof x === "string" ? x : undefined;
}

/** A non-empty string value. */
export function nonEmptyStr(v: unknown, key: string): string | undefined {
  const x = get(v, key);
  return typeof x === "string" && x !== "" ? x : undefined;
}

/** A trimmed, non-empty string value (`json::text_of`). */
export function trimmedStr(v: unknown, key: string): string | undefined {
  const x = get(v, key);
  if (typeof x !== "string") return undefined;
  const t = x.trim();
  return t === "" ? undefined : t;
}

/** A number value of any kind, else undefined. */
export function numOf(v: unknown, key: string): number | undefined {
  const x = get(v, key);
  return typeof x === "number" ? x : undefined;
}

/** A JSON number that is whole (an integer, or a float with no fraction); with no `key`, `v` itself is the value. */
export function intOf(v: unknown, key?: string): number | undefined {
  const x = key === undefined ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9.0e15 ? x : undefined;
}

/**
 * An `id` key for `MangaInput`/`ChapterInput`/`PageInput` that is a number the site gave: the record's id
 * itself (the Rust `int_of(..)` ids). Undefined when `n` is absent, negative or not a safe integer, so
 * the record falls back to the id derived from its url.
 */
export function idKey(n: number | undefined): number | undefined {
  return n !== undefined && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

/** A JSON boolean. */
export function boolOf(v: unknown, key: string): boolean | undefined {
  const x = get(v, key);
  return typeof x === "boolean" ? x : undefined;
}

/** An array's elements when it is an array, else []. */
export function arrOf(v: unknown, key: string): unknown[] {
  const x = get(v, key);
  return Array.isArray(x) ? x : [];
}

/** The array's objects: [] unless `v` is an array of objects only (`json::objects`). */
export function objects(v: unknown): JsonObject[] {
  return Array.isArray(v) && v.every(isObject) ? (v as JsonObject[]) : [];
}

/** The array's strings; undefined unless `v` is an array of strings only (`json::strings`). */
export function strings(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x): x is string => typeof x === "string") ? v : undefined;
}

/** `json!(…).to_string()`: serde_json writes object keys in sorted order. */
export function sortedJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (isObject(v)) {
      const out: JsonObject = {};
      for (const k of Object.keys(v).sort()) out[k] = sort(v[k]);
      return out;
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

/** Parses JSON bytes; null when they aren't JSON. */
export function parseJsonBytes(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(crypto.utf8Decode(bytes)) as unknown;
  } catch {
    return null;
  }
}
