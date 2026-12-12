// src/sites/toon-18x.ts
import {
  dates,
  defineSource,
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
function arrOf(v, key) {
  const x = get(v, key);
  return Array.isArray(x) ? x : [];
}

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function trimSpaces(s) {
  return s.replace(TRIM_SPACES, "");
}
function spaced(s) {
  const t = s == null ? "" : trimSpaces(s);
  return t === "" ? void 0 : t;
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

// src/sites/toon-18x.ts
var PAGE_SIZE = 24;
var TYPES = ["MANGA", "MANHWA", "MANHUA"];
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
var CHAPTER_ID_PREFIX = "toon18x-";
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
  return t.toLowerCase();
}
function names(list, key) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const v of list) {
    const s = typeof v === "string" ? v : strOf(v, key);
    if (s !== void 0 && s !== "") out.push(s);
  }
  return out;
}
function tagOf(row) {
  const id = nonEmptyStr(row, "slug");
  const title = nonEmptyStr(row, "name");
  return id === void 0 || title === void 0 ? null : { id, title };
}
var toon_18x_default = defineSource((ctx) => {
  async function json(path) {
    const domain = ctx.domain();
    return http.getJson(`https://${domain}/api/v1${path}`, {
      Referer: `https://${domain}/`,
      Accept: "application/json"
    });
  }
  function mangaFrom(row, base) {
    const slug = nonEmptyStr(row, "slug");
    const title = nonEmptyStr(row, "title");
    if (slug === void 0 || title === void 0) return null;
    const url = `/manga/${slug}`;
    const tags = uniqueBy(
      arrOf(row, "genres").flatMap((g) => tagOf(g) ?? []),
      (t) => t.id
    );
    const avg = numOf(row, "rating_avg");
    const rating = avg !== void 0 && avg > 0 ? Math.fround(avg / 5) : void 0;
    const people = [...names(get(row, "authors"), "name"), ...names(get(row, "artists"), "name")];
    const status = strOf(row, "status");
    return {
      url,
      title,
      altTitle: names(get(row, "alternative_titles"), "title")[0] ?? base?.altTitle ?? null,
      publicUrl: `https://${ctx.domain()}${url}`,
      rating: rating ?? base?.rating ?? -1,
      isNsfw: true,
      coverUrl: nonEmptyStr(row, "cover_image_url") ?? base?.coverUrl ?? null,
      tags: tags.length === 0 ? base?.tags ?? [] : tags,
      state: (status === void 0 ? null : text.stateFromLabel(status)) ?? base?.state ?? null,
      author: people[0] ?? base?.author ?? null,
      description: nonEmptyStr(row, "synopsis") ?? base?.description ?? null
    };
  }
  function chapters(list) {
    let rows = arrOf(list, "data").filter((r) => get(r, "is_premium") !== true && get(r, "is_published") !== false);
    rows = uniqueBy(rows, (r) => intOf(get(r, "id")) ?? null);
    const out = [];
    for (const row of rows) {
      const id = intOf(row, "id");
      if (id === void 0) continue;
      const number = Math.fround(numOf(row, "chapter_number") ?? 0);
      const title = spaced(strOf(row, "title"));
      const volume = intOf(row, "volume_number");
      const published = strOf(row, "published_at");
      out.push({
        id: `${CHAPTER_ID_PREFIX}${id}`,
        url: String(id),
        name: `Chapter ${formatNumber(number)}` + (title === void 0 ? "" : ` \u2013 ${title}`),
        number,
        volume: volume ?? 0,
        uploadDate: published === void 0 ? 0 : dates.parseIso(published)
      });
    }
    return out.sort((a, b) => cmp(a.number, b.number));
  }
  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "RATING"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const query = [`page=${Math.floor(offset / PAGE_SIZE) + 1}`, `per_page=${PAGE_SIZE}`];
      const q = spaced(filter.query);
      if (q !== void 0) query.push(`q=${urlEncode(q)}`);
      if (order === "UPDATED") query.push("sort=updated");
      else if (order === "POPULARITY") query.push("sort=views");
      else if (order === "RATING") query.push("sort=rating");
      const tag = filter.tags[0];
      if (tag !== void 0) query.push(`genre=${urlEncode(tag.id)}`);
      const state = filter.states[0];
      const status = state === void 0 ? void 0 : statusKey(state);
      if (status !== void 0) query.push(`status=${status}`);
      const type = filter.contentTypes[0];
      if (type !== void 0 && TYPES.includes(type)) query.push(`type=${typeKey(type)}`);
      const root = await json(`/manga?${query.join("&")}`);
      const out = [];
      for (const r of arrOf(root, "data")) {
        const m = mangaFrom(r);
        if (m !== null) out.push(m);
      }
      return out;
    },
    async getDetails(manga) {
      const parts = manga.url.split("/").filter((s) => s !== "");
      const slug = parts[parts.length - 1] ?? "";
      const [info, list] = await Promise.all([json(`/manga/${slug}`), json(`/manga/${slug}/chapters`)]);
      const data = get(info, "data");
      const details = typeof data === "object" && data !== null && !Array.isArray(data) ? mangaFrom(data, manga) : null;
      return { ...details ?? { url: manga.url, title: manga.title }, chapters: chapters(list) };
    },
    async getPages(chapter) {
      const root = await json(`/chapters/${chapter.url}`);
      const rows = [...arrOf(get(root, "data"), "pages")].sort(
        (a, b) => (intOf(a, "page_number") ?? 0) - (intOf(b, "page_number") ?? 0)
      );
      const pages = [];
      for (const r of rows) {
        const u = nonEmptyStr(r, "image_url");
        if (u !== void 0) pages.push({ url: u });
      }
      return pages;
    },
    async getFilterOptions() {
      const root = await json("/genres");
      const tags = [];
      for (const r of arrOf(root, "data")) {
        const t = tagOf(r);
        if (t !== null) tags.push(t);
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  toon_18x_default as default
};
