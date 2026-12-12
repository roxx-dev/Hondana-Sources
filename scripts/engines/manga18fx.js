// src/engines/manga18fx/index.ts
import {
  dates,
  defineSource,
  errors as errors2,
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

// src/lib/dom.ts
import { html, http, text } from "hondana";
function textOpt(el) {
  const t = el?.text() ?? "";
  return t === "" ? void 0 : t;
}
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/engines/manga18fx/index.ts
var PAGE_SIZE = 24;
var CARDS = "div.page-item-detail, div.home-item, div.bsx-item, div.manga-item";
var RAW_TAG_TITLE = "Raw";
var MAX_PAGERS = 256;
function orderKey(order) {
  switch (order) {
    case "POPULARITY":
      return "trending";
    case "ALPHABETICAL":
      return "alphabet";
    case "RATING":
      return "rating";
    default:
      return "latest";
  }
}
function relativePath(href) {
  const h = href.trim();
  const at = h.indexOf("://");
  if (at < 0) return h;
  const rest = h.slice(at + 3);
  const slash = rest.indexOf("/");
  return slash < 0 ? "/" : rest.slice(slash);
}
function pageTemplate(first, page2) {
  const pageParam = /([?&]page=)2(&|#|$)/;
  const pageSegment = /\/2(\/?)(\?|#|$)/g;
  let template;
  if (pageParam.test(page2)) {
    template = page2.replace(pageParam, "$1{page}$2");
  } else {
    let last;
    for (const m of page2.matchAll(pageSegment)) last = m;
    if (last === void 0) return void 0;
    const start = last.index;
    const tail = page2.slice(start + 2);
    template = `${page2.slice(0, start)}/{page}${tail}`;
  }
  const q = first.indexOf("?");
  if (q >= 0) {
    for (const pair of first.slice(q + 1).split("&")) {
      if (pair === "") continue;
      const key = pair.split("=")[0];
      const tq = template.indexOf("?");
      const present = tq >= 0 && template.slice(tq + 1).split("&").some((p) => p.split("=")[0] === key);
      if (!present) {
        template += template.includes("?") ? "&" : "?";
        template += pair;
      }
    }
  }
  return template;
}
function parseDate(value) {
  const parts = (value ?? "").trim().split(" ");
  const year = parts[parts.length - 1] ?? "";
  const shortYear = value !== void 0 && year.length === 2;
  return dates.parseChapterDate(shortYear ? "dd MMM yy" : "dd MMM yyyy", value);
}
var index_default = defineSource((ctx) => {
  const site = ctx.params;
  const pagers = /* @__PURE__ */ new Map();
  function rememberPager(first, template) {
    if (pagers.size >= MAX_PAGERS) pagers.clear();
    pagers.set(first, template);
  }
  function firstPageUrl(order, filter) {
    const base = `https://${ctx.domain()}`;
    const query = filter.query?.trim();
    if (query) return `${base}/search?q=${urlEncode(query)}`;
    let path;
    const tag = filter.tags[0];
    if (tag !== void 0) {
      path = tag.id.startsWith("/") ? tag.id : `/${site.genreDir}/${tag.id}`;
    } else if (site.completed && filter.states.includes("FINISHED")) {
      path = "/completed";
    } else if (site.popularPath !== void 0 && order === "POPULARITY") {
      return `${base}${site.popularPath}`;
    } else {
      path = site.listPath;
    }
    return `${base}${path}?orderby=${orderKey(order)}`;
  }
  function parseList(doc) {
    const domain = ctx.domain();
    const items = [];
    for (const card of doc.select(CARDS)) {
      const a = card.first("h3 a") ?? card.first("a[href]");
      const rawHref = a?.attr("href") ?? "";
      if (a === null || rawHref === "") continue;
      const href = relativePath(rawHref);
      if (!href.startsWith(`/${site.mangaDir}/`)) continue;
      const title = textOpt(a) ?? (a.attr("title") || void 0);
      if (title === void 0) continue;
      const ratingRaw = card.first("[data-rating]")?.attr("data-rating");
      const parsed = ratingRaw === void 0 ? void 0 : parseF32(ratingRaw.trim());
      const item = {
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        isNsfw: true,
        coverUrl: card.first("img")?.imageSrc() ?? null
      };
      if (parsed !== void 0) item.rating = Math.fround(parsed / 5);
      items.push(item);
    }
    return uniqueBy(items, (m) => m.url);
  }
  async function fetchListing(url) {
    let body;
    try {
      body = await http2.getText(url);
    } catch (e) {
      if (errors2.httpStatus(e) === 404) return [[], null];
      throw e;
    }
    const doc = html2.parse(body, url);
    const link = doc.first("ul.pagination a[data-page='1']") ?? doc.first("ul.pagination li.next a");
    const page2 = link?.absUrl("href") ?? null;
    const template = page2 === null ? void 0 : pageTemplate(url, page2);
    return [parseList(doc), template ?? null];
  }
  function tagOf(a) {
    const href = relativePath(a.attr("href"));
    const prefix = `/${site.genreDir}/`;
    if (!href.startsWith(prefix)) return void 0;
    const slug = href.slice(prefix.length).replace(/\/+$/, "");
    if (slug === "" || slug.includes("/")) return void 0;
    const title = textOpt(a);
    if (title === void 0) return void 0;
    return { id: slug, title: text2.titleCase(title.trim()) };
  }
  const availableStates = () => site.completed ? ["FINISHED"] : [];
  return {
    sortOrders: site.sorts,
    filterCapabilities: { isSearchSupported: true, availableStates: availableStates() },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const first = firstPageUrl(order, filter);
      if (page === 1) {
        const [list, template2] = await fetchListing(first);
        rememberPager(first, template2);
        return list;
      }
      let template = pagers.get(first);
      if (template === void 0) {
        const [, fetched] = await fetchListing(first);
        rememberPager(first, fetched);
        template = fetched;
      }
      if (template === null) return [];
      return (await fetchListing(template.replace("{page}", String(page))))[0];
    },
    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await fetchDoc(url);
      const item = (label) => textOpt(doc.first(`div.post-content_item:contains(${label}) .summary-content`));
      const tags = doc.select(".genres-content a").map(tagOf).filter((t) => t !== void 0);
      const authors = doc.select(".author-content a").map((a) => textOpt(a)).filter((t) => t !== void 0);
      const rows = [];
      for (const li of doc.select("ul.row-content-chapter li.a-h")) {
        const a = li.first("a");
        const rawHref = a?.attr("href") ?? "";
        if (a === null || rawHref === "") continue;
        rows.push({
          url: relativePath(rawHref),
          name: textOpt(a) ?? "",
          date: parseDate(textOpt(li.first("span.chapter-time")))
        });
      }
      const chapters = chaptersOldestFirst(uniqueBy(rows, (r) => r.url), "Chapter", () => null);
      const averageText = textOpt(doc.first("#averagerate, span.avgrate"));
      const average = averageText === void 0 ? void 0 : parseF32(averageText.trim());
      const cover = doc.first("div.summary_image img")?.imageSrc();
      const status = item("Status");
      const description = doc.select("div.ss-manga, div.dsct").map((e) => e.innerHtml()).join("\n").trim();
      const alt = item("Alternative");
      return {
        url: manga.url,
        title: textOpt(doc.first("div.post-title h1")) ?? manga.title,
        ...alt !== void 0 ? { altTitle: alt } : {},
        ...average !== void 0 ? { rating: Math.fround(average / 5) } : {},
        ...cover ? { coverUrl: cover } : {},
        tags: uniqueBy(tags, (t) => t.id),
        state: status === void 0 ? null : text2.stateFromExactLabel(status),
        ...authors.length > 0 ? { author: authors.join(", ") } : {},
        description: description === "" ? null : description,
        chapters
      };
    },
    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const doc = await fetchDoc(url);
      const urls = [];
      for (const img of doc.select("div.read-content img")) {
        const src = img.imageSrc();
        if (src !== null) urls.push(src);
      }
      return uniqueBy(urls, (u) => u).map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}/`;
      const doc = await fetchDoc(url);
      let tags = doc.select(`a[href*='/${site.genreDir}/']`).map(tagOf).filter((t) => t !== void 0);
      tags = uniqueBy(tags, (t) => t.id);
      tags.sort((a, b) => cmp(a.title, b.title));
      tags.push({ id: site.rawPath, title: RAW_TAG_TITLE });
      return { availableTags: tags, availableStates: availableStates() };
    }
  };
});
export {
  index_default as default
};
