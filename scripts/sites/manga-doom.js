// src/sites/manga-doom.ts
import {
  defineSource,
  errors as errors2,
  html as html2,
  http as http2,
  signals,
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
function percentDecodeLossy(s) {
  if (!s.includes("%")) return s;
  const bytes = [];
  for (let i = 0; i < s.length; ) {
    const hex = s.charAt(i) === "%" ? s.slice(i + 1, i + 3) : "";
    if (/^[0-9a-fA-F]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 3;
    } else {
      const ch = String.fromCodePoint(s.codePointAt(i) ?? 0);
      for (const b of crypto.utf8Encode(ch)) bytes.push(b);
      i += ch.length;
    }
  }
  return crypto.utf8Decode(Uint8Array.from(bytes));
}
function toAbsoluteUrl(path, host) {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}
function linkParts(link) {
  if (link === "") return null;
  let host = null;
  let rest = link;
  const i = link.indexOf("://");
  if (i >= 0 && /^[A-Za-z0-9+\-.]*$/.test(link.slice(0, i))) {
    const after = link.slice(i + 3);
    const cut = after.search(/[/?#]/);
    const end = cut < 0 ? after.length : cut;
    const authority = after.slice(0, end);
    const h = (authority.split("@").pop() ?? "").split(":")[0] ?? "";
    host = h === "" ? null : h;
    rest = after.slice(end);
  }
  const q = rest.search(/[?#]/);
  let path = percentDecodeLossy(q < 0 ? rest : rest.slice(0, q));
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return { host, path };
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
function noImages(chapterUrl, domain) {
  return errors.parse(`No images for ${toAbsoluteUrl(chapterUrl, domain)}`);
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
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/sites/manga-doom.ts
var PAGE_SIZE = 24;
var FALLBACK_CDN = "https://9giiu0g54k8c.redirectto.cc/s16";
var CDN = /https:\/\/[a-z0-9]+\.redirectto\.cc\/s\d+/;
function coverOnCdn(url, cdn) {
  if (url === null) return null;
  const at = url.indexOf("/pictures/");
  if (at < 0) return url;
  const file = url.slice(at + "/pictures/".length);
  if (file.startsWith("no-cover")) return null;
  return `${cdn}/manga/${file}`;
}
function pathOf(href) {
  if (!href.startsWith("http")) return href;
  const p = linkParts(href)?.path;
  if (p === void 0) return href;
  return p === "" ? "/" : p;
}
var manga_doom_default = defineSource((ctx) => {
  let cdnBase = null;
  function announceOriginal(cdn) {
    signals.imageFallback(`${cdn}/manga/`, [`https://${ctx.domain()}/pictures/`]);
  }
  async function imageCdn() {
    if (cdnBase !== null) return cdnBase;
    let home = "";
    try {
      home = await http2.getText(`https://${ctx.domain()}/`);
    } catch (_) {
      home = "";
    }
    const found = CDN.exec(home)?.[0];
    if (found === void 0) {
      announceOriginal(FALLBACK_CDN);
      return FALLBACK_CDN;
    }
    announceOriginal(found);
    cdnBase = found;
    return found;
  }
  function mangaFrom(a, img, cdn, domain) {
    const href = attrOpt(a, "href");
    if (href === void 0) return null;
    const path = pathOf(href);
    const title = attrOpt(img, "alt") ?? ownTextOpt(a) ?? textOpt(a);
    if (title === void 0) return null;
    if (path === "" || path === "/") return null;
    return {
      url: path,
      title: title.trim(),
      publicUrl: toAbsoluteUrl(path, domain),
      coverUrl: coverOnCdn(img?.absUrl("src") ?? null, cdn)
    };
  }
  function parseRows(source, url, cdn) {
    const doc = html2.parse(source, url);
    const domain = ctx.domain();
    const items = [];
    for (const dt of doc.select("dt.manga-title")) {
      const a = dt.first("a");
      if (!a) continue;
      let row = dt.parent();
      while (row) {
        if (row.is(".row")) break;
        row = row.parent();
      }
      const m = mangaFrom(a, row?.first("div.col-md-4 img") ?? null, cdn, domain);
      if (m) items.push(m);
    }
    return uniqueBy(items, (m) => m.url);
  }
  return {
    sortOrders: ["POPULARITY", "UPDATED"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const cdn = await imageCdn();
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const base = `https://${domain}`;
      const query = queryText(filter);
      if (query !== void 0) {
        const url2 = `${base}/advanced-search?term=${urlEncode(query)}&page=${page}`;
        return parseRows(await http2.getText(url2), url2, cdn);
      }
      const tag = filter.tags[0];
      if (tag) {
        const url2 = `${base}/category/${tag.id}/${page}`;
        return parseRows(await http2.getText(url2), url2, cdn);
      }
      if (order === "UPDATED") {
        const url2 = `${base}/latest-chapters/${page}`;
        const doc = await fetchDoc(url2);
        const items = [];
        for (const dl of doc.select("div.manga_updates dl")) {
          const a = dl.first("dt a");
          const m = a ? mangaFrom(a, dl.first("img"), cdn, domain) : null;
          if (m) items.push(m);
        }
        return uniqueBy(items, (m) => m.url);
      }
      const url = `${base}/popular-manga/${page}`;
      return parseRows(await http2.getText(url), url, cdn);
    },
    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await fetchDoc(url);
      const info = doc.first("div.manga-info");
      const fields = /* @__PURE__ */ new Map();
      let label = null;
      for (const node of info?.select("dl.dl-horizontal > *") ?? []) {
        if (node.tag === "dt") label = node.text().replace(/^[: ]+|[: ]+$/g, "").toLowerCase();
        else if (node.tag === "dd" && label !== null) fields.set(label, node);
      }
      const field = (key) => {
        const t = textOpt(fields.get(key));
        return t === void 0 || t === "-" ? null : t;
      };
      const tags = linkTags(fields.get("categories")?.select("a") ?? []);
      const paths = doc.select("ul.chapter-list li a").map((a) => attrOpt(a, "href")).filter((h) => h !== void 0).map(pathOf);
      const chapters = uniqueBy(paths, (p) => p).reverse().map((path, index) => {
        const segment = text2.lastPathSegment(path);
        return { url: path, name: `Chapter ${segment}`, number: parseF32(segment) ?? index + 1 };
      });
      const authors = [...new Set([field("author"), field("artist")].filter((x) => x !== null))].sort(cmp);
      const out = {
        url: manga.url,
        title: textOpt(info?.first("h5.widget-heading")) ?? manga.title,
        tags: uniqueBy(tags, (t) => t.id),
        state: text2.stateFromLabel(field("status") ?? ""),
        author: authors.length === 0 ? null : authors.join(", "),
        chapters,
        description: textOpt(info?.first("div.note"))
      };
      const alt = field("alternative name");
      if (alt !== null) out.altTitle = alt;
      const cover = info?.first("div.col-md-4 img")?.absUrl("src");
      if (cover) out.coverUrl = cover;
      return out;
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain) + "/all-pages";
      const doc = await fetchDoc(url);
      const images = doc.select("img.img-responsive").map((i) => i.absUrl("src")).filter((u) => u !== null);
      const pages = uniqueBy(images.filter((u) => u.includes("/chapters/")), (u) => u);
      if (pages.length === 0 && images.some((u) => u.includes("funmanga.com/"))) {
        throw errors2.pagesUnavailable(
          "Manga-Doom no longer has this chapter\u2019s pages \u2014 they were hosted on funmanga.com, which has shut down. Other chapters may still work."
        );
      }
      if (pages.length === 0) throw noImages(chapter.url, domain);
      return pages.map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}/all-genres`;
      const doc = await fetchDoc(url);
      const seen = /* @__PURE__ */ new Set();
      const tags = [];
      for (const a of doc.select("a[href*=/category/]")) {
        const key = text2.lastPathSegment(a.attr("href"));
        if (key === "" || seen.has(key)) continue;
        seen.add(key);
        const name = attrOpt(a, "title") ?? textOpt(a);
        if (name === void 0) continue;
        tags.push({ id: key, title: name });
      }
      tags.sort((a, b) => cmp(a.title, b.title));
      return { availableTags: tags };
    }
  };
});
export {
  manga_doom_default as default
};
