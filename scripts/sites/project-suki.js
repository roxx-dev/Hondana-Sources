// src/sites/project-suki.ts
import {
  dates,
  defineSource,
  errors as errors2,
  html as html2,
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

// src/lib/chapters.ts
import { errors } from "hondana";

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

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function trimNonEmpty(s) {
  const t = s?.trim() ?? "";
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

// src/lib/chapters.ts
function noImages(chapterUrl, domain) {
  return errors.parse(`No images for ${toAbsoluteUrl(chapterUrl, domain)}`);
}
function requirePages(urls, chapterUrl, domain) {
  const unique = uniqueBy(urls, (u) => u);
  if (unique.length === 0) throw noImages(chapterUrl, domain);
  return unique.map((url) => ({ url }));
}

// src/lib/dom.ts
import { html, http, text } from "hondana";
function textOpt(el) {
  const t = el?.text() ?? "";
  return t === "" ? void 0 : t;
}
function ownTextOpt(el) {
  const t = el?.ownText() ?? "";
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

// src/sites/project-suki.ts
var PAGE_SIZE = 30;
var STATES = ["ONGOING", "FINISHED"];
var TYPES = ["MANGA", "MANHWA", "MANHUA"];
var GENRES = [
  "action",
  "adult",
  "adventure",
  "comedy",
  "drama",
  "ecchi",
  "fantasy",
  "gender+bender",
  "harem",
  "historical",
  "horror",
  "isekai",
  "josei",
  "magic",
  "martial+arts",
  "mature",
  "mecha",
  "mystery",
  "psychological",
  "romance",
  "school+life",
  "sci-fi",
  "seinen",
  "shotacon",
  "shoujo",
  "shounen",
  "shounen+ai",
  "slice+of+life",
  "sports",
  "supernatural",
  "tragedy",
  "wuxia"
];
var statusParam = (s) => s === "ONGOING" ? "Ongoing" : s === "FINISHED" ? "Completed" : void 0;
var originParam = (t) => t === "MANGA" ? "jp" : t === "MANHWA" ? "kr" : t === "MANHUA" ? "cn" : void 0;
function readerIds(chapterUrl) {
  const parts = chapterUrl.split("/").filter((p) => p !== "");
  if (parts.length < 3 || parts[0] !== "read") return void 0;
  return [parts[1], parts[2]];
}
var project_suki_default = defineSource((ctx) => {
  function mangaOf(href, title, cover, domain) {
    return { url: href, title, publicUrl: toAbsoluteUrl(href, domain), coverUrl: cover };
  }
  function parseBrowse(source, base) {
    const doc = html2.parse(source, base);
    const domain = ctx.domain();
    const items = [];
    for (const card of doc.select("div.browse")) {
      const a = card.first("h4 a[href^=/book/], h5 a[href^=/book/]");
      const href = attrOpt(a, "href");
      const label = textOpt(a);
      if (href === void 0 || label === void 0) continue;
      items.push(mangaOf(href, text2.decodeHtmlEntities(label), card.first("img")?.absUrl("src") ?? null, domain));
    }
    return uniqueBy(items, (m) => m.url);
  }
  function parseHome(source, base) {
    const doc = html2.parse(source, base);
    const domain = ctx.domain();
    const items = [];
    for (const item of doc.select("div.item")) {
      const a = item.first("p.title a[href^=/book/]");
      const href = attrOpt(a, "href");
      const title = attrOpt(a, "title") ?? textOpt(a);
      if (href === void 0 || title === void 0) continue;
      items.push(mangaOf(href, text2.decodeHtmlEntities(title), item.first("img")?.absUrl("src") ?? null, domain));
    }
    return uniqueBy(items, (m) => m.url);
  }
  async function browse(url) {
    return parseBrowse(await http2.getText(url), url);
  }
  function parseChapters(doc) {
    const rows = [];
    for (const tr of doc.select("table tbody tr")) {
      const a = tr.first("a[href^=/read/]");
      const href = attrOpt(a, "href");
      if (a === null || href === void 0) continue;
      const language = textOpt(tr.first("span[itemtype$=language]"));
      if (language !== void 0 && language.toLowerCase() !== "english") continue;
      rows.push({ href, tr, a });
    }
    return uniqueBy(rows, (r) => r.href).reverse().map(({ href, tr, a }, index) => {
      const label = ownTextOpt(a) ?? "Chapter";
      const title = trimNonEmpty(a.attr("title"));
      const name = title !== void 0 ? `${label} - ${title}` : label;
      return {
        url: href,
        name: text2.decodeHtmlEntities(name),
        number: text2.chapterNumber(label) ?? index + 1,
        volume: 0,
        scanlator: textOpt(tr.first("a[href^=/group/]")) ?? null,
        uploadDate: dates.parse("dd-MM-yyyy", tr.first("span[itemtype$=dateCreated]")?.attr("title") ?? "")
      };
    });
  }
  function parseDetails(source, base, manga) {
    const doc = html2.parse(source, base);
    const rows = doc.select("div.row.py-1");
    const row = (label) => {
      const r = rows.find((r2) => (textOpt(r2.first("div.strong")) ?? "").startsWith(label));
      return r?.first("div.col-8") ?? null;
    };
    const tags = linkTags(row("Genre")?.select("a[href^=/genre/]") ?? []);
    const authors = (row("Author")?.select("a") ?? []).map(textOpt).filter((t) => t !== void 0);
    const status = textOpt(row("Status"));
    return {
      url: manga.url,
      title: (() => {
        const t = textOpt(doc.first("h2[itemprop=title]"));
        return t === void 0 ? void 0 : text2.decodeHtmlEntities(t);
      })() ?? manga.title,
      altTitle: textOpt(row("Alternative")) ?? manga.altTitle ?? null,
      coverUrl: doc.first("img.img-thumbnail")?.absUrl("src") ?? manga.coverUrl ?? null,
      tags: uniqueBy(tags, (t) => t.id),
      state: status === void 0 ? null : text2.stateFromLabel(status),
      author: authors.length === 0 ? null : authors.join(", "),
      chapters: parseChapters(doc),
      description: textOpt(doc.first("#descriptionCollapse")) ?? null
    };
  }
  return {
    // "Latest" is the home page's single list; A–Z is the paged browse list.
    sortOrders: ["UPDATED", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE);
      const base = `https://${ctx.domain()}`;
      let adv = "";
      const status = filter.states.map(statusParam).find((s) => s !== void 0);
      if (status !== void 0) adv += `&status=${status}`;
      const origin = filter.contentTypes.map(originParam).find((s) => s !== void 0);
      if (origin !== void 0) adv += `&origin=${origin}`;
      const author = trimNonEmpty(filter.author);
      if (author !== void 0) adv += `&author=${urlEncode(author)}`;
      const query = trimNonEmpty(filter.query);
      const tag = filter.tags[0];
      if (tag !== void 0) {
        if (query !== void 0 || adv !== "") {
          throw errors2.unsupported("Genres can't be combined with search or other filters here.");
        }
        return browse(`${base}/genre/${tag.id}/${page}`);
      }
      if (query !== void 0 || adv !== "") {
        const q = urlEncode(query ?? "");
        return browse(`${base}/search?q=${q}${adv === "" ? adv : adv + "&adv=1"}&page=${page}`);
      }
      if (order === "ALPHABETICAL") return browse(`${base}/browse/${page}`);
      if (page !== 0) return [];
      const url = `${base}/`;
      return parseHome(await http2.getText(url), url);
    },
    async getFilterOptions() {
      return {
        availableTags: GENRES.map((g) => ({ id: g, title: text2.titleCase(g.replace(/\+/g, " ")) })),
        availableStates: STATES,
        availableContentTypes: TYPES
      };
    },
    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      return parseDetails(await http2.getText(url), url, manga);
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const ids = readerIds(chapter.url);
      if (ids === void 0) return requirePages([], chapter.url, domain);
      const [book, chapterId] = ids;
      const referer = toAbsoluteUrl(chapter.url, domain);
      const response = await http2.post(
        `https://${domain}/callpage`,
        JSON.stringify({ bookid: book, chapterid: chapterId, first: "true" }),
        { "Content-Type": "application/json;charset=UTF-8", Referer: referer }
      );
      const fragment = html2.parse(strOf(response.json(), "src") ?? "", `https://${domain}/`);
      const urls = fragment.select("img").map((i) => i.absUrl("src")).filter((u) => u !== null && u.includes("/images/gallery/"));
      return requirePages(urls, chapter.url, domain);
    }
  };
});
export {
  project_suki_default as default
};
