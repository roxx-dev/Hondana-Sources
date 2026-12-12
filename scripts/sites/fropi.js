// src/sites/fropi.ts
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

// src/sites/fropi.ts
var PAGE_SIZE = 24;
var CHAPTER_BATCH = 100;
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
var TYPES = ["MANHWA", "MANGA", "MANHUA"];
var cursors = /* @__PURE__ */ new Map();
function cursorParam(cursor) {
  return cursor === null ? "" : `&cursor=${urlEncode(cursor)}`;
}
function listBase(order, filter) {
  let base = `/series?limit=${PAGE_SIZE}`;
  const q = queryText(filter);
  if (q !== void 0) base += `&q=${urlEncode(q)}`;
  switch (order) {
    case "NEWEST":
      base += "&sort=latest";
      break;
    case "NEWEST_ASC":
      base += "&sort=latest&dir=asc";
      break;
    case "POPULARITY":
      base += "&sort=popularity";
      break;
    case "POPULARITY_ASC":
      base += "&sort=popularity&dir=asc";
      break;
    case "RATING":
      base += "&sort=rating";
      break;
    case "RATING_ASC":
      base += "&sort=rating&dir=asc";
      break;
    case "UPDATED_ASC":
      base += "&sort=updated&dir=asc";
      break;
    default:
      base += "&sort=updated";
  }
  for (const tag of filter.tags) base += `&genre=${urlEncode(tag.id)}`;
  if (filter.tags.length > 1) base += "&genreMatch=all";
  for (const tag of filter.tagsExclude) base += `&excludeGenre=${urlEncode(tag.id)}`;
  for (const state of filter.states) {
    switch (state) {
      case "ONGOING":
        base += "&status=ongoing";
        break;
      case "FINISHED":
        base += "&status=completed";
        break;
      case "PAUSED":
        base += "&status=hiatus";
        break;
      case "ABANDONED":
        base += "&status=cancelled";
        break;
    }
  }
  for (const kind of filter.contentTypes) {
    switch (kind) {
      case "MANHWA":
        base += "&type=manhwa";
        break;
      case "MANGA":
        base += "&type=manga";
        break;
      case "MANHUA":
        base += "&type=manhua";
        break;
    }
  }
  const year = filter.year;
  if (year !== null && year !== void 0 && year >= 1900 && year <= 2100) base += `&year=${year}`;
  const author = filter.author?.trim();
  if (author) base += `&creator=${urlEncode(author)}`;
  return base;
}
var fropi_default = defineSource((ctx) => {
  async function api(path) {
    const domain = ctx.domain();
    const root = await http.getJson(`https://${domain}/api/v1${path}`, { Referer: `https://${domain}/` });
    const error = get(root, "error");
    if (isObject(error)) throw errors.parse(`Fropi: ${strOf(error, "message") ?? "request failed"}`);
    return root;
  }
  function mangaFrom(row, domain) {
    const slug = strOf(row, "slug");
    const title = strOf(row, "title");
    if (!slug || !title) return null;
    const url = `/series/${slug}`;
    const tags = uniqueBy((strings(get(row, "genres")) ?? []).map((g) => ({ id: g, title: g })), (t) => t.id);
    const rating = numOf(row, "rating") ?? 0;
    const cover = strOf(get(row, "cover"), "url");
    const description = strOf(row, "description")?.trim();
    const alt = strings(get(row, "altTitles"))?.[0];
    const state = text.stateFromLabel(strOf(row, "status") ?? "");
    const m = { url, title, publicUrl: `https://${domain}${url}` };
    if (alt !== void 0) m.altTitle = alt;
    if (rating > 0) m.rating = Math.fround(rating / 5);
    if (cover) m.coverUrl = cover;
    if (tags.length > 0) m.tags = tags;
    if (state !== null) m.state = state;
    if (description) m.description = description;
    return m;
  }
  async function loadChapters(seriesPath) {
    const rows = [];
    let cursor = null;
    for (let i = 0; i < 50; i++) {
      const root = await api(`${seriesPath}/chapters?limit=${CHAPTER_BATCH}${cursorParam(cursor)}`);
      rows.push(...objects(get(root, "items")));
      const next = strOf(root, "nextCursor");
      if (next === void 0) break;
      cursor = next;
    }
    const chapters = [];
    for (const row of rows) {
      if (get(get(row, "access"), "locked") === true) continue;
      const id = strOf(row, "id");
      if (!id) continue;
      const number = Math.fround(numOf(row, "number") ?? 0);
      const numberText = formatNumber(number);
      const title = strOf(row, "title")?.trim();
      const translator = strOf(row, "translator");
      const published = strOf(row, "publishedAt");
      chapters.push({
        id: `fropi-${id}`,
        url: `${seriesPath}/chapters/${id}`,
        name: title ? `Chapter ${numberText}: ${title}` : `Chapter ${numberText}`,
        number,
        volume: intOf(row, "season") ?? 0,
        scanlator: translator ? translator : null,
        uploadDate: published === void 0 ? 0 : dates.parseIsoStrict(published, true)
      });
    }
    chapters.sort((a, b) => (a.volume ?? 0) - (b.volume ?? 0) || (a.number ?? 0) - (b.number ?? 0));
    return chapters;
  }
  return {
    sortOrders: ["UPDATED", "UPDATED_ASC", "NEWEST", "NEWEST_ASC", "POPULARITY", "POPULARITY_ASC", "RATING", "RATING_ASC"],
    // `creator` matches a full author or artist name.
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isYearSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const base = listBase(order, filter);
      const target = Math.floor(offset / PAGE_SIZE);
      let page = 0;
      let cursor = null;
      for (let known = target; known >= 1; known--) {
        const saved = cursors.get(`${base}#${known}`);
        if (saved !== void 0) {
          page = known;
          cursor = saved;
          break;
        }
      }
      for (; ; ) {
        const root = await api(base + cursorParam(cursor));
        const next = strOf(root, "nextCursor") ?? null;
        const key = `${base}#${page + 1}`;
        if (next === null) cursors.delete(key);
        else cursors.set(key, next);
        if (page === target) {
          const domain = ctx.domain();
          const out = [];
          for (const row of objects(get(root, "items"))) {
            const m = mangaFrom(row, domain);
            if (m) out.push(m);
          }
          return out;
        }
        if (next === null) return [];
        cursor = next;
        page += 1;
      }
    },
    async getDetails(manga) {
      const [series, chapters] = await Promise.all([api(manga.url), loadChapters(manga.url)]);
      const details = mangaFrom(series, ctx.domain()) ?? { url: manga.url, title: manga.title };
      return { ...details, url: manga.url, title: details.title || manga.title, chapters };
    },
    async getPages(chapter) {
      const root = await api(chapter.url);
      const rows = objects(get(root, "pages"));
      const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => (intOf(a.r, "index") ?? 0) - (intOf(b.r, "index") ?? 0) || a.i - b.i);
      const pages = [];
      for (const { r } of sorted) {
        const url = strOf(r, "url");
        if (url) pages.push({ url });
      }
      return pages;
    },
    async getFilterOptions() {
      const names = /* @__PURE__ */ new Set();
      try {
        const root = await http.getJson(`https://api.${ctx.domain()}/v1/genres`);
        for (const n of strings(get(root, "items")) ?? []) names.add(n);
      } catch {
      }
      const scanPages = names.size === 0 ? 4 : 0;
      let cursor = null;
      for (let i = 0; i < scanPages; i++) {
        const root = await api(`/series?limit=50&sort=popularity${cursorParam(cursor)}`);
        for (const row of objects(get(root, "items"))) for (const n of strings(get(row, "genres")) ?? []) names.add(n);
        const next = strOf(root, "nextCursor");
        if (next === void 0) break;
        cursor = next;
      }
      return {
        availableTags: [...names].sort().map((n) => ({ id: n, title: n })),
        availableStates: STATES,
        availableContentTypes: TYPES
      };
    }
  };
});
export {
  fropi_default as default
};
