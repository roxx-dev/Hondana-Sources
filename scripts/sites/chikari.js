// src/sites/chikari.ts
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
function nonEmptyStr(v, key) {
  const x = get(v, key);
  return typeof x === "string" && x !== "" ? x : void 0;
}
function numOf(v, key) {
  const x = get(v, key);
  return typeof x === "number" ? x : void 0;
}
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}
function boolOf(v, key) {
  const x = get(v, key);
  return typeof x === "boolean" ? x : void 0;
}
function objects(v) {
  return Array.isArray(v) && v.every(isObject) ? v : [];
}
function strings(v) {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : void 0;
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
function formatNumberF64(n) {
  return String(n);
}
var INT = /^[+-]?\d+$/;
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

// src/sites/chikari.ts
var PAGE_SIZE = 24;
var CHAPTER_BATCH = 200;
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED", "UPCOMING"];
var TYPES = ["MANGA", "MANHWA", "MANHUA", "COMICS"];
var chikari_default = defineSource((ctx) => {
  async function get_(path) {
    const domain = ctx.domain();
    return http.getJson(`https://${domain}/api${path}`, { Referer: `https://${domain}/` });
  }
  function tagOf(genre) {
    const id = nonEmptyStr(genre, "slug");
    const title = nonEmptyStr(genre, "name");
    return id === void 0 || title === void 0 ? null : { id, title };
  }
  function mangaFrom(row, base) {
    const slug = nonEmptyStr(row, "slug");
    const title = nonEmptyStr(row, "title");
    if (slug === void 0 || title === void 0) return null;
    const url = `/series/${slug}`;
    const tags = uniqueBy(
      objects(get(row, "genres")).flatMap((g) => tagOf(g) ?? []),
      (t) => t.id
    );
    const authors = objects(get(row, "authors")).flatMap((a) => strOf(a, "name") ?? []);
    const rating = numOf(row, "rating");
    const status = strOf(row, "status");
    return {
      url,
      title,
      altTitle: strings(get(row, "alt_titles"))?.[0] ?? base?.altTitle ?? null,
      publicUrl: `https://${ctx.domain()}${url}`,
      rating: rating === void 0 ? base?.rating ?? -1 : Math.fround(rating / 10),
      isNsfw: boolOf(row, "is_nsfw") ?? base?.isNsfw ?? false,
      coverUrl: nonEmptyStr(row, "cover_url") ?? base?.coverUrl ?? null,
      tags: tags.length === 0 ? base?.tags ?? [] : tags,
      state: (status === void 0 ? null : text.stateFromLabel(status)) ?? base?.state ?? null,
      author: authors.length === 0 ? base?.author ?? null : authors.join(", "),
      description: strOf(row, "description")?.trim() || (base?.description ?? null)
    };
  }
  async function loadChapters(seriesPath) {
    const path = (offset) => `${seriesPath}/chapters?limit=${CHAPTER_BATCH}&offset=${offset}`;
    const first = await get_(path(0));
    const rows = [...objects(get(first, "items"))];
    const step = rows.length;
    const total = Math.max(intOf(first, "total") ?? 0, 0);
    if (step > 0 && step < total) {
      const tasks = [];
      for (let k = 1; k < 50 && k * step < total; k++) tasks.push(() => get_(path(k * step)));
      for (const root of await chunked(tasks, PAGE_FETCH_LIMIT)) rows.push(...objects(get(root, "items")));
    }
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const row of [...rows].reverse()) {
      const number = numOf(row, "number");
      if (number === void 0) continue;
      const key = formatNumberF64(number);
      if (seen.has(key)) continue;
      seen.add(key);
      const title = strOf(row, "title")?.trim();
      const groups = objects(get(row, "scans")).flatMap((s) => strOf(s, "name") ?? []);
      const volume = strOf(row, "volume");
      out.push({
        id: `${seriesPath}/${key}`,
        url: `${seriesPath}/chapters/${key}`,
        name: title ? `Chapter ${key}: ${title}` : `Chapter ${key}`,
        number: Math.fround(number),
        volume: (volume === void 0 ? void 0 : parseInt32(volume)) ?? 0,
        scanlator: groups.length === 0 ? null : groups.join(", "),
        uploadDate: dates.parseIsoStrict(strOf(row, "created_at"), true)
      });
    }
    return out;
  }
  return {
    sortOrders: ["UPDATED", "POPULARITY", "RATING", "NEWEST"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isYearSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const query = [`limit=${PAGE_SIZE}`, `offset=${offset}`];
      if (order === "POPULARITY") query.push("sort=popular");
      else if (order === "RATING") query.push("sort=top_rated");
      else if (order === "NEWEST") query.push("sort=added");
      const q = queryText(filter);
      if (q !== void 0) query.push(`q=${urlEncode(q)}`);
      for (const t of filter.tags) query.push(`genre=${urlEncode(t.id)}`);
      for (const t of filter.tagsExclude) query.push(`genre_exclude=${urlEncode(t.id)}`);
      for (const s of filter.states) {
        const status = s === "ONGOING" ? "releasing" : s === "FINISHED" ? "completed" : s === "PAUSED" ? "hiatus" : s === "ABANDONED" ? "cancelled" : "upcoming";
        query.push(`status=${status}`);
      }
      for (const t of filter.contentTypes) {
        if (t === "MANGA") query.push("type=manga");
        else if (t === "MANHWA") query.push("type=manhwa");
        else if (t === "MANHUA") query.push("type=manhua");
        else if (t === "COMICS") query.push("type=oel");
      }
      if (typeof filter.year === "number" && filter.year > 0) query.push(`year=${filter.year}`);
      const root = await get_(`/series?${query.join("&")}`);
      const out = [];
      for (const m of objects(get(root, "items"))) {
        const manga = mangaFrom(m);
        if (manga !== null) out.push(manga);
      }
      return out;
    },
    async getDetails(manga) {
      const [series, chapters] = await Promise.all([get_(manga.url), loadChapters(manga.url)]);
      if (!isObject(series)) throw errors.notFound(manga.publicUrl);
      const details = mangaFrom(series, manga) ?? { url: manga.url, title: manga.title };
      return { ...details, chapters };
    },
    async getPages(chapter) {
      const root = await get_(chapter.url);
      const pages = (strings(get(root, "pages")) ?? []).filter((p) => p !== "").map((p) => ({ url: p }));
      return pages;
    },
    async getFilterOptions() {
      const genres = await get_("/genres");
      const tags = [];
      for (const g of objects(genres)) {
        const t = tagOf(g);
        if (t !== null) tags.push(t);
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  chikari_default as default
};
