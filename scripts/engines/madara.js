// src/engines/madara/index.ts
import {
  crypto as crypto3,
  defineSource,
  errors as errors3,
  html as html2,
  http as http3,
  log as log2,
  signals as signals2,
  dates as dates2,
  text as text3
} from "hondana";

// src/lib/chapters.ts
import { errors } from "hondana";

// src/lib/url.ts
import { crypto } from "hondana";
function utf8Bytes(ch) {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp < 128) return [cp];
  if (cp < 2048) return [192 | cp >> 6, 128 | cp & 63];
  if (cp < 65536) return [224 | cp >> 12, 128 | cp >> 6 & 63, 128 | cp & 63];
  return [240 | cp >> 18, 128 | cp >> 12 & 63, 128 | cp >> 6 & 63, 128 | cp & 63];
}
function encodeWith(s, keep) {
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
function urlEncode(s) {
  try {
    return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  } catch {
    return encodeWith(s, (c) => /[A-Za-z0-9\-._~]/.test(c));
  }
}
function hostOf(url) {
  const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:]*)/.exec(url);
  return m ? (m[1] ?? "").toLowerCase() : "";
}
function pathOf(url) {
  const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*([^?#]*)/.exec(url);
  if (!m) return void 0;
  return m[1] === "" ? "/" : m[1];
}

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function nonEmpty(s) {
  return s === void 0 || s === null || s === "" ? void 0 : s;
}
function uniqueBy(items, key) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of items) {
    const k = key(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}
function asciiLower(s) {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}
function sliceBetween(s, start, end) {
  const from = s.indexOf(start);
  if (from < 0) return void 0;
  const rest = s.slice(from + start.length);
  const to = rest.indexOf(end);
  return to < 0 ? void 0 : rest.slice(0, to);
}
function charCount(s) {
  let n = 0;
  for (const _ of s) n++;
  return n;
}
function expandExponent(s) {
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(s);
  if (!m) return s;
  const sign = m[1];
  const intPart = m[2];
  const digits = intPart + (m[3] ?? "");
  const point = intPart.length + Number(m[4]);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}
function formatNumber(n) {
  const f = Math.fround(n);
  if (!Number.isFinite(f)) return String(f);
  if (Number.isInteger(f) && Math.abs(f) < 1e15) return String(f);
  for (let p = 1; p <= 9; p++) {
    const candidate = Number(f.toPrecision(p));
    if (Math.fround(candidate) === f) return expandExponent(String(candidate));
  }
  return expandExponent(String(f));
}
var FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
function parseF32(s) {
  return FLOAT.test(s) ? Math.fround(Number(s)) : void 0;
}
function parseUsize(s) {
  return /^\+?\d+$/.test(s) ? Number(s) : void 0;
}

// src/lib/chapters.ts
function chapterParagraphs(root) {
  let paragraphs = root.select("p").map((p) => p.text()).filter((t) => t !== "");
  if (paragraphs.length === 0) {
    const whole = root.text();
    if (whole !== "") paragraphs = [whole];
  }
  const total = paragraphs.reduce((n, p) => n + charCount(p), 0);
  return total >= 200 ? paragraphs : void 0;
}

// src/lib/errors.ts
function errorKind(e) {
  const wire = e?.__hondana;
  return typeof wire?.kind === "string" ? wire.kind : void 0;
}

// src/lib/json.ts
import { crypto as crypto2 } from "hondana";
function isObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function get(v, key) {
  return isObject(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : void 0;
}
function strOf(v, key) {
  const x = get(v, key);
  return typeof x === "string" ? x : void 0;
}
function numOf(v, key) {
  const x = get(v, key);
  return typeof x === "number" ? x : void 0;
}

// src/engines/madara/dex.ts
import {
  cookies,
  errors as errors2,
  log,
  signals,
  siteCheck,
  text as text2
} from "hondana";

// src/lib/async.ts
var PAGE_FETCH_LIMIT = 4;
async function settleAll(promises) {
  const results = await Promise.allSettled(promises);
  return results.map((r) => r.status === "fulfilled" ? { ok: true, value: r.value } : { ok: false, error: r.reason });
}
function unwrap(s) {
  if (!s.ok) throw s.error;
  return s.value;
}
async function joinAll(promises) {
  return (await settleAll(promises)).map(unwrap);
}
async function chunked(tasks, limit) {
  const out = [];
  const step = Math.max(1, limit);
  for (let i = 0; i < tasks.length; i += step) {
    out.push(...await joinAll(tasks.slice(i, i + step).map((t) => t())));
  }
  return out;
}
var AsyncMutex = class {
  constructor() {
    this.tail = Promise.resolve();
  }
  /** Resolves with the release function once it is this caller's turn. */
  lock() {
    let release;
    const next = new Promise((resolve) => {
      release = resolve;
    });
    const turn = this.tail.then(() => release);
    this.tail = this.tail.then(() => next);
    return turn;
  }
};

// src/lib/dom.ts
import { html, http, text } from "hondana";
function textOpt(el) {
  const t = el?.text() ?? "";
  return t === "" ? void 0 : t;
}
function ownTextOpt(el) {
  const t = el?.ownText() ?? "";
  return t === "" ? void 0 : t;
}
function attrOpt(el, name) {
  const v = el?.attr(name) ?? "";
  return v === "" ? void 0 : v;
}
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/engines/madara/dex.ts
var IMAGE_HEADERS = {
  Accept: "image/webp,image/avif,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5",
  "Accept-Language": "en-US,en;q=0.9",
  "Sec-Fetch-Dest": "image",
  "Sec-Fetch-Mode": "no-cors",
  "Sec-Fetch-Site": "same-site"
};
var READY_COOKIE = "mdx_ready";
var RENEW_MARGIN = 3e4;
var PREFETCH_WINDOW = 2e4;
var RETRY_AFTER_FAILURE = 6e4;
var FLOAT2 = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
var DEX_SORT_ORDERS = [
  "UPDATED",
  "POPULARITY",
  "NEWEST",
  "NEWEST_ASC",
  "ALPHABETICAL",
  "ALPHABETICAL_DESC",
  "RATING",
  "RELEVANCE"
];
var DEX_STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
var DEX_CONTENT_TYPES = ["MANGA", "MANHWA", "MANHUA", "OTHER"];
var DEX_CAPABILITIES = {
  isSearchSupported: true,
  isSearchWithFiltersSupported: true,
  isMultipleTagsSupported: true,
  isTagsExcludeSupported: true,
  isAuthorSupported: true,
  availableStates: DEX_STATES,
  availableContentTypes: DEX_CONTENT_TYPES
};
function genres(doc) {
  const out = [];
  for (const select of doc.select("#mdxr-filters select[name^=genre_state]")) {
    const name = select.attr("name");
    if (!name.startsWith("genre_state[") || !name.endsWith("]")) continue;
    const id = name.slice("genre_state[".length, name.length - 1);
    const title = select.parent()?.ownText() ?? "";
    if (title === "") continue;
    out.push({ id, title: text2.titleCase(title) });
  }
  return out;
}
var isDigits = (s) => /^\d*$/.test(s);
function genreIds(tags, form) {
  const ids = [];
  for (const t of tags) {
    if (isDigits(t.id)) {
      ids.push(t.id);
      continue;
    }
    const found = form.find(
      (g) => asciiLower(g.title) === asciiLower(t.title) || asciiLower(g.title) === asciiLower(t.id)
    );
    if (found) ids.push(found.id);
  }
  return ids;
}
function createDexSession(ctx, genericPages) {
  const state = {
    failedAt: null,
    /** Where the check runs: a page URL is a CDN file, which has no check of its own. */
    chapterUrl: null,
    /** The chapter the current access was earned on (access covers only that chapter's images). */
    earnedFor: null,
    grantedAt: null,
    /** Bumped by every finished check, so callers that waited on it share its result. */
    generation: 0,
    lastResult: false
  };
  const checkTurn = new AsyncMutex();
  let genreFormCache = null;
  async function genreForm() {
    if (genreFormCache !== null) return genreFormCache;
    const url = `https://${ctx.domain()}/all/`;
    const doc = await fetchDoc(url);
    const form = genres(doc);
    if (form.length > 0) genreFormCache = form;
    return form;
  }
  function expiry() {
    const value = cookies(`https://${ctx.domain()}/`)[READY_COOKIE];
    if (value === void 0) return void 0;
    const dot = value.indexOf(".");
    if (dot < 0) return void 0;
    const version = value.slice(0, dot);
    const seconds = value.slice(dot + 1);
    if (version === "" || !/^\d+$/.test(version)) return void 0;
    if (!FLOAT2.test(seconds)) return void 0;
    const n = Number(seconds);
    return Number.isFinite(n) && n >= 0 ? n * 1e3 : void 0;
  }
  function isValid() {
    const e = expiry();
    return e !== void 0 && e > Date.now() + RENEW_MARGIN;
  }
  async function check(url) {
    const current = cookies(`https://${ctx.domain()}/`)[READY_COOKIE];
    let grant = null;
    try {
      grant = await siteCheck({
        url,
        storageKey: `cookie:${READY_COOKIE}`,
        prompt: "Complete the site's check to load this chapter's pages.",
        // The image loader sends its own UA, so the access is earned with it.
        useImageUserAgent: true,
        cookieDomains: [ctx.domain()],
        refused: current ?? null,
        silent: false
      });
    } catch (_) {
      grant = null;
    }
    const passed = grant !== null && isValid();
    if (grant !== null && !passed) {
      log.warn(`check passed but ${READY_COOKIE} isn't valid in the jar (token ${JSON.stringify(grant.token)})`);
    }
    return passed;
  }
  async function ensureWith(retryingRecentFailure, newChapter) {
    if (!newChapter && isValid()) return true;
    const generation = state.generation;
    const release = await checkTurn.lock();
    try {
      {
        const sameChapter = state.earnedFor !== null && state.earnedFor === state.chapterUrl;
        if (state.generation !== generation && (!newChapter || sameChapter)) {
          return state.lastResult || isValid();
        }
      }
      if (!newChapter && isValid()) return true;
      let url;
      {
        if (newChapter && state.earnedFor !== null && state.earnedFor === state.chapterUrl && isValid()) return true;
        if (!retryingRecentFailure && state.failedAt !== null && Date.now() - state.failedAt < RETRY_AFTER_FAILURE) {
          return false;
        }
        if (state.chapterUrl === null) return false;
        url = state.chapterUrl;
      }
      log.info("madaradex image access expired \u2014 asking for the site's check");
      const passed = await check(url);
      log.info(`madaradex image access ${passed ? "granted" : "not granted"}`);
      state.failedAt = passed ? null : Date.now();
      if (passed) {
        state.earnedFor = url;
        state.grantedAt = Date.now();
      }
      state.generation += 1;
      state.lastResult = passed;
      return passed;
    } finally {
      release();
    }
  }
  async function pages(chapter) {
    const url = ctx.absoluteUrl(chapter.url);
    const elsewhere = state.earnedFor !== null && state.earnedFor !== url;
    const prefetch = elsewhere && state.grantedAt !== null && Date.now() - state.grantedAt < PREFETCH_WINDOW;
    let otherChapter;
    if (prefetch) {
      otherChapter = false;
    } else {
      state.chapterUrl = url;
      otherChapter = state.earnedFor !== url;
    }
    if (!await ensureWith(true, otherChapter)) {
      throw errors2.unsupported("MadaraDex asks for a quick check before showing pages. Open the chapter again to do it.");
    }
    const found = await genericPages(chapter);
    const hosts = /* @__PURE__ */ new Set();
    for (const p of found) {
      const h = hostOf(p.url);
      if (h !== "") hosts.add(h);
    }
    for (const host of hosts) signals.imageHeaders(host, IMAGE_HEADERS);
    return found;
  }
  async function listUrl(page, order, filter) {
    let url = `https://${ctx.domain()}/all/`;
    if (page > 0) url += `page/${page + 1}/`;
    url += "?mdxr_index=1";
    const allNumeric = [...filter.tags, ...filter.tagsExclude].every((t) => isDigits(t.id));
    const form = allNumeric ? [] : await genreForm();
    for (const id of genreIds(filter.tags, form)) url += `&genre_state%5B${id}%5D=include`;
    for (const id of genreIds(filter.tagsExclude, form)) url += `&genre_state%5B${id}%5D=exclude`;
    const query = filter.query?.trim() ?? "";
    if (query !== "") url += `&q=${urlEncode(query)}`;
    const author = filter.author?.trim() ?? "";
    if (author !== "") url += `&author_q=${urlEncode(author)}`;
    const state2 = filter.states[0];
    if (state2 !== void 0) {
      const slug = state2 === "ONGOING" ? "on-going" : state2 === "FINISHED" ? "end" : state2 === "PAUSED" ? "on-hold" : "canceled";
      url += `&status=${slug}`;
    }
    const kind = filter.contentTypes[0];
    if (kind !== void 0) {
      const label = kind === "MANGA" ? "Manga" : kind === "MANHWA" ? "Manhwa" : kind === "MANHUA" ? "Manhua" : "Other";
      url += `&type=${label}`;
    }
    let key;
    switch (order) {
      case "POPULARITY":
        key = "views";
        break;
      case "NEWEST":
        key = "new";
        break;
      case "NEWEST_ASC":
        key = "oldest";
        break;
      case "ALPHABETICAL":
        key = "az";
        break;
      case "ALPHABETICAL_DESC":
        key = "za";
        break;
      case "RATING":
        key = "rating";
        break;
      case "RELEVANCE":
        key = query !== "" ? null : "latest";
        break;
      default:
        key = "latest";
    }
    if (key !== null) url += `&order=${key}`;
    return url;
  }
  return {
    genreForm,
    pages,
    listUrl,
    ensure: (retrying) => ensureWith(retrying, false)
  };
}

// src/engines/madara/zinmanga.ts
import { dates, http as http2 } from "hondana";
async function loadChapters(ctx, mangaUrl) {
  const domain = ctx.domain();
  const absolute = ctx.absoluteUrl(mangaUrl);
  const path = pathOf(absolute) ?? mangaUrl;
  const parts = path.split("/").filter((p) => p !== "");
  const index = parts.indexOf("manga");
  if (index < 0) return [];
  const slug = parts[index + 1];
  if (slug === void 0) return [];
  const headers = {
    Accept: "application/json",
    "X-Requested-With": "XMLHttpRequest",
    Referer: `https://${domain}/manga/${slug}/`
  };
  const fetchPage = async (number) => {
    const url = `https://${domain}/api/comics/${slug}/chapters?per_page=100&order=asc&page=${number}`;
    const root = await http2.getJson(url, headers);
    const data = get(root, "data");
    const rows2 = get(data, "chapters");
    const last = get(data, "last_page");
    return {
      rows: Array.isArray(rows2) ? rows2 : [],
      last: typeof last === "number" && Number.isInteger(last) && last >= 0 ? last : 1
    };
  };
  const first = await fetchPage(1);
  const rows = [...first.rows];
  const rest = [];
  for (let n = 2; n <= Math.min(first.last, 100); n++) rest.push(() => fetchPage(n));
  for (const page of await chunked(rest, PAGE_FETCH_LIMIT)) rows.push(...page.rows);
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  rows.forEach((row, i) => {
    const chapterSlug = strOf(row, "chapter_slug");
    if (!chapterSlug) return;
    if (seen.has(chapterSlug)) return;
    seen.add(chapterSlug);
    const url = `/manga/${slug}/${chapterSlug}`;
    const number = Math.fround(numOf(row, "chapter_num") ?? i + 1);
    const name = strOf(row, "chapter_name");
    const updated = strOf(row, "updated_at");
    out.push({
      url,
      name: name ? name : `Chapter ${formatNumber(number)}`,
      number,
      volume: 0,
      // Six fractional digits, in UTC.
      uploadDate: updated === void 0 ? 0 : dates.parseIso(updated)
    });
  });
  return out;
}
var ZIN_STATES = ["ONGOING", "FINISHED", "ABANDONED"];
function zinStatusSlug(state) {
  switch (state) {
    case "ONGOING":
      return "ongoing";
    case "FINISHED":
      return "completed";
    case "ABANDONED":
      return "drop";
    default:
      return void 0;
  }
}

// src/engines/madara/index.ts
var SELECT_STATE = "div.post-content_item:contains(Status), div.post-content_item:contains(Statut), div.post-content_item:contains(Estado), div.post-content_item:contains(Stato), div.post-content_item:contains(Durum), div.post-content_item:contains(\u0421\u0442\u0430\u0442\u0443\u0441)";
var SELECT_ALT = ".post-content_item:contains(Alt) .summary-content";
var SELECT_CHAPTER = "li.wp-manga-chapter";
var SELECT_DATE = "span.chapter-release-date i";
var SELECT_TEST_ASYNC = "div.listing-chapters_wrap";
var SELECT_REQUIRED_LOGIN = ".content-blocked, .login-required";
var DEFAULT_DESC = "div.description-summary div.summary__content, div.summary_content div.post-content_item > h5 + div, div.summary_content div.manga-excerpt, div.post-content div.manga-summary, div.post-content div.desc, div.c-page__content div.summary__content";
var MBK_BASE = /MBK_BASE\s*=\s*"([^"]+)"/;
var MBK_TOKEN = /MBK_TOKEN\s*=\s*"([^"]+)"/;
var AJAX_DISABLED_CODES = [400, 404, 405];
var ALL_STATES = ["ONGOING", "FINISHED", "ABANDONED", "PAUSED", "UPCOMING"];
var CARD_SELECTORS = [
  "div.row.c-tabs-item__content",
  "div.page-item-detail",
  // Same card as an <article> (hentai4free.net).
  "article.page-item-detail",
  "article.aqua-manga-card",
  // Plain `?s=` search results.
  "div.c-blog_item",
  // hentai4free.net tag pages; their "featured" rail repeats on every page, so only the grid.
  "article.h4f-genre-card--grid",
  // madaradex.org's own theme.
  "article.mdxr-card",
  // The "madara-ember" child theme (manhwatoon.com).
  "article.mt-card"
];
function readSettings(params) {
  const str = (k, d) => typeof params[k] === "string" ? params[k] : d;
  const bool = (k) => params[k] === true;
  const mirrors = params["mirrorHosts"];
  const variant = params["variant"];
  return {
    pageSize: typeof params["pageSize"] === "number" ? params["pageSize"] : 12,
    dateFormat: str("dateFormat", "MMMM d, yyyy"),
    tagPrefix: str("tagPrefix", "manga-genre/"),
    listUrl: str("listUrl", "manga/"),
    stylePage: str("stylePage", "?style=list"),
    selectPage: str("selectPage", "div.page-break"),
    selectDesc: str("selectDesc", DEFAULT_DESC),
    selectGenre: str("selectGenre", "div.genres-content a"),
    selectBodyPage: str("selectBodyPage", "div.main-col-inner div.reading-content"),
    postReq: bool("postReq"),
    withoutAjax: bool("withoutAjax"),
    plainListing: bool("plainListing"),
    mbkTheme: bool("mbkTheme"),
    mirrorHosts: Array.isArray(mirrors) ? mirrors.filter((h) => typeof h === "string") : [],
    variant: variant === "dex" || variant === "zin" ? variant : ""
  };
}
async function renderedOrNull(url) {
  try {
    return await http3.renderedHtml(url);
  } catch {
    return null;
  }
}
function genreQuery(href) {
  const q = href.indexOf("?");
  if (q < 0) return void 0;
  for (const pair of href.slice(q + 1).split(/[&;]/)) {
    if (pair.startsWith("genre=")) return pair.slice("genre=".length);
  }
  return void 0;
}
function appendQuery(suffix, href) {
  if (suffix.startsWith("?") && href.includes("?")) return `${href}&${suffix.slice(1)}`;
  return `${href}${suffix}`;
}
function orderBy(order) {
  switch (order) {
    case "POPULARITY":
      return "views";
    case "UPDATED":
      return "latest";
    case "NEWEST":
      return "new-manga";
    case "ALPHABETICAL":
      return "alphabet";
    case "RATING":
      return "rating";
    default:
      return void 0;
  }
}
function statusSlug(state) {
  switch (state) {
    case "ONGOING":
      return "on-going";
    case "FINISHED":
      return "end";
    case "ABANDONED":
      return "canceled";
    case "PAUSED":
      return "on-hold";
    default:
      return "upcoming";
  }
}
function pageUrlsFromDecrypted(decrypted) {
  return decrypted.replace(/[\[\]\\"]/g, "").split(",").map((s) => s.trim()).filter((s) => s !== "");
}
function isDefaultFilter(f) {
  return f.query == null && f.tags.length === 0 && f.tagsExclude.length === 0 && f.locale == null && f.states.length === 0 && f.contentTypes.length === 0 && f.year == null && f.author == null;
}
var EMPTY_FILTER = { tags: [], tagsExclude: [], states: [], contentTypes: [] };
var index_default = defineSource((ctx) => {
  const s = readSettings(ctx.params);
  const isDex = s.variant === "dex";
  const isZin = s.variant === "zin";
  const ajaxDisabled = /* @__PURE__ */ new Set();
  let mbkSearch = null;
  function announceMirrors() {
    for (const host of s.mirrorHosts) {
      const replacements = s.mirrorHosts.filter((h) => h !== host).map((h) => `https://${h}/`);
      signals2.imageFallback(`https://${host}/`, replacements);
    }
  }
  const states = () => {
    if (s.plainListing) return [];
    if (s.mbkTheme) return ["FINISHED"];
    if (isZin) return ZIN_STATES;
    return ALL_STATES;
  };
  async function mbkSearchToken(domain) {
    if (mbkSearch !== null) return { pair: mbkSearch, cached: true };
    const body = await http3.getText(`https://${domain}/`);
    const base = MBK_BASE.exec(body)?.[1];
    const token = MBK_TOKEN.exec(body)?.[1];
    if (base === void 0 || token === void 0) {
      throw errors3.parse(`${domain}: no search token on the home page`);
    }
    mbkSearch = [base, token];
    return { pair: mbkSearch, cached: false };
  }
  async function mbkListUrl(page, filter) {
    const domain = ctx.domain();
    const pagePath = page > 0 ? `page/${page + 1}/` : "";
    const query = filter.query?.trim() ?? "";
    if (query !== "") {
      const { pair, cached } = await mbkSearchToken(domain);
      const slug = query.toLowerCase().split(/[^\p{Alphabetic}\p{N}]+/u).filter((w) => w !== "").join("-");
      return { url: `${pair[0]}${pair[1]}/${slug}/${pagePath}`, cached };
    }
    if (filter.states.includes("FINISHED")) {
      return { url: `https://${domain}/manga-tag/fin/${pagePath}`, cached: false };
    }
    const tag = filter.tags[0];
    if (tag !== void 0) return { url: `https://${domain}/${s.tagPrefix}${tag.id}/${pagePath}`, cached: false };
    return { cached: false };
  }
  async function getUnlessPastEnd(url, page) {
    try {
      return await http3.getText(url);
    } catch (e) {
      if (errors3.httpStatus(e) === 404 && page > 0) {
        log2.info(`page ${page + 1} is 404 host=${ctx.domain()} \u2014 end of catalogue`);
        return null;
      }
      throw e;
    }
  }
  async function listPage(url, page) {
    const body = await getUnlessPastEnd(url, page);
    return body === null ? [] : parseMangaList(html2.parse(body, url));
  }
  async function staticList(page, order, filter) {
    const url = staticListUrl(page, order, filter);
    const body = await getUnlessPastEnd(url, page);
    return body === null ? null : { html: body, url };
  }
  function staticListUrl(page, order, filter) {
    const hasQuery = filter.query != null && filter.query !== "";
    const hasAuthor = filter.author != null && filter.author.trim() !== "";
    if (hasQuery || hasAuthor || filter.tags.length > 0 || filter.states.length > 0 || filter.year != null) {
      return searchUrl(page, order, filter);
    }
    let url = `https://${ctx.domain()}/${s.listUrl}`;
    if (page > 0) url += `page/${page + 1}/`;
    const o = orderBy(order);
    if (o !== void 0) url += `?m_orderby=${o}`;
    return url;
  }
  function plainListUrl(page, order, filter) {
    const domain = ctx.domain();
    const pagePath = page > 0 ? `page/${page + 1}/` : "";
    const o = order === "RELEVANCE" ? void 0 : orderBy(order);
    const query = filter.query?.trim() ?? "";
    if (query !== "") {
      return `https://${domain}/${pagePath}?s=${urlEncode(query)}` + (o !== void 0 ? `&m_orderby=${o}` : "");
    }
    const tag = filter.tags[0];
    if (tag !== void 0) return `https://${domain}/${s.tagPrefix}${tag.id}/${pagePath}`;
    return `https://${domain}/${s.listUrl}${pagePath}` + (o !== void 0 ? `?m_orderby=${o}` : "");
  }
  function searchUrl(page, order, filter) {
    let url = `https://${ctx.domain()}`;
    if (page > 0) url += `/page/${page + 1}`;
    url += `/?s=${urlEncode(filter.query ?? "")}&post_type=wp-manga`;
    for (const tag of filter.tags) url += `&genre[]=${tag.id}`;
    for (const state of filter.states) {
      const slug = isZin ? zinStatusSlug(state) : statusSlug(state);
      if (slug !== void 0) url += `&status[]=${slug}`;
    }
    if (filter.year != null) url += `&release=${filter.year}`;
    if (filter.author != null && filter.author !== "") {
      url += `&author=${filter.author.toLowerCase().split(" ").join("-")}`;
    }
    return url + (isZin ? "&orderby=" : "&m_orderby=") + (orderBy(order) ?? "");
  }
  function ajaxPayload(page, order, filter) {
    const f = [
      ["action", "madara_load_more"],
      ["page", String(page)],
      ["template", "madara-core/content/content-search"],
      ["vars[paged]", "1"],
      ["vars[template]", "search"],
      ["vars[meta_query][0][relation]", "AND"],
      ["vars[meta_query][relation]", "AND"],
      ["vars[post_type]", "wp-manga"],
      ["vars[post_status]", "publish"],
      // Otherwise the site's own page size desyncs the offset→page math.
      ["vars[posts_per_page]", String(s.pageSize)],
      ["vars[manga_archives_item_layout]", "default"],
      ["vars[s]", filter.query ?? ""]
    ];
    const push = (k, v) => f.push([k, v]);
    const genres2 = (index, tags, op) => {
      if (tags.length === 0) return;
      push(`vars[tax_query][${index}][taxonomy]`, "wp-manga-genre");
      push(`vars[tax_query][${index}][field]`, "slug");
      tags.forEach((tag, i) => push(`vars[tax_query][${index}][terms][${i}]`, tag.id));
      push(`vars[tax_query][${index}][operator]`, op);
    };
    genres2(0, filter.tags, "IN");
    genres2(1, filter.tagsExclude, "NOT IN");
    if (filter.year != null) {
      push("vars[tax_query][2][taxonomy]", "wp-manga-release");
      push("vars[tax_query][2][field]", "slug");
      push("vars[tax_query][2][terms][]", String(filter.year));
    }
    const author = filter.author?.trim() ?? "";
    if (author !== "") {
      push("vars[tax_query][3][taxonomy]", "wp-manga-author");
      push("vars[tax_query][3][field]", "name");
      push("vars[tax_query][3][terms][]", author);
    }
    if (filter.tags.length > 0 || filter.tagsExclude.length > 0 || filter.year != null || author !== "") {
      push("vars[tax_query][relation]", "AND");
    }
    switch (order) {
      case "POPULARITY":
      case "POPULARITY_ASC":
        push("vars[meta_key]", "_wp_manga_views");
        push("vars[orderby]", "meta_value_num");
        push("vars[order]", order === "POPULARITY" ? "desc" : "asc");
        break;
      case "UPDATED":
      case "UPDATED_ASC":
        push("vars[meta_key]", "_latest_update");
        push("vars[orderby]", "meta_value_num");
        push("vars[order]", order === "UPDATED" ? "desc" : "asc");
        break;
      case "NEWEST":
      case "NEWEST_ASC":
        push("vars[orderby]", "date");
        push("vars[order]", order === "NEWEST" ? "desc" : "asc");
        break;
      case "ALPHABETICAL":
      case "ALPHABETICAL_DESC":
        push("vars[orderby]", "post_title");
        push("vars[order]", order === "ALPHABETICAL" ? "asc" : "desc");
        break;
      case "RATING":
      case "RATING_ASC": {
        const dir = order === "RATING" ? "DESC" : "ASC";
        push("vars[meta_query][0][query_avarage_reviews][key]", "_manga_avarage_reviews");
        push("vars[meta_query][0][query_total_reviews][key]", "_manga_total_votes");
        push("vars[orderby][query_avarage_reviews]", dir);
        push("vars[orderby][query_total_reviews]", dir);
        break;
      }
      default:
        push("vars[orderby]", "");
    }
    for (const state of filter.states) {
      push("vars[meta_query][0][0][key]", "_wp_manga_status");
      push("vars[meta_query][0][0][compare]", "IN");
      push("vars[meta_query][0][0][value][]", statusSlug(state));
    }
    return f;
  }
  async function ajaxListsNothing(order) {
    const url = `https://${ctx.domain()}/wp-admin/admin-ajax.php`;
    try {
      const res = await http3.postAjax(url, { form: ajaxPayload(0, order, EMPTY_FILTER) });
      return parseMangaList(html2.parse(res.text(), url)).length === 0;
    } catch (_) {
      return true;
    }
  }
  async function searchPageListsNothing(order) {
    const url = searchUrl(0, order, EMPTY_FILTER);
    try {
      return parseMangaList(await fetchDoc(url)).length === 0;
    } catch (_) {
      return true;
    }
  }
  function makeTag(a) {
    let href = a.attr("href");
    if (href.endsWith("/")) href = href.slice(0, -1);
    const fromQuery = genreQuery(href);
    const key = fromQuery !== void 0 ? fromQuery : href.slice(href.lastIndexOf("/") + 1);
    if (key === "") return void 0;
    const title = a.text();
    if (title === "") return void 0;
    return { id: key, title: text3.titleCase(title) };
  }
  function parseMangaList(doc) {
    let cards = [];
    for (const sel of CARD_SELECTORS) {
      const found = doc.select(sel);
      if (found.length > 0) {
        cards = found;
        break;
      }
    }
    const out = [];
    for (const div of cards) {
      const a = div.first(".post-title a, h3 a, h4 a, .aqua-manga-card__title a") ?? div.first("a");
      if (a === null) continue;
      const href = attrOpt(a, "href");
      if (href === void 0) continue;
      if (href.replace(/\/+$/, "").endsWith("/undefined") || href.includes("/error-4")) continue;
      const summary = div.first(".tab-summary") ?? div.first(".item-summary");
      const title = textOpt(summary?.first("h3, h4")) ?? textOpt(
        div.first(
          ".manga-name, .post-title, .aqua-manga-card__title, .h4f-genre-card__title, .mdxr-card-copy h3, .mt-card-info h3"
        )
      ) ?? "";
      const manga = { url: href, title };
      const votes = ownTextOpt(div.first("span.total_votes"));
      const rating = votes === void 0 ? void 0 : parseF32(votes);
      if (rating !== void 0) manga.rating = Math.fround(rating / 5);
      const tags = summary ? summary.select(".mg_genres a").map(makeTag).filter((t) => t !== void 0) : [];
      manga.tags = uniqueBy(tags, (t) => t.id);
      const stateLabel = ownTextOpt(summary?.first(".mg_status")?.first(".summary-content"));
      const badge = div.first(".mt-status-badge");
      const state = (stateLabel === void 0 ? null : text3.stateFromExactLabel(stateLabel)) ?? // madara-ember cards: "● Ongoing".
      (badge === null ? null : text3.stateFromLabel(badge.text()));
      if (state !== null) manga.state = state;
      const author = ownTextOpt(summary?.first(".mg_author, .mg_artists")?.first("a"));
      if (author !== void 0) manga.author = author;
      manga.coverUrl = div.first("img")?.imageSrc() ?? null;
      out.push(manga);
    }
    return out;
  }
  function chapterRow(li) {
    const a = li.first("a");
    return {
      href: attrOpt(a, "href"),
      pText: textOpt(a?.first("p")),
      ownText: ownTextOpt(a),
      dateTitle: attrOpt(li.first("a.c-new-tag"), "title"),
      dateText: textOpt(li.first(SELECT_DATE))
    };
  }
  const chapterRows = (doc) => doc.select(SELECT_CHAPTER).map(chapterRow);
  function moreChapters(doc) {
    const button = doc.first(".chapter-readmore[data-manga-id]");
    const next = doc.first("a[rel=next][href*=chapter_page]");
    return {
      readMore: button ? {
        mangaId: button.attr("data-manga-id"),
        offset: parseUsize(button.attr("data-offset")),
        total: parseUsize(button.attr("data-total"))
      } : void 0,
      nextPage: next ? next.attr("href") : void 0
    };
  }
  function pageChapterRows(doc) {
    return { rows: chapterRows(doc), more: moreChapters(doc) };
  }
  async function chaptersFromPage(body, base) {
    return completeChapters(pageChapterRows(html2.parse(body, base)));
  }
  async function completeChapters(onPage) {
    const rows = [...onPage.rows];
    const initial = rows.length;
    rows.push(...await readMoreChapters(onPage.more.readMore, initial));
    rows.push(...await pagedChapters(onPage.more.nextPage));
    const seen = /* @__PURE__ */ new Set();
    const kept = rows.filter((r) => {
      if (r.href === void 0) return true;
      if (seen.has(r.href)) return false;
      seen.add(r.href);
      return true;
    });
    kept.reverse();
    return buildChapters(kept);
  }
  async function readMoreChapters(button, initial) {
    if (button === void 0) return [];
    const domain = ctx.domain();
    let offset = button.offset ?? initial;
    const total = button.total ?? Number.MAX_SAFE_INTEGER;
    const rows = [];
    for (let i = 0; i < 50; i++) {
      if (offset >= total) break;
      const body = `action=wp-manga-get-chapters&manga_id=${button.mangaId}&offset=${offset}`;
      let response;
      try {
        response = (await http3.postAjax(`https://${domain}/wp-admin/admin-ajax.php`, body)).text();
      } catch (_) {
        break;
      }
      let fragment;
      try {
        const data = JSON.parse(response)?.data;
        fragment = typeof data?.html === "string" ? data.html : void 0;
      } catch (_) {
        fragment = void 0;
      }
      if (fragment === void 0) break;
      const more = chapterRows(html2.parse(fragment, `https://${domain}/`));
      if (more.length === 0) break;
      offset += more.length;
      rows.push(...more);
    }
    if (rows.length > 0) log2.info(`show-more chapters host=${domain} +${rows.length}`);
    return rows;
  }
  async function pagedChapters(first) {
    const domain = ctx.domain();
    const visited = /* @__PURE__ */ new Set();
    const rows = [];
    let next = first;
    for (let i = 0; i < 50; i++) {
      let page = next;
      next = void 0;
      if (page === void 0 || page === "") break;
      const hash = page.indexOf("#");
      if (hash >= 0) page = page.slice(0, hash);
      if (visited.has(page)) break;
      visited.add(page);
      const url = ctx.absoluteUrl(page);
      let body;
      try {
        body = await http3.getText(url);
      } catch (_) {
        break;
      }
      const doc = html2.parse(body, url);
      const more = chapterRows(doc);
      const moreNext = moreChapters(doc).nextPage;
      if (more.length === 0) break;
      rows.push(...more);
      next = moreNext;
    }
    if (rows.length > 0) log2.info(`paged chapters host=${domain} +${rows.length}`);
    return rows;
  }
  async function loadChapters2(mangaUrl, postId) {
    const domain = ctx.domain();
    let base = ctx.absoluteUrl(mangaUrl);
    if (base.endsWith("/")) base = base.slice(0, -1);
    if (s.postReq) {
      if (postId !== void 0 && postId !== "") {
        const url2 = `https://${domain}/wp-admin/admin-ajax.php`;
        try {
          const res = await http3.postAjax(url2, `action=manga_get_chapters&manga=${postId}`);
          const chapters = await chaptersFromPage(res.text(), url2);
          if (chapters.length > 0) return chapters;
        } catch (_) {
        }
      }
      log2.info(`postReq chapter endpoint failed/empty host=${domain} \u2014 trying /ajax/chapters/`);
    }
    const url = `${base}/ajax/chapters/`;
    try {
      const res = await http3.postAjax(url, "");
      return await chaptersFromPage(res.text(), url);
    } catch (_) {
      return [];
    }
  }
  function buildChapters(rows) {
    const out = [];
    rows.forEach((row, i) => {
      if (row.href === void 0) return;
      const date = row.dateTitle ?? row.dateText;
      out.push({
        // The id hashes the bare link: the style query is added to the url only.
        id: row.href,
        url: appendQuery(s.stylePage, row.href),
        name: row.pText ?? row.ownText ?? `Chapter ${i + 1}`,
        number: i + 1,
        uploadDate: dates2.parseChapterDate(s.dateFormat, date)
      });
    });
    return out;
  }
  function extractPages(doc) {
    const root = doc.first(s.selectBodyPage);
    if (root === null) return void 0;
    const wrapped = [];
    for (const w of root.select(s.selectPage)) {
      for (const img of w.select("img")) {
        const src = img.imageSrc();
        if (src !== null) wrapped.push(src);
      }
    }
    const unique = uniqueBy(wrapped, (u) => u);
    if (unique.length > 0) return unique.map((u) => ({ url: ctx.absoluteUrl(u) }));
    const bare = [];
    for (const img of root.select("img")) {
      const src = img.imageSrc();
      if (src === null) continue;
      const lower = src.toLowerCase();
      if (lower.includes("/themes/") || lower.includes("logo")) continue;
      bare.push({ url: ctx.absoluteUrl(src) });
    }
    return bare;
  }
  function jsonReaderPages(script) {
    let v;
    try {
      v = JSON.parse(script.data());
    } catch (_) {
      return void 0;
    }
    const images = isObject(v) ? v["images"] : void 0;
    if (!Array.isArray(images)) return void 0;
    const out = [];
    for (const item of images) {
      const src = isObject(item) ? item["src"] : void 0;
      if (typeof src !== "string") continue;
      const trimmed = src.trim();
      if (trimmed !== "") out.push({ url: ctx.absoluteUrl(trimmed) });
    }
    return out;
  }
  function decryptProtectedPages(protector) {
    let script;
    const src = protector.attr("src");
    const prefix = "data:text/javascript;base64,";
    if (src.startsWith(prefix)) {
      const bytes = crypto3.base64Decode(src.slice(prefix.length));
      script = bytes === null ? void 0 : crypto3.utf8Decode(bytes);
    }
    if (script === void 0) script = protector.innerHtml();
    const password = sliceBetween(script, "wpmangaprotectornonce='", "';");
    const payload = sliceBetween(script, "chapter_data='", "';");
    if (password === void 0 || payload === void 0) {
      throw errors3.parse("Could not read chapter protector data");
    }
    let obj;
    try {
      obj = JSON.parse(payload.split("\\/").join("/"));
    } catch (_) {
      throw errors3.parse("Malformed chapter protector payload");
    }
    const ctText = isObject(obj) ? obj["ct"] : void 0;
    const saltHex = isObject(obj) ? obj["s"] : void 0;
    const ct = typeof ctText === "string" ? crypto3.base64Decode(ctText) : null;
    const salt = typeof saltHex === "string" ? crypto3.hexDecode(saltHex) : null;
    if (ct === null || salt === null) throw errors3.parse("Malformed chapter protector payload");
    const decrypted = crypto3.decryptSalted(ct, salt, password);
    if (decrypted === null) throw errors3.parse("Could not decrypt the chapter page list");
    const urls = pageUrlsFromDecrypted(decrypted);
    if (urls.length === 0) throw errors3.parse("Decrypted page list was empty");
    return urls.map((u) => ({ url: ctx.absoluteUrl(u) }));
  }
  async function genericPages(chapter) {
    const fullUrl = ctx.absoluteUrl(chapter.url);
    const body = await http3.getText(fullUrl);
    {
      const doc = html2.parse(body, fullUrl);
      const protector = doc.byId("chapter-protector-data");
      if (protector !== null) return decryptProtectedPages(protector);
      if (doc.exists(".chapter-type-text")) {
        const reader2 = doc.first(`${s.selectBodyPage} .text-left`) ?? doc.first(s.selectBodyPage) ?? doc.first(".reading-content");
        const paragraphs = reader2 === null ? void 0 : chapterParagraphs(reader2);
        if (paragraphs !== void 0) throw errors3.textChapter(paragraphs);
        const images = [];
        if (reader2 !== null) {
          for (const img of reader2.select("img")) {
            const src = img.imageSrc();
            if (src !== null) images.push({ url: ctx.absoluteUrl(src) });
          }
        }
        if (images.length > 0) return images;
        throw errors3.pagesUnavailable(
          "This title is a text novel, and this chapter\u2019s text couldn\u2019t be read. Comic titles from this source still work."
        );
      }
      const pages = extractPages(doc);
      if (pages !== void 0 && pages.length > 0) return pages;
      const reader = doc.byId("h4f-r2-data");
      const jsonPages = reader === null ? void 0 : jsonReaderPages(reader);
      if (jsonPages !== void 0 && jsonPages.length > 0) return jsonPages;
      if (doc.exists(SELECT_REQUIRED_LOGIN)) throw errors3.authRequired();
    }
    const rendered = await renderedOrNull(fullUrl);
    if (rendered !== null) {
      const pages = extractPages(rendered);
      if (pages !== void 0 && pages.length > 0) return pages;
    }
    throw errors3.parse(`No images found for ${fullUrl}`);
  }
  const dex = isDex ? createDexSession(ctx, genericPages) : null;
  function tagKey(href) {
    const q = href.indexOf("?");
    let path = q < 0 ? href : href.slice(0, q);
    if (path.endsWith("/")) path = path.slice(0, -1);
    const fromPath = path.split(s.tagPrefix)[1];
    const key = fromPath !== void 0 ? fromPath : genreQuery(href);
    return key === void 0 || key === "" ? void 0 : key;
  }
  function listingTags(doc) {
    const items = [];
    const menu = doc.first("header ul.second-menu");
    if (menu !== null) items.push(...menu.select("li"));
    const wrap = doc.first("div.genres_wrap ul.list-unstyled");
    if (wrap !== null) items.push(...wrap.select("li"));
    const anchors = [];
    for (const li of items) {
      const a = li.first("a");
      if (a !== null) anchors.push(a);
    }
    anchors.push(...doc.select("div.mt-genre-scroll a"));
    anchors.push(...doc.select("div.aqua-genre-pills a[href*='genre=']"));
    if (anchors.length < 10) anchors.push(...doc.select(`a[href*='/${s.tagPrefix}']`));
    const seen = /* @__PURE__ */ new Set();
    for (const a of anchors) {
      const count = a.first("span.count");
      if (count !== null && count.text().replace(/^[\s()]+|[\s()]+$/g, "") === "0") {
        const key = tagKey(a.attr("href"));
        if (key !== void 0) seen.add(key);
      }
    }
    const out = [];
    for (const a of anchors) {
      const key = tagKey(a.attr("href"));
      if (key === void 0) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      const title = ownTextOpt(a) ?? textOpt(a.first(".menu-image-title"));
      if (title === void 0) continue;
      out.push({ id: key, title: text3.titleCase(title) });
    }
    return out;
  }
  async function fetchAvailableTags() {
    const page = s.mbkTheme ? "manga-genre/romance/" : s.listUrl;
    const url = `https://${ctx.domain()}/${page}`;
    const tags = listingTags(await fetchDoc(url));
    if (tags.length >= 10 || s.plainListing) return tags;
    const searchPage = `https://${ctx.domain()}/?s=&post_type=wp-manga`;
    let doc;
    try {
      doc = await fetchDoc(searchPage);
    } catch (_) {
      return tags;
    }
    const seen = /* @__PURE__ */ new Set();
    const form = [];
    for (const div of doc.select("form.search-advanced-form div.checkbox")) {
      const id = attrOpt(div.first("input[name='genre[]']"), "value");
      if (id === void 0) continue;
      const title = textOpt(div.first("label"));
      if (title === void 0) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      form.push({ id, title: text3.titleCase(title) });
    }
    return form.length > tags.length ? form : tags;
  }
  const sortOrders = isDex ? DEX_SORT_ORDERS : s.mbkTheme ? (
    // Its catalogue ignores every order but the newest updates (admin-ajax and the page alike).
    ["UPDATED"]
  ) : s.withoutAjax || s.plainListing ? ["UPDATED", "POPULARITY", "NEWEST", "ALPHABETICAL", "RATING", "RELEVANCE"] : [
    "UPDATED",
    "UPDATED_ASC",
    "POPULARITY",
    "POPULARITY_ASC",
    "NEWEST",
    "NEWEST_ASC",
    "ALPHABETICAL",
    "ALPHABETICAL_DESC",
    "RATING",
    "RATING_ASC",
    "RELEVANCE"
  ];
  const filterCapabilities = s.plainListing ? (
    // A tag page lists one tag; it can't add a search, statuses or a year.
    { isSearchSupported: true }
  ) : isDex ? DEX_CAPABILITIES : s.mbkTheme ? (
    // Search, one genre page or the "fin" tag page: each on its own.
    { isSearchSupported: true, availableStates: states() }
  ) : {
    isSearchSupported: true,
    isSearchWithFiltersSupported: true,
    isMultipleTagsSupported: true,
    // The search page has no "exclude".
    isTagsExcludeSupported: !s.withoutAjax,
    isYearSupported: true,
    isAuthorSupported: true,
    availableStates: states()
  };
  return {
    sortOrders,
    filterCapabilities,
    listPageSize: s.pageSize,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / s.pageSize);
      const domain = ctx.domain();
      let url;
      let cachedToken = false;
      if (dex !== null) {
        url = await dex.listUrl(page, order, filter);
      } else if (s.mbkTheme) {
        ({ url, cached: cachedToken } = await mbkListUrl(page, filter));
      } else if (s.plainListing) {
        url = plainListUrl(page, order, filter);
      }
      if (url !== void 0) {
        let items2;
        let failure;
        try {
          items2 = await listPage(url, page);
        } catch (e) {
          failure = { error: e };
        }
        if (cachedToken && !(items2 !== void 0 && items2.length > 0)) {
          mbkSearch = null;
          const retry = await mbkListUrl(page, filter);
          if (retry.url !== void 0) return listPage(retry.url, page);
        }
        if (failure !== void 0) throw failure.error;
        return items2 ?? [];
      }
      let doc;
      if (s.withoutAjax) {
        const searchPage = searchUrl(page, order, filter);
        const body = await getUnlessPastEnd(searchPage, page);
        doc = body === null ? null : { html: body, url: searchPage };
      } else if (ajaxDisabled.has(domain)) {
        doc = await staticList(page, order, filter);
      } else {
        const ajaxUrl = `https://${domain}/wp-admin/admin-ajax.php`;
        try {
          const res = await http3.postAjax(ajaxUrl, { form: ajaxPayload(page, order, filter) });
          doc = { html: res.text(), url: ajaxUrl };
        } catch (e) {
          const status = errors3.httpStatus(e);
          if (status !== null && AJAX_DISABLED_CODES.includes(status)) {
            log2.info(`admin-ajax disabled (${status}) host=${domain} \u2014 using static listing pages`);
            ajaxDisabled.add(domain);
            doc = await staticList(page, order, filter);
          } else if (errorKind(e) === "firewallBlocked") {
            log2.info(`admin-ajax firewalled host=${domain} \u2014 using static listing pages`);
            ajaxDisabled.add(domain);
            signals2.liftSiteBlock(domain);
            doc = await staticList(page, order, filter);
          } else {
            throw e;
          }
        }
      }
      let items = doc === null ? [] : parseMangaList(html2.parse(doc.html, doc.url));
      if (items.length === 0 && offset === 0 && !s.withoutAjax && !ajaxDisabled.has(domain)) {
        if (!isDefaultFilter(filter) && !await ajaxListsNothing(order)) return items;
        log2.info(`admin-ajax returned no items host=${domain} \u2014 using static listing pages`);
        ajaxDisabled.add(domain);
        const loaded = await staticList(page, order, filter);
        if (loaded !== null) items = parseMangaList(html2.parse(loaded.html, loaded.url));
      }
      if (items.length === 0 && offset === 0 && s.withoutAjax && !isDefaultFilter(filter) && !await searchPageListsNothing(order)) {
        return items;
      }
      if (items.length === 0 && offset === 0) {
        log2.info(`list parse: 0 items on FIRST page host=${domain} \u2014 retrying through the web view`);
        const renderUrl = staticListUrl(page, order, filter);
        const rendered = await renderedOrNull(renderUrl);
        if (rendered !== null) items = parseMangaList(rendered);
      }
      return items;
    },
    async getDetails(manga) {
      const domain = ctx.domain();
      const pageUrl = ctx.absoluteUrl(manga.url);
      const doc = await fetchDoc(pageUrl);
      const needsAsync = !doc.exists(SELECT_TEST_ASYNC);
      const href = attrOpt(doc.first("head meta[property='og:url']"), "content") ?? manga.url;
      const holder = attrOpt(doc.first("div#manga-chapters-holder"), "data-id");
      const ratingInput = doc.first("input.rating-post-id");
      const postId = holder ?? (ratingInput === null ? void 0 : ratingInput.attr("value"));
      const title = textOpt(doc.first("h1:not(#mdxr-age-title)"));
      const altNode = doc.first(SELECT_ALT);
      const altValue = altNode === null ? null : tableValue(altNode);
      const altTitle = textOpt(altValue);
      const adult = doc.exists(".adult-confirm");
      const tags = uniqueBy(
        doc.select(s.selectGenre).map(makeTag).filter((t) => t !== void 0),
        (t) => t.id
      );
      const stateText = textOpt(doc.first(SELECT_STATE)?.last("div.summary-content"));
      const pill = doc.first(".mt-status-pill");
      const state = (stateText === void 0 ? null : text3.stateFromExactLabel(stateText)) ?? // madara-ember: "● OnGoing".
      (pill === null ? null : text3.stateFromLabel(pill.text()));
      const description = nonEmpty(
        doc.select(s.selectDesc).map((e) => e.innerHtml()).join("\n")
      );
      const onPage = needsAsync ? void 0 : pageChapterRows(doc);
      let chapters = [];
      if (isZin) {
        try {
          chapters = await loadChapters(ctx, href);
        } catch (e) {
          log2.warn(`zinmanga chapter API failed: ${e instanceof Error ? e.message : String(e)} \u2014 trying the page`);
        }
      }
      if (chapters.length === 0) {
        chapters = onPage !== void 0 ? await completeChapters(onPage) : await loadChapters2(href, postId);
      }
      if (chapters.length === 0) {
        log2.info(`no chapters in static/AJAX HTML host=${domain} \u2014 retrying with rendered page`);
        const renderUrl = ctx.absoluteUrl(href);
        const rendered = await renderedOrNull(renderUrl);
        if (rendered !== null) chapters = await completeChapters(pageChapterRows(rendered));
      }
      const out = {
        url: manga.url,
        title: title ?? manga.title,
        publicUrl: ctx.absoluteUrl(href),
        isNsfw: adult || ctx.isNsfw,
        description: description ?? null,
        chapters
      };
      if (altTitle !== void 0) out.altTitle = altTitle;
      if (tags.length > 0) out.tags = tags;
      if (state !== null) out.state = state;
      return out;
    },
    async getPages(chapter) {
      announceMirrors();
      return dex !== null ? dex.pages(chapter) : genericPages(chapter);
    },
    /**
     * Called just before each page loads (reader and downloads), so MadaraDex access is renewed
     * mid-chapter as it runs out. Never fails for it: a page Cloudflare has cached loads without access.
     */
    ...dex !== null ? {
      async getPageUrl(page) {
        await dex.ensure(false);
        return page.url;
      }
    } : {},
    async getFilterOptions() {
      if (dex !== null) {
        return {
          availableTags: await dex.genreForm(),
          availableStates: DEX_STATES,
          availableContentTypes: DEX_CONTENT_TYPES
        };
      }
      return { availableTags: await fetchAvailableTags(), availableStates: states() };
    }
  };
});
function tableValue(el) {
  let node = el;
  while (node !== null) {
    const kids = node.children();
    if (kids.length === 2) return kids[1] ?? null;
    node = node.parent();
  }
  return null;
}
export {
  index_default as default
};
