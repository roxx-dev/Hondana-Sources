/** String helpers: ports of the Rust `text` module and the small std helpers the original sources use. */

/** Horizontal whitespace only: spaces, tabs and other Unicode blanks, but not line breaks (`text::trim_spaces`). */
const BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
const TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");

/** Trims horizontal whitespace, but not line breaks. */
export function trimSpaces(s: string): string {
  return s.replace(TRIM_SPACES, "");
}

/** `s` or undefined when empty. */
export function nonEmpty(s: string | null | undefined): string | undefined {
  return s === undefined || s === null || s === "" ? undefined : s;
}

/** `trim()` of the string, `undefined` when that is empty (`text::trim_non_empty`). */
export function trimNonEmpty(s: string | null | undefined): string | undefined {
  const t = s?.trim() ?? "";
  return t === "" ? undefined : t;
}

/** `trimSpaces` of an optional query/author, undefined when empty. */
export function spaced(s: string | null | undefined): string | undefined {
  const t = s == null ? "" : trimSpaces(s);
  return t === "" ? undefined : t;
}

/** `filter.query` trimmed; undefined when empty (`ListFilter::query_text`). */
export function queryText(filter: { query?: string | null }): string | undefined {
  const q = filter.query?.trim();
  return q ? q : undefined;
}

/** Keeps the first item for each key, in order (`text::unique_by`). */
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

/** Orders strings by code point, as Rust's `str` ordering does. */
export function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---- case ----

/** A letter after a non-letter (an apostrophe doesn't count) is upper-cased, every other lower-cased (`text::capitalized`). */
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

/** Words split on single spaces; first letter upper-cased, the rest lower-cased (`text::to_title_case`). */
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

/** `s` with its first character upper-cased (`text::capitalize_first`). */
export function capitalizeFirst(s: string): string {
  const cs = Array.from(s);
  return cs.length === 0 ? "" : cs[0]!.toUpperCase() + cs.slice(1).join("");
}

/** ASCII-only lower-casing (Rust `eq_ignore_ascii_case`). */
export function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

// ---- slicing and replacing ----

/** `s` with every `needle` replaced (no regex, no `replaceAll`). */
export function replaceAll(s: string, needle: string, by: string): string {
  return s.split(needle).join(by);
}

/** "Jan 2nd, 2024" -> "Jan 2, 2024" (`text::remove_ordinal_suffixes`). */
export function removeOrdinalSuffixes(s: string): string {
  return s.replace(/(\d+)(st|nd|rd|th)/gi, "$1");
}

/** Text after the last `sep` (the whole string without one). */
export function afterLast(s: string, sep: string): string {
  const i = s.lastIndexOf(sep);
  return i < 0 ? s : s.slice(i + sep.length);
}

/** The text between the first `start` and the next `end` after it (`text::slice_between`). */
export function sliceBetween(s: string, start: string, end: string): string | undefined {
  const from = s.indexOf(start);
  if (from < 0) return undefined;
  const rest = s.slice(from + start.length);
  const to = rest.indexOf(end);
  return to < 0 ? undefined : rest.slice(0, to);
}

/** Number of Unicode code points. */
export function charCount(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

/**
 * The bracketed text from `open` (a `[` or `{`) through its match, `[]` and `{}` counted together.
 * Brackets inside strings quoted with one of `quotes` don't count; a backslash escapes the next
 * character (`text::balanced_slice`).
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

// ---- numbers ----

/** Expands exponent notation (Rust's `Display` never prints one). */
function expandExponent(s: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(s);
  if (!m) return s;
  const sign = m[1] as string;
  const intPart = m[2] as string;
  const digits = intPart + (m[3] ?? "");
  const point = intPart.length + Number(m[4]);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** "12" for whole numbers, "12.5" otherwise: the shortest decimal that reads back as the same 32-bit float (`text::format_number`). */
export function formatNumber(n: number): string {
  const f = Math.fround(n);
  if (!Number.isFinite(f)) return String(f);
  if (Number.isInteger(f) && Math.abs(f) < 1e15) return String(f);
  for (let p = 1; p <= 9; p++) {
    const candidate = Number(f.toPrecision(p));
    if (Math.fround(candidate) === f) return expandExponent(String(candidate));
  }
  return expandExponent(String(f));
}

/** "12" for whole numbers, the plain `Number` text otherwise (a 64-bit float, `text::format_number_f64`). */
export function formatNumberF64(n: number): string {
  return String(n);
}

const FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const INT = /^[+-]?\d+$/;

/** Strict float parse (no whitespace, no trailing junk); Rust `str::parse::<f64>` minus inf/nan. */
export function parseF64(s: string): number | undefined {
  return FLOAT.test(s) ? Number(s) : undefined;
}

/** Strict float parse rounded to 32-bit float precision (Rust `str::parse::<f32>`). */
export function parseF32(s: string): number | undefined {
  return FLOAT.test(s) ? Math.fround(Number(s)) : undefined;
}

/** Strict 32-bit integer parse (no whitespace, no trailing junk). */
export function parseInt32(s: string): number | undefined {
  if (!INT.test(s)) return undefined;
  const n = Number(s);
  return n >= -2147483648 && n <= 2147483647 ? n : undefined;
}

/** Strict 64-bit integer parse (Rust `str::parse::<i64>`); beyond 2^63 there is no number. */
export function parseInt64(s: string): number | undefined {
  if (!INT.test(s)) return undefined;
  const n = Number(s);
  return Math.abs(n) < 2 ** 63 ? n : undefined;
}

/** A non-negative integer (Rust `usize::from_str`), else undefined. */
export function parseUsize(s: string): number | undefined {
  return /^\+?\d+$/.test(s) ? Number(s) : undefined;
}
