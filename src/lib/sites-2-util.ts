/** Small helpers ported from the Rust runtime's `text`/`dates`/`util` modules (used by the sites-2 scripts). */

/** Percent-encodes everything but RFC 3986 unreserved characters (`A-Za-z0-9-._~`). */
export function urlEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/** `path` on `https://<host>`; absolute and scheme-relative URLs pass through. */
export function toAbsoluteUrl(path: string, host: string): string {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https:${path}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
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

const KEEP_BREAKS = new Set(["\n", "\r", "\u000B", "\u000C", "\u0085", " ", " "]);
const isBlank = (c: string) => /\s/.test(c) && !KEEP_BREAKS.has(c);

/** Trims horizontal whitespace (spaces, tabs, other Unicode blanks) but not line breaks. */
export function trimSpaces(s: string): string {
  const chars = [...s];
  let start = 0;
  let end = chars.length;
  while (start < end && isBlank(chars[start]!)) start++;
  while (end > start && isBlank(chars[end - 1]!)) end--;
  return chars.slice(start, end).join("");
}

/** `trim()` of the string, `undefined` when that is empty. */
export function trimNonEmpty(s: string | null | undefined): string | undefined {
  const t = s?.trim() ?? "";
  return t === "" ? undefined : t;
}

/** A non-empty string, else undefined. */
export function nonEmpty(s: string | null | undefined): string | undefined {
  return s === null || s === undefined || s === "" ? undefined : s;
}

/** The last path segment, ignoring leading and trailing slashes. */
export function lastPathSegment(s: string): string {
  const trimmed = s.replace(/^\/+|\/+$/g, "");
  const i = trimmed.lastIndexOf("/");
  return i < 0 ? trimmed : trimmed.slice(i + 1);
}

/** Percent-decoding that never throws: a malformed escape is kept as it is. */
function percentDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s.replace(/(?:%[0-9a-fA-F]{2})+/g, (m) => {
      try {
        return decodeURIComponent(m);
      } catch {
        return m;
      }
    });
  }
}

/** The link's percent-decoded path without a trailing slash (`link_parts`). */
function linkPath(link: string): string {
  let rest = link;
  const i = link.indexOf("://");
  if (i >= 0 && /^[A-Za-z0-9+\-.]*$/.test(link.slice(0, i))) {
    const after = link.slice(i + 3);
    const end = after.search(/[/?#]/);
    rest = end < 0 ? "" : after.slice(end);
  }
  const cut = rest.search(/[?#]/);
  const raw = cut < 0 ? rest : rest.slice(0, cut);
  let path = percentDecode(raw);
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path;
}

/**
 * The link's percent-decoded path without a trailing slash, or the link itself when it has none
 * (`undefined` for an empty link). Stored ids hash it, so a domain move keeps titles.
 */
export function urlPath(link: string | null | undefined): string | undefined {
  if (link === null || link === undefined || link === "") return undefined;
  const path = link.startsWith("//") ? linkPath(`https:${link}`) : linkPath(link);
  return path === "" ? link : path;
}

/** Shortest decimal text that reads back as the same 32-bit float, without an exponent. */
function shortestF32(n: number): string {
  let s = String(n);
  for (let p = 1; p <= 9; p++) {
    const candidate = n.toPrecision(p);
    if (Math.fround(Number(candidate)) === n) {
      s = String(Number(candidate));
      break;
    }
  }
  if (!/e/i.test(s)) return s;
  // Expand exponent notation (Rust's Display never prints one).
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(s);
  if (!m) return s;
  const sign = m[1]!;
  const intPart = m[2]!;
  const frac = m[3] ?? "";
  const exp = Number(m[4]);
  const digits = intPart + frac;
  const point = intPart.length + exp;
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** "12" for whole numbers, "12.5" otherwise (a 32-bit float's text). */
export function formatNumber(n: number): string {
  if (Number.isFinite(n) && Number.isInteger(n) && Math.abs(n) < 1e15) return String(Math.trunc(n) + 0);
  return shortestF32(Math.fround(n));
}

/** Words split on single spaces; first letter upper-cased, the rest lower-cased. */
export function toTitleCase(s: string): string {
  return s
    .split(" ")
    .filter((w) => w !== "")
    .map((w) => {
      const [first, ...rest] = [...w];
      return first === undefined ? "" : first.toUpperCase() + rest.join("").toLowerCase();
    })
    .join(" ");
}

/** A letter after a non-letter (other than an apostrophe) is upper-cased, every other lower-cased. */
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

const ENGLISH_UNITS: [string, "second" | "minute" | "hour" | "day" | "week" | "month" | "year"][] = [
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

/** Plain-English "3 days ago" / "2 hrs ago" as epoch ms; 0 without "ago", a number or a known unit. */
export function parseRelativeEnglish(text: string | null | undefined): number {
  if (text === null || text === undefined) return 0;
  const lower = text.toLowerCase();
  if (!lower.includes("ago")) return 0;
  const digits = /\d+/.exec(lower);
  if (!digits) return 0;
  const n = Number(digits[0]);
  if (!Number.isSafeInteger(n)) return 0;
  const unit = ENGLISH_UNITS.find(([word]) => lower.includes(word))?.[1];
  if (unit === undefined) return 0;
  const now = new Date();
  if (unit === "month" || unit === "year") {
    const months = unit === "year" ? n * 12 : n;
    if (months > 4294967295) return 0;
    const then = new Date(now.getTime());
    const total = then.getFullYear() * 12 + then.getMonth() - months;
    const day = then.getDate();
    then.setDate(1);
    then.setFullYear(Math.floor(total / 12), ((total % 12) + 12) % 12, 1);
    const last = new Date(then.getFullYear(), then.getMonth() + 1, 0).getDate();
    then.setDate(Math.min(day, last));
    const ms = then.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  const per = { second: 1000, minute: 60000, hour: 3600000, day: 86400000, week: 604800000 }[unit];
  const ms = now.getTime() - n * per;
  return Number.isFinite(ms) && ms > -8.64e15 ? ms : 0;
}

/** The HTTP status of an error thrown by `http.*`, when it was one. */
export function httpStatusOf(e: unknown): number | undefined {
  const wire = (e as { __hondana?: { kind?: string; code?: number } } | null | undefined)?.__hondana;
  return wire?.kind === "httpStatus" ? wire.code : undefined;
}

/** Epoch ms of the start of today, local time. */
export function startOfToday(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Runs `tasks` at most `limit` at a time, results in order; the first error (in order) is thrown. */
export async function chunked<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < tasks.length; i += limit) {
    const settled = await Promise.allSettled(tasks.slice(i, i + limit).map((t) => t()));
    for (const r of settled) {
      if (r.status === "rejected") throw r.reason;
      out.push(r.value);
    }
  }
  return out;
}

/** Two promises awaited together; the first one's error wins when both fail. */
export async function join2<A, B>(a: Promise<A>, b: Promise<B>): Promise<[A, B]> {
  const [ra, rb] = await Promise.allSettled([a, b]);
  if (ra.status === "rejected") throw ra.reason;
  if (rb.status === "rejected") throw rb.reason;
  return [ra.value, rb.value];
}

/** The element's text, `undefined` when there is no element or no text. */
export function textOpt(el: { text(): string } | null | undefined): string | undefined {
  const t = el?.text() ?? "";
  return t === "" ? undefined : t;
}

/** The attribute's value, `undefined` when missing or empty. */
export function attrOpt(el: { attr(name: string): string } | null | undefined, name: string): string | undefined {
  const v = el?.attr(name) ?? "";
  return v === "" ? undefined : v;
}

/** The element's own text, `undefined` when empty. */
export function ownTextOpt(el: { ownText(): string } | null | undefined): string | undefined {
  const t = el?.ownText() ?? "";
  return t === "" ? undefined : t;
}

/** An integer value of `v[key]` (a whole float counts), else undefined. */
export function intOf(v: unknown, key: string): number | undefined {
  const x = typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>)[key] : undefined;
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9.0e15 ? x : undefined;
}

/** `v` as an array of strings, only when every element is a string. */
export function stringsOf(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined;
}

import { errors, type PageInput } from "hondana";

/** Image URLs as pages, each once, in order; a parse error when there are none (`ctx.pages`). */
export function requirePages(urls: string[], chapterUrl: string, domain: string): PageInput[] {
  const unique = uniqueBy(urls, (u) => u);
  if (unique.length === 0) throw errors.parse(`No images for ${toAbsoluteUrl(chapterUrl, domain)}`);
  return unique.map((url) => ({ url }));
}

import { dates } from "hondana";

/** Strict RFC 3339: with `fractional` the seconds must have a fraction, without it they must not. 0 when invalid. */
export function iso8601(s: string, fractional: boolean): number {
  if (!/^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/.test(s)) return 0;
  if ((s.charAt(19) === ".") !== fractional) return 0;
  return dates.parseIso(s);
}
