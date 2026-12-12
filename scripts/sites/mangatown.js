// src/sites/mangatown.ts
import {
  dates,
  defineSource,
  errors,
  http as http2,
  text as text2
} from "hondana";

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

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function trimSpaces(s) {
  return s.replace(TRIM_SPACES, "");
}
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
function capitalizeFirst(s) {
  const cs = Array.from(s);
  return cs.length === 0 ? "" : cs[0].toUpperCase() + cs.slice(1).join("");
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

// src/sites/mangatown.ts
var PAGE_SIZE = 30;
var TYPES = ["MANGA", "MANHWA", "MANHUA"];
var STATES = ["ONGOING", "FINISHED"];
function typeKey(kind) {
  switch (kind) {
    case "MANGA":
      return "manga";
    case "MANHWA":
      return "manhwa";
    case "MANHUA":
      return "manhua";
    default:
      return null;
  }
}
function genreField(key) {
  return `genres[${key.split("_").map(capitalizeFirst).join(" ")}]`;
}
function directoryKey(href) {
  const parts = href.split("/directory/0-");
  if (parts.length < 2) return null;
  const key = parts[1].split("-0-")[0];
  return key === "" ? null : key;
}
function tagOf(a, title) {
  const key = directoryKey(a.attr("href"));
  return key === null ? null : { id: key, title: text2.titleCase(title) };
}
var mangatown_default = defineSource((ctx) => {
  function listUrl(page, order, filter) {
    const domain = ctx.domain();
    const authorTrim = filter.author?.trim();
    const author = authorTrim ? authorTrim : null;
    const year = filter.year !== null && filter.year !== void 0 && filter.year > 0 ? filter.year : null;
    const q = queryText(filter);
    if (q !== void 0 || filter.tagsExclude.length > 0 || year !== null || author !== null) {
      let url = `https://${domain}/search?page=${page}&advopts=1&name_method=cw&name=`;
      url += urlEncode(q ?? "");
      const first = filter.tags[0];
      if (first) url += `&${urlEncode(genreField(first.id))}=1`;
      for (const tag2 of filter.tagsExclude) url += `&${urlEncode(genreField(tag2.id))}=2`;
      if (filter.states.length === 1) {
        if (filter.states[0] === "ONGOING") url += "&is_completed=0";
        else if (filter.states[0] === "FINISHED") url += "&is_completed=1";
      }
      if (year !== null) url += `&released_method=eq&released=${year}`;
      if (author !== null) url += `&author_method=cw&author=${urlEncode(author)}`;
      return url;
    }
    let status = "0";
    if (filter.states.length === 1) {
      if (filter.states[0] === "ONGOING") status = "ongoing";
      else if (filter.states[0] === "FINISHED") status = "completed";
    }
    let kind = "0";
    for (const t of filter.contentTypes) {
      const k = typeKey(t);
      if (k !== null) {
        kind = k;
        break;
      }
    }
    let sort = "";
    if (order === "UPDATED") sort = "?last_chapter_time.za";
    else if (order === "ALPHABETICAL") sort = "?name.az";
    else if (order === "RATING") sort = "?rating.za";
    const tag = filter.tags[0]?.id ?? "0";
    return `https://${domain}/directory/0-${tag}-0-${status}-0-${kind}/${page}.htm${sort}`;
  }
  function parseList(doc) {
    const domain = ctx.domain();
    const ul = doc.first("ul.manga_pic_list");
    const items = ul ? ul.select("li") : [];
    const out = [];
    for (const li of items) {
      const a = li.first("a.manga_cover");
      if (!a) continue;
      const href = attrOpt(a, "href");
      if (href === void 0) continue;
      const views = li.select("p.view");
      const field = (label, textOf) => {
        const line = views.map(textOf).find((t) => t.startsWith(label));
        if (line === void 0) return null;
        const value = trimSpaces(line.split(":").slice(1).join(":"));
        return value === "" ? null : value;
      };
      const scoreText = ownTextOpt(li.first("p.score b"));
      const score = scoreText === void 0 ? void 0 : parseF32(scoreText);
      const statusText = field("Status:", (e) => e.ownText());
      const m = {
        url: href,
        title: a.attr("title"),
        publicUrl: toAbsoluteUrl(href, domain),
        rating: score === void 0 ? -1 : Math.fround(score / 5),
        coverUrl: a.first("img")?.absUrl("src") ?? null,
        tags: uniqueBy(
          li.select("p.keyWord a").flatMap((k) => tagOf(k, k.attr("title")) ?? []),
          (t) => t.id
        ),
        state: statusText === null ? null : text2.stateFromLabel(statusText),
        author: field("Author:", (e) => e.text())
      };
      out.push(m);
    }
    return out;
  }
  return {
    sortOrders: ["ALPHABETICAL", "RATING", "POPULARITY", "UPDATED"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isTagsExcludeSupported: true,
      isYearSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const url = listUrl(Math.floor(offset / PAGE_SIZE) + 1, order, filter);
      return parseList(await http2.getHtml(url));
    },
    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await http2.getHtml(url);
      const main = doc.first("section.main");
      if (!main) throw errors.parse("Element not found: section.main");
      const article = main.first("div.article_content");
      if (!article) throw errors.parse("Element not found: div.article_content");
      const info = article.first("div.detail_info ul");
      const genres = (info ? info.select("li") : []).find(
        (li) => li.ownText().includes("Genre(s):") || ownTextOpt(li.first("b")) === "Genre(s):"
      );
      const extraTags = (genres ? genres.select("a") : []).flatMap((a) => tagOf(a, a.attr("title")) ?? []);
      const rows = article.select("div.chapter_content ul.chapter_list li").reverse();
      const chapters = [];
      rows.forEach((li, i) => {
        const href = attrOpt(li.first("a") ?? li, "href");
        if (li.first("a") === null || href === void 0) return;
        const name = trimSpaces(
          li.select("span").filter((s) => s.attr("class") === "").map((s) => s.text()).join(" - ")
        );
        chapters.push({
          url: href,
          name: name === "" ? `Chapter ${i + 1}` : name,
          number: i + 1,
          uploadDate: dates.parseChapterDate("MMM dd,yyyy", textOpt(li.first("span.time")))
        });
      });
      return {
        url: manga.url,
        title: manga.title,
        tags: uniqueBy([...manga.tags, ...extraTags], (t) => t.id),
        chapters,
        description: ownTextOpt(info?.first("#show"))
      };
    },
    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const doc = await http2.getHtml(url);
      const select = doc.first("div.page_select select");
      const pages = [];
      if (select) {
        for (const o of select.select("option")) {
          const v = attrOpt(o, "value");
          if (v === void 0 || v.endsWith("featured.html")) continue;
          pages.push({ url: v });
        }
      } else {
        for (const img of doc.select("div#viewer.read_img img.image")) {
          const src = img.absUrl("src");
          if (src !== null) pages.push({ url: src });
        }
      }
      return pages;
    },
    async getPageUrl(page) {
      if (page.url.startsWith("http://") || page.url.startsWith("https://")) return page.url;
      const url = toAbsoluteUrl(page.url, ctx.domain());
      const doc = await http2.getHtml(url);
      const image = doc.byId("image");
      if (!image) throw errors.parse("#image not found");
      const src = image.absUrl("src");
      if (src === null) throw errors.parse(`#image has no src on ${url}`);
      return src;
    },
    async getFilterOptions() {
      const doc = await http2.getHtml(toAbsoluteUrl("/directory/", ctx.domain()));
      const tags = doc.select("aside.right li a").flatMap((a) => tagOf(a, a.text()) ?? []).filter((t) => t.id !== "0");
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  mangatown_default as default
};
