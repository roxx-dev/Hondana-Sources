// src/sites/manga-dex.ts
import {
  dates,
  defineSource,
  errors,
  http,
  signals,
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
function queryItemEncode(s) {
  try {
    return encodeURIComponent(s).replace(/%(?:24|2C|2F|3A|3B|3F|40)/g, (m) => String.fromCharCode(parseInt(m.slice(1), 16)));
  } catch {
    return encodeWith(s, (c) => /[A-Za-z0-9\-._~!$'()*,;:@/?]/.test(c));
  }
}

// src/sites/manga-dex.ts
var API_DOMAIN = "api.mangadex.org";
var SITE_DOMAIN = "mangadex.org";
var PAGE_SIZE = 20;
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
var LOCALES = ["ja", "ko", "zh", "zh-hk", "en", "id", "vi", "th", "fr", "es", "pt-br", "ru", "de", "it", "pl", "tr"];
var DEMOGRAPHICS = [
  ["shounen", "Shounen"],
  ["shoujo", "Shoujo"],
  ["seinen", "Seinen"],
  ["josei", "Josei"],
  ["none", "None"]
];
var DEMOGRAPHIC_PREFIX = "demographic:";
var API_HEADERS = { "User-Agent": "Hondana/0.1.0" };
function apiUrl(path, items) {
  const query = items.map(([k, v]) => `${queryItemEncode(k)}=${queryItemEncode(v)}`).join("&");
  return `https://${API_DOMAIN}${path}?${query}`;
}
function objectsOpt(v) {
  if (!Array.isArray(v)) return null;
  return v.every(isObject) ? v : null;
}
var sortedKeys = (o) => Object.keys(o).sort(cmp);
function localizedString(dict) {
  if (!isObject(dict)) return void 0;
  const en = get(dict, "en");
  if (typeof en === "string") return en;
  const first = sortedKeys(dict)[0];
  const v = first === void 0 ? void 0 : dict[first];
  return typeof v === "string" ? v : void 0;
}
function localizedStringList(arr) {
  const list = objectsOpt(arr);
  if (list === null) return void 0;
  for (const a of list) {
    const en = strOf(a, "en");
    if (en !== void 0) return en;
  }
  const first = list[0];
  if (first === void 0) return void 0;
  const key = sortedKeys(first)[0];
  const v = key === void 0 ? void 0 : first[key];
  return typeof v === "string" ? v : void 0;
}
function extractCoverUrl(mangaId, relationships) {
  const cover = relationships.find((r) => strOf(r, "type") === "cover_art");
  if (cover === void 0) return void 0;
  const fileName = strOf(get(cover, "attributes"), "fileName");
  return fileName === void 0 ? void 0 : `https://uploads.mangadex.org/covers/${mangaId}/${fileName}.256.jpg`;
}
function nameOf(kind, relationships) {
  const rel = relationships.find((r) => strOf(r, "type") === kind);
  if (rel === void 0) return void 0;
  return strOf(get(rel, "attributes"), "name");
}
function tagOf(item) {
  const id = strOf(item, "id");
  if (id === void 0) return void 0;
  const name = get(get(get(item, "attributes"), "name"), "en");
  return typeof name === "string" ? { id, title: name } : void 0;
}
function tagsOf(attributes) {
  const tags = (objectsOpt(get(attributes, "tags")) ?? []).map(tagOf).filter((t) => t !== void 0);
  return uniqueBy(tags, (t) => t.id);
}
function stateRawValue(state) {
  switch (state) {
    case "ONGOING":
      return "ongoing";
    case "FINISHED":
      return "completed";
    case "ABANDONED":
      return "cancelled";
    case "PAUSED":
      return "hiatus";
    default:
      return void 0;
  }
}
function sortKey(order) {
  switch (order) {
    case "UPDATED":
      return ["latestUploadedChapter", "desc"];
    case "UPDATED_ASC":
      return ["latestUploadedChapter", "asc"];
    case "POPULARITY":
      return ["followedCount", "desc"];
    case "POPULARITY_ASC":
      return ["followedCount", "asc"];
    case "NEWEST":
      return ["createdAt", "desc"];
    case "NEWEST_ASC":
    case "OLDEST":
      return ["createdAt", "asc"];
    case "ALPHABETICAL":
      return ["title", "asc"];
    case "ALPHABETICAL_DESC":
      return ["title", "desc"];
    case "RATING":
      return ["rating", "desc"];
    case "RATING_ASC":
      return ["rating", "asc"];
    case "RELEVANCE":
      return ["relevance", "desc"];
  }
}
var demographicOf = (tag) => tag.id.startsWith(DEMOGRAPHIC_PREFIX) ? tag.id.slice(DEMOGRAPHIC_PREFIX.length) : void 0;
function listUrl(offset, order, filter, author) {
  const [sortField, direction] = sortKey(order);
  const items = [
    ["limit", String(PAGE_SIZE)],
    ["offset", String(offset)],
    ["includes[]", "cover_art"],
    ["includes[]", "author"],
    ["contentRating[]", "safe"],
    ["contentRating[]", "suggestive"],
    ["contentRating[]", "erotica"],
    // Otherwise titles with no English chapters slip through with an empty feed.
    ["availableTranslatedLanguage[]", "en"],
    ["hasAvailableChapters", "true"],
    [`order[${sortField}]`, direction]
  ];
  const query = filter.query?.trim();
  if (query) items.push(["title", query]);
  const isDemographic = (t) => t.id.startsWith(DEMOGRAPHIC_PREFIX);
  for (const t of filter.tags) if (!isDemographic(t)) items.push(["includedTags[]", t.id]);
  for (const t of filter.tagsExclude) if (!isDemographic(t)) items.push(["excludedTags[]", t.id]);
  const included = filter.tags.map(demographicOf).filter((d) => d !== void 0);
  const excluded = filter.tagsExclude.map(demographicOf).filter((d) => d !== void 0);
  if (included.length > 0 || excluded.length > 0) {
    const wanted = DEMOGRAPHICS.map(([key]) => key).filter(
      (k) => (included.length === 0 || included.includes(k)) && !excluded.includes(k)
    );
    if (wanted.length === 0) return null;
    for (const k of wanted) items.push(["publicationDemographic[]", k]);
  }
  for (const s of filter.states) {
    const raw = stateRawValue(s);
    if (raw !== void 0) items.push(["status[]", raw]);
  }
  if (filter.locale) items.push(["originalLanguage[]", filter.locale]);
  if (filter.year !== void 0 && filter.year !== null && filter.year > 0) items.push(["year", String(filter.year)]);
  if (author !== void 0) items.push(["authorOrArtist", author]);
  return apiUrl("/manga", items);
}
var manga_dex_default = defineSource((ctx) => {
  const siteDomain = () => {
    const d = ctx.domain();
    return d === API_DOMAIN ? SITE_DOMAIN : d;
  };
  function announceImageHeaders() {
    for (const host of ["mangadex.org", "mangadex.network"]) signals.imageHeaders(host, { ...API_HEADERS });
  }
  function parseChapter(item) {
    const id = strOf(item, "id");
    if (id === void 0) return void 0;
    const attributes = get(item, "attributes");
    if (!isObject(attributes)) return void 0;
    const external = strOf(attributes, "externalUrl");
    if (external !== void 0 && external !== "") return void 0;
    const chapterLabel = strOf(attributes, "chapter");
    const number = (chapterLabel === void 0 ? void 0 : parseF32(chapterLabel)) ?? 0;
    const title = strOf(attributes, "title")?.trim();
    const relationships = objectsOpt(get(item, "relationships")) ?? [];
    const volume = strOf(attributes, "volume");
    const publishAt = strOf(attributes, "publishAt");
    return {
      url: id,
      name: title ? title : `Chapter ${formatNumber(number)}`,
      number,
      volume: (volume === void 0 ? void 0 : parseInt32(volume)) ?? 0,
      scanlator: nameOf("scanlation_group", relationships) ?? null,
      uploadDate: publishAt === void 0 ? 0 : dates.parseIso(publishAt)
    };
  }
  function parseManga(item, domain) {
    const id = strOf(item, "id");
    if (id === void 0) return void 0;
    const attributes = get(item, "attributes");
    if (!isObject(attributes)) return void 0;
    const rels = objectsOpt(get(item, "relationships")) ?? [];
    const status = strOf(attributes, "status");
    return {
      url: id,
      title: localizedString(get(attributes, "title")) ?? "",
      publicUrl: `https://${domain}/title/${id}`,
      isNsfw: strOf(attributes, "contentRating") === "pornographic",
      coverUrl: extractCoverUrl(id, rels) ?? null,
      tags: tagsOf(attributes),
      state: status === void 0 ? null : text.stateFromLabel(status),
      author: nameOf("author", rels) ?? null,
      description: localizedString(get(attributes, "description")) ?? null
    };
  }
  async function authorId(name) {
    const json = await http.getJson(apiUrl("/author", [["name", name], ["limit", "20"]]), API_HEADERS);
    const rows = objectsOpt(get(json, "data")) ?? [];
    const wanted = name.toLowerCase();
    const nameLower = (r) => (strOf(get(r, "attributes"), "name") ?? "").toLowerCase();
    const best = rows.find((r) => nameLower(r) === wanted) ?? rows[0];
    return best === void 0 ? void 0 : strOf(best, "id");
  }
  async function fetchAllChapters(mangaId) {
    const feedUrl = (offset) => apiUrl(`/manga/${mangaId}/feed`, [
      ["limit", "500"],
      ["offset", String(offset)],
      ["translatedLanguage[]", "en"],
      ["order[chapter]", "asc"],
      ["includes[]", "scanlation_group"]
    ]);
    const first = await http.getJson(feedUrl(0), API_HEADERS);
    const data = objectsOpt(get(first, "data"));
    if (data === null) return [];
    const chapters = data.map(parseChapter).filter((c) => c !== void 0);
    const step = data.length;
    const rawTotal = numOf(first, "total");
    const total = rawTotal !== void 0 && Number.isInteger(rawTotal) ? rawTotal : 0;
    if (step > 0 && step < total) {
      const tasks = [];
      for (let k = 1; k < 50 && k * step < total; k++) tasks.push(() => http.getJson(feedUrl(k * step), API_HEADERS));
      for (const json of await chunked(tasks, PAGE_FETCH_LIMIT)) {
        for (const c of objectsOpt(get(json, "data")) ?? []) {
          const parsed = parseChapter(c);
          if (parsed !== void 0) chapters.push(parsed);
        }
      }
    }
    return chapters;
  }
  return {
    sortOrders: [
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
    ],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isYearSupported: true,
      isOriginalLocaleSupported: true,
      isAuthorSupported: true,
      availableStates: STATES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      announceImageHeaders();
      let author;
      const name = filter.author?.trim();
      if (name) {
        author = await authorId(name);
        if (author === void 0) return [];
      }
      const url = listUrl(offset, order, filter, author);
      if (url === null) return [];
      const json = await http.getJson(url, API_HEADERS);
      const data = objectsOpt(get(json, "data"));
      if (data === null) throw errors.parse("Invalid MangaDex list response");
      const domain = siteDomain();
      return data.map((m) => parseManga(m, domain)).filter((m) => m !== void 0);
    },
    async getDetails(manga) {
      announceImageHeaders();
      const mangaId = manga.url;
      const url = `https://${API_DOMAIN}/manga/${mangaId}?includes[]=cover_art&includes[]=author&includes[]=tag`;
      const [json, chapters] = await join2(http.getJson(url, API_HEADERS), fetchAllChapters(mangaId));
      const data = get(json, "data");
      if (!isObject(data)) throw errors.parse("Invalid MangaDex details response");
      const attributes = get(data, "attributes");
      const attrs = isObject(attributes) ? attributes : {};
      const relationships = objectsOpt(get(data, "relationships")) ?? [];
      const altTitle = localizedStringList(get(attrs, "altTitles"));
      const isNsfw = strOf(attrs, "contentRating") === "pornographic";
      const coverUrl = extractCoverUrl(mangaId, relationships);
      const status = strOf(attrs, "status");
      return {
        url: manga.url,
        title: manga.title,
        altTitle: altTitle ?? null,
        publicUrl: `https://${siteDomain()}/title/${mangaId}`,
        isNsfw,
        coverUrl: coverUrl ?? null,
        largeCoverUrl: coverUrl ?? null,
        tags: tagsOf(attrs),
        state: status === void 0 ? null : text.stateFromLabel(status),
        author: nameOf("author", relationships) ?? null,
        description: localizedString(get(attrs, "description")) ?? null,
        chapters
      };
    },
    async getPages(chapter) {
      announceImageHeaders();
      const json = await http.getJson(`https://${API_DOMAIN}/at-home/server/${chapter.url}`, API_HEADERS);
      const baseUrl = strOf(json, "baseUrl");
      const chapterData = get(json, "chapter");
      const hash = isObject(chapterData) ? strOf(chapterData, "hash") : void 0;
      const rawFiles = isObject(chapterData) ? get(chapterData, "data") : void 0;
      const files = Array.isArray(rawFiles) && rawFiles.every((f) => typeof f === "string") ? rawFiles : void 0;
      if (baseUrl === void 0 || hash === void 0 || files === void 0) {
        throw errors.parse(`Invalid at-home response for chapter ${chapter.url}`);
      }
      return files.map((filename, index) => ({ id: `${chapter.url}/${index}`, url: `${baseUrl}/data/${hash}/${filename}` }));
    },
    async getFilterOptions() {
      const json = await http.getJson(`https://${API_DOMAIN}/manga/tag`, API_HEADERS);
      const data = objectsOpt(get(json, "data"));
      if (data === null) return { availableTags: [] };
      const tags = data.map(tagOf).filter((t) => t !== void 0);
      tags.sort((a, b) => cmp(a.title, b.title));
      for (const [key, title] of DEMOGRAPHICS) {
        tags.push({ id: `${DEMOGRAPHIC_PREFIX}${key}`, title: `${title} (demographic)` });
      }
      return { availableTags: tags, availableLocales: LOCALES, availableStates: STATES };
    }
  };
});
export {
  manga_dex_default as default
};
