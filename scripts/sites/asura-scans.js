// src/sites/asura-scans.ts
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
function toAbsoluteUrl(path, host) {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

// src/sites/asura-scans.ts
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
var TYPES = ["MANHWA", "MANHUA", "MANGA"];
function strippingTags(html) {
  return html.replace(/<[^>]+>/g, "").split("&amp;").join("&").split("&quot;").join('"').split("&#39;").join("'").trim();
}
var asura_scans_default = defineSource((ctx) => {
  const siteDomain = () => {
    const domain = ctx.domain();
    return domain.startsWith("api.") ? domain.slice(4) : domain;
  };
  const apiBase = () => `https://api.${siteDomain()}/api`;
  function tagOf(g) {
    const name = strOf(g, "name");
    const id = nonEmptyStr(g, "slug");
    return name === void 0 || id === void 0 ? null : { id, title: name };
  }
  function mangaFrom(json, chapters) {
    const slug = nonEmptyStr(json, "slug");
    const title = nonEmptyStr(json, "title");
    if (slug === void 0 || title === void 0) return null;
    const domain = siteDomain();
    const publicUrl = strOf(json, "public_url");
    const rating = numOf(json, "rating");
    const status = strOf(json, "status");
    const description = strOf(json, "description");
    const out = {
      url: `/series/${slug}`,
      title,
      altTitle: strings(get(json, "alt_titles"))?.[0] ?? null,
      publicUrl: publicUrl !== void 0 ? toAbsoluteUrl(publicUrl, domain) : `https://${domain}/comics/${slug}`,
      rating: rating === void 0 ? -1 : Math.fround(rating / 10),
      isNsfw: false,
      coverUrl: strOf(json, "cover") ?? null,
      tags: uniqueBy(
        objects(get(json, "genres")).flatMap((g) => tagOf(g) ?? []),
        (t) => t.id
      ),
      state: status === void 0 ? null : text.stateFromLabel(status),
      author: nonEmptyStr(json, "author") ?? nonEmptyStr(json, "artist") ?? null,
      description: description === void 0 ? null : strippingTags(description)
    };
    if (chapters !== void 0) out.chapters = chapters;
    return out;
  }
  return {
    // The browse page's sorts. "Popular" ascending isn't offered: the API answers it by rating.
    sortOrders: ["UPDATED", "POPULARITY", "RATING", "RATING_ASC", "NEWEST", "NEWEST_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: 20,
    async getList(offset, order, filter) {
      let sort = "latest";
      let dir = "desc";
      switch (order) {
        case "POPULARITY":
          [sort, dir] = ["popular", "desc"];
          break;
        case "RATING":
          [sort, dir] = ["rating", "desc"];
          break;
        case "RATING_ASC":
          [sort, dir] = ["rating", "asc"];
          break;
        case "NEWEST":
          [sort, dir] = ["newest", "desc"];
          break;
        case "NEWEST_ASC":
          [sort, dir] = ["newest", "asc"];
          break;
        case "ALPHABETICAL":
          [sort, dir] = ["title", "asc"];
          break;
        case "ALPHABETICAL_DESC":
          [sort, dir] = ["title", "desc"];
          break;
        default:
          break;
      }
      let url = `${apiBase()}/series?offset=${offset}&limit=20&sort=${sort}&order=${dir}`;
      const query = queryText(filter);
      if (query !== void 0) url += `&search=${urlEncode(query)}`;
      if (filter.tags.length > 0) url += `&genres=${urlEncode(filter.tags.map((t) => t.id).join(","))}`;
      const author = filter.author?.trim();
      if (author) url += `&author=${urlEncode(author)}`;
      for (const t of filter.contentTypes) {
        const kind = t === "MANHWA" ? "manhwa" : t === "MANHUA" ? "manhua" : t === "MANGA" ? "manga" : void 0;
        if (kind !== void 0) {
          url += `&type=${kind}`;
          break;
        }
      }
      const state = filter.states[0];
      if (state !== void 0) {
        const status = state === "FINISHED" ? "completed" : state === "PAUSED" ? "hiatus" : state === "ABANDONED" ? "dropped" : "ongoing";
        url += `&status=${status}`;
      }
      const root = await http.getJson(url);
      const out = [];
      for (const m of objects(get(root, "data"))) {
        const manga = mangaFrom(m);
        if (manga !== null) out.push(manga);
      }
      return out;
    },
    async getDetails(manga) {
      const afterSeries = manga.url.split("/series/").pop() ?? manga.url;
      const slug = afterSeries.split("/")[0] ?? "";
      const api = apiBase();
      const [seriesJson, chapterJson] = await Promise.all([
        http.getJson(`${api}/series/${slug}`),
        http.getJson(`${api}/series/${slug}/chapters`)
      ]);
      const list = objects(get(chapterJson, "data"));
      const chapters = [];
      [...list].reverse().forEach((jo, i) => {
        const chapterSlug = nonEmptyStr(jo, "slug");
        if (chapterSlug === void 0) return;
        const number = Math.fround(numOf(jo, "number") ?? i + 1);
        const title = strOf(jo, "title")?.trim();
        const published = strOf(jo, "published_at");
        chapters.push({
          url: `/series/${slug}/chapters/${chapterSlug}`,
          name: `Chapter ${formatNumber(number)}` + (title ? ` \u2013 ${title}` : ""),
          number,
          uploadDate: published === void 0 ? 0 : dates.parseIso(published)
        });
      });
      const series = get(seriesJson, "series");
      if (isObject(series)) {
        const merged = mangaFrom(series, chapters);
        if (merged !== null) return merged;
      }
      return { url: manga.url, title: manga.title, chapters };
    },
    async getPages(chapter) {
      const path = chapter.url.startsWith("/") ? chapter.url.slice(1) : chapter.url;
      const root = await http.getJson(`${apiBase()}/${path}`);
      const data = get(root, "data");
      if (get(data, "is_locked") === true) {
        throw errors.unsupported("This chapter is in paid early access on AsuraScans \u2014 it unlocks for free later.");
      }
      const pages = [];
      for (const p of objects(get(get(data, "chapter"), "pages"))) {
        const u = nonEmptyStr(p, "url");
        if (u !== void 0) pages.push({ url: u });
      }
      return pages;
    },
    async getFilterOptions() {
      const root = await http.getJson(`${apiBase()}/genres`);
      const tags = [];
      for (const g of objects(get(root, "data"))) {
        const t = tagOf(g);
        if (t !== null) tags.push(t);
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  asura_scans_default as default
};
