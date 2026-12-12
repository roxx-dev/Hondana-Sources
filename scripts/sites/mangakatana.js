// src/sites/mangakatana.ts
import {
  dates,
  defineSource,
  errors,
  html as html2,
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

// src/sites/mangakatana.ts
var PAGE_SIZE = 20;
var STATES = ["ONGOING", "FINISHED", "ABANDONED"];
function genreKey(href) {
  const parts = href.split("/genre/");
  if (parts.length < 2) return null;
  const key = parts[1].split("/")[0].split("?")[0];
  return key === "" ? null : key;
}
function bestPageList(scripts) {
  let best = [];
  for (const js of scripts) {
    if (!js.includes("[")) continue;
    for (const caps of js.matchAll(/=\s*\[((?:\s*'[^']*'\s*,?)+)\]/g)) {
      const body = caps[1];
      if (body === void 0) continue;
      const urls = [...body.matchAll(/'(https?:\/\/[^']+)'/g)].map((c) => c[1]);
      if (urls.length > best.length) best = urls;
    }
  }
  return best;
}
var mangakatana_default = defineSource((ctx) => {
  function manga(href, title, domain) {
    return { url: href, title, publicUrl: toAbsoluteUrl(href, domain) };
  }
  async function fetchText(url) {
    let body = await http2.getText(url);
    for (let i = 0; i < 2; i++) {
      if (body.trim() !== "") break;
      body = await http2.getText(url);
    }
    return body;
  }
  function tagsOf(parent) {
    if (!parent) return [];
    const tags = [];
    for (const a of parent.select("div.genres a")) {
      const key = genreKey(a.attr("href"));
      if (key === null) continue;
      tags.push({ id: key, title: text2.titleCase(a.text()) });
    }
    return uniqueBy(tags, (t) => t.id);
  }
  function stateOf(el) {
    return text2.stateFromLabel(el ? el.text() : "");
  }
  function parseList(doc) {
    const domain = ctx.domain();
    const out = [];
    for (const item of doc.select("#book_list div.item")) {
      const titleLink = item.first("h3.title a");
      const a = titleLink ?? item.first("div.wrap_img a");
      if (!a) continue;
      const href = attrOpt(a, "href");
      if (href === void 0) continue;
      const title = textOpt(titleLink) ?? a.attr("title");
      if (title === "") continue;
      out.push({
        ...manga(href, title, domain),
        coverUrl: item.first("img")?.absUrl("src") ?? null,
        tags: tagsOf(item),
        state: stateOf(item.first("div.status"))
      });
    }
    return out;
  }
  function singleResult(doc, location) {
    const book = doc.first("#single_book");
    if (!book) return null;
    const title = textOpt(book.first("h1.heading"));
    if (title === void 0) return null;
    const href = doc.meta("og:url") ?? location;
    return {
      ...manga(href, title, ctx.domain()),
      altTitle: textOpt(book.first("div.alt_name")),
      coverUrl: book.first("div.cover img")?.absUrl("src") ?? null,
      tags: tagsOf(book),
      state: stateOf(book.first("div.value.status")),
      author: textOpt(book.first("a.author"))
    };
  }
  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isAuthorSupported: true,
      availableStates: STATES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const q = queryText(filter);
      const authorTrim = filter.author?.trim();
      const search = q !== void 0 ? [q, "book_name"] : authorTrim ? [authorTrim, "author"] : null;
      if (search !== null) {
        if (page !== 1) return [];
        const url2 = `https://${domain}/?search=${urlEncode(search[0])}&search_by=${search[1]}`;
        const body2 = await fetchText(url2);
        const doc = html2.parse(body2, url2);
        const single = singleResult(doc, url2);
        if (single) return [single];
        return parseList(doc);
      }
      let url = `https://${domain}/manga`;
      if (page > 1) url += `/page/${page}`;
      let sort;
      switch (order) {
        case "NEWEST":
          sort = "new";
          break;
        case "ALPHABETICAL":
          sort = "az";
          break;
        case "POPULARITY":
          sort = "numc";
          break;
        // chapter count, the site's stand-in for popularity
        default:
          sort = "latest";
      }
      url += `?filter=1&order=${sort}`;
      const join = (tags) => tags.map((t) => urlEncode(t.id)).join("_");
      if (filter.tags.length > 0) url += `&include=${join(filter.tags)}&include_mode=and`;
      if (filter.tagsExclude.length > 0) url += `&exclude=${join(filter.tagsExclude)}`;
      for (const s of filter.states) {
        const status = s === "ABANDONED" ? 0 : s === "ONGOING" ? 1 : s === "FINISHED" ? 2 : null;
        if (status !== null) {
          url += `&status=${status}`;
          break;
        }
      }
      const body = await fetchText(url);
      return parseList(html2.parse(body, url));
    },
    async getDetails(manga2) {
      const url = toAbsoluteUrl(manga2.url, ctx.domain());
      const body = await fetchText(url);
      const doc = html2.parse(body, url);
      const book = doc.first("#single_book");
      const rows = doc.select("div.chapters table tr").reverse();
      const chapters = [];
      rows.forEach((row, i) => {
        const a = row.first("div.chapter a");
        if (!a) return;
        const href = attrOpt(a, "href");
        if (href === void 0) return;
        const when = textOpt(row.first("div.update_time"));
        chapters.push({
          url: href,
          name: textOpt(a) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: when === void 0 ? 0 : dates.parse("MMM-dd-yyyy", when)
        });
      });
      const b = (css) => book ? book.first(css) : null;
      const result = {
        url: manga2.url,
        title: manga2.title,
        tags: uniqueBy([...manga2.tags, ...tagsOf(book)], (t) => t.id),
        chapters,
        description: textOpt(doc.first("div.summary p"))
      };
      const alt = textOpt(b("div.alt_name"));
      if (alt !== void 0) result.altTitle = alt;
      const cover = b("div.cover img")?.absUrl("src");
      if (cover) result.coverUrl = cover;
      const state = stateOf(b("div.value.status"));
      if (state !== null) result.state = state;
      const author = textOpt(b("a.author"));
      if (author !== void 0) result.author = author;
      return result;
    },
    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const body = await fetchText(url);
      const best = bestPageList(html2.parse(body, url).scripts());
      if (best.length === 0) throw errors.parse("No page images found in chapter script");
      return best.map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}/manga`;
      const body = await fetchText(url);
      const doc = html2.parse(body, url);
      const seen = /* @__PURE__ */ new Set();
      const tags = [];
      for (const item of doc.select("div.genres div.item")) {
        const input = item.first("input[name=include_genre_chk]");
        const key = input ? attrOpt(input, "value") : void 0;
        if (key === void 0 || seen.has(key)) continue;
        seen.add(key);
        const name = textOpt(item.first("span.name")) ?? key.split("-").join(" ");
        tags.push({ id: key, title: text2.titleCase(name) });
      }
      return { availableTags: tags, availableStates: STATES };
    }
  };
});
export {
  mangakatana_default as default
};
