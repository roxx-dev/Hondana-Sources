// src/sites/manga-freak.ts
import { dates, defineSource, text as text2 } from "hondana";

// src/lib/dom.ts
import { html, http, text } from "hondana";
function textOpt(el) {
  const t = el?.text() ?? "";
  return t === "" ? void 0 : t;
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

// src/sites/manga-freak.ts
var PAGE_SIZE = 20;
var THUMB_SIZE = /^\d+x\d+$/;
function fullCover(url) {
  if (!url.includes("/mini_images/")) return url;
  const parts = url.split("/");
  const last = parts[parts.length - 1];
  if (last !== void 0 && THUMB_SIZE.test(last)) parts.pop();
  return parts.join("/").split("/mini_images/").join("/manga_images/") + ".jpg";
}
function chapterNumber(url) {
  const parts = url.split("_");
  return parseF32(parts[parts.length - 1] ?? "");
}
var manga_freak_default = defineSource((ctx) => {
  function parse(doc, items, titleSelector) {
    const domain = ctx.domain();
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const item of doc.select(items)) {
      const a = item.first("a[href^=/Manga/]");
      if (!a) continue;
      const href = a.attr("href");
      if (href === "" || seen.has(href)) continue;
      seen.add(href);
      const title = textOpt(item.first(titleSelector)) ?? textOpt(a);
      if (title === void 0) continue;
      const cover = item.first("img")?.absUrl("src");
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: cover ? fullCover(cover) : null
      });
    }
    return out;
  }
  return {
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const base = `https://${ctx.domain()}`;
      const query = queryText(filter);
      if (query !== void 0) {
        if (page > 1) return [];
        const url2 = `${base}/Find/${urlEncode(query)}`;
        return parse(await fetchDoc(url2), "div.manga_search_item", "h3 a");
      }
      const tag = filter.tags[0];
      if (tag !== void 0) {
        const url2 = `${base}/Genre/${tag.id}/${page}`;
        return parse(await fetchDoc(url2), "div.ranking_item", "a h3, h3 a");
      }
      let url, items, title;
      if (order === "POPULARITY") {
        [url, items, title] = [`${base}/Genre/All/${page}`, "div.ranking_item", "a h3, h3 a"];
      } else if (order === "ALPHABETICAL") {
        [url, items, title] = [`${base}/Mangalist/All/${page}`, "div.list_item", "h3 a"];
      } else {
        [url, items, title] = [`${base}/Latest_Releases/${page}`, "div.latest_releases_item", "div.latest_releases_info > a"];
      }
      return parse(await fetchDoc(url), items, title);
    },
    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await fetchDoc(url);
      const data = doc.first("div.manga_series_data");
      const lines = (data?.children() ?? []).filter((c) => c.tag === "div").map((c) => c.text());
      const value = (label) => {
        const line = lines.find((l) => l.startsWith(label));
        const v = line?.slice(label.length).trim();
        return v ? v : void 0;
      };
      const statusLine = (lines.find((l) => l.startsWith("This is")) ?? "").toLowerCase();
      const state = statusLine.includes("on-going") || statusLine.includes("ongoing") ? "ONGOING" : statusLine.includes("completed") ? "FINISHED" : null;
      const authors = [];
      for (const name of [value("Written By:"), value("Illustrated By:")]) {
        if (name !== void 0 && !authors.includes(name)) authors.push(name);
      }
      const tags = linkTags(doc.select("div.series_sub_genre_list a"));
      const seen = /* @__PURE__ */ new Set();
      const chapters = [];
      for (const row of doc.select("div.manga_series_list table tr")) {
        const a = row.first("a.chapter-link");
        if (!a) continue;
        const href = a.attr("href");
        if (href === "" || seen.has(href)) continue;
        seen.add(href);
        const index = chapters.length;
        const dateText = row.select("td")[1]?.text();
        chapters.push({
          url: href,
          name: a.text() || `Chapter ${index + 1}`,
          number: chapterNumber(href) ?? index + 1,
          uploadDate: dateText === void 0 ? 0 : dates.parse("yyyy/MM/dd", dateText)
        });
      }
      return {
        url: manga.url,
        title: textOpt(data?.first("h1")) ?? manga.title,
        altTitle: value("Alternative Title:") ?? manga.altTitle ?? null,
        coverUrl: doc.first("div.manga_series_image img")?.absUrl("src") ?? manga.coverUrl ?? null,
        tags: uniqueBy(tags, (t) => t.id),
        state,
        author: authors.length === 0 ? null : authors.join(", "),
        chapters,
        description: textOpt(doc.first("div.manga_series_description p")) ?? null
      };
    },
    async getPages(chapter) {
      const doc = await fetchDoc(toAbsoluteUrl(chapter.url, ctx.domain()));
      const urls = [];
      for (const i of doc.select("img#gohere")) {
        const u = i.absUrl("src");
        if (u) urls.push(u);
      }
      return uniqueBy(urls, (u) => u).map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const doc = await fetchDoc(`https://${ctx.domain()}/Genre`);
      const seen = /* @__PURE__ */ new Set();
      const tags = [];
      for (const a of doc.select("div.genre_list a[href^=/Genre/]")) {
        const key = text2.lastPathSegment(a.attr("href"));
        if (key === "All" || key === "" || seen.has(key)) continue;
        seen.add(key);
        const name = textOpt(a);
        if (name === void 0) continue;
        tags.push({ id: key, title: name });
      }
      return { availableTags: tags };
    }
  };
});
export {
  manga_freak_default as default
};
