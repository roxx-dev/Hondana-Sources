// src/engines/guya/index.ts
import {
  SINGLE_PAGE_LIST_SIZE,
  defineSource,
  errors,
  http,
  text
} from "hondana";

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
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

// src/engines/guya/index.ts
var index_default = defineSource((ctx) => {
  const apiBase = () => `https://${ctx.domain()}/api/series`;
  function catalogue(root, query, order) {
    if (!isObject(root)) return [];
    const q = query?.trim().toLowerCase() ?? "";
    const list = [];
    for (const [title, entry] of Object.entries(root)) {
      if (!isObject(entry)) continue;
      const slug = strOf(entry, "slug");
      if (slug === void 0) continue;
      if (q !== "" && !title.toLowerCase().includes(q)) continue;
      const cover = strOf(entry, "cover");
      const author = strOf(entry, "author");
      const description = strOf(entry, "description");
      list.push({
        updated: numOf(entry, "last_updated") ?? 0,
        manga: {
          url: `${apiBase()}/${slug}/`,
          title,
          publicUrl: `https://${ctx.domain()}/read/manga/${slug}`,
          coverUrl: cover === void 0 ? null : ctx.absoluteUrl(cover),
          author: author ? author : null,
          description: description === void 0 ? null : text.stripHtml(description)
        }
      });
    }
    const key = (m) => m.title.toLowerCase();
    list.sort((a, b) => cmp(key(a.manga), key(b.manga)));
    if (order === "UPDATED") list.sort((a, b) => b.updated - a.updated);
    return list.map((x) => x.manga);
  }
  function chapterKeysInOrder(keys) {
    const value = (k) => parseF32(k) ?? 34028234663852886e22;
    return [...keys].sort((a, b) => value(a) - value(b));
  }
  function slugOfSeriesUrl(url) {
    const parts = url.split("/api/series/");
    return (parts[parts.length - 1] ?? "").split("/")[0] ?? "";
  }
  function chaptersFrom(root, seriesUrl) {
    const chapters = get(root, "chapters");
    if (!isObject(chapters)) return [];
    const slug = slugOfSeriesUrl(seriesUrl);
    const out = [];
    chapterKeysInOrder(Object.keys(chapters)).forEach((key, i) => {
      const entry = chapters[key];
      if (!isObject(entry)) return;
      const title = strOf(entry, "title");
      let released;
      const dates = get(entry, "release_date");
      if (isObject(dates)) {
        for (const v of Object.values(dates)) {
          if (typeof v === "number" && (released === void 0 || v > released)) released = v;
        }
      }
      const volume = strOf(entry, "volume");
      out.push({
        url: `https://${ctx.domain()}/api/series/${slug}/${key}`,
        name: title ? `Chapter ${key} \u2013 ${title}` : `Chapter ${key}`,
        number: parseF32(key) ?? i + 1,
        volume: (volume === void 0 ? void 0 : parseInt32(volume)) ?? 0,
        uploadDate: released === void 0 ? 0 : Math.trunc(released * 1e3)
      });
    });
    return out;
  }
  return {
    sortOrders: ["ALPHABETICAL", "UPDATED"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: SINGLE_PAGE_LIST_SIZE,
    async getList(offset, order, filter) {
      if (offset !== 0) return [];
      const root = await http.getJson(`https://${ctx.domain()}/api/get_all_series/`);
      return catalogue(root, filter.query, order);
    },
    async getDetails(manga) {
      const root = await http.getJson(manga.url);
      const chapters = chaptersFrom(root, manga.url);
      const cover = strOf(root, "cover");
      const author = strOf(root, "author");
      const description = strOf(root, "description");
      return {
        url: manga.url,
        title: strOf(root, "title") ?? manga.title,
        coverUrl: cover === void 0 ? null : ctx.absoluteUrl(cover),
        author: author ? author : null,
        description: description === void 0 ? null : text.stripHtml(description),
        chapters
      };
    },
    async getPages(chapter) {
      const slash = chapter.url.lastIndexOf("/");
      if (slash < 0) throw errors.parse(`Bad chapter URL ${chapter.url}`);
      const key = chapter.url.slice(slash + 1);
      const seriesUrl = chapter.url.slice(0, slash + 1);
      const slug = slugOfSeriesUrl(seriesUrl);
      const root = await http.getJson(seriesUrl);
      const noPages = () => errors.parse(`No pages for chapter ${key}`);
      const entry = get(get(root, "chapters"), key);
      if (!isObject(entry)) throw noPages();
      const folder = strOf(entry, "folder");
      const groups = get(entry, "groups");
      if (folder === void 0 || !isObject(groups)) throw noPages();
      const groupKey = Object.keys(groups).sort(cmp)[0];
      if (groupKey === void 0) throw noPages();
      const files = groups[groupKey];
      if (!Array.isArray(files) || !files.every((f) => typeof f === "string")) throw noPages();
      const pages = files.map((f) => ({
        url: `https://${ctx.domain()}/media/manga/${slug}/chapters/${folder}/${groupKey}/${f}`
      }));
      return pages;
    }
  };
});
export {
  index_default as default
};
