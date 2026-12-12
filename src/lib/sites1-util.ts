/** Small text/collection helpers shared by the `sites-1` group's scripts. */

/** Percent-encodes everything except RFC 3986 unreserved characters (UTF-8). */
export function urlEncode(s: string): string {
  return encodeWith(s, (c) => /[A-Za-z0-9\-._~]/.test(c));
}

/** Like `urlEncode`, but also leaves `! $ ' ( ) * , ; : @ / ?` as they are (a query item of an API URL). */
export function queryItemEncode(s: string): string {
  return encodeWith(s, (c) => /[A-Za-z0-9\-._~!$'()*,;:@/?]/.test(c));
}

function encodeWith(s: string, keep: (c: string) => boolean): string {
  let out = "";
  for (const ch of s) {
    if (ch.length === 1 && keep(ch)) {
      out += ch;
      continue;
    }
    for (const b of utf8Bytes(ch)) out += "%" + (b < 16 ? "0" : "") + b.toString(16).toUpperCase();
  }
  return out;
}

function utf8Bytes(ch: string): number[] {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp < 0x80) return [cp];
  if (cp < 0x800) return [0xc0 | (cp >> 6), 0x80 | (cp & 63)];
  if (cp < 0x10000) return [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)];
  return [0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)];
}

/** Percent-decoding that returns null on a malformed escape or a non-UTF-8 result. */
export function percentDecodeStrict(s: string): string | null {
  const bytes: number[] = [];
  const units = Array.from(s);
  for (let i = 0; i < units.length; i++) {
    const c = units[i] as string;
    if (c === "%") {
      const hex = (units[i + 1] ?? "") + (units[i + 2] ?? "");
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else {
      bytes.push(...utf8Bytes(c));
    }
  }
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i] as number;
    let need = 0;
    let cp = 0;
    if (b < 0x80) {
      cp = b;
    } else if (b >= 0xc2 && b < 0xe0) {
      need = 1;
      cp = b & 0x1f;
    } else if (b >= 0xe0 && b < 0xf0) {
      need = 2;
      cp = b & 0x0f;
    } else if (b >= 0xf0 && b < 0xf5) {
      need = 3;
      cp = b & 0x07;
    } else {
      return null;
    }
    for (let k = 1; k <= need; k++) {
      const n = bytes[i + k];
      if (n === undefined || (n & 0xc0) !== 0x80) return null;
      cp = (cp << 6) | (n & 0x3f);
    }
    if ((need === 2 && cp < 0x800) || (need === 3 && (cp < 0x10000 || cp > 0x10ffff)) || (cp >= 0xd800 && cp < 0xe000)) {
      return null;
    }
    out += String.fromCodePoint(cp);
    i += need + 1;
  }
  return out;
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

/** `path` on `https://<host>`; absolute and scheme-relative URLs pass through. */
export function toAbsoluteUrl(path: string, host: string): string {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return "https:" + path.slice(2);
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

/** The first non-empty string, or undefined. */
export function nonEmpty(s: string | null | undefined): string | undefined {
  return s === null || s === undefined || s === "" ? undefined : s;
}

/** Strict 64-bit float parse (no whitespace, no trailing junk). */
export function parseF64(s: string): number | undefined {
  return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s) ? Number(s) : undefined;
}

/** "12" for whole numbers, the shortest round-trip decimal for a 32-bit float otherwise. */
export function formatNumber(n: number): string {
  if (Number.isFinite(n) && Math.trunc(n) === n && Math.abs(n) < 1e15) return String(n);
  const f = Math.fround(n);
  for (let p = 1; p <= 9; p++) {
    const s = f.toPrecision(p);
    if (Math.fround(Number(s)) === f) return String(Number(s));
  }
  return String(f);
}

/** Upper-cases a letter after a non-letter (an apostrophe doesn't count); every other letter lower-cased. */
export function capitalized(s: string): string {
  let out = "";
  let prev: string | null = null;
  for (const c of s) {
    const startsWord = prev === null || !(/\p{L}/u.test(prev) || prev === "'" || prev === "’");
    out += startsWord ? c.toUpperCase() : c.toLowerCase();
    prev = c;
  }
  return out;
}

/** The last path segment, ignoring surrounding slashes. */
export function lastPathSegment(s: string): string {
  const t = s.replace(/^\/+|\/+$/g, "");
  const i = t.lastIndexOf("/");
  return i < 0 ? t : t.slice(i + 1);
}

/** An epoch-ms strict RFC 3339 date; `fractional` says whether the seconds must carry a fraction. 0 when invalid. */
export function iso8601Strict(s: string, dateParse: (s: string) => number, fractional: boolean): number {
  if (!/^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/.test(s)) return 0;
  if ((s.slice(19, 20) === ".") !== fractional) return 0;
  return dateParse(s);
}

/** RFC 2822 date ("Tue, 05 Mar 2024 10:00:00 GMT"); undefined when it doesn't parse. */
export function parseRfc2822(input: string): number | undefined {
  const m = /^(?:[A-Za-z]{3},\s*)?(\d{1,2})\s+([A-Za-z]{3})\s+(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([A-Za-z]+|[+-]\d{4})?$/.exec(
    input.trim(),
  );
  if (!m) return undefined;
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const month = months.indexOf((m[2] as string).toLowerCase());
  if (month < 0) return undefined;
  let year = Number(m[3]);
  if ((m[3] as string).length === 2) year += year < 50 ? 2000 : 1900;
  else if ((m[3] as string).length === 3) year += 1900;
  const zone = m[7] ?? "GMT";
  const named: Record<string, number> = { GMT: 0, UT: 0, UTC: 0, Z: 0, EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360, PST: -480, PDT: -420 };
  let offset: number;
  if (/^[+-]\d{4}$/.test(zone)) {
    offset = (zone.startsWith("-") ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3, 5)));
  } else {
    const o = named[zone.toUpperCase()];
    offset = o === undefined ? 0 : o;
  }
  const ms = Date.UTC(year, month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] ?? "0"));
  return ms - offset * 60000;
}

export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Waits for every promise; failures are returned, not thrown. */
export async function settleAll<T>(promises: Promise<T>[]): Promise<Settled<T>[]> {
  const results = await Promise.allSettled(promises);
  return results.map((r) => (r.status === "fulfilled" ? { ok: true, value: r.value } : { ok: false, error: r.reason }));
}

/** The value, or throws the stored error. */
export function unwrap<T>(s: Settled<T>): T {
  if (!s.ok) throw s.error;
  return s.value;
}

/** Runs the tasks `limit` at a time; every outcome comes back in order. */
export async function joinChunked<T>(tasks: (() => Promise<T>)[], limit: number): Promise<Settled<T>[]> {
  const out: Settled<T>[] = [];
  for (let i = 0; i < tasks.length; i += Math.max(limit, 1)) {
    out.push(...(await settleAll(tasks.slice(i, i + Math.max(limit, 1)).map((t) => t()))));
  }
  return out;
}

/** The HTTP status carried by an error thrown from `http.*`, if it is a status error. */
export function httpStatusOf(error: unknown): number | undefined {
  const wire = (error as { __hondana?: { kind?: string; code?: number } } | null)?.__hondana;
  return wire?.kind === "httpStatus" ? wire.code : undefined;
}

/** How many pages of a paged list to request at once. */
export const PAGE_FETCH_LIMIT = 4;
