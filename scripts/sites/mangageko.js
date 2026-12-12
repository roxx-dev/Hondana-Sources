// src/sites/mangageko.ts
import {
  defineSource,
  dates,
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
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
var FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
function parseF32(s) {
  return FLOAT.test(s) ? Math.fround(Number(s)) : void 0;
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

// src/sites/mangageko.ts
var TYPES = ["MANGA", "MANHWA", "MANHUA"];
var STATES = ["ONGOING", "FINISHED", "PAUSED"];
var PAGE_SIZE = 24;
function sortKey(order) {
  switch (order) {
    case "NEWEST":
      return "recently_added";
    case "POPULARITY":
      return "popular_all_time";
    case "RATING":
      return "rating";
    case "ALPHABETICAL":
      return "az";
    case "ALPHABETICAL_DESC":
      return "za";
    default:
      return "latest";
  }
}
function summary(t) {
  if (t === void 0) return null;
  const marker = "The Summary is";
  const at = t.indexOf(marker);
  if (at >= 0) {
    const rest = t.slice(at + marker.length).trim();
    return rest === "" ? null : rest;
  }
  return t;
}
function chapterNumber(url) {
  const m = /chapter-(\d+)(?:[-.](\d+))?/.exec(url);
  if (!m) return null;
  return parseF32(m[2] !== void 0 ? `${m[1]}.${m[2]}` : m[1]) ?? null;
}
function parseDate(t) {
  const parts = t.split(", ");
  if (parts.length < 2) return 0;
  const day = `${parts[0]}, ${parts[1]}`.split(".").join("").replace("Sept ", "Sep ");
  const short = dates.parse("MMM d, yyyy", day);
  return short !== 0 ? short : dates.parse("MMMM d, yyyy", day);
}
var mangageko_default = defineSource((ctx) => {
  function listUrl(offset, order, filter) {
    const query = [`page=${Math.floor(offset / PAGE_SIZE) + 1}`, `sort=${sortKey(order)}`];
    const q = queryText(filter);
    if (q !== void 0) query.push(`q=${urlEncode(q)}`);
    const ids = filter.tags.map((t) => t.id).sort(cmp);
    query.push(...ids.map((id) => `include_genres=${urlEncode(id)}`));
    const excluded = filter.tagsExclude.map((t) => t.id).sort(cmp);
    query.push(...excluded.map((id) => `exclude_genres=${urlEncode(id)}`));
    for (const t of filter.contentTypes) {
      const kind = t === "MANGA" ? "manga" : t === "MANHWA" ? "manhwa" : t === "MANHUA" ? "manhua" : null;
      if (kind !== null) {
        query.push(`type=${kind}`);
        break;
      }
    }
    switch (filter.states[0]) {
      case "ONGOING":
        query.push("status=ongoing");
        break;
      case "FINISHED":
        query.push("status=completed");
        break;
      case "PAUSED":
        query.push("status=hiatus");
        break;
    }
    return `https://${ctx.domain()}/browse-comics/data/?${query.join("&")}`;
  }
  function parseCards(fragment) {
    const domain = ctx.domain();
    const doc = html2.parse(fragment, `https://${domain}/`);
    const items = [];
    for (const card of doc.select("article.comic-card")) {
      const a = card.first(".comic-card__title a");
      if (!a) continue;
      const href = attrOpt(a, "href");
      const title = textOpt(a);
      if (href === void 0 || title === void 0) continue;
      const stat = textOpt(card.first(".comic-card__stat--rating"));
      const parsed = stat === void 0 ? void 0 : parseF32(stat.replace(/[^\p{N}.]/gu, ""));
      const img = card.first("img");
      const m = { url: href, title, publicUrl: toAbsoluteUrl(href, domain) };
      if (parsed !== void 0) m.rating = Math.fround(parsed / 5);
      const cover = img?.imageSrc();
      if (cover) m.coverUrl = cover;
      items.push(m);
    }
    return uniqueBy(items, (m) => m.url);
  }
  function chapters(fragment, url) {
    const doc = html2.parse(fragment, url);
    const seen = /* @__PURE__ */ new Set();
    const rows = [];
    for (const li of doc.select("ul.chapter-list li, li[data-chapterno]")) {
      const a = li.first("a[href*=/reader/]");
      if (!a) continue;
      const href = attrOpt(a, "href");
      if (href === void 0) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      const name = textOpt(a.first(".chapter-title")) ?? textOpt(a) ?? "";
      const datetime = li.first("time");
      const d = datetime ? attrOpt(datetime, "datetime") : void 0;
      rows.push({ href, name, date: d === void 0 ? 0 : parseDate(d) });
    }
    return rows.reverse().map(({ href, name, date }, index) => {
      const label = name.split("-eng-li").join("");
      return {
        url: href,
        name: label === "" ? `Chapter ${index + 1}` : `Chapter ${label}`,
        number: chapterNumber(href) ?? index + 1,
        uploadDate: date
      };
    });
  }
  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "RATING", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const value = await http2.getJson(listUrl(offset, order, filter));
      return parseCards(strOf(value, "results_html") ?? "");
    },
    async getDetails(manga) {
      const base = toAbsoluteUrl(manga.url, ctx.domain());
      const listUrlAll = base.endsWith("/") ? `${base}all-chapters/` : `${base}/all-chapters/`;
      const [docHtml, listHtml] = await Promise.all([http2.getText(base), http2.getText(listUrlAll)]);
      const chapterList = chapters(listHtml, listUrlAll);
      const doc = html2.parse(docHtml, base);
      const tags = uniqueBy(
        doc.select("div.categories a").flatMap((a) => {
          const name = textOpt(a);
          return name === void 0 ? [] : [{ id: name, title: name }];
        }),
        (t) => t.id
      );
      let stateText = textOpt(doc.first("div.header-stats strong.ongoing, div.header-stats strong.completed"));
      if (stateText === void 0) {
        const span = doc.select("div.header-stats span").find((s) => textOpt(s.first("small")) === "Status");
        stateText = textOpt(span?.first("strong"));
      }
      const authorRaw = textOpt(doc.first("div.author [itemprop=author]"));
      const author = authorRaw !== void 0 && authorRaw !== "Updating" ? authorRaw : null;
      const altRaw = textOpt(doc.first("h2.alternative-title"));
      const altJoined = altRaw === void 0 ? "" : altRaw.split(", ").filter((p) => p !== "Updating").join(", ");
      const cover = doc.first("figure.cover img")?.imageSrc();
      const result = {
        url: manga.url,
        title: textOpt(doc.first("h1.novel-title")) ?? manga.title,
        tags,
        state: stateText === void 0 ? null : text2.stateFromLabel(stateText),
        author,
        chapters: chapterList,
        description: summary(textOpt(doc.first("p.description")))
      };
      if (altJoined !== "") result.altTitle = altJoined;
      if (cover) result.coverUrl = cover;
      return result;
    },
    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const doc = await http2.getHtml(url);
      const pages = [];
      for (const img of doc.select("img.mgr-page")) {
        const src = img.imageSrc();
        if (src) pages.push({ url: src });
      }
      return pages;
    },
    async getFilterOptions() {
      const doc = await http2.getHtml(`https://${ctx.domain()}/browse-comics/`);
      const seen = /* @__PURE__ */ new Set();
      const tags = [];
      for (const button of doc.select("[data-group=include_genres]")) {
        const key = button.attr("data-value");
        if (key === "" || seen.has(key)) continue;
        seen.add(key);
        tags.push({ id: key, title: textOpt(button) ?? key });
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  mangageko_default as default
};
