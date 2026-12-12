// src/sites/manhwa-buddy.ts
import { defineSource, text as text2 } from "hondana";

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

// src/sites/manhwa-buddy.ts
var PAGE_SIZE = 24;
function genreKey(href) {
  const rest = href.split("/genre/")[1];
  if (rest === void 0) return void 0;
  const key = rest.split("/")[0] ?? "";
  return key === "" ? void 0 : key;
}
var manhwa_buddy_default = defineSource((ctx) => {
  function listUrl(page, query, tagId, finished) {
    const domain = ctx.domain();
    if (query !== void 0) {
      return `https://${domain}/search/?s=${urlEncode(query)}&page=${page}`;
    }
    const base = tagId !== void 0 ? `https://${domain}/genre/${tagId}` : finished ? `https://${domain}/completed` : `https://${domain}`;
    return page > 1 ? `${base}/page/${page}/` : `${base}/`;
  }
  function genreTags(doc) {
    const tags = [];
    for (const a of doc.select("a[href^='/genre/']")) {
      const key = genreKey(a.attr("href"));
      if (key === void 0) continue;
      const name = textOpt(a) ?? key.split("-").join(" ");
      tags.push({ id: key, title: text2.titleCase(name) });
    }
    return tags;
  }
  return {
    sortOrders: ["UPDATED"],
    filterCapabilities: { isSearchSupported: true, availableStates: ["FINISHED"] },
    listPageSize: PAGE_SIZE,
    async getList(offset, _order, filter) {
      const url = listUrl(
        Math.floor(offset / PAGE_SIZE) + 1,
        queryText(filter),
        filter.tags[0]?.id,
        filter.states.includes("FINISHED")
      );
      const doc = await fetchDoc(url);
      const domain = ctx.domain();
      const out = [];
      for (const item of doc.select("div.latest-item")) {
        const a = item.first("div.latest-left a") ?? item.first("div.mm-name a");
        if (!a) continue;
        const href = a.attr("href");
        if (href === "") continue;
        const title = textOpt(item.first("h3")) ?? a.attr("title");
        if (title === "") continue;
        const ratingText = textOpt(item.first("span.avgrate")) ?? item.first("div.my-rating")?.attr("data-rating");
        const stars = ratingText === void 0 ? void 0 : parseF32(ratingText);
        out.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          rating: stars === void 0 ? -1 : Math.fround(stars / 5),
          isNsfw: true,
          coverUrl: item.first("img")?.absUrl("src") ?? null
        });
      }
      return out;
    },
    async getDetails(manga) {
      const doc = await fetchDoc(toAbsoluteUrl(manga.url, ctx.domain()));
      const chapters = [];
      [...doc.select("ul.chapter-list li a")].reverse().forEach((a, i) => {
        const href = a.attr("href");
        if (href === "") return;
        chapters.push({
          url: href,
          name: textOpt(a.first("span.chapter-name")) ?? `Chapter ${i + 1}`,
          number: i + 1
        });
      });
      return {
        url: manga.url,
        title: textOpt(doc.first("h1.main-info-title")) ?? manga.title,
        isNsfw: true,
        coverUrl: doc.first("img.img-cover")?.absUrl("src") ?? manga.coverUrl ?? null,
        tags: uniqueBy([...manga.tags, ...genreTags(doc)], (t) => t.id),
        chapters,
        // The synopsis is only in the meta tag.
        description: doc.meta("description")
      };
    },
    async getPages(chapter) {
      const doc = await fetchDoc(toAbsoluteUrl(chapter.url, ctx.domain()));
      let images = doc.select("div.reading-content img");
      if (images.length === 0) images = doc.select("img.loading");
      const urls = [];
      for (const i of images) {
        const u = i.absUrl("data-src") ?? i.absUrl("src");
        if (u) urls.push(u);
      }
      return uniqueBy(urls, (u) => u).map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const doc = await fetchDoc(`https://${ctx.domain()}/`);
      return { availableTags: uniqueBy(genreTags(doc), (t) => t.id), availableStates: ["FINISHED"] };
    }
  };
});
export {
  manhwa_buddy_default as default
};
