// src/sites/stone-scape.ts
import {
  dates,
  defineSource,
  http,
  text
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
async function settleChunked(tasks, limit) {
  const out = [];
  const step = Math.max(1, limit);
  for (let i = 0; i < tasks.length; i += step) {
    out.push(...await settleAll(tasks.slice(i, i + step).map((t) => t())));
  }
  return out;
}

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
function toAbsoluteUrl(path, host) {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function queryText(filter) {
  const q = filter.query?.trim();
  return q ? q : void 0;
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
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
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

// src/lib/chapters.ts
function noImages(chapterUrl, domain) {
  return errors.parse(`No images for ${toAbsoluteUrl(chapterUrl, domain)}`);
}

// src/lib/json.ts
import { crypto as crypto2 } from "hondana";
function isObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function get(v, key) {
  return isObject(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : void 0;
}
function nonEmptyStr(v, key) {
  const x = get(v, key);
  return typeof x === "string" && x !== "" ? x : void 0;
}
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}
function objects(v) {
  return Array.isArray(v) && v.every(isObject) ? v : [];
}
function strings(v) {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : void 0;
}

// src/sites/stone-scape.ts
var PAGE_SIZE = 24;
var CATALOGUE_PAGE = 50;
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
function listPath(offset, order, filter) {
  let url = `/api/series?page=${Math.floor(offset / PAGE_SIZE) + 1}&limit=${PAGE_SIZE}&contentType=manhwa`;
  switch (order) {
    case "POPULARITY":
      url += "&sort=popular_month";
      break;
    case "ALPHABETICAL":
      url += "&sort=title";
      break;
    case "ALPHABETICAL_DESC":
      url += "&sort=title_desc";
      break;
    default:
      break;
  }
  const query = queryText(filter);
  if (query !== void 0) url += `&search=${urlEncode(query)}`;
  if (filter.tags.length > 0) {
    const ids = filter.tags.map((t) => t.id).sort(cmp);
    url += `&genres=${ids.join(",")}`;
  }
  const status = (() => {
    switch (filter.states[0]) {
      case "ONGOING":
        return "ongoing";
      case "FINISHED":
        return "completed";
      case "PAUSED":
        return "hiatus";
      case "ABANDONED":
        return "dropped";
      default:
        return void 0;
    }
  })();
  if (status !== void 0) url += `&status=${status}`;
  return url;
}
var stone_scape_default = defineSource((ctx) => {
  const base = () => `https://${ctx.domain()}`;
  function mangaFrom(json, domain) {
    const slug = nonEmptyStr(json, "slug");
    const title = nonEmptyStr(json, "title");
    if (slug === void 0 || title === void 0) return null;
    const url = `/series/${slug}`;
    const tags = (strings(get(json, "genres")) ?? []).map((g) => ({
      id: g,
      title: text.titleCase(g.replace(/-/g, " "))
    }));
    const people = [get(json, "author"), get(json, "artist")].filter((p) => typeof p === "string").map((p) => p.trim()).filter((p) => p !== "");
    const author = uniqueBy(people, (p) => p).join(", ");
    const rating = get(json, "averageRating");
    const cover = nonEmptyStr(json, "coverUrl");
    const description = typeof get(json, "description") === "string" ? text.stripHtml(get(json, "description")) : "";
    const status = get(json, "publicationStatus");
    return {
      url,
      title,
      altTitle: nonEmptyStr(json, "originalTitle") ?? null,
      publicUrl: toAbsoluteUrl(url, domain),
      rating: typeof rating === "number" && rating > 0 ? Math.fround(rating / 5) : -1,
      coverUrl: cover === void 0 ? null : toAbsoluteUrl(cover, domain),
      tags: uniqueBy(tags, (t) => t.id),
      state: typeof status === "string" ? text.stateFromLabel(status) : null,
      author: author === "" ? null : author,
      description: description === "" ? null : description
    };
  }
  return {
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const root = await http.getJson(`${base()}${listPath(offset, order, filter)}`);
      const domain = ctx.domain();
      return objects(get(root, "data")).map((m) => mangaFrom(m, domain)).filter((m) => m !== null);
    },
    async getDetails(manga) {
      const parts = manga.url.split("/series/");
      const slug = (parts[parts.length - 1] ?? "").replace(/^\/+|\/+$/g, "");
      const root = base();
      const [info, chaptersRoot] = await settleAll([
        http.getJson(`${root}/api/series/by-slug/${slug}`),
        http.getJson(`${root}/api/series/by-slug/${slug}/chapters`)
      ]);
      const chaptersJson = unwrap(chaptersRoot);
      const infoJson = info !== void 0 && info.ok ? info.value : void 0;
      const details = isObject(infoJson) ? mangaFrom(infoJson, ctx.domain()) : null;
      const entries = objects(get(chaptersJson, "chapters")).filter((e) => get(e, "locked") !== true);
      const chapters = [];
      entries.forEach((entry, index) => {
        const id = nonEmptyStr(entry, "chapterId");
        if (id === void 0) return;
        const rawNumber = get(entry, "chapterNumber");
        const number = (typeof rawNumber === "string" ? parseF32(rawNumber) : void 0) ?? (typeof rawNumber === "number" ? Math.fround(rawNumber) : void 0) ?? index + 1;
        const titleRaw = get(entry, "title");
        const title = typeof titleRaw === "string" ? titleRaw.trim() : "";
        const when = get(entry, "publishedAt") !== void 0 ? get(entry, "publishedAt") : get(entry, "createdAt");
        chapters.push({
          url: `/chapters/${id}`,
          name: `Chapter ${formatNumber(number)}` + (title !== "" ? ` \u2013 ${title}` : ""),
          number,
          uploadDate: typeof when === "string" ? dates.parse("yyyy-MM-dd", Array.from(when).slice(0, 10).join("")) : 0
        });
      });
      chapters.sort((a, b) => a.number - b.number);
      const out = { url: manga.url, title: details?.title ?? manga.title, chapters };
      if (details?.altTitle) out.altTitle = details.altTitle;
      if (details && details.rating !== void 0) out.rating = details.rating;
      if (details?.coverUrl) out.coverUrl = details.coverUrl;
      if (details && details.tags && details.tags.length > 0) out.tags = details.tags;
      if (details?.state) out.state = details.state;
      if (details?.author) out.author = details.author;
      if (details?.description) out.description = details.description;
      return out;
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const root = await http.getJson(`${base()}/api${chapter.url}/pages`);
      const rows = objects(get(root, "pages"));
      const sorted = rows.map((row, i) => ({ row, i, n: intOf(row, "pageNumber") ?? 0 })).sort((a, b) => a.n - b.n || a.i - b.i).map((x) => x.row);
      const pages = sorted.filter((p) => (typeof get(p, "delivery") === "string" ? get(p, "delivery") : "public") === "public").map((p) => nonEmptyStr(p, "url")).filter((u) => u !== void 0).map((u) => ({ url: toAbsoluteUrl(u, domain) }));
      if (pages.length === 0) throw noImages(chapter.url, domain);
      return pages;
    },
    async getFilterOptions() {
      const root = base();
      const pageUrl = (page) => `${root}/api/series?page=${page}&limit=${CATALOGUE_PAGE}&contentType=manhwa`;
      const [genres, first] = await settleAll([http.getJson(`${root}/api/genres`), http.getJson(pageUrl(1))]);
      const genresJson = unwrap(genres);
      const used = /* @__PURE__ */ new Set();
      const addUsed = (series) => {
        for (const m of objects(get(series, "data"))) for (const g of strings(get(m, "genres")) ?? []) used.add(g);
      };
      if (first.ok) {
        addUsed(first.value);
        const pages = Math.min(intOf(get(first.value, "pagination"), "totalPages") ?? 0, 10);
        const tasks = [];
        for (let p = 2; p <= pages; p++) tasks.push(() => http.getJson(pageUrl(p)));
        for (const series of await settleChunked(tasks, PAGE_FETCH_LIMIT)) {
          if (!series.ok) break;
          addUsed(series.value);
        }
      }
      const tags = [];
      for (const g of objects(get(genresJson, "genres"))) {
        const slug = get(g, "slug");
        const label = get(g, "label");
        if (typeof slug !== "string" || typeof label !== "string") continue;
        if (used.size === 0 || used.has(slug)) tags.push({ id: slug, title: label });
      }
      return { availableTags: tags, availableStates: STATES };
    }
  };
});
export {
  stone_scape_default as default
};
