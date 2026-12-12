// src/sites/read-manga.ts
import {
  dates,
  defineSource,
  errors,
  text as text2
} from "hondana";

// src/lib/dom.ts
import { html, http, text } from "hondana";
function textOpt(el) {
  const t = el?.text() ?? "";
  return t === "" ? void 0 : t;
}
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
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

// src/sites/read-manga.ts
var PAGE_SIZE = 10;
function authorOf(block) {
  if (!block.startsWith("Author:")) return void 0;
  const rest = block.slice("Author:".length).trim();
  return rest === "N/A" || rest === "" ? void 0 : rest;
}
function isTeaserDate(t) {
  if (t === void 0) return false;
  const s = t.trim();
  return s.endsWith("second ago") || s.endsWith("seconds ago");
}
function stripBoilerplate(t) {
  if (t === void 0 || !t.startsWith("You are reading")) return t;
  const i = t.indexOf(". ");
  if (i < 0) return t;
  const rest = t.slice(i + 2);
  return rest === "" ? void 0 : rest;
}
var read_manga_default = defineSource((ctx) => {
  function listUrl(page, order, query, tagId) {
    const domain = ctx.domain();
    if (query !== void 0) return `https://${domain}/browse?title=${urlEncode(query)}&page=${page}`;
    if (tagId !== void 0) return `https://${domain}/browse/genre/${tagId}?page=${page}`;
    const list = order === "POPULARITY" ? "hot-manga" : "latest-manga";
    return `https://${domain}/browse/${list}?page=${page}`;
  }
  function genreTags(root) {
    if (root === null) return [];
    const tags = [];
    for (const a of root.select("a[href*=/browse/genre/]")) {
      const key = a.attr("href").split("/browse/genre/").pop() ?? "";
      if (key === "") continue;
      const title = textOpt(a);
      if (title === void 0) continue;
      tags.push({ id: key, title });
    }
    return tags;
  }
  return {
    sortOrders: ["UPDATED", "POPULARITY"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const url = listUrl(Math.floor(offset / PAGE_SIZE) + 1, order, queryText(filter), filter.tags[0]?.id);
      const doc = await fetchDoc(url);
      const domain = ctx.domain();
      const items = [];
      for (const a of doc.select("a[href*=/manga/]:has(h2)")) {
        const href = a.attr("href");
        if (href === "") continue;
        const title = textOpt(a.first("h2"));
        if (title === void 0) continue;
        const cover = a.parent()?.parent()?.first("img")?.imageSrc();
        items.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          coverUrl: cover ? toAbsoluteUrl(cover, domain) : null
        });
      }
      return uniqueBy(items, (m) => m.url);
    },
    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await fetchDoc(url);
      const h1 = doc.first("h1");
      const info = h1?.parent() ?? null;
      const tags = uniqueBy(genreTags(info), (t) => t.id);
      const blocks = (info?.select("div.mb-4.text-xs") ?? []).map((e) => e.text()).filter((t) => t !== "");
      const author = blocks.find((b) => b.startsWith("Author:"));
      const status = textOpt(
        (info?.select("h3") ?? []).find((h) => h.text().includes("Status"))?.nextSibling() ?? null
      );
      const description = stripBoilerplate(textOpt(info?.first("h2 + p")));
      const chapters = [];
      for (const a of doc.select("#chapters a[data-chapter]")) {
        const href = a.attr("href");
        if (href === "") continue;
        const dataChapter = a.attr("data-chapter");
        const date = textOpt(a.first("p"));
        if (isTeaserDate(date)) continue;
        chapters.push({
          url: href,
          name: textOpt(a.first("h5")) ?? `Chapter ${dataChapter}`,
          number: parseF32(dataChapter) ?? text2.chapterNumberInUrl(href),
          uploadDate: dates.parseRelativeEnglish(date)
        });
      }
      chapters.reverse();
      const ratingText = doc.first("img[alt=Rating Star]")?.parent()?.ownText();
      const rating = ratingText ? parseF32(ratingText) : void 0;
      return {
        url: manga.url,
        title: textOpt(h1) ?? manga.title,
        altTitle: blocks.find((b) => !b.startsWith("Author:")) ?? manga.altTitle ?? null,
        rating: rating === void 0 ? manga.rating : Math.fround(rating / 10),
        coverUrl: doc.first("img[alt^=Cover of]")?.imageSrc() ?? manga.coverUrl ?? null,
        tags: tags.length === 0 ? manga.tags : tags,
        state: status === void 0 ? null : text2.stateFromLabel(status),
        author: (author === void 0 ? void 0 : authorOf(author)) ?? manga.author ?? null,
        chapters,
        description: description ?? manga.description ?? null
      };
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const doc = await fetchDoc(toAbsoluteUrl(chapter.url, ctx.domain()));
      const srcs = doc.select("img[src*=/comic/]").map((i) => i.attr("src")).filter((s) => !s.includes("/cover/"));
      const pages = uniqueBy(srcs, (s) => s).map((s) => ({ url: toAbsoluteUrl(s, domain) }));
      if (pages.length === 0 && doc.select("h2, h3").some((h) => h.text().includes("Coming Soon"))) {
        throw errors.pagesUnavailable(`This chapter isn't up on ReadManga.cc yet (it says "Coming Soon").`);
      }
      return pages;
    },
    async getFilterOptions() {
      const doc = await fetchDoc(`https://${ctx.domain()}/browse/genre`);
      return { availableTags: uniqueBy(genreTags(doc.root), (t) => t.id) };
    }
  };
});
export {
  read_manga_default as default
};
