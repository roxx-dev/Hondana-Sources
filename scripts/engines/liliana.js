// src/engines/liliana/index.ts
import {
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
var FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
function parseF64(s) {
  return FLOAT.test(s) ? Number(s) : void 0;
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

// src/engines/liliana/index.ts
var PAGE_SIZE = 24;
var STATES = ["ONGOING", "FINISHED", "ABANDONED", "PAUSED"];
var TYPES = ["MANHUA", "MANHWA", "MANGA"];
function sortSlug(order) {
  switch (order) {
    case "POPULARITY":
      return "views";
    case "ALPHABETICAL":
      return "az";
    case "ALPHABETICAL_DESC":
      return "za";
    case "RATING":
      return "score";
    default:
      return "latest-updated";
  }
}
function statusSlug(state) {
  switch (state) {
    case "FINISHED":
      return "completed";
    case "ABANDONED":
      return "canceled";
    case "PAUSED":
      return "on-hold";
    default:
      return "on-going";
  }
}
function typeSlug(t) {
  switch (t) {
    case "MANGA":
      return "manga";
    case "MANHUA":
      return "manhua";
    case "MANHWA":
      return "manhwa";
    default:
      return void 0;
  }
}
function chapterIdIn(script) {
  const key = "const CHAPTER_ID = ";
  const at = script.indexOf(key);
  if (at < 0) return void 0;
  const m = /^\p{N}*/u.exec(script.slice(at + key.length));
  return m ? m[0] : "";
}
function statusOk(root) {
  const s = get(root, "status");
  return s === true || s === 1;
}
function orderedPageUrls(source, domain) {
  const doc = html2.parse(source, `https://${domain}/`);
  const seen = /* @__PURE__ */ new Set();
  const pages = [];
  doc.select("img").forEach((img, offset) => {
    const raw = img.imageSrc();
    if (raw === null) return;
    const src = toAbsoluteUrl(raw, domain);
    if (seen.has(src)) return;
    seen.add(src);
    let node = img.parent();
    while (node !== null && !node.hasAttr("data-index")) node = node.parent();
    const idx = node === null ? "" : node.attr("data-index");
    const position = /^[+-]?\d+$/.test(idx) ? Number(idx) : offset;
    pages.push({ position, url: src });
  });
  pages.sort((a, b) => a.position - b.position);
  return pages.map((p) => p.url);
}
var index_default = defineSource((ctx) => {
  function listUrl(page, order, filter) {
    const domain = ctx.domain();
    const query = filter.query === null || filter.query === void 0 ? "" : trimSpaces(filter.query);
    if (query !== "") return `https://${domain}/search/${page}/?keyword=${urlEncode(query)}`;
    const ids = (tags) => tags.map((t) => t.id).join(",");
    let built = `https://${domain}/filter/${page}/?sort=${sortSlug(order)}`;
    built += `&genres=${ids(filter.tags)}&notGenres=${ids(filter.tagsExclude)}`;
    for (const t of filter.contentTypes) {
      const slug = typeSlug(t);
      if (slug !== void 0) {
        built += `&type=${slug}`;
        break;
      }
    }
    const state = filter.states[0];
    if (state !== void 0) built += `&status=${statusSlug(state)}`;
    return built;
  }
  function parseList(source, base) {
    const doc = html2.parse(source, base);
    const domain = ctx.domain();
    const out = [];
    for (const div of doc.select("div#main div.grid > div")) {
      const a = div.first("a");
      const href = attrOpt(a, "href");
      if (a === null || href === void 0) continue;
      const title = textOpt(div.first(".text-center a")) ?? a.attr("title");
      if (title === "") continue;
      const img = div.first("img")?.imageSrc();
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: img == null ? null : toAbsoluteUrl(img, domain)
      });
    }
    return out;
  }
  return {
    // The site's "new" and "old" sorts answer the default order.
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL", "ALPHABETICAL_DESC", "RATING"],
    filterCapabilities: {
      isSearchSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const url = listUrl(Math.floor(offset / PAGE_SIZE) + 1, order, filter);
      return parseList(await http2.getText(url), url);
    },
    async getDetails(manga) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(manga.url, domain);
      const doc = await http2.getHtml(url);
      const rows = doc.select("ul > li.chapter").reverse();
      const chapters = [];
      rows.forEach((li, i) => {
        const a = li.first("a");
        const href = attrOpt(a, "href");
        if (a === null || href === void 0) return;
        const stampText = li.first("time[datetime]")?.attr("datetime");
        const stamp = stampText === void 0 ? void 0 : parseF64(stampText);
        chapters.push({
          url: href,
          name: textOpt(a) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: stamp === void 0 ? 0 : Math.trunc(stamp * 1e3)
        });
      });
      let author = textOpt(doc.first("div.y6x11p i.fas.fa-user + span.dt"));
      if (author !== void 0 && author.toLowerCase() === "updating") author = void 0;
      const tags = [];
      for (const a of doc.select(".a2 div > a[rel=tag].label")) {
        const key = text2.lastPathSegment(a.attr("href"));
        const name = a.text();
        if (key === "" || name === "") continue;
        tags.push(tag(key, text2.titleCase(name)));
      }
      const cover = doc.first(".a1 > figure img")?.imageSrc();
      const stateLabel = textOpt(doc.first("div.y6x11p i.fas.fa-rss + span.dt"));
      return {
        url: manga.url,
        title: manga.title,
        coverUrl: cover == null ? void 0 : toAbsoluteUrl(cover, domain),
        tags: uniqueBy(tags, (t) => t.id),
        state: stateLabel === void 0 ? null : text2.stateFromLabel(stateLabel),
        author,
        chapters,
        description: textOpt(doc.first("div#syn-target")) ?? null
      };
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = await http2.getHtml(url);
      let chapterId;
      for (const script of doc.select("script")) {
        const id = chapterIdIn(script.data());
        if (id === void 0) continue;
        chapterId = id;
        if (id !== "") break;
      }
      if (chapterId === void 0 || chapterId === "") throw errors.parse(`No chapter id in ${url}`);
      const root = await http2.getJson(`https://${domain}/ajax/image/list/chap/${chapterId}`);
      const source = strOf(root, "html");
      if (source === void 0 || !statusOk(root)) {
        throw errors.parse(strOf(root, "msg") ?? `Page list refused for chapter ${chapterId}`);
      }
      const pages = orderedPageUrls(source, domain).map((u) => ({ url: u }));
      return pages;
    },
    async getFilterOptions() {
      const doc = await http2.getHtml(`https://${ctx.domain()}/filter/1/`);
      const tags = [];
      for (const item of doc.select("div.advanced-genres > div > .advance-item")) {
        const key = attrOpt(item.first("span[data-genre]"), "data-genre");
        if (key === void 0) continue;
        tags.push(tag(key, text2.titleCase(item.text())));
      }
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  index_default as default
};
