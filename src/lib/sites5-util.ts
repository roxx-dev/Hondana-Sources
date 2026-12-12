/** Helpers the `sites-5` ports share: ports of the small Rust helpers (`text.rs`, `json.rs`, `dates.rs`) the originals call. */
import { crypto, dates, html, http, text, type Document, type ListFilter, type Tag } from "hondana";
import { get, isObject, type JsonObject } from "./json";

// ----------------------------------------------------------------------------------------------
// Strings and URLs

/** `filter.query` trimmed; undefined when empty. */
export function queryText(filter: ListFilter): string | undefined {
  const q = filter.query?.trim();
  return q ? q : undefined;
}

/** Trims horizontal whitespace only (not line breaks), like Rust's `trim_spaces`. */
export function trimSpaces(s: string): string {
  return s.replace(/^[^\S\n\r\v\f\u0085\u2028\u2029]+|[^\S\n\r\v\f\u0085\u2028\u2029]+$/g, "");
}

/** `trimSpaces` of an optional query/author, undefined when empty. */
export function spaced(s: string | null | undefined): string | undefined {
  const t = s == null ? "" : trimSpaces(s);
  return t === "" ? undefined : t;
}

/** Percent-encodes everything but RFC 3986 unreserved characters. */
export function urlEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/** Keeps the first item for each key, in order. */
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

/** Resolves `path` against `https://<host>`; absolute and scheme-relative URLs pass through. */
export function toAbsoluteUrl(path: string, host: string): string {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

/** Percent-decodes `s` as UTF-8, replacing invalid sequences. */
function percentDecode(s: string): string {
  if (!s.includes("%")) return s;
  const bytes: number[] = [];
  for (let i = 0; i < s.length; ) {
    const hex = s.charAt(i) === "%" ? s.slice(i + 1, i + 3) : "";
    if (/^[0-9a-fA-F]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 3;
    } else {
      const cp = s.codePointAt(i) ?? 0;
      const ch = String.fromCodePoint(cp);
      for (const b of crypto.utf8Encode(ch)) bytes.push(b);
      i += ch.length;
    }
  }
  return crypto.utf8Decode(Uint8Array.from(bytes));
}

/** A link's host and path; the path is percent-decoded and loses a trailing slash (except the root). */
export function linkParts(link: string): { host: string | null; path: string } | null {
  if (link === "") return null;
  let host: string | null = null;
  let rest = link;
  const i = link.indexOf("://");
  if (i >= 0 && /^[A-Za-z0-9+\-.]*$/.test(link.slice(0, i))) {
    const after = link.slice(i + 3);
    const cut = after.search(/[/?#]/);
    const end = cut < 0 ? after.length : cut;
    const authority = after.slice(0, end);
    const h = (authority.split("@").pop() ?? "").split(":")[0] ?? "";
    host = h === "" ? null : h;
    rest = after.slice(end);
  }
  const q = rest.search(/[?#]/);
  let path = percentDecode(q < 0 ? rest : rest.slice(0, q));
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return { host, path };
}

/** The link's decoded path without a trailing slash, or the link itself when it has none. */
export function urlPath(link: string | null | undefined): string | undefined {
  if (!link) return undefined;
  const parsed = link.startsWith("//") ? linkParts(`https://${link.slice(2)}`) : linkParts(link);
  return parsed && parsed.path !== "" ? parsed.path : link;
}

/** An absolute link's path; relative links as they are. Undefined for an empty link or an empty path. */
export function pathIfAbsolute(url: string): string | undefined {
  if (url === "") return undefined;
  const parsed = linkParts(url);
  if (parsed && parsed.host !== null) return parsed.path === "" ? undefined : parsed.path;
  return url;
}

/** The last non-empty `/`-separated segment ("" when none). */
export function lastSegment(path: string): string {
  const parts = path.split("/").filter((s) => s !== "");
  return parts[parts.length - 1] ?? "";
}

/** `html.parse` of a fetched page with the requested URL as its base (what `Html::parse(&body, &url)` did). */
export async function fetchDoc(url: string, headers?: Record<string, string>): Promise<Document> {
  return html.parse(await http.getText(url, headers), url);
}

/** A genre-style link: the last path segment as the id and the link text as the title (neither empty). */
export function linkTag(a: { attr(name: string): string; text(): string }): Tag | null {
  const key = text.lastPathSegment(a.attr("href"));
  if (key === "") return null;
  const title = a.text();
  return title === "" ? null : { id: key, title };
}

// ----------------------------------------------------------------------------------------------
// Numbers

/** The number Rust's `{n}` prints for an f32 that went through `Math.fround`: "12", "12.5", never "12.500000190734863". */
export function formatNumber(n: number): string {
  if (Number.isFinite(n) && Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  for (let p = 1; p <= 9; p++) {
    const candidate = Number(n.toPrecision(p));
    if (Math.fround(candidate) === n) return String(candidate);
  }
  return String(n);
}

/** "12" for whole numbers, "12.5" otherwise (an f64). */
export function formatNumberF64(n: number): string {
  if (Number.isFinite(n) && Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  return String(n);
}

const FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const INT64 = /^[+-]?\d+$/;

/** Strict f64 parse (no whitespace, no trailing junk). */
export function parseF64(s: string): number | undefined {
  return FLOAT.test(s) ? Number(s) : undefined;
}

/** Strict integer parse (no whitespace, no trailing junk). */
export function parseInt64(s: string): number | undefined {
  return INT64.test(s) ? Number(s) : undefined;
}

/** A JSON number that is whole (an integer, or a float with no fraction). */
export function intOf(v: unknown, key?: string): number | undefined {
  const x = key === undefined ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9.0e15 ? x : undefined;
}

/** A JSON number of any kind. */
export function floatOf(v: unknown, key: string): number | undefined {
  const x = get(v, key);
  return typeof x === "number" ? x : undefined;
}

/** A JSON boolean. */
export function boolOf(v: unknown, key: string): boolean | undefined {
  const x = get(v, key);
  return typeof x === "boolean" ? x : undefined;
}

/** A non-empty string value. */
export function nonEmptyStr(v: unknown, key: string): string | undefined {
  const x = get(v, key);
  return typeof x === "string" && x !== "" ? x : undefined;
}

/** A trimmed, non-empty string value. */
export function trimmedStr(v: unknown, key: string): string | undefined {
  const x = get(v, key);
  if (typeof x !== "string") return undefined;
  const t = x.trim();
  return t === "" ? undefined : t;
}

/** An array's elements when it is an array, else []. */
export function arrOf(v: unknown, key: string): unknown[] {
  const x = get(v, key);
  return Array.isArray(x) ? x : [];
}

/** The array's objects: [] unless `v` is an array of objects only. */
export function objects(v: unknown): JsonObject[] {
  return Array.isArray(v) && v.every(isObject) ? (v as JsonObject[]) : [];
}

/** The array's strings; undefined unless `v` is an array of strings only. */
export function strings(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x): x is string => typeof x === "string") ? v : undefined;
}

// ----------------------------------------------------------------------------------------------
// Dates

/** Strict RFC 3339 with fractional seconds ("2024-01-02T03:04:05.678Z"); 0 otherwise. */
export function iso8601Fractional(s: string | null | undefined): number {
  if (!s || s.charAt(19) !== "." || !/(Z|[+-]\d{2}:\d{2})$/i.test(s)) return 0;
  return dates.parseIso(s);
}

const ENGLISH_UNITS: [string, "year" | "month" | "week" | "day" | "hour" | "minute" | "second"][] = [
  ["year", "year"],
  ["yr", "year"],
  ["mth", "month"],
  ["month", "month"],
  ["week", "week"],
  ["wk", "week"],
  ["day", "day"],
  ["hour", "hour"],
  ["hr", "hour"],
  ["min", "minute"],
  ["sec", "second"],
];

const UNIT_MS = { second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000 };

/** `months` before now in local time; the day of month is clamped like chrono's `checked_sub_months`. */
function monthsAgo(months: number): number {
  const now = new Date();
  const total = now.getFullYear() * 12 + now.getMonth() - months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const day = Math.min(now.getDate(), new Date(year, month + 1, 0).getDate());
  return new Date(year, month, day, now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds()).getTime();
}

/** Plain-English "3 days ago" / "2 hrs ago" (needs "ago", a number and a known unit); 0 otherwise. */
export function parseRelativeEnglish(input: string | null | undefined): number {
  if (!input) return 0;
  const t = input.toLowerCase();
  if (!t.includes("ago")) return 0;
  const digits = /\d+/.exec(t);
  if (!digits) return 0;
  const n = Number(digits[0]);
  if (!Number.isSafeInteger(n) || n > 1e9) return 0;
  const unit = ENGLISH_UNITS.find(([word]) => t.includes(word))?.[1];
  if (unit === undefined) return 0;
  if (unit === "month") return monthsAgo(n);
  if (unit === "year") return monthsAgo(n * 12);
  return Date.now() - n * UNIT_MS[unit];
}

// ----------------------------------------------------------------------------------------------
// Chapters

export interface ChapterRow {
  url: string;
  name: string;
  date: number;
}

/**
 * Chapter rows listed newest first, as chapters oldest first: numbered by `number(url, name)` or else
 * their position, an empty name becoming "<label> <position>".
 */
export function chaptersOldestFirst(
  rows: ChapterRow[],
  label: string,
  number: (url: string, name: string) => number | null | undefined,
) {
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

// ----------------------------------------------------------------------------------------------
// Errors and encodings

/** The HTTP status of an error `http.*` raised for a non-2xx response; undefined for any other error. */
export function httpStatusOf(e: unknown): number | undefined {
  const wire = (e as { __hondana?: { kind?: string; code?: number } } | null | undefined)?.__hondana;
  return wire?.kind === "httpStatus" ? wire.code : undefined;
}

/** Padded standard base64 only (no whitespace, no missing padding), like Rust's strict decoder. */
export function strictBase64Decode(s: string): Uint8Array | null {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s)) return null;
  return crypto.base64Decode(s);
}

/** Parses JSON bytes; null when they aren't JSON. */
export function parseJsonBytes(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(crypto.utf8Decode(bytes)) as unknown;
  } catch {
    return null;
  }
}
