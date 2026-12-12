/**
 * Source API, level 1: the host module `"hondana"` that source scripts import.
 *
 * Each script is bundled into one ES2020 module whose default export is a `SourceFactory`.
 *
 * Conventions
 * - Field names are camelCase; enum values are the persisted SCREAMING_SNAKE keys below.
 * - Scripts never see ids or the owning source on manga, chapters or pages: the runtime derives
 *   ids from URLs, unless a script gives an `id` key (`IdKey`) to keep them stable.
 * - Dates are epoch milliseconds; 0 means unknown.
 * - URLs a script returns may be site-relative ("/manga/x/") or absolute.
 */

declare module "hondana" {
  // ------------------------------------------------------------------------------------------
  // Enums (persisted keys: never rename)
  // ------------------------------------------------------------------------------------------

  export type SortOrder =
    | "ALPHABETICAL" | "ALPHABETICAL_DESC"
    | "RATING" | "RATING_ASC"
    | "POPULARITY" | "POPULARITY_ASC"
    | "UPDATED" | "UPDATED_ASC"
    | "NEWEST" | "NEWEST_ASC"
    | "OLDEST"
    | "RELEVANCE";

  export type MangaState = "ONGOING" | "FINISHED" | "ABANDONED" | "PAUSED" | "UPCOMING";

  export type ContentType =
    | "MANGA" | "MANHWA" | "MANHUA" | "COMICS" | "WESTERN_COMICS" | "OTHER" | "UNKNOWN";

  // ------------------------------------------------------------------------------------------
  // Records
  // ------------------------------------------------------------------------------------------

  export interface Tag {
    /** The key the site filters by. */
    id: string;
    title: string;
  }

  /**
   * Overrides the id the runtime derives from `url`: a string is hashed (`generate_uid(key)`), a
   * number is used as the id itself (a non-negative safe integer, e.g. a site's numeric id).
   * Ids are persisted by hosts, so a key must never change for the same record.
   */
  export type IdKey = string | number;

  /** What a script returns for a title. Only `url` and `title` are required. */
  export interface MangaInput {
    /** Default: derived from `url`. */
    id?: IdKey;
    url: string;
    title: string;
    altTitle?: string | null;
    /** Defaults to `url` made absolute on the current domain. */
    publicUrl?: string;
    /** 0..1; omitted or -1 = unknown. */
    rating?: number;
    /** Defaults to the source's own NSFW flag. */
    isNsfw?: boolean;
    coverUrl?: string | null;
    largeCoverUrl?: string | null;
    tags?: Tag[];
    state?: MangaState | null;
    author?: string | null;
    description?: string | null;
    /** Oldest first. Only from `getDetails`. */
    chapters?: ChapterInput[] | null;
  }

  /** A title as the runtime hands it back to a script (no id, no source). */
  export interface Manga extends MangaInput {
    publicUrl: string;
    rating: number;
    isNsfw: boolean;
    tags: Tag[];
  }

  export interface ChapterInput {
    /** Default: derived from `url`. */
    id?: IdKey;
    url: string;
    name: string;
    /** Defaults to 0. Use `text.chapterNumber` for labels. */
    number?: number;
    volume?: number;
    scanlator?: string | null;
    /** Epoch ms; omitted or 0 = unknown. */
    uploadDate?: number;
    /** Translation/language branch, when a title has several. */
    branch?: string | null;
  }

  export interface Chapter extends ChapterInput {
    number: number;
    volume: number;
    uploadDate: number;
  }

  export interface PageInput {
    /** Default: derived from `url`. */
    id?: IdKey;
    url: string;
    preview?: string | null;
  }

  export interface Page extends PageInput {}

  export interface ListFilter {
    query?: string | null;
    tags: Tag[];
    tagsExclude: Tag[];
    /** BCP-47, e.g. "en". */
    locale?: string | null;
    states: MangaState[];
    contentTypes: ContentType[];
    year?: number | null;
    author?: string | null;
  }

  export interface FilterCapabilities {
    isSearchSupported?: boolean;
    isSearchWithFiltersSupported?: boolean;
    isMultipleTagsSupported?: boolean;
    isTagsExcludeSupported?: boolean;
    isYearSupported?: boolean;
    isOriginalLocaleSupported?: boolean;
    isAuthorSupported?: boolean;
    availableStates?: MangaState[];
    availableContentTypes?: ContentType[];
  }

  export interface FilterOptions {
    availableTags: Tag[];
    availableLocales?: string[];
    availableStates?: MangaState[];
    availableContentTypes?: ContentType[];
  }

  // ------------------------------------------------------------------------------------------
  // The script's side: what a script default-exports
  // ------------------------------------------------------------------------------------------

  /** The catalogue entry the script was loaded for. */
  export interface SourceContext {
    readonly id: string;
    readonly title: string;
    readonly locale: string;
    readonly isNsfw: boolean;
    /** The entry's `params` from the index (`{}` when none). Engine scripts read their settings here. */
    readonly params: Readonly<Record<string, unknown>>;
    /** The domain in use now, after any site move the host recorded. Read it per call, don't cache it. */
    domain(): string;
    /** `https://<domain()>`. */
    baseUrl(): string;
    /** `path` made absolute on the current domain (absolute URLs pass through). */
    absoluteUrl(path: string): string;
  }

  export interface Source {
    /** Read once when the source is created. */
    readonly sortOrders: SortOrder[];
    readonly filterCapabilities: FilterCapabilities;
    /** Offsets advance by this, never by the returned count. Use `SINGLE_PAGE_LIST_SIZE` for one-response catalogues. */
    readonly listPageSize: number;

    getList(offset: number, order: SortOrder, filter: ListFilter): Promise<MangaInput[]>;
    /** Returned fields are merged onto `manga` (omit a field to keep it, `null` clears it); the title's id never changes. */
    getDetails(manga: Manga): Promise<MangaInput>;
    getPages(chapter: Chapter): Promise<PageInput[]>;
    /** Resolve a page to its image URL just before it loads. Default: `page.url`. */
    getPageUrl?(page: Page): Promise<string>;
    /** Default: no tags. */
    getFilterOptions?(): Promise<FilterOptions>;
  }

  /**
   * Every script default-exports one of these. Module-level state lives as long as the source does
   * (one JS context per source), so a script may remember facts it learns, e.g. "this host's AJAX
   * endpoint is off". Creation is synchronous: the factory may return a Promise, but must not wait
   * on host I/O (http, siteCheck…); do network work in the first call that needs it.
   */
  export type SourceFactory = (ctx: SourceContext) => Source | Promise<Source>;

  /** Identity helper for typing: `export default defineSource(ctx => ({ ... }))`. */
  export function defineSource(factory: SourceFactory): SourceFactory;

  export const SINGLE_PAGE_LIST_SIZE: 1000000;
  /** The runtime's API level (1 for this file). */
  export const API_LEVEL: number;

  // ------------------------------------------------------------------------------------------
  // Errors
  // ------------------------------------------------------------------------------------------

  /**
   * Throw these to report a specific failure. Errors raised by `http.*` (HTTP status, network,
   * firewall, challenge) keep their original kind when they propagate. Any other thrown value
   * becomes a parse failure carrying its message and stack.
   */
  export const errors: {
    notFound(url: string): Error;
    parse(reason: string): Error;
    authRequired(): Error;
    unsupported(operation: string): Error;
    /** The site still lists the chapter but its pages are gone; `reason` is shown to the user. */
    pagesUnavailable(reason: string): Error;
    /** The chapter is prose, not images. */
    textChapter(paragraphs: string[]): Error;
    /** The site serves pages only to its own reader. */
    readOnWebsite(url: string): Error;
    /** The HTTP status of an error thrown by `http.*` for a non-2xx response; null for anything else. */
    httpStatus(error: unknown): number | null;
  };

  // ------------------------------------------------------------------------------------------
  // Host API
  // ------------------------------------------------------------------------------------------

  export type HttpMethod = "GET" | "POST" | "HEAD";

  export type HttpBody =
    | string
    | Uint8Array
    /** application/x-www-form-urlencoded */
    | { form: Record<string, string> | [string, string][] }
    /** application/json */
    | { json: unknown };

  export interface HttpRequest {
    /** Absolute, or relative to `ctx.baseUrl()`. */
    url: string;
    method?: HttpMethod;
    /** Override the runtime's browser defaults (Accept, Accept-Language). The host always sets User-Agent. */
    headers?: Record<string, string>;
    body?: HttpBody;
    /** Return non-2xx responses instead of throwing an HTTP status error. */
    allowErrorStatus?: boolean;
  }

  export interface HttpResponse {
    readonly status: number;
    /** After redirects. */
    readonly url: string;
    /** Lower-cased names. */
    readonly headers: Readonly<Record<string, string>>;
    /** Decoded with the response charset (falls back to UTF-8). */
    text(): string;
    json(): any;
    bytes(): Uint8Array;
    /** Parsed with `url` as the base. */
    html(): Document;
  }

  export const http: {
    request(req: HttpRequest): Promise<HttpResponse>;
    get(url: string, headers?: Record<string, string>): Promise<HttpResponse>;
    getText(url: string, headers?: Record<string, string>): Promise<string>;
    getHtml(url: string, headers?: Record<string, string>): Promise<Document>;
    getJson(url: string, headers?: Record<string, string>): Promise<any>;
    post(url: string, body: HttpBody, headers?: Record<string, string>): Promise<HttpResponse>;
    /** WordPress-style AJAX: form body plus `X-Requested-With: XMLHttpRequest`. */
    postAjax(url: string, body: HttpBody, headers?: Record<string, string>): Promise<HttpResponse>;
    /** The page after the host's hidden browser ran its scripts; null when the host has no browser. */
    renderedHtml(url: string): Promise<Document | null>;
  };

  /** Backed by the runtime's native HTML parser; selectors are CSS (plus `:contains()`). */
  export interface Element {
    select(css: string): Element[];
    first(css: string): Element | null;
    last(css: string): Element | null;
    is(css: string): boolean;
    readonly tag: string;
    /** "" when missing. */
    attr(name: string): string;
    hasAttr(name: string): boolean;
    /** The attribute resolved against the document's base URL; null when missing or empty. */
    absUrl(name: string): string | null;
    /** Best image URL, aware of lazy-load attributes (data-src, data-lazy-src, srcset…). */
    imageSrc(): string | null;
    /** Whitespace-normalised text of the element and its descendants. */
    text(): string;
    /** Text of direct text children only. */
    ownText(): string;
    /** Raw data of script/style elements. */
    data(): string;
    innerHtml(): string;
    outerHtml(): string;
    parent(): Element | null;
    children(): Element[];
    nextSibling(): Element | null;
  }

  export interface Document {
    readonly root: Element;
    readonly baseUrl: string;
    select(css: string): Element[];
    first(css: string): Element | null;
    exists(css: string): boolean;
    byId(id: string): Element | null;
    /** Contents of every inline <script>. */
    scripts(): string[];
    /** <meta property|name=...> content. */
    meta(property: string): string | null;
  }

  export const html: {
    parse(source: string, baseUrl?: string): Document;
  };

  /** Shared text rules whose exact behaviour stored data or parity checks depend on. */
  export const text: {
    /** "Chapter 12.5 - Title" → 12.5; null when there is no number. */
    chapterNumber(label: string): number | null;
    /** Only numbers after a keyword (chapter/ch/episode/ep…). */
    keyedChapterNumber(label: string): number | null;
    /** Number in the last URL segment, 0 when none. */
    chapterNumberInUrl(url: string): number;
    decodeHtmlEntities(s: string): string;
    stripHtml(s: string): string;
    titleCase(s: string): string;
    lastPathSegment(s: string): string;
    /** Free-form status label ("On Hiatus", "Completed"…). */
    stateFromLabel(label: string): MangaState | null;
    /** Whole label from the fixed multilingual list; no partial matches. */
    stateFromExactLabel(label: string): MangaState | null;
  };

  export const dates: {
    /** ICU pattern ("MMMM dd, yyyy"); 0 when unparseable. Local time unless `utc`. */
    parse(pattern: string, text: string | null | undefined, options?: { utc?: boolean }): number;
    /** "3 days ago", "yesterday", "just now"…; 0 when unparseable. */
    parseRelative(text: string | null | undefined): number;
    /** ISO 8601 / RFC 3339; 0 when unparseable. */
    parseIso(text: string | null | undefined): number;
    /** Relative labels ("3 days ago", "today", "yesterday") first, then `pattern` (ordinal suffixes removed). What chapter lists usually want. */
    parseChapterDate(pattern: string, text: string | null | undefined): number;
    /** English-only relative dates that must contain "ago" ("2 hrs ago", "1 yr ago", "5 mins ago"); 0 when unparseable. */
    parseRelativeEnglish(text: string | null | undefined): number;
    /** Strict RFC 3339: fractional seconds required when `fractional`, forbidden otherwise; 0 when unparseable. */
    parseIsoStrict(text: string | null | undefined, fractional: boolean): number;
  };

  export const crypto: {
    md5Hex(data: string | Uint8Array): string;
    sha256Hex(data: string | Uint8Array): string;
    /** Lenient: ignores whitespace and missing padding; null when invalid. */
    base64Decode(s: string): Uint8Array | null;
    base64Encode(data: string | Uint8Array): string;
    hexDecode(s: string): Uint8Array | null;
    utf8Decode(data: Uint8Array): string;
    utf8Encode(s: string): Uint8Array;
    /** AES-CBC (128/192/256 by key length). null when the key/iv/padding is wrong. */
    aesCbcDecrypt(data: Uint8Array, key: Uint8Array, iv: Uint8Array, padding?: "pkcs7" | "zero"): Uint8Array | null;
    /** CryptoJS/OpenSSL "Salted__" passphrase decryption (EVP_BytesToKey, MD5). */
    decryptSalted(data: Uint8Array, salt: Uint8Array, password: string): string | null;
  };

  /** Small per-source key/value store kept by the host (namespaced to this source). */
  export const storage: {
    get(key: string): string | null;
    set(key: string, value: string | null): void;
  };

  /** Cookies the host's jar holds for `url`. */
  export function cookies(url: string): Record<string, string>;

  export interface SiteCheckRequest {
    url: string;
    /** A localStorage key, or `cookie:<name>`. */
    storageKey: string;
    prompt: string;
    useImageUserAgent?: boolean;
    cookieDomains?: string[];
    refused?: string | null;
    silent?: boolean;
  }

  /** Ask the host to run the site's own check in a browser view. null when it couldn't be completed. */
  export function siteCheck(req: SiteCheckRequest): Promise<{ token: string; userAgent: string | null } | null>;

  /** Facts for the host's own policies. */
  export const signals: {
    liftSiteBlock(host: string): void;
    setCookie(domain: string, name: string, value: string): void;
    /** Images on `host` or its subdomains need these headers (an `Origin`, a `User-Agent`…). */
    imageHeaders(host: string, headers: Record<string, string>): void;
    /**
     * When an image whose URL starts with `prefix` fails, try the URL with `prefix` swapped for
     * each of `replacements` in order (sibling CDN hosts, or an original address).
     */
    imageFallback(prefix: string, replacements: string[]): void;
  };

  export const log: {
    debug(message: string): void;
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
  };

  /** Pages packed in a remote ZIP archive, read with ranged requests and unpacked into the host's cache. */
  export const archive: {
    /** The archive's images in natural name order, as pages whose URLs `zipPageFile` understands. */
    zipImages(url: string, headers?: Record<string, string>): Promise<PageInput[]>;
    /**
     * A local file URL for a page from `zipImages`, unpacking it on first use (other URLs pass
     * through). Throws `unsupported` when the host has no cache directory.
     */
    zipPageFile(pageUrl: string, headers?: Record<string, string>): Promise<string>;
  };

  export const sandbox: {
    /**
     * Run a site's own script (packed/obfuscated JS) in a fresh, isolated context with no host API,
     * and return its completion value converted to JSON. `prelude` is evaluated first (e.g. stubs for
     * `window`/`document`). Throws on timeout (default 2000 ms) or error.
     */
    evaluate(code: string, options?: { prelude?: string; timeoutMs?: number }): unknown;
  };
}
