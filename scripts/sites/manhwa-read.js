// src/sites/manhwa-read.ts
import {
  dates,
  defineSource,
  errors,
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
function parseJsonBytes(bytes) {
  try {
    return JSON.parse(crypto.utf8Decode(bytes));
  } catch {
    return null;
  }
}

// src/lib/codec.ts
import { crypto as crypto2 } from "hondana";
function strictBase64Decode(s) {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s)) return null;
  return crypto2.base64Decode(s);
}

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

// src/lib/url.ts
import { crypto as crypto3 } from "hondana";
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

// src/sites/manhwa-read.ts
var PAGE_SIZE = 24;
function genreSlug(name) {
  return name.toLowerCase().split(" ").join("-").replace(/[^\p{Alphabetic}\p{N}-]/gu, "");
}
function chapterDataObject(source) {
  const marker = source.indexOf("var chapterData");
  if (marker < 0) return null;
  const start = marker + "var chapterData".length;
  const open = source.indexOf("{", start);
  if (open < 0) return null;
  const close = source.indexOf("}", open + 1);
  if (close < 0) return null;
  try {
    const parsed = JSON.parse(source.slice(open, close + 1));
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
function readerPages(source) {
  const object = chapterDataObject(source);
  if (object === null) return null;
  const encoded = object["data"];
  const base = object["base"];
  if (typeof encoded !== "string" || typeof base !== "string") return null;
  const bytes = strictBase64Decode(encoded);
  if (bytes === null) return null;
  const entries = parseJsonBytes(bytes);
  if (!Array.isArray(entries) || !entries.every(isObject)) return null;
  const root = base.replace(/^\/+|\/+$/g, "");
  const out = [];
  for (const e of entries) {
    const src = strOf(e, "src");
    if (src !== void 0) out.push(`${root}/${src}`);
  }
  return out;
}
var manhwa_read_default = defineSource((ctx) => {
  function genreTags(doc) {
    const tags = [];
    for (const a of doc.select("a[href*='/genre/']")) {
      const key = (a.attr("href").split("/genre/").pop() ?? "").replace(/^\/+|\/+$/g, "");
      if (key === "" || key.includes("/")) continue;
      const name = textOpt(a);
      if (name === void 0) continue;
      tags.push({ id: key, title: name });
    }
    return tags;
  }
  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "RATING", "ALPHABETICAL"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const paged = page > 1 ? `page/${page}/` : "";
      const sort = order === "NEWEST" ? "new" : order === "POPULARITY" ? "daily_top" : order === "RATING" ? "rating" : order === "ALPHABETICAL" ? "alphabet" : "release";
      const query = queryText(filter);
      const tag = filter.tags[0];
      const url = query !== void 0 ? `https://${domain}/${paged}?s=${urlEncode(query)}` : tag !== void 0 ? `https://${domain}/genre/${tag.id}/${paged}?sortby=${sort}` : `https://${domain}/manhwa/${paged}?sortby=${sort}`;
      const doc = await fetchDoc(url);
      const out = [];
      for (const item of doc.select("div.manga-item")) {
        const a = item.first("a[href*='/manhwa/']");
        if (!a) continue;
        const href = a.attr("href");
        if (href === "") continue;
        const img = item.first("img");
        const title = img?.attr("alt") || a.attr("title") || textOpt(item.first(".manga-item__title"));
        if (!title) continue;
        const tags = [];
        for (const span of item.select(".manga-item__genres span")) {
          const name = textOpt(span);
          if (name !== void 0) tags.push({ id: genreSlug(name), title: name });
        }
        const cover = img?.imageSrc();
        out.push({
          url: href,
          title,
          altTitle: textOpt(item.first(".alt-title")) ?? null,
          publicUrl: toAbsoluteUrl(href, domain),
          coverUrl: cover ? toAbsoluteUrl(cover, domain) : null,
          tags: uniqueBy(tags, (t) => t.id),
          author: textOpt(item.first(".author-artist")) ?? null
        });
      }
      return out;
    },
    async getDetails(manga) {
      const doc = await fetchDoc(toAbsoluteUrl(manga.url, ctx.domain()));
      const links = doc.select(".chapters-list a.chapter-item").reverse();
      const rows = uniqueBy(
        links.flatMap((a) => a.attr("href") === "" ? [] : [{ a, href: a.attr("href") }]),
        (r) => r.href
      );
      const chapters = rows.map(({ a, href }, i) => {
        const date = textOpt(a.first(".chapter-item__date"));
        return {
          url: href,
          name: textOpt(a.first(".chapter-item__name")) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: date === void 0 ? 0 : dates.parse("dd/MM/yyyy", date)
        };
      });
      const state = textOpt(doc.first(".manga-status__label"));
      return {
        url: manga.url,
        altTitle: textOpt(doc.first(".manga-titles .alt-title")) ?? manga.altTitle ?? null,
        coverUrl: doc.meta("og:image") ?? manga.coverUrl ?? null,
        tags: uniqueBy([...manga.tags, ...genreTags(doc)], (t) => t.id),
        state: state === void 0 ? null : text2.stateFromLabel(state),
        chapters,
        description: doc.meta("og:description"),
        title: manga.title
      };
    },
    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const urls = readerPages(await http2.getText(url));
      if (urls === null) throw errors.parse(`No chapterData for ${url}`);
      return urls.map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const doc = await fetchDoc(`https://${ctx.domain()}/genre-index/`);
      return { availableTags: uniqueBy(genreTags(doc), (t) => t.id) };
    }
  };
});
export {
  manhwa_read_default as default
};
