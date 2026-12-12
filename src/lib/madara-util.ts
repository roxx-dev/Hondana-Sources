/** Small helpers for the Madara engine: ports of the Rust text/net helpers it leans on. */

/** Percent-encodes all but RFC 3986 unreserved characters (`A-Za-z0-9-._~`). */
export function urlEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/** The host of an absolute URL, lower-cased and without port; "" when there is none. */
export function hostOf(url: string): string {
  const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:]*)/.exec(url);
  return m ? (m[1] ?? "").toLowerCase() : "";
}

/** The path of an absolute URL ("/" when empty); `undefined` when `url` isn't absolute. */
export function pathOf(url: string): string | undefined {
  const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*([^?#]*)/.exec(url);
  if (!m) return undefined;
  return m[1] === "" ? "/" : (m[1] as string);
}

/** Keeps the first item for each key, in order. */
export function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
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

/** The text between the first `start` and the next `end` after it. */
export function sliceBetween(s: string, start: string, end: string): string | undefined {
  const from = s.indexOf(start);
  if (from < 0) return undefined;
  const rest = s.slice(from + start.length);
  const to = rest.indexOf(end);
  return to < 0 ? undefined : rest.slice(0, to);
}

/** ASCII-only lower-casing (Rust `eq_ignore_ascii_case`). */
export function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** "12" for whole numbers, "12.5" otherwise, as Rust prints an `f32` (shortest text that round-trips). */
export function formatF32(n: number): string {
  const x = Math.fround(n);
  if (Number.isFinite(x) && Number.isInteger(x) && Math.abs(x) < 1e15) return String(x);
  for (let p = 1; p <= 9; p++) {
    const candidate = Number(x.toPrecision(p));
    if (Math.fround(candidate) === x) return String(candidate);
  }
  return String(x);
}

/** A non-negative integer (Rust `usize::from_str`), else undefined. */
export function parseUsize(s: string): number | undefined {
  return /^\+?\d+$/.test(s) ? Number(s) : undefined;
}

/** The `HondanaError` a failed `http.*` call carries (`err.__hondana`), when it has one. */
export interface HostErrorWire {
  kind: string;
  code?: number;
  host?: string;
}

export function hostErrorOf(e: unknown): HostErrorWire | undefined {
  if (typeof e !== "object" || e === null) return undefined;
  const wire = (e as { __hondana?: unknown }).__hondana;
  if (typeof wire !== "object" || wire === null) return undefined;
  return typeof (wire as { kind?: unknown }).kind === "string" ? (wire as HostErrorWire) : undefined;
}

/** One holder at a time; waiters run in order. */
export class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  /** Resolves with the release function once it is this caller's turn. */
  lock(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const turn = this.tail.then(() => release);
    this.tail = this.tail.then(() => next);
    return turn;
  }
}
