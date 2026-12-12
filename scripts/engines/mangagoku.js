// src/engines/mangagoku/index.ts
import {
  dates,
  defineSource,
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
function numOf(v, key) {
  const x = get(v, key);
  return typeof x === "number" ? x : void 0;
}
function objects(v) {
  return Array.isArray(v) && v.every(isObject) ? v : [];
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

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function trimSpaces(s) {
  return s.replace(TRIM_SPACES, "");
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
function capitalizeFirst(s) {
  const cs = Array.from(s);
  return cs.length === 0 ? "" : cs[0].toUpperCase() + cs.slice(1).join("");
}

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
function toAbsoluteUrl(path, host) {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

// src/engines/mangagoku/index.ts
var PAGE_SIZE = 24;
var index_default = defineSource((ctx) => {
  function listUrl(page, order, filter) {
    const base = `https://${ctx.domain()}`;
    const finished = filter.states.includes("FINISHED");
    const q = filter.query === null || filter.query === void 0 ? "" : trimSpaces(filter.query);
    if (q !== "") return `${base}/search?q=${urlEncode(q)}&page=${page}`;
    const tag = filter.tags[0];
    if (tag) {
      let code;
      if (finished) code = 5;
      else if (order === "NEWEST") code = 1;
      else if (order === "POPULARITY") code = 7;
      else code = null;
      return `${base}/genre/${tag.id}?${code === null ? "" : `filter=${code}&`}page=${page}`;
    }
    let list;
    if (finished) list = "completed";
    else if (order === "NEWEST") list = "new";
    else if (order === "POPULARITY") list = "hot";
    else list = "latest";
    return `${base}/manga-list/${list}-manga?page=${page}`;
  }
  function parseCards(doc) {
    const domain = ctx.domain();
    const cards = [];
    for (const a of doc.select("h3 > a[href^=/manga/]")) {
      const href = attrOpt(a, "href");
      if (href === void 0) continue;
      if (href.split("/").filter((s) => s !== "").length !== 2) continue;
      const title = attrOpt(a, "title") ?? textOpt(a);
      if (title === void 0) continue;
      const card = a.parent()?.parent();
      const cover = card?.first("img")?.imageSrc();
      cards.push({
        url: href,
        title: text2.decodeHtmlEntities(title),
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: cover ? toAbsoluteUrl(cover, domain) : null
      });
    }
    return uniqueBy(cards, (m) => m.url);
  }
  async function fetchChapters(mangaUrl) {
    const slug = mangaUrl.split("/").filter((s) => s !== "").pop();
    if (slug === void 0) return [];
    const domain = ctx.domain();
    const referer = toAbsoluteUrl(mangaUrl, domain);
    const rows = [];
    let offset = 0;
    for (let i = 0; i < 20; i++) {
      const root = await http2.getJson(`https://${domain}/api/manga/${slug}/chapters?limit=9999&offset=${offset}`, {
        Accept: "application/json",
        Referer: referer
      });
      const data = get(root, "data");
      if (!isObject(data)) break;
      const hasMore = get(get(data, "pagination"), "has_more") === true;
      const page = objects(get(data, "chapters"));
      if (page.length === 0) break;
      offset += page.length;
      rows.push(...page);
      if (!hasMore) break;
    }
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    [...rows].reverse().forEach((row, index) => {
      const chapterSlug = strOf(row, "chapter_slug");
      if (!chapterSlug) return;
      if (seen.has(chapterSlug)) return;
      seen.add(chapterSlug);
      const num = numOf(row, "chapter_num");
      const updated = strOf(row, "updated_at");
      const name = strOf(row, "chapter_name");
      out.push({
        url: `/manga/${slug}/${chapterSlug}`,
        name: name ? name : `Chapter ${index + 1}`,
        number: num !== void 0 ? Math.fround(num) : index + 1,
        uploadDate: updated === void 0 ? 0 : dates.parse("yyyy-MM-dd HH:mm:ss", updated, { utc: true })
      });
    });
    return out;
  }
  return {
    sortOrders: ["UPDATED", "POPULARITY", "NEWEST"],
    filterCapabilities: { isSearchSupported: true, availableStates: ["FINISHED"] },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const url = listUrl(Math.floor(offset / PAGE_SIZE) + 1, order, filter);
      return parseCards(await http2.getHtml(url));
    },
    async getDetails(manga) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(manga.url, domain);
      const chaptersPromise = fetchChapters(manga.url);
      chaptersPromise.catch(() => void 0);
      const doc = await http2.getHtml(url);
      const detail = (label) => textOpt(doc.first(`span:containsOwn(${label}) + span`));
      const tags = [];
      for (const a of doc.select("a.max-w-full.rounded[href^=/genre/]")) {
        const key = text2.lastPathSegment(a.attr("href"));
        const title = textOpt(a);
        if (key === "" || title === void 0 || key === "all") continue;
        tags.push({ id: key, title });
      }
      const h1 = textOpt(doc.first("h1"));
      const cover = doc.first("img[src*=/thumb/]")?.imageSrc();
      const statusText = detail("Status");
      const state = statusText === void 0 ? null : text2.stateFromLabel(statusText);
      const author = detail("Authors");
      const description = textOpt(doc.first("div.prose-summary"));
      const chapters = await chaptersPromise;
      const uniqueTags = uniqueBy(tags, (t) => t.id);
      const result = {
        url: manga.url,
        title: h1 === void 0 ? manga.title : text2.decodeHtmlEntities(h1),
        chapters
      };
      if (cover) result.coverUrl = cover;
      if (uniqueTags.length > 0) result.tags = uniqueTags;
      if (state !== null) result.state = state;
      if (author !== void 0) result.author = author;
      if (description !== void 0) result.description = description;
      return result;
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const doc = await http2.getHtml(toAbsoluteUrl(chapter.url, domain));
      const pages = [];
      for (const img of doc.select("img[alt]")) {
        if (!/ page \d+/.test(img.attr("alt"))) continue;
        const src = img.imageSrc();
        if (src) pages.push({ url: toAbsoluteUrl(src, domain) });
      }
      return pages;
    },
    /** Read from a genre page: `/genre/all` sits behind the bot check more often. */
    async getFilterOptions() {
      const doc = await http2.getHtml(`https://${ctx.domain()}/genre/action`);
      const seen = /* @__PURE__ */ new Set();
      const tags = [];
      for (const a of doc.select("a[href^=/genre/]")) {
        const href = a.attr("href");
        if (href.includes("?")) continue;
        const key = text2.lastPathSegment(href);
        if (key === "" || key === "all" || seen.has(key)) continue;
        seen.add(key);
        const name = textOpt(a)?.split("_").join(" ");
        if (name === void 0) continue;
        tags.push({ id: key, title: capitalizeFirst(name) });
      }
      tags.sort((a, b) => cmp(a.title, b.title));
      return { availableTags: tags, availableStates: ["FINISHED"] };
    }
  };
});
export {
  index_default as default
};
