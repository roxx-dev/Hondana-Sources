/** Small helpers shared by the `engines-b` scripts; each mirrors a Rust helper of the same meaning. */

import { crypto, type Element, type Tag } from "hondana";

// ---- strings ----

/** Horizontal whitespace only: line breaks are kept (Rust `text::trim_spaces`). */
export function trimSpaces(s: string): string {
  return s.replace(/^[\t    -   　]+/, "").replace(/[\t    -   　]+$/, "");
}

/** Percent-encodes everything but RFC 3986 unreserved characters (Rust `text::url_encode`). */
export function urlEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/** `https://<host>/path`; absolute and scheme-relative URLs pass through (Rust `text::to_absolute_url`). */
export function toAbsoluteUrl(path: string, host: string): string {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https:${path}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

/** First item per key, in order. */
export function uniqueBy<T, K>(items: T[], key: (item: T) => K): T[] {
  const seen = new Set<K>();
  const out: T[] = [];
  for (const item of items) {
    const k = key(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

/** `Some(s)` only when non-empty. */
export function nonEmpty(s: string | null | undefined): string | undefined {
  return s === null || s === undefined || s === "" ? undefined : s;
}

const FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const INT = /^[+-]?\d+$/;

/** Strict float parse (Rust `str::parse::<f64>`, minus inf/nan). */
export function parseF64(s: string): number | undefined {
  return FLOAT.test(s) ? Number(s) : undefined;
}

/** Strict integer parse (Rust `str::parse::<i64>`); undefined beyond the safe integer range. */
export function parseInt64(s: string): number | undefined {
  if (!INT.test(s)) return undefined;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** A number as Rust prints an `f32` (shortest text that reads back to the same f32). */
export function formatF32(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const f = Math.fround(n);
  for (let p = 1; p <= 9; p++) {
    const s = String(Number(f.toPrecision(p)));
    if (Math.fround(Number(s)) === f) return s;
  }
  return String(f);
}

/**
 * The id hash the runtime derives from a URL (Java `String.hashCode` widened to 64 bits over
 * Unicode scalars). Only for a URL the Rust code built from it.
 */
export function generateUid(s: string): number {
  let hash = BigInt(0);
  const m = BigInt(31);
  for (const c of s) hash = BigInt.asIntN(64, hash * m + BigInt(c.codePointAt(0) ?? 0));
  return Number(hash === BigInt(0) ? BigInt(-1) : hash);
}

// ---- DOM ----

/** Element text, or undefined when empty (`El::text_opt`). */
export function textOpt(el: Element | null | undefined): string | undefined {
  if (!el) return undefined;
  const t = el.text();
  return t === "" ? undefined : t;
}

/** Own text, or undefined when empty (`El::own_text_opt`). */
export function ownTextOpt(el: Element | null | undefined): string | undefined {
  if (!el) return undefined;
  const t = el.ownText();
  return t === "" ? undefined : t;
}

/** Attribute value, or undefined when missing or empty (`El::attr_opt`). */
export function attrOpt(el: Element | null | undefined, name: string): string | undefined {
  if (!el) return undefined;
  const v = el.attr(name);
  return v === "" ? undefined : v;
}

// ---- tags ----

export function tag(id: string, title: string): Tag {
  return { id, title };
}

// ---- errors ----

/** The HTTP status code carried by an error thrown from `http.*`, when it is a status error. */
export function httpStatusOf(error: unknown): number | undefined {
  const wire = (error as { __hondana?: { kind?: string; code?: number } } | null)?.__hondana;
  return wire?.kind === "httpStatus" && typeof wire.code === "number" ? wire.code : undefined;
}

/** UTF-8 decode that fails (null) on invalid input; `crypto.utf8Decode` is lossy and marks it with U+FFFD. */
export function utf8DecodeStrict(bytes: Uint8Array): string | null {
  const s = crypto.utf8Decode(bytes);
  return s.includes("�") ? null : s;
}
