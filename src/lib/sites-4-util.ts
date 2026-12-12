/**
 * Small helpers the `sites-4` scripts share. Each mirrors a Rust helper in hondana-core (`text.rs`,
 * `json.rs`, `parser.rs`, `util.rs`) so behaviour stays the same.
 */
import { errors, text, type ChapterInput, type Element, type ListFilter, type Tag } from "hondana";

// ---------------------------------------------------------------------------------------------
// Strings and URLs

/** `text::trim_spaces`: trims blanks but not line breaks. */
export function trimSpaces(s: string): string {
  return s.replace(/^[\t    -   　]+|[\t    -   　]+$/g, "");
}

/** `text::url_encode`: everything but `A-Z a-z 0-9 - . _ ~` is percent-encoded. */
export function urlEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/** `text::to_absolute_url`. */
export function toAbsoluteUrl(path: string, host: string): string {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https:${path}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

/** `net::host_of`: the host of an absolute URL, "" when there is none. */
export function hostOf(url: string): string {
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:]*)/.exec(url);
  return m?.[1]?.toLowerCase() ?? "";
}

/** `text::last_path_segment`. */
export function lastPathSegment(s: string): string {
  const trimmed = s.replace(/^\/+|\/+$/g, "");
  const i = trimmed.lastIndexOf("/");
  return i < 0 ? trimmed : trimmed.slice(i + 1);
}

/** `text::capitalized`: a letter after a non-letter (not an apostrophe) is upper-cased, the rest lower-cased. */
export function capitalized(s: string): string {
  let out = "";
  let prev: string | undefined;
  for (const c of s) {
    const startsWord = prev === undefined || !(/\p{L}/u.test(prev) || prev === "'" || prev === "’");
    out += startsWord ? c.toUpperCase() : c.toLowerCase();
    prev = c;
  }
  return out;
}

/** The shortest decimal that reads back as the same 32-bit float (what Rust prints for an `f32`). */
function f32ToString(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  for (let p = 1; p <= 9; p++) {
    const candidate = Number(n.toPrecision(p));
    if (Math.fround(candidate) === n) return String(candidate);
  }
  return String(n);
}

/** `text::format_number`: "12" for whole numbers, "12.5" otherwise (for an `f32` value). */
export function formatNumber(n: number): string {
  const f = Math.fround(n);
  if (Number.isFinite(f) && Number.isInteger(f) && Math.abs(f) < 1e15) return String(f);
  return f32ToString(f);
}

/** The path of a link as `text::link_parts` reads it: percent-decoded, no trailing slash (except the root). */
export function linkPath(link: string): string | null {
  if (link === "") return null;
  let rest = link;
  const scheme = /^[A-Za-z0-9+.-]*:\/\//.exec(link);
  if (scheme) {
    const after = link.slice(scheme[0].length);
    const end = after.search(/[/?#]/);
    rest = end < 0 ? "" : after.slice(end);
  }
  const cut = rest.search(/[?#]/);
  const raw = cut < 0 ? rest : rest.slice(0, cut);
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch (_) {
    path = raw;
  }
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path;
}

/** `json!(…).to_string()`: serde_json writes object keys in sorted order. */
export function sortedJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (isPlainObject(v)) {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) out[k] = sort(v[k]);
      return out;
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Orders strings by code point, as Rust's `str` ordering does. */
export function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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

// ---------------------------------------------------------------------------------------------
// JSON reads (`json.rs`)

/** An integer, or a number with no fractional part (`json::as_int`). */
export function asInt(v: unknown): number | undefined {
  return typeof v === "number" && Number.isInteger(v) && Math.abs(v) < 9.0e15 ? v : undefined;
}

export function intOf(v: unknown, key: string): number | undefined {
  return asInt(prop(v, key));
}

/** `obj[key]` when `v` is an object. */
export function prop(v: unknown, key: string): unknown {
  return isPlainObject(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : undefined;
}

/** Follows a path of object keys. */
export function at(v: unknown, path: string[]): unknown {
  let cur = v;
  for (const k of path) {
    cur = prop(cur, k);
    if (cur === undefined) return undefined;
  }
  return cur;
}

/** An array (empty when missing or not an array). */
export function arrOf(v: unknown, key: string): unknown[] {
  const x = prop(v, key);
  return Array.isArray(x) ? x : [];
}

/** The array's objects, empty unless every element is one (`json::objects`). */
export function objects(v: unknown): Record<string, unknown>[] {
  if (!Array.isArray(v)) return [];
  return v.every(isPlainObject) ? (v as Record<string, unknown>[]) : [];
}

/** `null` unless `v` is an array of strings only (`json::strings`). */
export function strings(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  return v.every((x) => typeof x === "string") ? (v as string[]) : null;
}

/** A non-empty string value. */
export function nonEmptyStr(v: unknown, key: string): string | undefined {
  const x = prop(v, key);
  return typeof x === "string" && x !== "" ? x : undefined;
}

// ---------------------------------------------------------------------------------------------
// HTML reads (`html.rs`: `attr_opt`, `text_opt`, …)

/** An attribute, null when missing or empty. */
export function attrOpt(el: Element | null | undefined, name: string): string | null {
  const v = el?.attr(name);
  return v ? v : null;
}

/** The element's text, null when empty. */
export function textOpt(el: Element | null | undefined): string | null {
  const v = el?.text();
  return v ? v : null;
}

export function ownTextOpt(el: Element | null | undefined): string | null {
  const v = el?.ownText();
  return v ? v : null;
}

// ---------------------------------------------------------------------------------------------
// Filters

/** `ListFilter::query_text`. */
export function queryText(filter: ListFilter): string | null {
  const q = filter.query?.trim();
  return q ? q : null;
}

// ---------------------------------------------------------------------------------------------
// Tags, chapters, pages

/** `SourceContext::link_tag`: the last path segment as the id, the link text as the title (neither empty). */
export function linkTag(a: Element): Tag | null {
  const key = text.lastPathSegment(a.attr("href"));
  if (key === "") return null;
  const title = textOpt(a);
  return title === null ? null : { id: key, title };
}

/**
 * `SourceContext::chapters_oldest_first`: rows listed newest first become chapters oldest first,
 * numbered by `number(url, name)` or else their position, an empty name becoming "<label> <position>".
 */
export function chaptersOldestFirst(
  rows: { url: string; name: string; date: number }[],
  label: string,
  number: (url: string, name: string) => number | null,
): ChapterInput[] {
  return [...rows].reverse().map((row, index) => {
    const position = index + 1;
    return {
      url: row.url,
      name: row.name === "" ? `${label} ${position}` : row.name,
      number: number(row.url, row.name) ?? position,
      uploadDate: row.date,
    };
  });
}

/** `SourceContext::require_pages`: the error built-in sources raise for a chapter with no images. */
export function noImages(chapterUrl: string, domain: string): Error {
  return errors.parse(`No images for ${toAbsoluteUrl(chapterUrl, domain)}`);
}

// ---------------------------------------------------------------------------------------------
// Errors and concurrency

/** The HTTP status of an error thrown by `http.*`, undefined for any other error. */
export function httpStatusOf(e: unknown): number | undefined {
  const wire = isPlainObject(e) || e instanceof Error ? (e as { __hondana?: { kind?: string; code?: number } }).__hondana : undefined;
  return wire?.kind === "httpStatus" ? wire.code : undefined;
}

export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Runs promises together and reports each outcome, in input order. */
export async function settleAll<T>(promises: Promise<T>[]): Promise<Settled<T>[]> {
  return Promise.all(
    promises.map((p) =>
      p.then(
        (value): Settled<T> => ({ ok: true, value }),
        (error): Settled<T> => ({ ok: false, error }),
      ),
    ),
  );
}

/** `util::join_all` for fallible work: results in input order; the first failure (in input order) is thrown. */
export async function joinAll<T>(promises: Promise<T>[]): Promise<T[]> {
  const out: T[] = [];
  for (const r of await settleAll(promises)) {
    if (!r.ok) throw r.error;
    out.push(r.value);
  }
  return out;
}

/** Like `settleAll`, at most `limit` at a time. `tasks` start only when their chunk does. */
export async function settleChunked<T>(tasks: (() => Promise<T>)[], limit: number): Promise<Settled<T>[]> {
  const out: Settled<T>[] = [];
  for (let i = 0; i < tasks.length; i += Math.max(1, limit)) {
    out.push(...(await settleAll(tasks.slice(i, i + Math.max(1, limit)).map((t) => t()))));
  }
  return out;
}
