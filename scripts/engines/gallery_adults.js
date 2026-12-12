// src/engines/gallery_adults/index.ts
import { defineSource } from "hondana";

// src/lib/gallery.ts
import {
  errors,
  html as html2,
  http as http2,
  text as text2
} from "hondana";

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
function tag(id, title) {
  return { id, title };
}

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

// src/lib/gallery.ts
var DEFAULT_GALLERY_CONFIG = {
  selectGallery: ".thumb",
  selectGalleryLink: ".inner_thumb a",
  selectGalleryTitle: "h2",
  selectTitle: "h1.title",
  selectTag: "div.tags:contains(Tags:) .tag_list",
  selectAuthor: "ul.artists a.tag_btn",
  selectTotalPage: ".total_pages, .num-pages, .tp"
};
var SELECT_URL_CHAPTER = "#cover a, .cover a, .left_cover a, .g_thumb a, .gallery_left a, .gt_left a";
function cleanTitle(raw) {
  return raw.replace(/\[[^\]]+\]|\([^)]+\)/g, "").replace(/\s+/g, " ").trim();
}
function pageCount(label) {
  const MAX_PAGES = 5e3;
  const m = /[0-9][0-9,]*/.exec(label);
  if (m === null) return void 0;
  const digits = m[0].replace(/,/g, "");
  const n = Number(digits);
  return Math.min(n, MAX_PAGES);
}
function pagePaths(chapterUrl, total) {
  const segments = chapterUrl.replace(/^\/+|\/+$/g, "").split("/");
  const base = segments.slice(0, segments.length - 1).join("/");
  const out = [];
  for (let n = 1; n <= total; n++) out.push(`/${base}/${n}/`);
  return out;
}
function galleryAdults(ctx, cfg, pageSize) {
  function parseList(source, base) {
    const doc = html2.parse(source, base);
    const domain = ctx.domain();
    const out = [];
    for (const div of doc.select(cfg.selectGallery)) {
      const href = attrOpt(div.first(cfg.selectGalleryLink), "href");
      if (href === void 0) continue;
      const title = cleanTitle(
        div.select(cfg.selectGalleryTitle).map((e) => e.text()).join(" ")
      );
      if (title === "") continue;
      const img = div.first("img")?.imageSrc();
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        isNsfw: true,
        coverUrl: img == null ? null : toAbsoluteUrl(img, domain)
      });
    }
    return out;
  }
  async function list(offset, filter) {
    const page = Math.floor(offset / pageSize) + 1;
    let url = `https://${ctx.domain()}`;
    const query = filter.query?.trim() ?? "";
    const firstTag = filter.tags[0];
    if (query !== "") url += `/search/?q=${urlEncode(query)}&`;
    else if (firstTag !== void 0) url += `/tag/${firstTag.id}/?`;
    else url += "/?";
    url += `page=${page}`;
    return parseList(await http2.getText(url), url);
  }
  async function details(manga) {
    const url = toAbsoluteUrl(manga.url, ctx.domain());
    const doc = await http2.getHtml(url);
    const readerUrl = attrOpt(doc.first(SELECT_URL_CHAPTER), "href") ?? manga.url;
    const tags = [];
    for (const a of doc.first(cfg.selectTag)?.select("a") ?? []) {
      const key = text2.lastPathSegment(a.attr("href"));
      const name = ownTextOpt(a) ?? a.text();
      if (key === "" || name === "") continue;
      tags.push(tag(key, text2.titleCase(name)));
    }
    const chapter = { id: manga.url, url: readerUrl, name: manga.title, number: 1, volume: 0, uploadDate: 0 };
    const rawTitle = textOpt(doc.first(cfg.selectTitle));
    return {
      url: manga.url,
      title: rawTitle === void 0 ? manga.title : cleanTitle(rawTitle),
      isNsfw: true,
      tags: uniqueBy(tags, (t) => t.id),
      author: ownTextOpt(doc.first(cfg.selectAuthor)),
      chapters: [chapter]
    };
  }
  async function pages(chapter) {
    const url = toAbsoluteUrl(chapter.url, ctx.domain());
    const doc = await http2.getHtml(url);
    const label = textOpt(doc.first(cfg.selectTotalPage));
    const total = label === void 0 ? void 0 : pageCount(label);
    if (total === void 0 || total <= 0) throw errors.parse(`No page count for ${url}`);
    return pagePaths(chapter.url, total).map((p) => ({ url: p }));
  }
  async function pageUrl(page) {
    const domain = ctx.domain();
    const doc = await http2.getHtml(toAbsoluteUrl(page.url, domain));
    const img = doc.byId("gimg")?.imageSrc();
    if (img == null) throw errors.parse(`No image on ${page.url}`);
    return toAbsoluteUrl(img, domain);
  }
  async function filterOptions() {
    const tags = [];
    for (let page = 1; page <= 3; page++) {
      let doc;
      try {
        doc = await http2.getHtml(`https://${ctx.domain()}/tags/popular/?page=${page}`);
      } catch {
        break;
      }
      for (const a of doc.first(".tags_page ul.tags li")?.select("a") ?? []) {
        const key = text2.lastPathSegment(a.attr("href"));
        const name = ownTextOpt(a) ?? a.text();
        if (key === "" || name === "") continue;
        tags.push(tag(key, text2.titleCase(name)));
      }
    }
    return { availableTags: uniqueBy(tags, (t) => t.id) };
  }
  return { parseList, list, details, pages, pageUrl, filterOptions };
}

// src/engines/gallery_adults/index.ts
var index_default = defineSource((ctx) => {
  const cfg = { ...DEFAULT_GALLERY_CONFIG };
  for (const key of Object.keys(cfg)) {
    const v = ctx.params[key];
    if (typeof v === "string") cfg[key] = v;
  }
  const pageSize = typeof ctx.params.pageSize === "number" && ctx.params.pageSize > 0 ? Math.floor(ctx.params.pageSize) : 30;
  const gallery = galleryAdults(ctx, cfg, pageSize);
  return {
    sortOrders: ["UPDATED"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: pageSize,
    getList: (offset, _order, filter) => gallery.list(offset, filter),
    getDetails: (manga) => gallery.details(manga),
    getPages: (chapter) => gallery.pages(chapter),
    getPageUrl: (page) => gallery.pageUrl(page),
    getFilterOptions: () => gallery.filterOptions()
  };
});
export {
  index_default as default
};
