// src/sites/manhua-buddy.ts
import {
  dates,
  defineSource,
  html as html2,
  http as http2,
  text as text2
} from "hondana";

// src/lib/chapters.ts
import { errors } from "hondana";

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
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
var FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
function parseF32(s) {
  return FLOAT.test(s) ? Math.fround(Number(s)) : void 0;
}

// src/lib/chapters.ts
function chaptersOldestFirst(rows, label, number) {
  return [...rows].reverse().map((row, index) => {
    const position = index + 1;
    return {
      url: row.url,
      name: row.name === "" ? `${label} ${position}` : row.name,
      number: number(row.url, row.name) ?? position,
      uploadDate: row.date
    };
  });
}
function noImages(chapterUrl, domain) {
  return errors.parse(`No images for ${toAbsoluteUrl(chapterUrl, domain)}`);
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

// src/sites/manhua-buddy.ts
var PAGE_SIZE = 20;
var CONTENT_TYPES = ["MANHWA", "MANHUA", "MANGA", "COMICS"];
function typeSlug(t) {
  switch (t) {
    case "MANHWA":
      return "manhwa";
    case "MANHUA":
      return "manhua";
    case "MANGA":
      return "manga";
    case "COMICS":
      return "comics";
    default:
      return void 0;
  }
}
function isBrokenHref(href) {
  const i = href.indexOf("://");
  let path;
  if (i < 0) path = href;
  else {
    const rest = href.slice(i + 3);
    const slash = rest.indexOf("/");
    path = slash < 0 ? "" : rest.slice(slash + 1);
  }
  return !path.replace(/^\/+|\/+$/g, "").includes("/");
}
function textWithoutH2(innerHtml) {
  const stripped = innerHtml.replace(/<h2\b[^>]*>[\s\S]*?<\/h2>/gi, "");
  return html2.parse(`<div>${stripped}</div>`, "").root.text();
}
function cleanDescription(raw) {
  let t = raw.trim();
  if (t.startsWith("A brief description")) {
    const colon = t.indexOf(":");
    if (colon >= 0) t = t.slice(colon + 1).trim();
  }
  return t === "" ? null : t;
}
var manhua_buddy_default = defineSource((ctx) => {
  function listUrl(page, order, filter) {
    const base = `https://${ctx.domain()}`;
    const query = queryText(filter);
    const tag = filter.tags[0];
    const type = typeSlug(filter.contentTypes[0]);
    if (query !== void 0) return `${base}/search?s=${urlEncode(query)}&page=${page}`;
    if (tag) return `${base}/genre/${tag.id}?page=${page}`;
    if (filter.states.includes("FINISHED")) return `${base}/completed-manhwa?page=${page}`;
    if (order === "POPULARITY") {
      return `${base}/top-${type ?? "manhwa"}?page=${page}`;
    }
    if (type !== void 0) return `${base}/type/${type}?page=${page}`;
    if (order === "NEWEST") return `${base}/new-manga?page=${page}`;
    return `${base}/?page=${page}`;
  }
  function parseList(source, base) {
    const doc = html2.parse(source, base);
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const li of doc.select("div.main-content div.list_wrap li:has(div.item-meta-bottom)")) {
      const titleLink = li.first("h3.title a");
      const a = (titleLink && !isBrokenHref(titleLink.attr("href")) ? titleLink : null) ?? li.first(".manga-cover a");
      if (!a) continue;
      const href = attrOpt(a, "href");
      if (href === void 0) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      const title = titleLink ? titleLink.text() : a.text();
      if (title === "") continue;
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, ctx.domain()),
        coverUrl: li.first("img")?.imageSrc() ?? null
      });
    }
    return out;
  }
  function parseDetails(doc, manga) {
    const lines = doc.select("div.manga-info div.line");
    const line = (label) => lines.find((e) => e.text().startsWith(label))?.first("span.line-content") ?? null;
    const tags = linkTags(line("Genres")?.select("a[href*=/genre/]") ?? []);
    const authors = (line("Authors")?.select("a") ?? []).map((a) => textOpt(a)).filter((t) => t !== void 0);
    const descEl = doc.first("div.desc");
    const description = descEl ? cleanDescription(textWithoutH2(descEl.innerHtml())) : null;
    const rows = doc.select("ul#chapter-list li.citem").flatMap((li) => {
      const a = li.first("a");
      const href = a ? attrOpt(a, "href")?.trim() : void 0;
      if (!a || !href) return [];
      return [{ url: href, name: a.text(), date: dates.parseChapterDate("MMMM d, yyyy", textOpt(li.first("span.time"))) }];
    });
    const chapters = chaptersOldestFirst(rows, "Chapter", (_, name) => text2.chapterNumber(name));
    const out = {
      url: manga.url,
      title: textOpt(doc.first("div.main-head h1")) ?? manga.title,
      chapters,
      state: text2.stateFromLabel(textOpt(line("Status")) ?? "")
    };
    const alt = textOpt(doc.first("h2.alternative"));
    if (alt !== void 0) out.altTitle = alt;
    const rating = parseF32(textOpt(doc.first("span.avgrate")) ?? "");
    if (rating !== void 0) out.rating = Math.fround(rating / 5);
    const cover = doc.first("div.comic-thumb-detail img")?.imageSrc();
    if (cover) out.coverUrl = cover;
    if (tags.length > 0) out.tags = uniqueBy(tags, (t) => t.id);
    if (authors.length > 0) out.author = authors.join(", ");
    if (description !== null) out.description = description;
    return out;
  }
  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY"],
    filterCapabilities: {
      isSearchSupported: true,
      availableStates: ["FINISHED"],
      availableContentTypes: CONTENT_TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const url = listUrl(page, order, filter);
      return parseList(await http2.getText(url), url);
    },
    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await fetchDoc(url);
      return parseDetails(doc, manga);
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = await fetchDoc(url);
      const srcs = doc.select("img[src*=/images/manga/]").map((i) => i.attr("src").trim().replace(/ /g, "%20")).filter((s) => s !== "").map((s) => toAbsoluteUrl(s, domain));
      if (srcs.length === 0) throw noImages(chapter.url, domain);
      return uniqueBy(srcs, (s) => s).map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}/genres`;
      const doc = await fetchDoc(url);
      const seen = /* @__PURE__ */ new Set();
      const tags = [];
      for (const a of doc.select("ul.list-tags a[href*=/genre/]")) {
        const key = text2.lastPathSegment(a.attr("href"));
        const name = textOpt(a.first(".tag-name")) ?? "";
        if (key === "" || name === "" || seen.has(key)) continue;
        seen.add(key);
        tags.push({ id: key, title: text2.titleCase(name) });
      }
      tags.sort((a, b) => cmp(a.title, b.title));
      return { availableTags: tags, availableStates: ["FINISHED"], availableContentTypes: CONTENT_TYPES };
    }
  };
});
export {
  manhua_buddy_default as default
};
