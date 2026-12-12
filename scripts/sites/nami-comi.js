// src/sites/nami-comi.ts
import {
  dates,
  defineSource,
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
async function join2(a, b) {
  const [ra, rb] = await Promise.allSettled([a, b]);
  if (ra.status === "rejected") throw ra.reason;
  if (rb.status === "rejected") throw rb.reason;
  return [ra.value, rb.value];
}
async function settleChunked(tasks, limit) {
  const out = [];
  const step = Math.max(1, limit);
  for (let i = 0; i < tasks.length; i += step) {
    out.push(...await settleAll(tasks.slice(i, i + step).map((t) => t())));
  }
  return out;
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
var INT = /^[+-]?\d+$/;
function parseF32(s) {
  return FLOAT.test(s) ? Math.fround(Number(s)) : void 0;
}
function parseInt32(s) {
  if (!INT.test(s)) return void 0;
  const n = Number(s);
  return n >= -2147483648 && n <= 2147483647 ? n : void 0;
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

// src/sites/nami-comi.ts
var API = "https://api.namicomi.com";
var API_DOMAIN = "api.namicomi.com";
var SITE_DOMAIN = "namicomi.com";
var UPLOADS = "https://uploads.namicomi.com";
var LANGUAGE = "en";
var PAGE_SIZE = 24;
var CHAPTER_BATCH = 200;
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
var TYPES = ["MANGA", "MANHWA", "MANHUA", "COMICS"];
var LOCALES = ["en", "ja", "ko", "fr", "de", "it", "pl", "pt-BR", "ru", "id", "th", "ar"];
function statusKey(state) {
  switch (state) {
    case "ONGOING":
      return "ongoing";
    case "FINISHED":
      return "completed";
    case "PAUSED":
      return "hiatus";
    case "ABANDONED":
      return "cancelled";
    default:
      return void 0;
  }
}
function typeKey(t) {
  switch (t) {
    case "MANGA":
      return "manga";
    case "MANHWA":
      return "manwha";
    // sic
    case "MANHUA":
      return "manhua";
    case "COMICS":
      return "comic";
    default:
      return void 0;
  }
}
function localized(value) {
  if (value === void 0 || value === null) return void 0;
  if (!isObject(value) || !Object.values(value).every((v) => typeof v === "string")) {
    return typeof value === "string" ? value : void 0;
  }
  const keys = Object.keys(value).sort(cmp);
  const picked = get(value, LANGUAGE) ?? (keys[0] === void 0 ? void 0 : value[keys[0]]);
  if (typeof picked !== "string") return void 0;
  const t = picked.trim();
  return t === "" ? void 0 : t;
}
function listUrl(offset, order, filter) {
  let url = `${API}/title/search?availableTranslatedLanguages[]=${LANGUAGE}&hasAvailableChapters=true&limit=${PAGE_SIZE}&offset=${offset}&includes[]=cover_art`;
  switch (order) {
    case "NEWEST":
      url += "&order[publishedAt]=desc";
      break;
    case "NEWEST_ASC":
      url += "&order[publishedAt]=asc";
      break;
    case "UPDATED":
      url += "&order[latestUploadedChapter]=desc";
      break;
    case "UPDATED_ASC":
      url += "&order[latestUploadedChapter]=asc";
      break;
    case "RATING":
      url += "&order[rating]=desc";
      break;
    case "RATING_ASC":
      url += "&order[rating]=asc";
      break;
    case "POPULARITY_ASC":
      url += "&order[views]=asc";
      break;
    default:
      url += "&order[views]=desc";
  }
  const query = filter.query?.trim();
  if (query) url += `&title=${urlEncode(query)}`;
  for (const tag of filter.tags) url += `&includedTags[]=${urlEncode(tag.id)}`;
  for (const tag of filter.tagsExclude) url += `&excludedTags[]=${urlEncode(tag.id)}`;
  for (const s of filter.states) {
    const key = statusKey(s);
    if (key !== void 0) url += `&publicationStatuses[]=${key}`;
  }
  for (const t of filter.contentTypes) {
    const key = typeKey(t);
    if (key !== void 0) url += `&types[]=${key}`;
  }
  if (filter.year !== void 0 && filter.year !== null && filter.year > 0) url += `&year=${filter.year}`;
  const locale = filter.locale?.trim();
  if (locale) url += `&originalLanguages[]=${urlEncode(locale.toLowerCase())}`;
  return url;
}
function boolMap(v) {
  if (!isObject(v)) return void 0;
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (typeof x !== "boolean") return void 0;
    out[k] = x;
  }
  return out;
}
var nami_comi_default = defineSource((ctx) => {
  const siteDomain = () => {
    const d = ctx.domain();
    return d === API_DOMAIN ? SITE_DOMAIN : d;
  };
  const referer = () => `https://${siteDomain()}/`;
  const getJson = (url) => http.getJson(url, { Referer: referer(), Accept: "application/json" });
  function mangaFrom(json, domain) {
    const id = strOf(json, "id");
    if (id === void 0) return void 0;
    const attributes = get(json, "attributes");
    if (!isObject(attributes)) return void 0;
    const title = localized(get(attributes, "title"));
    if (title === void 0) return void 0;
    const relationships = objects(get(json, "relationships"));
    const covers = relationships.filter((r) => strOf(r, "type") === "cover_art").map((r) => get(r, "attributes")).filter(isObject);
    const cover = covers.find((c) => strOf(c, "locale") === LANGUAGE) ?? covers[0];
    const coverFile = cover === void 0 ? void 0 : strOf(cover, "fileName");
    const tags = [];
    for (const rel of relationships) {
      const type = strOf(rel, "type");
      if (type === void 0 || !type.endsWith("tag")) continue;
      const tagId = strOf(rel, "id");
      if (tagId === void 0) continue;
      const relAttrs = get(rel, "attributes");
      const name = localized(isObject(relAttrs) ? get(relAttrs, "name") : void 0);
      if (name === void 0) continue;
      tags.push({ id: tagId, title: name });
    }
    const organization = relationships.find((r) => strOf(r, "type") === "organization");
    const rating = strOf(attributes, "contentRating");
    const publicationStatus = strOf(attributes, "publicationStatus");
    return {
      url: `/title/${id}`,
      title,
      publicUrl: `https://${domain}/${LANGUAGE}/title/${id}`,
      isNsfw: rating !== void 0 ? rating !== "safe" : false,
      coverUrl: coverFile === void 0 ? null : `${UPLOADS}/covers/${id}/${coverFile}.512.jpg`,
      tags: uniqueBy(tags, (t) => t.id),
      state: publicationStatus === void 0 ? null : text.stateFromLabel(publicationStatus),
      author: organization === void 0 ? null : strOf(get(organization, "attributes"), "name") ?? null,
      description: localized(get(attributes, "description")) ?? null,
      largeCoverUrl: coverFile === void 0 ? null : `${UPLOADS}/covers/${id}/${coverFile}`
    };
  }
  async function accessMap(ids) {
    const tasks = [];
    for (let i = 0; i < ids.length; i += CHAPTER_BATCH) {
      const chunk = ids.slice(i, i + CHAPTER_BATCH);
      tasks.push(async () => {
        try {
          const response = await http.request({
            url: `${API}/gating/check`,
            method: "POST",
            headers: { Origin: API, Referer: referer(), Accept: "application/json" },
            body: { json: { entities: chunk.map((id) => ({ entityId: id, entityType: "chapter" })) } }
          });
          const json = response.json();
          return boolMap(get(get(get(json, "data"), "attributes"), "map"));
        } catch {
          return void 0;
        }
      });
    }
    const results = await settleChunked(tasks, PAGE_FETCH_LIMIT);
    const map = /* @__PURE__ */ new Map();
    for (const r of results) {
      if (!r.ok || r.value === void 0) continue;
      for (const [k, v] of Object.entries(r.value)) map.set(k, v);
    }
    return map;
  }
  return {
    sortOrders: [
      "POPULARITY",
      "POPULARITY_ASC",
      "UPDATED",
      "UPDATED_ASC",
      "NEWEST",
      "NEWEST_ASC",
      "RATING",
      "RATING_ASC"
    ],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isYearSupported: true,
      isOriginalLocaleSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const root = await getJson(listUrl(offset, order, filter));
      const domain = siteDomain();
      return objects(get(root, "data")).map((m) => mangaFrom(m, domain)).filter((m) => m !== void 0);
    },
    async getDetails(manga) {
      const segments = manga.url.split("/");
      const titleId = segments[segments.length - 1] ?? "";
      const detailUrl = `${API}/title/${titleId}?includes[]=cover_art&includes[]=organization&includes[]=tag&includes[]=primary_tag&includes[]=secondary_tag`;
      const pageUrl = (offset) => `${API}/chapter?titleId=${titleId}&translatedLanguages[]=${LANGUAGE}&limit=${CHAPTER_BATCH}&offset=${offset}&order[volume]=asc&order[chapter]=asc`;
      const [detailRoot, first] = await join2(getJson(detailUrl), getJson(pageUrl(0)));
      const dataNode = get(detailRoot, "data");
      const d = isObject(dataNode) ? mangaFrom(dataNode, siteDomain()) : void 0;
      const entries = [...objects(get(first, "data"))];
      const step = entries.length;
      const metaTotal = numOf(get(first, "meta"), "total");
      const total = metaTotal !== void 0 && Number.isInteger(metaTotal) ? Math.max(metaTotal, 0) : 0;
      if (step > 0 && step < total) {
        const tasks = [];
        for (let k = 1; k < 100 && k * step < total; k++) tasks.push(() => getJson(pageUrl(k * step)));
        for (const root of await chunked(tasks, PAGE_FETCH_LIMIT)) entries.push(...objects(get(root, "data")));
      }
      const ids = entries.map((e) => strOf(e, "id")).filter((id) => id !== void 0);
      const accessible = await accessMap(ids);
      const chapters = [];
      entries.forEach((entry, index) => {
        const id = strOf(entry, "id");
        if (id === void 0) return;
        if (accessible.get(id) === false) return;
        const attributes = get(entry, "attributes");
        if (!isObject(attributes)) return;
        const chapterLabel = strOf(attributes, "chapter");
        const number = (chapterLabel === void 0 ? void 0 : parseF32(chapterLabel)) ?? index + 1;
        const volumeLabel = strOf(attributes, "volume");
        const volume = (volumeLabel === void 0 ? void 0 : parseInt32(volumeLabel)) ?? 0;
        const name = strOf(attributes, "name")?.trim();
        const dateValue = Object.prototype.hasOwnProperty.call(attributes, "publishAt") ? attributes["publishAt"] : attributes["createdAt"];
        const date = typeof dateValue === "string" ? dates.parseIsoStrict(dateValue, false) : 0;
        chapters.push({
          url: id,
          name: `Chapter ${formatNumber(number)}` + (name ? ` \u2013 ${name}` : ""),
          number,
          volume,
          uploadDate: date
        });
      });
      return {
        url: manga.url,
        title: d?.title ?? manga.title,
        ...d !== void 0 ? { isNsfw: d.isNsfw } : {},
        ...d?.coverUrl ? { coverUrl: d.coverUrl } : {},
        ...d !== void 0 && d.tags !== void 0 && d.tags.length > 0 ? { tags: d.tags } : {},
        ...d?.state ? { state: d.state } : {},
        ...d?.author ? { author: d.author } : {},
        chapters,
        ...d?.description ? { description: d.description } : {},
        ...d?.largeCoverUrl ? { largeCoverUrl: d.largeCoverUrl } : {}
      };
    },
    async getPages(chapter) {
      let root;
      try {
        root = await getJson(`${API}/images/chapter/${chapter.url}?newQualities=true`);
      } catch (e) {
        const code = errors.httpStatus(e);
        if (code === 402 || code === 403) throw errors.unsupported("This chapter needs a NamiComi subscription.");
        throw e;
      }
      const data = get(root, "data");
      const base = isObject(data) ? strOf(data, "baseUrl") : void 0;
      const hash = isObject(data) ? strOf(data, "hash") : void 0;
      if (base === void 0 || hash === void 0) return [];
      return objects(isObject(data) ? get(data, "source") : void 0).map((s) => strOf(s, "filename")).filter((f) => f !== void 0).map((f) => ({ url: `${base}/chapter/${chapter.url}/${hash}/source/${f}` }));
    },
    async getFilterOptions() {
      const root = await getJson(`${API}/title/tags`);
      const tags = [];
      for (const t of objects(get(root, "data"))) {
        const id = strOf(t, "id");
        if (id === void 0) continue;
        const title = localized(get(get(t, "attributes"), "name"));
        if (title === void 0) continue;
        tags.push({ id, title });
      }
      const key = (t) => t.title.toLowerCase();
      tags.sort((a, b) => cmp(key(a), key(b)));
      return { availableTags: tags, availableLocales: LOCALES, availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  nami_comi_default as default
};
