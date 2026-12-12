// src/sites/comic-book-plus.ts
import {
  dates,
  defineSource,
  html as html2,
  http as http2
} from "hondana";

// src/lib/async.ts
var PAGE_FETCH_LIMIT = 4;
async function settleAll(promises) {
  const results = await Promise.allSettled(promises);
  return results.map((r) => r.status === "fulfilled" ? { ok: true, value: r.value } : { ok: false, error: r.reason });
}
function unwrap(s) {
  if (!s.ok) throw s.error;
  return s.value;
}
async function joinAll(promises) {
  return (await settleAll(promises)).map(unwrap);
}
async function chunked(tasks, limit) {
  const out = [];
  const step = Math.max(1, limit);
  for (let i = 0; i < tasks.length; i += step) {
    out.push(...await joinAll(tasks.slice(i, i + step).map((t) => t())));
  }
  return out;
}

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function nonEmpty(s) {
  return s === void 0 || s === null || s === "" ? void 0 : s;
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
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/sites/comic-book-plus.ts
var PAGE_SIZE = 30;
var SECTIONS = [
  ["1507", "Comic Books"],
  ["6", "Comic Strips"]
];
var PUBLISHER_COUNT = /\s*\(\d+\)$/;
var OG_PUBLISHER = /\(([^)]+)\)$/;
var ISSUE_NUMBER = /(\d+(?:\.\d+)?)\s*$/;
var COMIC_LOC = /comicloc\s*=\s*"([^"]+)"/;
var COMIC_NUM_PAGES = /comicnumpages\s*=\s*(\d+)/;
var WEBSITE = /website\s*=\s*((?:"[^"]*"\s*\+?\s*)+);/;
var WEBSITE_JOIN = /"\s*\+\s*"/g;
var CATEGORY_PAGE = /_l_n_(\d+)/;
var LATEST_TTL_MS = 6e5;
var capture = (re, s) => re.exec(s)?.[1];
function issueNumber(name) {
  const m = ISSUE_NUMBER.exec(name);
  return m ? parseF32(m[0].trim()) : void 0;
}
function orderBooks(books) {
  const less = (a, b) => {
    if (a.book.cover !== b.book.cover && a.book.cover !== "" && b.book.cover !== "") {
      return a.book.cover < b.book.cover;
    }
    if (a.number !== void 0 && b.number !== void 0 && a.number !== b.number) return a.number < b.number;
    return a.index < b.index;
  };
  const items = books.map((book, index) => ({ index, number: issueNumber(book.name), book }));
  for (let i = 1; i < items.length; i++) {
    let j = i;
    while (j > 0 && less(items[j], items[j - 1])) {
      const t = items[j];
      items[j] = items[j - 1];
      items[j - 1] = t;
      j -= 1;
    }
  }
  return items.map((i) => i.book);
}
var comic_book_plus_default = defineSource((ctx) => {
  const latestCache = /* @__PURE__ */ new Map();
  const indexCache = /* @__PURE__ */ new Map();
  function manga(href, title, cover, domain) {
    return { url: href, title, publicUrl: toAbsoluteUrl(href, domain), coverUrl: cover ?? null };
  }
  async function latestSeries(page) {
    const seen = /* @__PURE__ */ new Set();
    let sitePage = 0;
    let result = [];
    for (let n = 1; n <= page; n++) {
      result = [];
      while (result.length === 0) {
        if (sitePage >= 200) return [];
        const books = await latestUploads(sitePage);
        sitePage += 1;
        if (books.length === 0) return [];
        result = books.filter((m) => {
          if (seen.has(m.url)) return false;
          seen.add(m.url);
          return true;
        });
      }
    }
    return result;
  }
  async function latestUploads(sitePage) {
    const cached = latestCache.get(sitePage);
    if (cached !== void 0 && Date.now() - cached.at < LATEST_TTL_MS) return cached.series;
    const domain = ctx.domain();
    const url = `https://${domain}/?cbplus=latestuploads_l_s_${sitePage}`;
    const doc = await fetchDoc(url);
    const seen = /* @__PURE__ */ new Set();
    const series = [];
    for (const block of doc.select("div.cbpLtableleft, div.cbpLtableright")) {
      const titleRow = block.select("tr").find((tr) => tr.first("td.x")?.text().startsWith("Title") === true);
      if (titleRow === void 0) continue;
      const a = titleRow.first("td.y a[href*=cid=]");
      const href = attrOpt(a, "href");
      if (href === void 0) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      const title = textOpt(a);
      if (title === void 0) continue;
      const cover = block.first("meta[itemprop=thumbnailUrl]")?.attr("content");
      series.push(manga(href, title, nonEmpty(cover), domain));
    }
    latestCache.set(sitePage, { at: Date.now(), series });
    return series;
  }
  async function index(section) {
    const cached = indexCache.get(section);
    if (cached !== void 0) return cached;
    const domain = ctx.domain();
    const url = `https://${domain}/?cid=${section}`;
    const doc = await fetchDoc(url);
    const seen = /* @__PURE__ */ new Set();
    const titles2 = [];
    for (const block of doc.select("h2.cathead + table.f")) {
      const rows = block.select("tr");
      const list = rows.find((r) => r.first("td.d")?.text() === "Titles:");
      if (list !== void 0) {
        for (const a of list.select("td.e a[href*=cid=]")) {
          const href = attrOpt(a, "href");
          if (href === void 0) continue;
          if (seen.has(href)) continue;
          seen.add(href);
          const label = textOpt(a);
          if (label === void 0) continue;
          titles2.push(manga(href, label.replace(PUBLISHER_COUNT, ""), void 0, domain));
        }
      } else {
        const a = block.first("span[itemprop=name] a[href*=cid=]");
        const href = attrOpt(a, "href");
        if (href === void 0 || seen.has(href)) continue;
        seen.add(href);
        const title = textOpt(a);
        if (title === void 0) continue;
        const cover = block.first("img.thumb")?.absUrl("src") ?? void 0;
        titles2.push(manga(href, title, cover, domain));
      }
    }
    if (titles2.length > 0) indexCache.set(section, titles2);
    return titles2;
  }
  const titles = (tag) => /^\d*$/.test(tag) ? index(tag) : category(tag);
  async function category(slug) {
    const cached = indexCache.get(slug);
    if (cached !== void 0) return cached;
    const domain = ctx.domain();
    const pageUrl = (n) => `https://${domain}/?cbplus=${slug}_l_n_${n}`;
    const [firstTitles, last] = await categoryPage(pageUrl(0));
    const all = [...firstTitles];
    const tasks = [];
    for (let n = 1; n <= Math.min(last, 100); n++) tasks.push(() => categoryPage(pageUrl(n)));
    for (const [found] of await chunked(tasks, PAGE_FETCH_LIMIT)) all.push(...found);
    const unique = uniqueBy(all, (m) => m.url);
    if (unique.length > 0) indexCache.set(slug, unique);
    return unique;
  }
  async function categoryPage(url) {
    const doc = await fetchDoc(url);
    const domain = ctx.domain();
    const found = [];
    for (const table of doc.select("table.a")) {
      const a = table.first("td.w a.ya[href*=cid=]");
      const href = attrOpt(a, "href");
      const title = textOpt(a);
      if (href === void 0 || title === void 0) continue;
      const cover = table.first("td.v img")?.absUrl("src") ?? void 0;
      found.push(manga(href, title, cover, domain));
    }
    let last = 0;
    for (const a of doc.select("a[href*=_l_n_]")) {
      const n = capture(CATEGORY_PAGE, a.attr("href"));
      if (n !== void 0 && Number(n) > last) last = Number(n);
    }
    return [found, last];
  }
  return {
    sortOrders: ["UPDATED", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const query = (filter.query ?? "").trim().toLowerCase();
      const filtered = filter.tags.length > 0 || filter.tagsExclude.length > 0;
      if (query === "" && !filtered && order !== "ALPHABETICAL") {
        return latestSeries(Math.floor(offset / PAGE_SIZE) + 1);
      }
      const tags = [...filter.tags];
      const isNumeric = (t) => /^\d*$/.test(t.id);
      tags.sort((a, b) => Number(isNumeric(a)) - Number(isNumeric(b)));
      const base = async () => {
        const head = tags[0];
        if (head !== void 0) return titles(head.id);
        return (await joinAll(SECTIONS.map(([id]) => index(id)))).flat();
      };
      const narrowingTags = [...tags.slice(1), ...filter.tagsExclude];
      const [baseResult, ...narrowing] = await joinAll([base(), ...narrowingTags.map((t) => titles(t.id))]);
      let result = baseResult;
      const kept = Math.max(tags.length - 1, 0);
      narrowing.forEach((list, i) => {
        const urls = new Set(list.map((m) => m.url));
        result = result.filter((m) => urls.has(m.url) === i < kept);
      });
      if (query !== "") result = result.filter((m) => m.title.toLowerCase().includes(query));
      const keyed = result.map((m) => ({ key: m.title.toLowerCase(), m }));
      keyed.sort((a, b) => cmp(a.key, b.key));
      const sorted = keyed.map((k) => k.m);
      if (offset >= sorted.length) return [];
      return sorted.slice(offset, Math.min(offset + PAGE_SIZE, sorted.length));
    },
    async getDetails(manga2) {
      const url = toAbsoluteUrl(manga2.url, ctx.domain());
      const page = await http2.getText(url);
      const doc = html2.parse(page, url);
      const seen = /* @__PURE__ */ new Set();
      const books = [];
      for (const row of doc.select("tr.overrow")) {
        const a = row.first("a[itemprop=url][href*=dlid=]") ?? row.first("a[href*=dlid=]");
        const href = attrOpt(a, "href");
        if (a === null || href === void 0) continue;
        if (seen.has(href)) continue;
        seen.add(href);
        const name = textOpt(row.first("span[itemprop=name]")) ?? textOpt(a) ?? "";
        const cover2 = row.first("time")?.attr("datetime") ?? "";
        let added;
        for (const td of row.select("td.r")) {
          const parsed = dates.parse("MMM d, yyyy", td.text());
          if (parsed !== 0) {
            added = parsed;
            break;
          }
        }
        books.push({ url: href, name, cover: cover2, added });
      }
      const ordered = orderBooks(books);
      const chapters = ordered.map((book, index2) => ({
        url: book.url,
        name: nonEmpty(book.name) ?? `Issue ${index2 + 1}`,
        number: index2 + 1,
        uploadDate: book.added ?? 0
      }));
      const title = textOpt(doc.first("h1.sectionh1")) ?? manga2.title;
      const ogTitle = doc.first("meta[property=og:title]")?.attr("content") ?? "";
      const publisher = capture(OG_PUBLISHER, ogTitle);
      const cover = nonEmpty(doc.first("meta[itemprop=image]")?.attr("content"));
      return {
        url: manga2.url,
        title,
        ...cover !== void 0 ? { coverUrl: cover } : {},
        author: publisher ?? null,
        chapters,
        description: nonEmpty(doc.first("meta[property=og:description]")?.attr("content")) ?? null
      };
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const issueUrl = toAbsoluteUrl(chapter.url, domain);
      const page = await http2.getText(issueUrl);
      const location = capture(COMIC_LOC, page);
      const countText = capture(COMIC_NUM_PAGES, page);
      const count = countText === void 0 ? 0 : Number(countText);
      if (location === void 0 || !(count > 0)) return [];
      const websiteRaw = capture(WEBSITE, page);
      const website = websiteRaw === void 0 ? `https://${domain}/` : websiteRaw.replace(WEBSITE_JOIN, "").replace(/^["\s]+|["\s]+$/g, "");
      let token = "";
      const parts = location.split("/");
      const hash = parts[parts.length - 1] ?? "";
      if (count > 1 && hash !== "") {
        const response = await http2.get(`https://${domain}/vt.php?h=${urlEncode(hash)}`, { Referer: issueUrl });
        try {
          const json = response.json();
          if (typeof json?.e === "string" && typeof json?.s === "string") token = `?e=${json.e}&s=${json.s}`;
        } catch {
        }
      }
      const base = website.endsWith("/") ? website : website + "/";
      const pages = [];
      for (let index2 = 0; index2 < count; index2++) {
        pages.push({ url: `${base}${location}/${index2}.jpg${index2 > 0 ? token : ""}` });
      }
      return pages;
    },
    async getFilterOptions() {
      const tags = SECTIONS.map(([id, title]) => ({ id, title }));
      const url = `https://${ctx.domain()}/?cbplus=categories`;
      const doc = await fetchDoc(url);
      for (const a of doc.select("a.ya[href^=/?cbplus=]")) {
        const slug = a.attr("href").replace(/^(\/\?cbplus=)+/, "");
        if (slug === "" || !/^[A-Za-z0-9]+$/.test(slug)) continue;
        const title = textOpt(a);
        if (title !== void 0) tags.push({ id: slug, title });
      }
      return { availableTags: uniqueBy(tags, (t) => t.id) };
    }
  };
});
export {
  comic_book_plus_default as default
};
