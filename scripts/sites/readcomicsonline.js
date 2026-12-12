// src/sites/readcomicsonline.ts
import {
  dates,
  defineSource,
  http as http2,
  text as text2
} from "hondana";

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
function urlPath(link) {
  if (!link) return void 0;
  const parsed = link.startsWith("//") ? linkParts(`https://${link.slice(2)}`) : linkParts(link);
  return parsed && parsed.path !== "" ? parsed.path : link;
}

// src/sites/readcomicsonline.ts
var PAGE_SIZE = 60;
function normalised(s) {
  return Array.from(s).filter((c) => /[\p{L}\p{N}]/u.test(c)).join("").toLowerCase();
}
function sortKey(order) {
  switch (order) {
    case "UPDATED":
      return "latest";
    case "ALPHABETICAL":
      return "az";
    case "ALPHABETICAL_DESC":
      return "za";
    default:
      return "views";
  }
}
function issueName(label, index) {
  if (label !== null) return parseF32(label) !== void 0 ? `#${label}` : label;
  return `Issue ${index + 1}`;
}
function trimLabel(s) {
  return s.replace(/^[# ]+|[# ]+$/g, "");
}
var readcomicsonline_default = defineSource((ctx) => {
  let categoryNumbers = null;
  async function categoryNumber(tag) {
    if (categoryNumbers === null) {
      const doc = await http2.getHtml(`https://${ctx.domain()}/advanced-search`);
      const options = [];
      for (const o of doc.select("select[name=category] option")) {
        const number = attrOpt(o, "value");
        if (number !== void 0) options.push([normalised(o.text()), number]);
      }
      categoryNumbers = options;
    }
    const wanted = [normalised(tag.id), normalised(tag.title)];
    return categoryNumbers.find(([name]) => wanted.includes(name))?.[1] ?? "";
  }
  function manga(url, title, cover, domain) {
    return {
      url,
      title,
      publicUrl: toAbsoluteUrl(url, domain),
      coverUrl: cover ? toAbsoluteUrl(cover, domain) : null
    };
  }
  function parseSearch(doc) {
    const domain = ctx.domain();
    const out = [];
    for (const a of doc.select("div.grid > a.group")) {
      const href = urlPath(attrOpt(a, "href"));
      if (href === void 0 || !href.startsWith("/comic/")) continue;
      const title = textOpt(a.first("p"));
      if (title === void 0) continue;
      out.push(manga(href, title, a.first("img")?.imageSrc(), domain));
    }
    return out;
  }
  function parseList(doc) {
    const domain = ctx.domain();
    const out = [];
    for (const card of doc.select("div.comic-list-layout .grid > .group")) {
      const a = card.first("a.block.text-sm.font-semibold");
      if (!a) continue;
      const href = urlPath(attrOpt(a, "href"));
      if (href === void 0) continue;
      const title = textOpt(a);
      if (title === void 0) continue;
      out.push(manga(href, title, card.first("img")?.imageSrc(), domain));
    }
    return out;
  }
  return {
    sortOrders: ["POPULARITY", "UPDATED", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      availableStates: ["ONGOING", "FINISHED"]
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const status = filter.states.length === 1 ? filter.states[0] === "ONGOING" ? "1" : filter.states[0] === "FINISHED" ? "2" : "" : "";
      const q = queryText(filter);
      if (q !== void 0 || status !== "") {
        const first2 = filter.tags[0];
        const category = first2 ? await categoryNumber(first2) : "";
        const url2 = `https://${domain}/advanced-search?name=${urlEncode(q ?? "")}&status_id=${status}&type_id=&category=${category}&page=${page}`;
        return parseSearch(await http2.getHtml(url2));
      }
      const first = filter.tags[0];
      const path = first ? `comic-list/category/${first.id}` : "comic-list";
      const url = `https://${domain}/${path}?sort=${sortKey(order)}&page=${page}`;
      return parseList(await http2.getHtml(url));
    },
    async getFilterOptions() {
      const doc = await http2.getHtml(`https://${ctx.domain()}/comic-list`);
      const tags = [];
      for (const a of doc.select("a[href*=/comic-list/category/]")) {
        const path = urlPath(attrOpt(a, "href"));
        if (path === void 0) continue;
        const slug = text2.lastPathSegment(path);
        const name = textOpt(a);
        if (name === void 0 || slug === "") continue;
        tags.push({ id: slug, title: name });
      }
      return { availableTags: uniqueBy(tags, (t) => t.id) };
    },
    async getDetails(manga2) {
      const url = toAbsoluteUrl(manga2.url, ctx.domain());
      const doc = await http2.getHtml(url);
      const domain = ctx.domain();
      const title = textOpt(doc.first("h1.text-2xl")) ?? manga2.title;
      const tags = [];
      for (const a of doc.select("dl div:contains(Genres:) a")) {
        const name = textOpt(a);
        if (name === void 0) continue;
        const p = urlPath(attrOpt(a, "href"));
        const slug = p === void 0 ? null : text2.lastPathSegment(p);
        tags.push({ id: slug ? slug : name.toLowerCase(), title: name });
      }
      const authors = [];
      for (const a of doc.select("div:has(span:contains(Author:)) > a")) {
        const t = textOpt(a);
        if (t !== void 0) authors.push(t);
      }
      const description = textOpt(doc.first("h3:contains(Synopsis)")?.parent()?.parent()?.first("p"));
      const chapters = [];
      doc.select(".overflow-hidden.border-ink-600 > a").reverse().forEach((a, index) => {
        const href = urlPath(attrOpt(a, "href"));
        if (href === void 0) return;
        const labelText = textOpt(a.first(".text-brand-400"));
        const label = labelText === void 0 ? null : trimLabel(labelText);
        const dateText = textOpt(a.first(".text-slate-500"));
        chapters.push({
          url: href,
          name: issueName(label, index),
          number: (label === null ? void 0 : parseF32(label)) ?? index + 1,
          uploadDate: dateText === void 0 ? 0 : dates.parse("d MMM yyyy", dateText)
        });
      });
      const coverRaw = doc.first("img.w-full.rounded-xl")?.imageSrc();
      const cover = coverRaw ? toAbsoluteUrl(coverRaw, domain) : null;
      const stateText = textOpt(doc.first("div.flex.flex-wrap.gap-2 span.rounded-full"));
      const result = {
        url: manga2.url,
        title,
        tags: uniqueBy(tags, (t) => t.id),
        state: stateText === void 0 ? null : text2.stateFromLabel(stateText),
        author: authors.length === 0 ? null : authors.join(", "),
        chapters,
        description,
        largeCoverUrl: cover
      };
      if (cover && !manga2.coverUrl) result.coverUrl = cover;
      return result;
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const doc = await http2.getHtml(toAbsoluteUrl(chapter.url, domain));
      const pages = [];
      for (const img of doc.select("#reader-all img")) {
        const src = img.imageSrc();
        if (src) pages.push({ url: toAbsoluteUrl(src, domain) });
      }
      return pages;
    }
  };
});
export {
  readcomicsonline_default as default
};
