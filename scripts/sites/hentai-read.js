// src/sites/hentai-read.ts
import { defineSource, errors, text as text2 } from "hondana";

// src/lib/codec.ts
import { crypto } from "hondana";
function strictBase64Decode(s) {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s)) return null;
  return crypto.base64Decode(s);
}

// src/lib/dom.ts
import { html, http, text } from "hondana";
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/lib/json.ts
import { crypto as crypto2 } from "hondana";
function isObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function get(v, key) {
  return isObject(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : void 0;
}
function parseJsonBytes(bytes) {
  try {
    return JSON.parse(crypto2.utf8Decode(bytes));
  } catch {
    return null;
  }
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

// src/sites/hentai-read.ts
var PAGE_SIZE = 30;
var BASE_URL = /"baseUrl":"([^"]+)"/;
var PAYLOAD = /window\.\w+\s*=\s*'([A-Za-z0-9+/=]+)'/;
function sortSlug(order) {
  switch (order) {
    case "POPULARITY":
      return "all_top";
    case "RATING":
      return "rating";
    case "ALPHABETICAL":
      return "alphabet";
    default:
      return void 0;
  }
}
function padded(base64) {
  const remainder = [...base64].length % 4;
  return remainder === 0 ? base64 : base64 + "=".repeat(4 - remainder);
}
function readerData(scripts) {
  let imageBase;
  let payload;
  for (const js of scripts) {
    if (imageBase === void 0) {
      const m = BASE_URL.exec(js);
      if (m?.[1] !== void 0) imageBase = m[1].split("\\/").join("/");
    }
    if (payload === void 0) {
      const m = PAYLOAD.exec(js);
      if (m?.[1] !== void 0) payload = m[1];
    }
  }
  if (imageBase === void 0 || payload === void 0) return null;
  const bytes = strictBase64Decode(padded(payload));
  if (bytes === null) return null;
  const images = get(get(get(parseJsonBytes(bytes), "data"), "chapter"), "images");
  if (!Array.isArray(images) || !images.every(isObject)) return null;
  const root = imageBase.endsWith("/") ? imageBase : `${imageBase}/`;
  const out = [];
  for (const image of images) {
    const src = image["src"];
    if (typeof src !== "string") continue;
    out.push(src.startsWith("http") ? src : `${root}${src.replace(/^\/+|\/+$/g, "")}`);
  }
  return out;
}
var hentai_read_default = defineSource((ctx) => {
  return {
    sortOrders: ["UPDATED", "POPULARITY", "RATING", "ALPHABETICAL"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const pagePath = page > 1 ? `page/${page}/` : "";
      const query = queryText(filter);
      let url;
      if (query !== void 0) {
        url = `https://${domain}/${pagePath}?s=${urlEncode(query)}`;
      } else if (filter.tags[0] !== void 0) {
        url = `https://${domain}/tag/${filter.tags[0].id}/${pagePath}`;
      } else {
        const slug = sortSlug(order);
        url = `https://${domain}/hentai/${pagePath}` + (slug === void 0 ? "" : `?sortby=${slug}`);
      }
      let doc;
      try {
        doc = await fetchDoc(url);
      } catch (e) {
        if (errors.httpStatus(e) === 404 && page > 1) return [];
        throw e;
      }
      const out = [];
      for (const card of doc.select(".manga-item__wrapper")) {
        const link = card.first("a.manga-item__link");
        if (!link) continue;
        const href = link.attr("href");
        if (href === "") continue;
        const title = link.text();
        if (title === "") continue;
        const cover = card.first("img.manga-item__img-inner, img")?.imageSrc();
        out.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          isNsfw: true,
          coverUrl: cover ? toAbsoluteUrl(cover, domain) : null
        });
      }
      return out;
    },
    async getDetails(manga) {
      const doc = await fetchDoc(toAbsoluteUrl(manga.url, ctx.domain()));
      const tags = [];
      for (const a of doc.select("a[href*=/tag/]")) {
        const key = text2.lastPathSegment(a.attr("href"));
        const name = a.first("span")?.text() || a.text();
        if (name === "" || key === "") continue;
        tags.push({ id: key, title: text2.titleCase(name) });
      }
      const author = doc.first("a[href*=/artist/]")?.first("span")?.text() || void 0;
      const base = manga.url.endsWith("/") ? manga.url : `${manga.url}/`;
      const readerUrl = doc.first("a[href*=/p/1/]")?.attr("href") || `${base}english/p/1/`;
      return {
        url: manga.url,
        title: doc.first("h1")?.text() || manga.title,
        isNsfw: true,
        coverUrl: doc.first("meta[property=og:image]")?.attr("content") || manga.coverUrl || null,
        tags: uniqueBy(tags, (t) => t.id),
        author: author ?? manga.author ?? null,
        // One chapter per gallery, named after the title, with the gallery's own id. The reader opens on
        // page 1 of the gallery's language (".../english/p/1/").
        chapters: [{ id: manga.url, url: readerUrl, name: manga.title, number: 1 }]
      };
    },
    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const doc = await fetchDoc(url);
      const scripts = doc.select("script:not([src])").map((s) => s.data());
      const images = readerData(scripts);
      if (images === null) throw errors.parse(`No reader data at ${url}`);
      return images.map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const doc = await fetchDoc(`https://${ctx.domain()}/tag-index/`);
      const seen = /* @__PURE__ */ new Set();
      const tags = [];
      for (const a of doc.select("a[href*=/tag/]")) {
        const key = text2.lastPathSegment(a.attr("href"));
        if (key === "") continue;
        const name = a.first("span")?.text();
        if (!name) continue;
        if (seen.has(key)) continue;
        seen.add(key);
        tags.push({ id: key, title: text2.titleCase(name) });
      }
      return { availableTags: tags };
    }
  };
});
export {
  hentai_read_default as default
};
