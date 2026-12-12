// src/sites/manga-fox.ts
import {
  dates,
  defineSource,
  errors,
  html as html2,
  http as http2,
  signals,
  text as text2
} from "hondana";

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
var FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
function parseF32(s) {
  return FLOAT.test(s) ? Math.fround(Number(s)) : void 0;
}

// src/lib/url.ts
import { crypto } from "hondana";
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

// src/lib/dom.ts
import { html, http, text } from "hondana";
function textOpt(el) {
  const t = el?.text() ?? "";
  return t === "" ? void 0 : t;
}
function attrOpt(el, name) {
  const v = el?.attr(name) ?? "";
  return v === "" ? void 0 : v;
}
function linkTag(a) {
  const key = text.lastPathSegment(a.attr("href"));
  if (key === "") return null;
  const title = a.text();
  return title === "" ? null : { id: key, title };
}
function linkTags(links) {
  return links.flatMap((a) => linkTag(a) ?? []);
}
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/sites/manga-fox.ts
var PAGE_SIZE = 70;
var ADULT_COOKIE = { Cookie: "isAdult=1" };
var HIDDEN_GENRES = ["lolicon", "shotacon"];
var ADULT_GENRES = ["adult", "mature", "smut", "hentai"];
var GENRE_IDS = [
  ["action", 1],
  ["adventure", 2],
  ["comedy", 3],
  ["drama", 4],
  ["fantasy", 5],
  ["martial-arts", 6],
  ["shounen", 7],
  ["horror", 8],
  ["supernatural", 9],
  ["harem", 10],
  ["psychological", 11],
  ["romance", 12],
  ["school-life", 13],
  ["shoujo", 14],
  ["mystery", 15],
  ["sci-fi", 16],
  ["seinen", 17],
  ["tragedy", 18],
  ["ecchi", 19],
  ["sports", 20],
  ["slice-of-life", 21],
  ["mature", 22],
  ["shoujo-ai", 23],
  ["webtoons", 24],
  ["doujinshi", 25],
  ["one-shot", 26],
  ["smut", 27],
  ["yaoi", 28],
  ["josei", 29],
  ["historical", 30],
  ["shounen-ai", 31],
  ["gender-bender", 32],
  ["adult", 33],
  ["yuri", 34],
  ["mecha", 35],
  ["lolicon", 36],
  ["shotacon", 37]
];
var STATES = ["ONGOING", "FINISHED"];
var TYPES = ["MANGA", "MANHWA", "MANHUA", "COMICS", "WESTERN_COMICS", "OTHER"];
function genreIds(tags) {
  const ids = [];
  for (const t of tags) {
    const found = GENRE_IDS.find(([slug]) => slug === t.id);
    if (found !== void 0) ids.push(found[1]);
  }
  return ids.join(",");
}
function typeId(kind) {
  switch (kind) {
    case "MANGA":
      return 1;
    case "MANHWA":
      return 2;
    case "MANHUA":
      return 3;
    case "COMICS":
      return 4;
    case "WESTERN_COMICS":
      return 5;
    case "OTHER":
      return 7;
    default:
      return void 0;
  }
}
var CHAPTER_NUMBER = /\/c(\d+(?:\.\d+)?)\//;
function sortRows(rows) {
  const less = (l, r) => l.row.number !== void 0 && r.row.number !== void 0 && l.row.number !== r.row.number ? l.row.number < r.row.number : l.index > r.index;
  const out = [];
  rows.forEach((row, index) => {
    const item = { index, row };
    let at = out.length;
    while (at > 0 && less(item, out[at - 1])) at -= 1;
    out.splice(at, 0, item);
  });
  return out.map((i) => i.row);
}
function stableCover(url) {
  let clean = url.split("?")[0] ?? url;
  if (clean.startsWith("//")) clean = `https:${clean}`;
  if (clean.startsWith("http://")) clean = `https://${clean.slice("http://".length)}`;
  return clean;
}
function chapterNumber(url) {
  const m = CHAPTER_NUMBER.exec(url);
  return m ? parseF32(m[1]) : void 0;
}
function rollPath(chapterUrl) {
  return chapterUrl.startsWith("/manga/") ? `/roll_manga/${chapterUrl.slice("/manga/".length)}` : chapterUrl;
}
var manga_fox_default = defineSource((ctx) => {
  signals.setCookie(".fanfox.net", "isAdult", "1");
  const mobileDomain = () => `m.${ctx.domain()}`;
  function parse(items) {
    const domain = ctx.domain();
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const li of items) {
      const a = li.first("p[class$=item-title] a");
      const href = attrOpt(a, "href");
      if (a === null || href === void 0) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      const title = attrOpt(a, "title") ?? textOpt(a);
      if (title === void 0) continue;
      const src = attrOpt(li.first("img"), "src");
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: src === void 0 ? null : stableCover(src)
      });
    }
    return out;
  }
  function chapters(doc) {
    const seen = /* @__PURE__ */ new Set();
    const rows = [];
    for (const a of doc.select("#chapterlist ul.detail-main-list li a")) {
      const href = attrOpt(a, "href");
      if (href === void 0) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      const label = textOpt(a.first("p.title3")) ?? textOpt(a) ?? "";
      const dateText = textOpt(a.first("p.title2"));
      const date = dateText === void 0 ? 0 : dates.parse("MMM dd,yyyy", dateText);
      rows.push({ url: href, name: label, number: chapterNumber(href), date });
    }
    return sortRows(rows).map((row, index) => ({
      url: row.url,
      name: row.name === "" ? `Chapter ${index + 1}` : row.name,
      number: row.number ?? index + 1,
      uploadDate: row.date
    }));
  }
  return {
    sortOrders: ["POPULARITY", "UPDATED", "NEWEST", "RATING", "ALPHABETICAL"],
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
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const author = filter.author?.trim() || void 0;
      const query = filter.query?.trim() || void 0;
      let kind;
      for (const t of filter.contentTypes) {
        kind = typeId(t);
        if (kind !== void 0) break;
      }
      const year = filter.year !== void 0 && filter.year !== null && filter.year > 0 ? filter.year : void 0;
      const advanced = query !== void 0 || filter.tags.length > 1 || filter.tagsExclude.length > 0 || kind !== void 0 || year !== void 0 || author !== void 0;
      if (advanced) {
        let url2 = `https://${domain}/search?page=${page}&stype=1`;
        if (query !== void 0) url2 += `&title=${urlEncode(query)}`;
        if (filter.tags.length > 0) url2 += `&genres=${urlEncode(genreIds(filter.tags))}`;
        if (filter.tagsExclude.length > 0) url2 += `&nogenres=${urlEncode(genreIds(filter.tagsExclude))}`;
        const only = filter.states.length === 1 ? filter.states[0] : void 0;
        const st = only === "ONGOING" ? 1 : only === "FINISHED" ? 2 : 0;
        url2 += `&st=${st}&type=${kind ?? 0}`;
        if (year !== void 0) url2 += `&released_method=eq&released=${year}`;
        if (author !== void 0) url2 += `&author_method=cw&author=${urlEncode(author)}`;
        const doc2 = await fetchDoc(url2);
        return parse(doc2.select("ul.manga-list-4-list > li"));
      }
      let path = "/directory/";
      const tag = filter.tags[0];
      if (tag !== void 0) path += `${tag.id}/`;
      if (filter.states.length === 1 && filter.states[0] === "ONGOING") path += "ongoing/";
      else if (filter.states.length === 1 && filter.states[0] === "FINISHED") path += "completed/";
      if (page > 1) path += `${page}.html`;
      let suffix = "";
      switch (order) {
        case "UPDATED":
          suffix = "?latest";
          break;
        case "NEWEST":
          suffix = "?news";
          break;
        case "RATING":
          suffix = "?rating";
          break;
        case "ALPHABETICAL":
          suffix = "?az";
          break;
      }
      const url = `https://${domain}${path}${suffix}`;
      const doc = await fetchDoc(url);
      return parse(doc.select("ul.manga-list-1-list > li"));
    },
    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const body = await http2.getText(url, ADULT_COOKIE);
      const doc = html2.parse(body, url);
      const tags = uniqueBy(linkTags(doc.select("p.detail-info-right-tag-list a")), (t) => t.id);
      const authors = doc.select("p.detail-info-right-say a").map((a) => textOpt(a)).filter((t) => t !== void 0);
      const isNsfw = manga.isNsfw || tags.some((t) => ADULT_GENRES.includes(t.id));
      const coverSrc = attrOpt(doc.first("img.detail-info-cover-img"), "src");
      return {
        url: manga.url,
        title: textOpt(doc.first("span.detail-info-right-title-font")) ?? manga.title,
        isNsfw,
        ...coverSrc !== void 0 ? { coverUrl: stableCover(coverSrc) } : {},
        tags,
        state: text2.stateFromLabel(doc.first("span.detail-info-right-title-tip")?.text() ?? ""),
        author: authors.length === 0 ? null : authors.join(", "),
        chapters: chapters(doc),
        description: textOpt(doc.first("p.fullcontent")) ?? textOpt(doc.first("p.detail-info-right-content")) ?? null
      };
    },
    async getPages(chapter) {
      const url = `https://${mobileDomain()}${rollPath(chapter.url)}`;
      const body = await http2.getText(url, ADULT_COOKIE);
      const doc = html2.parse(body, url);
      const seen = /* @__PURE__ */ new Set();
      const pages = [];
      for (const img of doc.select("img[data-original]")) {
        let src = img.attr("data-original");
        if (src === "") continue;
        if (src.startsWith("//")) src = `https:${src}`;
        const stable = src.split("?")[0] ?? src;
        if (seen.has(stable)) continue;
        seen.add(stable);
        pages.push({ id: stable, url: src });
      }
      if (pages.length === 0 && doc.root.text().includes("licensed and not available")) {
        throw errors.parse("Manga Fox has removed this chapter (licensed).");
      }
      return pages;
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}/directory/`;
      const doc = await fetchDoc(url);
      const STATUS_KEYS = ["updated", "completed", "ongoing", "directory"];
      const tags = linkTags(doc.select("div.browse-bar-filter-list ul li a[title]")).filter(
        (t) => !STATUS_KEYS.includes(t.id) && !HIDDEN_GENRES.includes(t.id)
      );
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  manga_fox_default as default
};
