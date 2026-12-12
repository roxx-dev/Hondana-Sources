/** Small Rust-parity helpers shared by the sites-3 group (text, JSON and element reads). */
import type { Element, ListFilter } from "hondana";
import { dates } from "hondana";
import { isObject } from "./json";

const UNRESERVED = /[A-Za-z0-9\-._~]/;

/** Percent-encodes everything but RFC 3986 unreserved characters (Rust `url_encode`). */
export function urlEncode(s: string): string {
  let out = "";
  for (const ch of s) {
    if (UNRESERVED.test(ch)) out += ch;
    else out += encodeURIComponent(ch).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  }
  return out;
}

/** Shortest decimal text of the f32 closest to `n` (Rust `f32` Display). */
function f32Text(n: number): string {
  const x = Math.fround(n);
  for (let p = 1; p <= 9; p++) {
    const s = String(Number(x.toPrecision(p)));
    if (Math.fround(Number(s)) === x) return s;
  }
  return String(x);
}

/** "12" for whole numbers, "12.5" otherwise (Rust `format_number` on an f32). */
export function formatNumber(n: number): string {
  const x = Math.fround(n);
  if (Number.isFinite(x) && Number.isInteger(x) && Math.abs(x) < 1e15) return String(x);
  return f32Text(x);
}

/** Keeps the first item for each key, in order. */
export function uniqueBy<T, K>(items: T[], key: (item: T) => K): T[] {
  const seen = new Set<K>();
  return items.filter((i) => {
    const k = key(i);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** The trimmed query when it isn't empty. */
export function queryText(filter: ListFilter): string | null {
  const q = filter.query?.trim();
  return q ? q : null;
}

/** `s` with its first character upper-cased. */
export function capitalizeFirst(s: string): string {
  const cs = Array.from(s);
  return cs.length === 0 ? "" : cs[0]!.toUpperCase() + cs.slice(1).join("");
}

/** Trims horizontal whitespace but not line breaks (Rust `trim_spaces`). */
export function trimSpaces(s: string): string {
  const blank = (c: string) => /\s/.test(c) && !"\n\r\u000B\u000C\u0085  ".includes(c);
  const cs = Array.from(s);
  let a = 0;
  let b = cs.length;
  while (a < b && blank(cs[a]!)) a++;
  while (b > a && blank(cs[b - 1]!)) b--;
  return cs.slice(a, b).join("");
}

/** `path` on `https://<host>`; absolute and scheme-relative URLs pass through (Rust `to_absolute_url`). */
export function toAbsoluteUrl(path: string, host: string): string {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return "https:" + path;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

/** The last path segment of `s` (slashes trimmed). */
export function lastPathSegment(s: string): string {
  const t = s.replace(/^\/+|\/+$/g, "");
  return t.slice(t.lastIndexOf("/") + 1);
}

/** An attribute only when present and non-empty (Rust `attr_opt`). */
export function attrOpt(el: Element, name: string): string | null {
  const v = el.attr(name);
  return v === "" ? null : v;
}

/** Text only when non-empty (Rust `text_opt`). */
export function textOpt(el: Element | null | undefined): string | null {
  if (!el) return null;
  const t = el.text();
  return t === "" ? null : t;
}

/** Own text only when non-empty (Rust `own_text_opt`). */
export function ownTextOpt(el: Element | null | undefined): string | null {
  if (!el) return null;
  const t = el.ownText();
  return t === "" ? null : t;
}

/** An integer, or a number with no fractional part (Rust `int_of`). */
export function intOf(v: unknown, key: string): number | undefined {
  const x = isObject(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : undefined;
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9.0e15 ? x : undefined;
}

/** The array's objects; empty unless every element is one (Rust `objects`). */
export function objects(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) && v.every(isObject) ? (v as Record<string, unknown>[]) : [];
}

/** The array's strings; null unless every element is a string (Rust `strings`). */
export function strings(v: unknown): string[] | null {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null;
}

/** Strict RFC 3339: with `fractional` the seconds must carry a fraction, without it they must not. */
export function iso8601(s: string, fractional: boolean): number {
  const hasFraction = s.slice(19, 20) === ".";
  if (hasFraction !== fractional) return 0;
  return dates.parseIso(s);
}

/**
 * The bracketed text from `open` (a `[` or `{`) through its match, `[]` and `{}` counted together.
 * Brackets inside strings quoted with one of `quotes` don't count; a backslash escapes the next
 * character (Rust `balanced_slice`).
 */
export function balancedSlice(s: string, open: number, quotes: string[]): string | null {
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;
  for (let i = open; i < s.length; i++) {
    const c = s[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (c === "\\") {
      escaped = true;
    } else if (quote !== null) {
      if (c === quote) quote = null;
    } else if (quotes.includes(c)) {
      quote = c;
    } else if (c === "[" || c === "{") {
      depth++;
    } else if (c === "]" || c === "}") {
      if (depth === 0) return null;
      depth--;
      if (depth === 0) return s.slice(open, i + 1);
    }
  }
  return null;
}

function percentDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** A link's percent-decoded path without a trailing slash (except the root); null only for "" (Rust `link_parts`). */
function linkPath(link: string): string | null {
  if (link === "") return null;
  let rest = link;
  const i = link.indexOf("://");
  if (i >= 0 && /^[A-Za-z0-9+\-.]*$/.test(link.slice(0, i))) {
    const after = link.slice(i + 3);
    const end = after.search(/[/?#]/);
    rest = end < 0 ? "" : after.slice(end);
  }
  const cut = rest.search(/[?#]/);
  let path = percentDecode(cut < 0 ? rest : rest.slice(0, cut));
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path;
}

/**
 * The link's percent-decoded path without a trailing slash, or the link itself when it has none
 * (null for an empty link). Stored ids hash it, so a domain move keeps titles (Rust `url_path`).
 */
export function urlPath(link: string | null | undefined): string | null {
  if (link === null || link === undefined || link === "") return null;
  const parsed = link.startsWith("//") ? linkPath(`https:${link}`) : linkPath(link);
  return parsed !== null && parsed !== "" ? parsed : link;
}

/** A trimmed, non-empty string value (Rust `text_of`). */
export function textOf(v: unknown, key: string): string | undefined {
  const x = isObject(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : undefined;
  if (typeof x !== "string") return undefined;
  const t = x.trim();
  return t === "" ? undefined : t;
}
