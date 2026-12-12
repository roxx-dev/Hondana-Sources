// src/sites/milf-toon.ts
import {
  dates,
  defineSource,
  http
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
function trimmedStr(v, key) {
  const x = get(v, key);
  if (typeof x !== "string") return void 0;
  const t = x.trim();
  return t === "" ? void 0 : t;
}
function numOf(v, key) {
  const x = get(v, key);
  return typeof x === "number" ? x : void 0;
}
function arrOf(v, key) {
  const x = get(v, key);
  return Array.isArray(x) ? x : [];
}

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function queryText(filter) {
  const q = filter.query?.trim();
  return q ? q : void 0;
}
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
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

// src/sites/milf-toon.ts
var PAGE_SIZE = 36;
var CDN = "https://fdc1.azhentai.com";
var STATES = ["ONGOING", "FINISHED"];
function cdnUrl(path) {
  return path.startsWith("http://") || path.startsWith("https://") ? path : `${CDN}/${path.replace(/^\/+/, "")}`;
}
function stateOf(item) {
  const status = strOf(item, "status");
  return status === "end" ? "FINISHED" : status === "ongoing" ? "ONGOING" : null;
}
function rating(item) {
  let stars = numOf(item, "rating");
  if (stars === void 0) {
    const count = numOf(item, "ratingCount");
    const sum = numOf(item, "ratingSum");
    if (count !== void 0 && count > 0 && sum !== void 0) stars = sum / count;
  }
  return stars === void 0 ? -1 : Math.fround(stars / 5);
}
var milf_toon_default = defineSource((ctx) => {
  const api = (path) => `https://${ctx.domain()}/api${path}`;
  function tagOf(genre) {
    const id = trimmedStr(genre, "slug");
    const title = trimmedStr(genre, "name");
    return id === void 0 || title === void 0 ? null : { id, title };
  }
  function mangaOf(item) {
    const slug = strOf(item, "slug");
    const title = trimmedStr(item, "title");
    if (slug === void 0 || title === void 0) return null;
    const url = `/comics/${slug}`;
    const cover = strOf(item, "coverPath");
    return {
      url,
      title,
      altTitle: trimmedStr(item, "altTitles") ?? null,
      publicUrl: toAbsoluteUrl(url, ctx.domain()),
      rating: rating(item),
      isNsfw: true,
      coverUrl: cover === void 0 ? null : cdnUrl(cover),
      tags: arrOf(item, "genres").flatMap((g) => tagOf(g) ?? []),
      state: stateOf(item),
      author: trimmedStr(item, "author") ?? null
    };
  }
  return {
    // `orderby=new` exists but lists in the same order as `latest`.
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const orderby = order === "POPULARITY" ? "views" : order === "ALPHABETICAL" ? "alphabet" : "latest";
      let url = `${api("/catalog")}?orderby=${orderby}&page=${Math.floor(offset / PAGE_SIZE) + 1}`;
      const query = queryText(filter);
      if (query !== void 0) url += `&q=${urlEncode(query)}`;
      for (const tag of filter.tags) url += `&genre=${urlEncode(tag.id)}`;
      if (filter.states.length === 1) {
        if (filter.states[0] === "FINISHED") url += "&status=end";
        else if (filter.states[0] === "ONGOING") url += "&status=ongoing";
      }
      const json = await http.getJson(url);
      const out = [];
      for (const i of arrOf(json, "items")) {
        const m = mangaOf(i);
        if (m !== null) out.push(m);
      }
      return out;
    },
    async getDetails(manga) {
      const json = await http.getJson(api(manga.url));
      const base = mangaOf(json);
      const rows = [...arrOf(json, "chapters")].sort(
        (a, b) => Math.trunc(numOf(a, "position") ?? 0) - Math.trunc(numOf(b, "position") ?? 0)
      );
      const chapters = [];
      rows.forEach((c, i) => {
        const slug = strOf(c, "slug");
        if (slug === void 0) return;
        const name = trimmedStr(c, "name") ?? `Chapter ${i + 1}`;
        const extra = trimmedStr(c, "nameExtend");
        const published = strOf(c, "publishedAt");
        const position = numOf(c, "position");
        chapters.push({
          url: `${manga.url}/${slug}`,
          name: extra === void 0 ? name : `${name} ${extra}`,
          number: position === void 0 ? i + 1 : Math.fround(position),
          uploadDate: published === void 0 ? 0 : dates.parseIso(published)
        });
      });
      const description = trimmedStr(json, "synopsisHtml") ?? null;
      if (base === null) return { url: manga.url, title: manga.title, description, chapters };
      return { ...base, description, chapters, rating: base.rating === -1 ? manga.rating : base.rating };
    },
    async getPages(chapter) {
      const json = await http.getJson(api(chapter.url));
      const pages = [];
      for (const p of arrOf(json, "pages")) {
        const src = strOf(p, "src");
        if (src !== void 0) pages.push({ url: cdnUrl(src) });
      }
      return pages;
    },
    async getFilterOptions() {
      const json = await http.getJson(`${api("/catalog")}?orderby=latest`);
      const tags = [];
      for (const g of arrOf(get(json, "facets"), "genres")) {
        const t = tagOf(g);
        if (t !== null) tags.push(t);
      }
      tags.sort((a, b) => cmp(a.title.toLowerCase(), b.title.toLowerCase()));
      return { availableTags: tags, availableStates: STATES };
    }
  };
});
export {
  milf_toon_default as default
};
