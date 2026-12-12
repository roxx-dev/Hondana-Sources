// src/engines/mmrcms/index.ts
import {
  dates,
  defineSource,
  errors,
  http as http2,
  html as html2,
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
function tag(id, title) {
  return { id, title };
}

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function trimSpaces(s) {
  return s.replace(TRIM_SPACES, "");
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

// src/engines/mmrcms/index.ts
var PAGE_SIZE = 24;
var COVER_SUFFIX = "/cover/cover_250x350.jpg";
var SELECT_STATE = "dt:contains(Status), dt:contains(Statut)";
var SELECT_TAG_ROW = "dt:contains(Categories), dt:contains(Cat\xE9gories)";
var SELECT_AUTHOR_ROW = "dt:contains(Author), dt:contains(Auteur)";
function sortSlug(order) {
  switch (order) {
    case "POPULARITY":
      return "views&asc=false";
    case "POPULARITY_ASC":
      return "views&asc=true";
    case "ALPHABETICAL_DESC":
      return "name&asc=false";
    default:
      return "name&asc=true";
  }
}
function valueCell(doc, label) {
  return doc.first(label)?.nextSibling() ?? null;
}
function catKey(href) {
  const parts = href.split("cat=");
  return parts[parts.length - 1] ?? "";
}
var index_default = defineSource((ctx) => {
  const coverFor = (slug) => `https://${ctx.domain()}/uploads/manga/${slug}${COVER_SUFFIX}`;
  async function search(query, offset) {
    if (offset !== 0) return [];
    const domain = ctx.domain();
    const json = await http2.getJson(`https://${domain}/search?query=${urlEncode(query)}`);
    const suggestions = get(json, "suggestions");
    if (!Array.isArray(suggestions) || !suggestions.every(isObject)) {
      throw errors.parse(`Invalid search response from ${domain}`);
    }
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const item of suggestions) {
      const rawTitle = strOf(item, "value");
      const rawSlug = strOf(item, "data");
      if (rawTitle === void 0 || rawSlug === void 0) continue;
      const title = trimSpaces(rawTitle);
      const slug = trimSpaces(rawSlug);
      if (title === "" || slug === "") continue;
      if (seen.has(slug)) continue;
      seen.add(slug);
      const href = `/manga/${slug}`;
      out.push({ url: href, title, publicUrl: toAbsoluteUrl(href, domain), coverUrl: coverFor(slug) });
    }
    return out;
  }
  function parseList(source, base) {
    const doc = html2.parse(source, base);
    const domain = ctx.domain();
    const out = [];
    for (const div of doc.select("div.manga-item, div.media")) {
      const a = div.first("a");
      const href = attrOpt(a, "href");
      if (a === null || href === void 0) continue;
      const title = textOpt(div.first("h3 a, h5.media-heading a")) ?? a.text();
      if (title === "") continue;
      const slug = text2.lastPathSegment(href);
      const img = div.first("img")?.imageSrc();
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: img == null ? coverFor(slug) : toAbsoluteUrl(img, domain)
      });
    }
    return out;
  }
  return {
    sortOrders: ["POPULARITY", "POPULARITY_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const query = filter.query === null || filter.query === void 0 ? "" : trimSpaces(filter.query);
      if (query !== "") return search(query, offset);
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      let url = `https://${ctx.domain()}/filterList/?page=${page}&author=&tag=&alpha=`;
      url += `&cat=${filter.tags[0]?.id ?? ""}`;
      url += `&sortBy=${sortSlug(order)}`;
      return parseList(await http2.getText(url), url);
    },
    async getDetails(manga) {
      const domain = ctx.domain();
      const doc = await http2.getHtml(toAbsoluteUrl(manga.url, domain));
      const rows = doc.select("ul.chapters > li:not(.btn)").reverse();
      const chapters = [];
      rows.forEach((li, i) => {
        const a = li.first("a");
        const href = attrOpt(a, "href");
        if (a === null || href === void 0) return;
        const dateText = textOpt(li.first("div.date-chapter-title-rtl"));
        chapters.push({
          url: href,
          name: textOpt(li.first("h5")) ?? textOpt(a) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: dateText === void 0 ? 0 : dates.parse("dd MMM. yyyy", dateText)
        });
      });
      const tags = [];
      for (const a of valueCell(doc, SELECT_TAG_ROW)?.select("a") ?? []) {
        const key = catKey(a.attr("href"));
        const name = a.text();
        if (key === "" || name === "") continue;
        tags.push(tag(key, text2.titleCase(name)));
      }
      const cover = doc.first("img.img-responsive")?.imageSrc();
      const stateLabel = textOpt(valueCell(doc, SELECT_STATE));
      return {
        url: manga.url,
        title: manga.title,
        coverUrl: cover == null ? void 0 : toAbsoluteUrl(cover, domain),
        tags: uniqueBy(tags, (t) => t.id),
        state: stateLabel === void 0 ? null : text2.stateFromExactLabel(stateLabel),
        author: textOpt(valueCell(doc, SELECT_AUTHOR_ROW)),
        chapters,
        description: textOpt(doc.first("div.well")) ?? null
      };
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = await http2.getHtml(url);
      const seen = /* @__PURE__ */ new Set();
      const pages = [];
      for (const img of doc.select("div#all img")) {
        const raw = img.imageSrc();
        if (raw === null) continue;
        const src = toAbsoluteUrl(raw.trim(), domain);
        if (seen.has(src)) continue;
        seen.add(src);
        pages.push({ url: src });
      }
      if (pages.length === 0) throw errors.parse(`No images for ${url}`);
      return pages;
    },
    async getFilterOptions() {
      const domain = ctx.domain();
      let doc;
      try {
        doc = await http2.getHtml(`https://${domain}/manga-list`);
      } catch {
        doc = await http2.getHtml(`https://${domain}/filterList`);
      }
      const tags = [];
      for (const a of doc.select("ul.list-category li a")) {
        const key = catKey(a.attr("href"));
        if (key !== "") tags.push(tag(key, text2.titleCase(a.text())));
      }
      return { availableTags: uniqueBy(tags, (t) => t.id) };
    }
  };
});
export {
  index_default as default
};
