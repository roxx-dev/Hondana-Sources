// src/engines/ezmanhwa/index.ts
import {
  defineSource,
  dates,
  errors,
  http,
  text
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
function numOf(v, key) {
  const x = get(v, key);
  return typeof x === "number" ? x : void 0;
}
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}
function idKey(n) {
  return n !== void 0 && Number.isSafeInteger(n) && n >= 0 ? n : void 0;
}
function objects(v) {
  return Array.isArray(v) && v.every(isObject) ? v : [];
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
async function chunked(tasks, limit) {
  const out = [];
  const step = Math.max(1, limit);
  for (let i = 0; i < tasks.length; i += step) {
    out.push(...await joinAll(tasks.slice(i, i + step).map((t) => t())));
  }
  return out;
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
function seriesSlugIn(url) {
  const parts = url.split("/series/");
  return (parts[parts.length - 1] ?? "").split("/")[0] ?? "";
}

// src/engines/ezmanhwa/index.ts
var PAGE_SIZE = 20;
var CHAPTER_PAGE_SIZE = 100;
var JSON_HEADERS = { Accept: "application/json, text/plain, */*" };
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
var TYPES = ["MANGA", "MANHWA", "MANHUA"];
function sortValue(order) {
  switch (order) {
    case "POPULARITY":
      return "popular";
    case "NEWEST":
      return "newest";
    case "ALPHABETICAL":
      return "alphabetical";
    default:
      return "latest";
  }
}
function statusValue(state) {
  switch (state) {
    case "FINISHED":
      return "COMPLETED";
    case "PAUSED":
      return "HIATUS";
    case "ABANDONED":
      return "DROPPED";
    default:
      return "ONGOING";
  }
}
function typeValue(t) {
  switch (t) {
    case "MANGA":
      return "MANGA";
    case "MANHWA":
      return "MANHWA";
    case "MANHUA":
      return "MANHUA";
    default:
      return void 0;
  }
}
var index_default = defineSource((ctx) => {
  const configuredBase = ctx.params["apiBase"];
  const apiBase = () => typeof configuredBase === "string" ? configuredBase : `https://api.${ctx.domain()}/api/v1`;
  function listUrl(offset, order, filter) {
    const page = Math.floor(offset / PAGE_SIZE) + 1;
    const api = apiBase();
    const query = filter.query?.trim();
    if (query) return `${api}/series/search?q=${urlEncode(query)}&page=${page}&perPage=${PAGE_SIZE}`;
    let url = `${api}/series?page=${page}&perPage=${PAGE_SIZE}&sort=${sortValue(order)}`;
    if (filter.tags.length > 0) url += "&genres=" + filter.tags.map((t) => urlEncode(t.id)).join(",");
    const state = filter.states[0];
    if (state !== void 0) url += `&status=${statusValue(state)}`;
    const first = filter.contentTypes[0];
    const type = first === void 0 ? void 0 : typeValue(first);
    if (type !== void 0) url += `&type=${type}`;
    return url;
  }
  function mangaFrom(json) {
    const slug = nonEmpty(strOf(json, "slug"));
    const title = nonEmpty(strOf(json, "title"));
    if (slug === void 0 || title === void 0) return void 0;
    const tags = [];
    for (const genre of objects(get(json, "genres"))) {
      const name = nonEmpty(strOf(genre, "name"));
      if (name === void 0) continue;
      tags.push({ id: strOf(genre, "slug") ?? name.toLowerCase(), title: text.titleCase(name) });
    }
    const authors = uniqueBy(
      [strOf(json, "author"), strOf(json, "artist")].flatMap((a) => nonEmpty(a?.trim()) ?? []),
      (a) => a
    );
    const rating = numOf(json, "avgRating");
    const rawDescription = strOf(json, "description");
    const description = rawDescription === void 0 ? void 0 : nonEmpty(text.stripHtml(rawDescription));
    return {
      url: `/series/${slug}`,
      title,
      altTitle: nonEmpty(strOf(json, "alternativeTitles")) ?? null,
      rating: rating === void 0 ? -1 : Math.fround(rating / 5),
      coverUrl: nonEmpty(strOf(json, "cover")) ?? null,
      tags: uniqueBy(tags, (t) => t.id),
      state: (() => {
        const status = strOf(json, "status");
        return status === void 0 ? null : text.stateFromLabel(status);
      })(),
      author: nonEmpty(authors.join(", ")) ?? null,
      description: description ?? null
    };
  }
  function chaptersFrom(slug, entries) {
    const readable = [...entries].reverse().filter((e) => get(e, "requiresPurchase") !== true);
    const out = [];
    readable.forEach((entry, index) => {
      const chapterSlug = nonEmpty(strOf(entry, "slug"));
      if (chapterSlug === void 0) return;
      const n = numOf(entry, "number");
      const number = n === void 0 ? index + 1 : Math.fround(n);
      const title = nonEmpty(strOf(entry, "title")?.trim());
      const created = strOf(entry, "createdAt");
      out.push({
        id: idKey(intOf(entry, "id")),
        url: `/series/${slug}/chapters/${chapterSlug}`,
        name: `Chapter ${formatNumber(number)}` + (title === void 0 ? "" : ` \u2013 ${title}`),
        number,
        uploadDate: created === void 0 ? 0 : dates.parse("yyyy-MM-dd", Array.from(created).slice(0, 10).join(""))
      });
    });
    return out;
  }
  return {
    sortOrders: ["POPULARITY", "UPDATED", "NEWEST", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const root = await http.getJson(listUrl(offset, order, filter), JSON_HEADERS);
      return objects(get(root, "data")).flatMap((j) => mangaFrom(j) ?? []);
    },
    async getFilterOptions() {
      const root = await http.getJson(`${apiBase()}/series/genres`, JSON_HEADERS);
      const tags = [];
      if (Array.isArray(root)) {
        for (const genre of root) {
          const id = strOf(genre, "slug")?.trim();
          const name = strOf(genre, "name")?.trim();
          if (id === void 0 || id === "" || name === void 0 || name === "") continue;
          tags.push({ id, title: text.titleCase(name) });
        }
      }
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES, availableContentTypes: TYPES };
    },
    async getDetails(manga) {
      const slug = seriesSlugIn(manga.url);
      const api = apiBase();
      const pageUrl = (page) => `${api}/series/${slug}/chapters?page=${page}&perPage=${CHAPTER_PAGE_SIZE}&sort=desc`;
      const [info, first] = await Promise.all([
        http.getJson(`${api}/series/${slug}`, JSON_HEADERS),
        http.getJson(pageUrl(1), JSON_HEADERS)
      ]);
      const details = mangaFrom(info);
      const entries = objects(get(first, "data"));
      const totalPagesRaw = numOf(first, "totalPages");
      const totalPages = Math.min(totalPagesRaw !== void 0 && Number.isInteger(totalPagesRaw) ? totalPagesRaw : 1, 100);
      const urls = [];
      for (let p = 2; p <= totalPages; p++) urls.push(pageUrl(p));
      for (const root of await chunked(urls.map((u) => () => http.getJson(u, JSON_HEADERS)), PAGE_FETCH_LIMIT)) {
        entries.push(...objects(get(root, "data")));
      }
      const chapters = chaptersFrom(slug, entries);
      if (details === void 0) {
        return { url: manga.url, title: manga.title, chapters };
      }
      return {
        url: manga.url,
        title: details.title,
        altTitle: details.altTitle ?? manga.altTitle,
        rating: details.rating,
        coverUrl: details.coverUrl ?? manga.coverUrl,
        tags: details.tags && details.tags.length > 0 ? details.tags : manga.tags,
        state: details.state ?? manga.state,
        author: details.author ?? manga.author,
        chapters,
        description: details.description ?? manga.description
      };
    },
    async getPages(chapter) {
      const root = await http.getJson(`${apiBase()}${chapter.url}`, JSON_HEADERS);
      if (get(root, "requiresPurchase") === true) {
        throw errors.unsupported(`This chapter needs coins on ${ctx.title}.`);
      }
      const images = objects(get(root, "images")).map((img, i) => {
        const order = numOf(img, "order");
        return { img, i, order: order !== void 0 && Number.isInteger(order) ? order : 0 };
      });
      images.sort((a, b) => a.order - b.order || a.i - b.i);
      const pages = images.flatMap(({ img }) => {
        const u = nonEmpty(strOf(img, "url"));
        return u === void 0 ? [] : [{ url: u }];
      });
      if (pages.length === 0) throw errors.parse(`No images for ${ctx.absoluteUrl(chapter.url)}`);
      return pages;
    }
  };
});
export {
  index_default as default
};
