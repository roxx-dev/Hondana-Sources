// src/sites/genz-toon.ts
import {
  defineSource,
  errors as errors2,
  html as html2,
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

// src/lib/chapters.ts
import { errors } from "hondana";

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
      for (const b of crypto2.utf8Encode(ch)) bytes.push(b);
      i += ch.length;
    }
  }
  return crypto2.utf8Decode(Uint8Array.from(bytes));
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
function urlPath(link) {
  if (!link) return void 0;
  const parsed = link.startsWith("//") ? linkParts(`https://${link.slice(2)}`) : linkParts(link);
  return parsed && parsed.path !== "" ? parsed.path : link;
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
var INT = /^[+-]?\d+$/;
function parseInt64(s) {
  if (!INT.test(s)) return void 0;
  const n = Number(s);
  return Math.abs(n) < 2 ** 63 ? n : void 0;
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

// src/lib/dom.ts
import { html, http, text } from "hondana";
function textOpt(el) {
  const t = el?.text() ?? "";
  return t === "" ? void 0 : t;
}
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/sites/genz-toon.ts
var PAGE_SIZE = 20;
var STATES = ["ONGOING", "FINISHED"];
var TYPES = ["MANHWA", "MANHUA", "MANGA"];
var COMICS_ONLY = { Cookie: "content_mode=comic" };
function typeParam(kind) {
  switch (kind) {
    case "MANHWA":
      return "manhwa";
    case "MANHUA":
      return "manhua";
    case "MANGA":
      return "manga";
    default:
      return void 0;
  }
}
function slugOf(url) {
  return text2.lastPathSegment(urlPath(url) ?? url);
}
var genz_toon_default = defineSource((ctx) => {
  const base = () => `https://${ctx.domain()}`;
  function mangaFrom(card) {
    if (card.attr("data-type").toLowerCase() === "novel") return null;
    const href = card.attr("href");
    if (href === "") return null;
    const slug = slugOf(href);
    if (slug === "") return null;
    const title = textOpt(card.first("h2, h3")) ?? (card.first("img")?.attr("alt") || void 0);
    if (title === void 0) return null;
    const tags = [];
    for (const s of card.select("span.rounded-full")) {
      const name = textOpt(s);
      if (name !== void 0) tags.push({ id: name.toLowerCase(), title: text2.titleCase(name) });
    }
    return {
      url: `/${slug}`,
      title,
      coverUrl: card.first("img")?.imageSrc() ?? null,
      state: text2.stateFromLabel(card.attr("data-status")),
      tags
    };
  }
  return {
    sortOrders: ["UPDATED", "POPULARITY", "RATING", "ALPHABETICAL", "ALPHABETICAL_DESC", "RELEVANCE"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      let url = `${base()}/?_ajax=search&offset=${offset}`;
      const query = queryText(filter);
      if (query !== void 0) url += `&q=${urlEncode(query)}`;
      switch (order) {
        case "POPULARITY":
          url += "&sort=popular";
          break;
        case "RATING":
          url += "&sort=rating";
          break;
        case "ALPHABETICAL":
          url += "&sort=az";
          break;
        case "ALPHABETICAL_DESC":
          url += "&sort=za";
          break;
        default:
          break;
      }
      for (const tag of filter.tags) url += `&tag%5B%5D=${urlEncode(tag.id)}`;
      if (filter.states.length === 1) {
        const state = filter.states[0];
        if (state === "ONGOING") url += "&status=ongoing";
        else if (state === "FINISHED") url += "&status=completed";
        else return [];
      }
      for (const t of filter.contentTypes) {
        const kind = typeParam(t);
        if (kind !== void 0) {
          url += `&type=${kind}`;
          break;
        }
      }
      const json = await http2.getJson(url, COMICS_ONLY);
      const doc = html2.parse(strOf(json, "html") ?? "", base());
      const out = [];
      for (const card of doc.select("a[data-type]")) {
        const m = mangaFrom(card);
        if (m !== null) out.push(m);
      }
      return out;
    },
    async getDetails(manga) {
      const slug = slugOf(manga.url);
      const url = `/${slug}`;
      const pageUrl = `${base()}${url}`;
      const doc = await fetchDoc(pageUrl, COMICS_ONLY);
      const labelValue = (label) => {
        const e = doc.select("div.text-xs, span.text-xs").find((x) => x.text().trim().toLowerCase() === label.toLowerCase());
        const p = e?.parent();
        if (!p) return void 0;
        return textOpt(p.first("span.text-sm, span.font-bold, span.font-medium") ?? p.nextSibling());
      };
      const tags = [];
      for (const a of doc.select("a[href*='tag%5B%5D='], a[href*='tag[]=']")) {
        const name = textOpt(a);
        if (name !== void 0) tags.push({ id: name.toLowerCase(), title: text2.titleCase(name) });
      }
      const uid = doc.first("#chapters-list")?.attr("data-series-uid") ?? "";
      const pageTitle = textOpt(doc.first("h1"));
      const description = textOpt(doc.first("#series-desc")) ?? (doc.first("meta[name=description]")?.attr("content") || void 0);
      const cover = doc.first("meta[property='og:image']")?.attr("content") || void 0;
      const author = labelValue("Author") ?? labelValue("Artist");
      const statusLabel = labelValue("Status");
      const state = statusLabel === void 0 ? null : text2.stateFromLabel(statusLabel);
      const chaptersUrl = `${base()}/?_chapters_html=1&series_uid=${urlEncode(uid)}&series_slug=${urlEncode(slug)}`;
      const json = await http2.getJson(chaptersUrl, { Referer: pageUrl });
      if (get(json, "success") === false) throw errors2.parse(`No chapter list for ${pageUrl}`);
      const rowsDoc = html2.parse(strOf(json, "rows_html") ?? "", pageUrl);
      const rows = [];
      for (const a of rowsDoc.select("a.chapter-row[data-ch-url]")) {
        if (a.attr("data-ch-locked") === "1") continue;
        const href = a.attr("data-ch-url") || a.attr("href");
        if (href === "") continue;
        const name = a.attr("data-ch-label") || textOpt(a.first(".ch-title")) || "";
        const seconds = parseInt64(a.attr("data-ch-date").trim());
        rows.push({ url: urlPath(href) ?? href, name, date: seconds === void 0 ? 0 : seconds * 1e3 });
      }
      const chapters = chaptersOldestFirst(rows, "Chapter", (u, name) => {
        const n = text2.chapterNumberInUrl(u);
        if (n > 0) return n;
        const m = text2.chapterNumberInUrl(name);
        return m > 0 ? m : null;
      });
      const uniqueTags = uniqueBy(tags, (t) => t.id);
      return {
        url: manga.url,
        title: pageTitle ?? manga.title,
        publicUrl: pageUrl,
        coverUrl: cover ?? manga.coverUrl ?? null,
        tags: uniqueTags.length === 0 ? manga.tags : uniqueTags,
        state: state ?? manga.state ?? null,
        author: author ?? manga.author ?? null,
        chapters,
        description: description === void 0 ? manga.description ?? null : description.trim()
      };
    },
    async getPages(chapter) {
      const doc = await fetchDoc(toAbsoluteUrl(chapter.url, ctx.domain()), COMICS_ONLY);
      const urls = [];
      for (const i of doc.select("img.reader-page")) {
        const src = i.imageSrc();
        if (src) urls.push(src);
      }
      return uniqueBy(urls, (u) => u).map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const doc = await fetchDoc(`${base()}/?browse=1`, COMICS_ONLY);
      const tags = [];
      for (const a of doc.select("a.fsel-opt[href*='tag[]='], a.fsel-opt[href*='tag%5B%5D=']")) {
        const name = textOpt(a.first(".fsel-opt-label")) ?? textOpt(a);
        if (name !== void 0) tags.push({ id: name.toLowerCase(), title: text2.titleCase(name) });
      }
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  genz_toon_default as default
};
