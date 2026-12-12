/** URL and path helpers: ports of the Rust `text`/`net` helpers the original sources lean on. */
import { crypto } from "hondana";

// ---- encoding ----

function utf8Bytes(ch: string): number[] {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp < 0x80) return [cp];
  if (cp < 0x800) return [0xc0 | (cp >> 6), 0x80 | (cp & 63)];
  if (cp < 0x10000) return [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)];
  return [0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)];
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

/** Percent-encodes everything except RFC 3986 unreserved characters (`A-Za-z0-9-._~`), UTF-8 (Rust `text::url_encode`). */
export function urlEncode(s: string): string {
  try {
    // `encodeURIComponent` also leaves `! ' ( ) *` as they are; it throws on a lone surrogate (the slow path encodes it).
    return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  } catch {
    return encodeWith(s, (c) => /[A-Za-z0-9\-._~]/.test(c));
  }
}

/** Like `urlEncode`, but also leaves `! $ ' ( ) * , ; : @ / ?` as they are (a query item of an API URL). */
export function queryItemEncode(s: string): string {
  try {
    return encodeURIComponent(s).replace(/%(?:24|2C|2F|3A|3B|3F|40)/g, (m) => String.fromCharCode(parseInt(m.slice(1), 16)));
  } catch {
    return encodeWith(s, (c) => /[A-Za-z0-9\-._~!$'()*,;:@/?]/.test(c));
  }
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

/** Percent-decodes `s` as UTF-8, replacing invalid sequences; a malformed escape stays as it is. */
function percentDecodeLossy(s: string): string {
  if (!s.includes("%")) return s;
  const bytes: number[] = [];
  for (let i = 0; i < s.length; ) {
    const hex = s.charAt(i) === "%" ? s.slice(i + 1, i + 3) : "";
    if (/^[0-9a-fA-F]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 3;
    } else {
      const ch = String.fromCodePoint(s.codePointAt(i) ?? 0);
      for (const b of crypto.utf8Encode(ch)) bytes.push(b);
      i += ch.length;
    }
  }
  return crypto.utf8Decode(Uint8Array.from(bytes));
}

// ---- absolute URLs, hosts, paths ----

/** `path` on `https://<host>`; absolute and scheme-relative URLs pass through (Rust `text::to_absolute_url`). */
export function toAbsoluteUrl(path: string, host: string): string {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

/** The host of an absolute URL, lower-cased and without port; "" when there is none (`net::host_of`). */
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

/** A link's host and path; the path is percent-decoded and loses a trailing slash (except the root) (`text::link_parts`). */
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
  let path = percentDecodeLossy(q < 0 ? rest : rest.slice(0, q));
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return { host, path };
}

/**
 * The link's percent-decoded path without a trailing slash, or the link itself when it has none
 * (undefined for an empty link). Stored ids hash it, so a domain move keeps titles (`text::url_path`).
 */
export function urlPath(link: string | null | undefined): string | undefined {
  if (!link) return undefined;
  const parsed = link.startsWith("//") ? linkParts(`https://${link.slice(2)}`) : linkParts(link);
  return parsed && parsed.path !== "" ? parsed.path : link;
}

/** An absolute link's path; relative links as they are. Undefined for an empty link or an empty path (`text::path_if_absolute`). */
export function pathIfAbsolute(url: string): string | undefined {
  if (url === "") return undefined;
  const parsed = linkParts(url);
  if (parsed && parsed.host !== null) return parsed.path === "" ? undefined : parsed.path;
  return url;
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
