// src/sites/mangaparkcc.ts
import {
  dates,
  defineSource,
  http as http2,
  text as text2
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
function strings(v) {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : void 0;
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

// src/sites/mangaparkcc.ts
var PAGE_SIZE = 30;
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
var TYPES = ["MANGA", "MANHWA", "MANHUA", "COMICS"];
function stateCode(state) {
  switch (state) {
    case "ONGOING":
      return 1;
    case "FINISHED":
      return 2;
    case "PAUSED":
      return 3;
    case "ABANDONED":
      return 4;
    default:
      return null;
  }
}
function typeKey(kind) {
  switch (kind) {
    case "MANGA":
      return "manga";
    case "MANHWA":
      return "manhwa";
    case "MANHUA":
      return "manhua";
    case "COMICS":
      return "other";
    default:
      return null;
  }
}
function jsonLdBook(doc) {
  for (const script of doc.select("script[type=application/ld+json]")) {
    let object;
    try {
      object = JSON.parse(script.data());
    } catch {
      continue;
    }
    if (!isObject(object)) continue;
    const type = strOf(object, "@type");
    if (type === "Book" || type === "ComicSeries") return object;
  }
  return null;
}
var mangaparkcc_default = defineSource((ctx) => {
  function parseCards(doc) {
    const domain = ctx.domain();
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const a of doc.select("a[href^='/manga/']")) {
      const href = attrOpt(a, "href");
      if (href === void 0) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      const img = a.first("img");
      const title = attrOpt(a, "title") ?? (img ? attrOpt(img, "alt") : null) ?? a.text().trim();
      const cover = img?.imageSrc();
      if (!cover) continue;
      if (title === "") continue;
      out.push({ url: href, title, publicUrl: toAbsoluteUrl(href, domain), coverUrl: toAbsoluteUrl(cover, domain) });
    }
    return out;
  }
  return {
    // `sort=` is accepted but ignored.
    sortOrders: ["UPDATED", "NEWEST", "RATING", "ALPHABETICAL", "ALPHABETICAL_DESC", "RELEVANCE"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isYearSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const query = queryText(filter) ?? "*";
      let sort;
      switch (order) {
        case "NEWEST":
          sort = "recently_added";
          break;
        case "RATING":
          sort = "rating";
          break;
        case "ALPHABETICAL":
          sort = "title_az";
          break;
        case "ALPHABETICAL_DESC":
          sort = "title_za";
          break;
        case "RELEVANCE":
          sort = "best_match";
          break;
        default:
          sort = "recently_updated";
      }
      let url = `https://${domain}/search?q=${urlEncode(query)}&sort=${sort}&page=${page}`;
      for (const tag of filter.tags) url += `&genre%5B%5D=${urlEncode(tag.id)}`;
      if (filter.tags.length > 1) url += "&genre_mode=all";
      for (const state of filter.states) {
        const code = stateCode(state);
        if (code !== null) url += `&status%5B%5D=${code}`;
      }
      for (const kind of filter.contentTypes) {
        const key = typeKey(kind);
        if (key !== null) url += `&type%5B%5D=${key}`;
      }
      const year = filter.year;
      if (year !== null && year !== void 0 && year > 0) url += `&year_from=${year}&year_to=${year}`;
      return parseCards(await http2.getHtml(url));
    },
    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await http2.getHtml(url);
      const book = jsonLdBook(doc);
      const rows = doc.select("li.item a[href*='/read/']").reverse();
      const seen = /* @__PURE__ */ new Set();
      const chapters = [];
      rows.forEach((a, i) => {
        const href = attrOpt(a, "href");
        if (href === void 0) return;
        if (!href.includes("/en/") || seen.has(href)) return;
        seen.add(href);
        const spans = a.select("span");
        const name = spans[0] ? spans[0].text().trim() : null;
        const dateText = spans[1] ? spans[1].text() : null;
        chapters.push({
          url: href,
          name: (name !== null && name !== "" ? name : null) ?? attrOpt(a, "title") ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: dateText === null ? 0 : dates.parse("MMM d, yyyy", dateText)
        });
      });
      const bookTags = (strings(get(book, "genre")) ?? []).map((g) => ({
        id: g.toLowerCase().split(" ").join("-"),
        title: g
      }));
      const bookStr = (key) => strOf(book, key);
      const bookAuthor = get(book, "author");
      const authorName = isObject(bookAuthor) ? strOf(bookAuthor, "name") : void 0;
      const result = {
        url: manga.url,
        title: bookStr("name") ?? textOpt(doc.first("h1")) ?? manga.title,
        tags: uniqueBy([...manga.tags, ...bookTags], (t) => t.id),
        chapters,
        description: bookStr("description") ?? textOpt(doc.first("div.description div.text"))
      };
      const alt = textOpt(doc.first(".alt-titles-list .alt-titles-name"));
      if (alt !== void 0) result.altTitle = alt;
      const cover = bookStr("image") ?? doc.meta("og:image");
      if (cover) result.coverUrl = cover;
      if (authorName !== void 0) result.author = authorName;
      return result;
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const doc = await http2.getHtml(toAbsoluteUrl(chapter.url, domain));
      const srcs = [];
      for (const img of doc.select("img")) {
        const src = img.imageSrc();
        if (/\bPage \d+/.test(img.attr("alt")) || src !== null && src.includes("/chapter/")) {
          if (src) srcs.push(src);
        }
      }
      return uniqueBy(srcs, (s) => s).map((s) => ({ id: s, url: toAbsoluteUrl(s, domain) }));
    },
    async getFilterOptions() {
      const doc = await http2.getHtml(`https://${ctx.domain()}/`);
      const seen = /* @__PURE__ */ new Set();
      const tags = [];
      for (const a of doc.select("a[href*='/genre/']")) {
        const href = a.attr("href");
        const key = href.slice(href.lastIndexOf("/genre/") + "/genre/".length).split("?")[0] ?? "";
        if (key === "" || seen.has(key)) continue;
        seen.add(key);
        const name = textOpt(a) ?? key.split("-").join(" ");
        tags.push({ id: key, title: text2.titleCase(name) });
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  mangaparkcc_default as default
};
