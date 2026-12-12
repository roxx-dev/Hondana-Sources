// src/sites/hiper-dex.ts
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
function sortedJson(value) {
  const sort = (v) => {
    if (Array.isArray(v)) return v.map(sort);
    if (isObject(v)) {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = sort(v[k]);
      return out;
    }
    return v;
  };
  return JSON.stringify(sort(value));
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
function toAbsoluteUrl(path, host) {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

// src/sites/hiper-dex.ts
var PAGE_SIZE = 30;
var FRONTEND_HEADER = { "x-cfg-auth": "yceqt7qgu004" };
function sortValue(order) {
  switch (order) {
    case "UPDATED":
      return "recent";
    case "POPULARITY":
      return "popular";
    case "RATING":
      return "score";
    case "NEWEST":
      return "newest";
    case "ALPHABETICAL":
      return "alphabetical";
    default:
      return "relevance";
  }
}
function alternativeTitles(value) {
  if (value === void 0) return [];
  const list = strings(value);
  if (list !== void 0) return list;
  if (typeof value === "string") {
    try {
      return strings(JSON.parse(value)) ?? [];
    } catch (_) {
      return [];
    }
  }
  return [];
}
function names(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const v of value) {
    if (typeof v === "string") out.push(v);
    else {
      const n = get(v, "name");
      if (typeof n === "string") out.push(n);
    }
  }
  return out;
}
function chaptersOf(rows, slug) {
  const live = rows.filter((r) => get(r, "isDeleted") !== true && (typeof get(r, "status") === "string" ? get(r, "status") : "published") === "published");
  const english = live.filter((r) => {
    const l = get(r, "language");
    return typeof l === "string" && l.toLowerCase().startsWith("en");
  });
  const chosen = english.length === 0 ? live : english;
  const chapters = [];
  for (const row of chosen) {
    const id = intOf(get(row, "id"));
    const rawNumber = get(row, "number");
    if (id === void 0 || typeof rawNumber !== "number") continue;
    const number = Math.fround(rawNumber);
    const shown = formatNumber(number);
    const titleRaw = get(row, "title");
    const title = typeof titleRaw === "string" && titleRaw !== "" ? titleRaw : null;
    const url = `/manga/${slug}/${shown}?id=${id}`;
    const createdAt = get(row, "createdAt");
    const language = get(row, "language");
    chapters.push({
      url,
      name: title !== null ? `Chapter ${shown}: ${title}` : `Chapter ${shown}`,
      number,
      volume: 0,
      uploadDate: typeof createdAt === "string" && createdAt.charAt(19) === "." ? dates.parseIso(createdAt) : 0,
      branch: english.length === 0 && typeof language === "string" ? language : null
    });
  }
  chapters.sort((a, b) => a.number - b.number);
  return chapters;
}
var hiper_dex_default = defineSource((ctx) => {
  async function call(procedure, input) {
    const domain = ctx.domain();
    let url = `https://${domain}/api/trpc/${procedure}`;
    if (input !== void 0) url += `?input=${urlEncode(sortedJson({ json: input }))}`;
    let root;
    try {
      root = await http.getJson(url, FRONTEND_HEADER);
    } catch (e) {
      const status = errors.httpStatus(e);
      if (status !== 401 && status !== 403) throw e;
      await http.get(`https://${domain}/`);
      root = await http.getJson(url, FRONTEND_HEADER);
    }
    const data = get(get(get(root, "result"), "data"), "json");
    if (data === void 0) throw errors.parse(`${domain} answered ${procedure} without data`);
    return data;
  }
  function tagNamed(name) {
    return { id: name.toLowerCase().replace(/ /g, "-"), title: name };
  }
  function mangaFrom(item, domain) {
    const slug = get(item, "slug");
    const title = get(item, "title");
    if (typeof slug !== "string" || slug === "" || typeof title !== "string" || title === "") return null;
    const url = `/manga/${slug}`;
    const tags = (strings(get(item, "genres")) ?? []).map(tagNamed);
    const score = get(item, "score");
    const cover = get(item, "coverUrl");
    const status = get(item, "status");
    const synopsis = get(item, "synopsis");
    return {
      url,
      title,
      altTitle: alternativeTitles(get(item, "alternativeTitles"))[0] ?? null,
      publicUrl: toAbsoluteUrl(url, domain),
      rating: typeof score === "number" ? Math.fround(score / 5) : -1,
      isNsfw: true,
      coverUrl: typeof cover === "string" ? cover : null,
      tags: uniqueBy(tags, (t) => t.id),
      state: typeof status === "string" ? text.stateFromLabel(status) : null,
      author: names(get(item, "authors"))[0] ?? null,
      description: typeof synopsis === "string" ? synopsis : null
    };
  }
  return {
    sortOrders: ["UPDATED", "POPULARITY", "RATING", "NEWEST", "ALPHABETICAL", "RELEVANCE"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const filters = {};
      if (filter.tags.length > 0) filters["genres"] = filter.tags.map((t) => t.id);
      const input = {
        q: queryText(filter) ?? "",
        sort: sortValue(order),
        filters,
        limit: PAGE_SIZE,
        offset,
        maxRating: "pornographic"
      };
      const json = await call("search.query", input);
      const domain = ctx.domain();
      return objects(get(json, "hits")).map((h) => mangaFrom(h, domain)).filter((m) => m !== null);
    },
    async getDetails(manga) {
      const slug = text.lastPathSegment(manga.url);
      const series = await call("series.bySlugWithGenres", { slug });
      const seriesId = intOf(get(series, "id"));
      if (seriesId === void 0) throw errors.parse(`No series data for ${slug}`);
      const base = mangaFrom(series, ctx.domain());
      const rows = await call("series.chapters", { seriesId });
      const chapters = chaptersOf(objects(rows), slug);
      if (base === null) return { url: manga.url, title: manga.title, isNsfw: true, chapters };
      const out = {
        url: manga.url,
        title: base.title,
        rating: base.rating ?? -1,
        isNsfw: true,
        tags: base.tags ?? [],
        chapters
      };
      if (base.altTitle) out.altTitle = base.altTitle;
      if (base.coverUrl) out.coverUrl = base.coverUrl;
      if (base.state) out.state = base.state;
      if (base.author) out.author = base.author;
      if (base.description !== null && base.description !== void 0) out.description = base.description;
      return out;
    },
    async getPages(chapter) {
      throw errors.readOnWebsite(toAbsoluteUrl(chapter.url, ctx.domain()));
    },
    async getFilterOptions() {
      const rows = await call("search.genres");
      const tags = [];
      for (const row of objects(rows)) {
        const slug = get(row, "slug");
        const name = get(row, "name");
        if (typeof slug !== "string" || slug === "" || typeof name !== "string") continue;
        tags.push({ id: slug, title: name });
      }
      return { availableTags: tags };
    }
  };
});
export {
  hiper_dex_default as default
};
