/** Small helpers shared by the keyoapp, mangabox, mangareader, iken, ezmanhwa and pornhwa engines. */

/** Keeps the first item for each key, in order. */
export function uniqueBy<T, K>(items: T[], key: (item: T) => K): T[] {
  const seen = new Set<K>();
  const out: T[] = [];
  for (const item of items) {
    const k = key(item);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(item);
    }
  }
  return out;
}

/** Percent-encodes all but RFC 3986 unreserved characters (`encodeURIComponent` also leaves `!'()*`). */
export function urlEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/** Trims horizontal whitespace (spaces, tabs and other Unicode blanks), but not line breaks. */
export function trimSpaces(s: string): string {
  const isBreak = (c: string) => "\n\r\u000B\u000C\u0085  ".includes(c);
  const isBlank = (c: string) => /\s/.test(c) && !isBreak(c);
  let start = 0;
  let end = s.length;
  while (start < end && isBlank(s.charAt(start))) start++;
  while (end > start && isBlank(s.charAt(end - 1))) end--;
  return s.slice(start, end);
}

/** `s` with every `needle` replaced (no regex, no `replaceAll`). */
export function replaceAll(s: string, needle: string, by: string): string {
  return s.split(needle).join(by);
}

/** "Jan 2nd, 2024" -> "Jan 2, 2024". */
export function removeOrdinalSuffixes(s: string): string {
  return s.replace(/(\d+)(st|nd|rd|th)/gi, "$1");
}

/** `s` or undefined when empty. */
export function nonEmpty(s: string | null | undefined): string | undefined {
  return s === undefined || s === null || s === "" ? undefined : s;
}

/** Text after the last `sep` (the whole string without one). */
export function afterLast(s: string, sep: string): string {
  const i = s.lastIndexOf(sep);
  return i < 0 ? s : s.slice(i + sep.length);
}

/** Number of Unicode code points. */
export function charCount(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

/** The first path segment after `prefix` ("/read/<slug>/..." -> slug); undefined when `prefix` is absent. */
export function slugAfter(href: string, prefix: string): string | undefined {
  const at = href.indexOf(prefix);
  if (at < 0) return undefined;
  const rest = href.slice(at + prefix.length).replace(/^\/+|\/+$/g, "");
  return rest.split("/")[0];
}

/** `…/series/<slug>/…` -> slug (after the last `/series/`); "" when there is none. */
export function seriesSlugIn(url: string): string {
  const parts = url.split("/series/");
  return (parts[parts.length - 1] ?? "").split("/")[0] ?? "";
}

/** `…/series/<series>/<chapter>` -> its two slugs, from the last three non-empty path segments. */
export function seriesChapterSlugs(url: string): [string, string] | undefined {
  const parts = url.split("/").filter((p) => p !== "");
  const n = parts.length;
  if (n >= 3 && parts[n - 3] === "series") return [parts[n - 2] as string, parts[n - 1] as string];
  return undefined;
}

/**
 * The bracketed text from `open` (a `[` or `{`) through its match, `[]` and `{}` counted together.
 * Brackets inside strings quoted with one of `quotes` don't count; a backslash escapes the next character.
 */
export function balancedSlice(s: string, open: number, quotes: string[]): string | undefined {
  let depth = 0;
  let quote: string | undefined;
  let escaped = false;
  for (let i = open; i < s.length; i++) {
    const c = s.charAt(i);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (c === "\\") {
      escaped = true;
      continue;
    }
    if (quote !== undefined) {
      if (c === quote) quote = undefined;
      continue;
    }
    if (quotes.includes(c)) {
      quote = c;
      continue;
    }
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") {
      if (depth === 0) return undefined;
      depth--;
      if (depth === 0) return s.slice(open, i + 1);
    }
  }
  return undefined;
}

/** The shortest decimal text that reads back as the same 32-bit float ("12", "12.5", "0.1"). */
export function formatNumber(n: number): string {
  const v = Math.fround(n);
  if (!Number.isFinite(v)) return String(v);
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
  for (let p = 1; p <= 9; p++) {
    const s = String(Number(v.toPrecision(p)));
    if (Math.fround(Number(s)) === v) return s;
  }
  return String(v);
}

/** The error kind the runtime attached to an error thrown by `http.*` or `errors.*` ("httpStatus", "unsupported"…). */
export function errorKind(e: unknown): string | undefined {
  const wire = (e as { __hondana?: { kind?: unknown } } | null)?.__hondana;
  return typeof wire?.kind === "string" ? wire.kind : undefined;
}

/** True for an `http.*` error that is a non-2xx answer with exactly this status code. */
export function isHttpStatus(e: unknown, code: number): boolean {
  const wire = (e as { __hondana?: { kind?: unknown; code?: unknown } } | null)?.__hondana;
  return wire?.kind === "httpStatus" && wire.code === code;
}

/** Runs `fn` over `items` at most `limit` at a time; results in input order. */
export async function chunked<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += Math.max(1, limit)) {
    out.push(...(await Promise.all(items.slice(i, i + Math.max(1, limit)).map(fn))));
  }
  return out;
}
