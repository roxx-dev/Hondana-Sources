// src/sites/manhua-top.ts
import {
  dates,
  defineSource,
  errors as errors2,
  html as html2,
  http as http2,
  text as text2
} from "hondana";

// src/lib/json.ts
import { crypto } from "hondana";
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
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}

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
async function join2(a, b) {
  const [ra, rb] = await Promise.allSettled([a, b]);
  if (ra.status === "rejected") throw ra.reason;
  if (rb.status === "rejected") throw rb.reason;
  return [ra.value, rb.value];
}
async function chunked(tasks, limit) {
  const out = [];
  const step = Math.max(1, limit);
  for (let i = 0; i < tasks.length; i += step) {
    out.push(...await joinAll(tasks.slice(i, i + step).map((t) => t())));
  }
  return out;
}

// src/lib/chapters.ts
import { errors } from "hondana";

// src/lib/url.ts
import { crypto as crypto2 } from "hondana";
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
function trimSpaces(s) {
  return s.replace(TRIM_SPACES, "");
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
var FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
function parseF64(s) {
  return FLOAT.test(s) ? Number(s) : void 0;
}

// src/lib/chapters.ts
function noImages(chapterUrl, domain) {
  return errors.parse(`No images for ${toAbsoluteUrl(chapterUrl, domain)}`);
}
function requirePages(urls, chapterUrl, domain) {
  const unique = uniqueBy(urls, (u) => u);
  if (unique.length === 0) throw noImages(chapterUrl, domain);
  return unique.map((url) => ({ url }));
}

// src/lib/dom.ts
import { html, http, text } from "hondana";
function textOpt(el) {
  const t = el?.text() ?? "";
  return t === "" ? void 0 : t;
}

// src/sites/manhua-top.ts
var PAGE_SIZE = 24;
var CHAPTERS_PER_PAGE = 30;
var MAX_GENRES = 10;
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
var TYPES = ["MANGA", "MANHWA", "MANHUA"];
var statusSlug = (s) => s === "ONGOING" ? "on-going" : s === "FINISHED" ? "end" : s === "PAUSED" ? "on-hold" : s === "ABANDONED" ? "canceled" : void 0;
var typeName = (t) => t === "MANGA" ? "Manga" : t === "MANHWA" ? "Manhwa" : t === "MANHUA" ? "Manhua" : void 0;
function listPath(offset, order, filter) {
  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const keyword = trimSpaces(filter.query ?? "");
  if ([...keyword].length === 1) throw errors2.unsupported("Search needs at least 2 characters.");
  const query = [];
  let path;
  if (keyword === "") {
    path = page > 1 ? `/series/page/${page}/` : "/series/";
  } else {
    if (page > 1) query.push(`page=${page}`);
    path = `/search/${urlEncode(keyword)}/`;
  }
  if (order === "POPULARITY") query.push("sort=trending-week");
  else if (order === "NEWEST") query.push("sort=newest");
  else if (order === "ALPHABETICAL") query.push("sort=title");
  else if (order === "RATING") query.push("sort=rating");
  else if (order !== "RELEVANCE") query.push("sort=latest_update");
  const type = filter.contentTypes.map(typeName).find((t) => t !== void 0);
  if (type !== void 0) query.push(`manga_type=${type}`);
  const status = filter.states.map(statusSlug).find((s) => s !== void 0);
  if (status !== void 0) query.push(`status=${status}`);
  const genres = filter.tags.map((t) => t.id).sort(cmp);
  genres.length = Math.min(genres.length, MAX_GENRES);
  if (genres.length > 0) query.push(`genre=${genres.join(",")}`);
  return query.length === 0 ? path : `${path}?${query.join("&")}`;
}
var manhua_top_default = defineSource((ctx) => {
  function getJson(url) {
    return http2.getJson(url, {
      Referer: `https://${ctx.domain()}/`,
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest"
    });
  }
  function api(endpoint, path, resource) {
    let url = `https://${ctx.domain()}/api/${endpoint}?`;
    if (resource !== void 0) url += `resource=${resource}&`;
    return getJson(`${url}path=${urlEncode(path)}`);
  }
  async function chapterPage(base, page) {
    const root = await api("reader", `${base}?tab=chapters&chapter_page=${page}`, "chapters");
    const items = get(root, "items");
    return { items: Array.isArray(items) ? items : [], total: intOf(root, "total") ?? 0 };
  }
  async function chapterEntries(mangaPath) {
    const base = mangaPath.endsWith("/") ? mangaPath : `${mangaPath}/`;
    const first = await chapterPage(base, 1);
    const items = [...first.items];
    const pages = Math.floor((first.total + CHAPTERS_PER_PAGE - 1) / CHAPTERS_PER_PAGE);
    if (pages > 1) {
      const fetches = [];
      for (let page = 2; page <= pages; page++) fetches.push(() => chapterPage(base, page));
      for (const batch of await chunked(fetches, PAGE_FETCH_LIMIT)) items.push(...batch.items);
    }
    const entries = [];
    for (const item of items) {
      if (typeof get(item, "path") !== "string") continue;
      const slug = strOf(item, "slug");
      if (slug === void 0 || slug === "") continue;
      const rawTitle = strOf(item, "title");
      const title = rawTitle === void 0 ? "" : text2.decodeHtmlEntities(rawTitle);
      const rawExtra = strOf(item, "extra");
      const extra = rawExtra === void 0 ? "" : trimSpaces(rawExtra);
      const date = strOf(item, "date");
      entries.push({
        url: `${base}${slug}/`,
        title: title !== "" ? title : slug,
        extra: extra !== "" ? extra : void 0,
        date: date === void 0 ? 0 : dates.parseIsoStrict(date, false)
      });
    }
    return uniqueBy(entries, (e) => e.url).reverse();
  }
  return {
    sortOrders: ["POPULARITY", "UPDATED", "NEWEST", "ALPHABETICAL", "RATING"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const path = listPath(offset, order, filter);
      const root = await api("discovery", path);
      const domain = ctx.domain();
      const items = get(root, "items");
      const out = [];
      for (const item of Array.isArray(items) ? items : []) {
        const url = strOf(item, "path");
        const rawTitle = strOf(item, "title");
        const title = rawTitle === void 0 ? "" : text2.decodeHtmlEntities(rawTitle);
        if (url === void 0 || url === "" || title === "") continue;
        const status = strOf(item, "status");
        const thumbnail = strOf(item, "thumbnail");
        out.push({
          url,
          title,
          publicUrl: toAbsoluteUrl(url, domain),
          coverUrl: thumbnail === void 0 ? null : toAbsoluteUrl(thumbnail, domain),
          state: STATES.find((s) => statusSlug(s) === status) ?? null
        });
      }
      return out;
    },
    async getDetails(manga) {
      const domain = ctx.domain();
      const pageUrl = toAbsoluteUrl(manga.url, domain);
      const [source, entries] = await join2(http2.getText(pageUrl), chapterEntries(manga.url));
      const doc = html2.parse(source, pageUrl);
      const metadata = (name) => {
        const out = [];
        for (const dt of doc.select(".metadata-list dt")) {
          if (trimSpaces(dt.text()) !== name) continue;
          for (const a of dt.nextSibling()?.select("a") ?? []) {
            const t = textOpt(a);
            if (t !== void 0 && t !== "Updating") out.push(t);
          }
        }
        return out;
      };
      const tags = [];
      for (const a of doc.select(".genre-chips a, .tags-chips a")) {
        const name = textOpt(a);
        if (name === void 0) continue;
        const key = a.attr("href").split("/").reverse().find((s) => s !== "") ?? name.toLowerCase();
        tags.push({ id: key, title: name });
      }
      const authors = uniqueBy([...metadata("Author"), ...metadata("Artist")], (p) => p);
      const ratingText = textOpt(doc.first(".detail-stats .card-rating"));
      const ratingNumber = ratingText === void 0 ? void 0 : parseF64(ratingText);
      const coverRaw = doc.first(".detail-cover img")?.imageSrc();
      const cover = coverRaw === null || coverRaw === void 0 ? void 0 : toAbsoluteUrl(coverRaw, domain);
      const status = textOpt(doc.first(".detail-stats .status-badge"));
      const chapters = entries.map((entry, index) => ({
        url: entry.url,
        name: [entry.title, entry.extra].filter((s) => s !== void 0).join(" \u2013 "),
        number: text2.chapterNumber(entry.title) ?? index + 1,
        uploadDate: entry.date
      }));
      return {
        url: manga.url,
        title: textOpt(doc.first("h1#manga-title")) ?? manga.title,
        altTitle: textOpt(doc.first("p.alternative-title")) ?? manga.altTitle ?? null,
        publicUrl: toAbsoluteUrl(manga.url, domain),
        rating: ratingNumber === void 0 ? manga.rating : Math.fround(Math.fround(ratingNumber) / 5),
        coverUrl: manga.coverUrl ?? cover ?? null,
        tags: uniqueBy(tags, (t) => t.id),
        state: (status === void 0 ? null : text2.stateFromLabel(status)) ?? manga.state ?? null,
        author: authors.length === 0 ? null : authors.join(", "),
        description: textOpt(doc.first(".rich-content.synopsis")) ?? null,
        largeCoverUrl: cover ?? null,
        chapters
      };
    },
    async getPages(chapter) {
      const urls = [];
      for (let page = 1; page <= 50; page++) {
        const path = page > 1 ? `${chapter.url}?content_page=${page}` : chapter.url;
        const root = await api("reader", path, "content");
        const images = get(root, "images");
        for (const i of Array.isArray(images) ? images : []) {
          const u = strOf(i, "url");
          if (u !== void 0) urls.push(u);
        }
        if (get(root, "hasMore") !== true) break;
      }
      const domain = ctx.domain();
      return requirePages(urls.map((u) => toAbsoluteUrl(u, domain)), chapter.url, domain);
    },
    async getFilterOptions() {
      const tags = [];
      for (let page = 1; page <= 20; page++) {
        const root = await getJson(`https://${ctx.domain()}/api/genres?page=${page}`);
        const terms = get(root, "terms");
        for (const term of Array.isArray(terms) ? terms : []) {
          if ((intOf(term, "count") ?? 0) <= 0) continue;
          const rawId = get(term, "id");
          const idInt = intOf(term, "id");
          const id = typeof rawId === "string" ? rawId : idInt !== void 0 ? String(idInt) : void 0;
          const name = strOf(term, "name");
          if (id === void 0 || name === void 0) continue;
          tags.push({ id, title: text2.decodeHtmlEntities(name) });
        }
        if (get(root, "hasMore") !== true) break;
      }
      const key = (t) => t.title.toLowerCase();
      tags.sort((a, b) => cmp(key(a), key(b)));
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  manhua_top_default as default
};
