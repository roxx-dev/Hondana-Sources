// src/engines/mangareader/index.ts
import {
  crypto as crypto2,
  defineSource,
  dates,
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

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function trimSpaces(s) {
  return s.replace(TRIM_SPACES, "");
}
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
function replaceAll(s, needle, by) {
  return s.split(needle).join(by);
}
function charCount(s) {
  let n = 0;
  for (const _ of s) n++;
  return n;
}
function balancedSlice(s, open, quotes) {
  let depth = 0;
  let quote;
  let escaped = false;
  for (let i = open; i < s.length; i++) {
    const c = s.charAt(i);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (c === "\\") {
      escaped = true;
      continue;
    }
    if (quote !== void 0) {
      if (c === quote) quote = void 0;
      continue;
    }
    if (quotes.includes(c)) {
      quote = c;
      continue;
    }
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") {
      if (depth === 0) return void 0;
      depth--;
      if (depth === 0) return s.slice(open, i + 1);
    }
  }
  return void 0;
}
var FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
function parseF32(s) {
  return FLOAT.test(s) ? Math.fround(Number(s)) : void 0;
}

// src/lib/chapters.ts
function chapterParagraphs(root) {
  let paragraphs = root.select("p").map((p) => p.text()).filter((t) => t !== "");
  if (paragraphs.length === 0) {
    const whole = root.text();
    if (whole !== "") paragraphs = [whole];
  }
  const total = paragraphs.reduce((n, p) => n + charCount(p), 0);
  return total >= 200 ? paragraphs : void 0;
}

// src/lib/dom.ts
import { html, http, text } from "hondana";
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/engines/mangareader/index.ts
var STATES = ["ONGOING", "FINISHED", "PAUSED"];
var TYPES = ["MANGA", "MANHWA", "MANHUA", "COMICS"];
function orderSlug(order) {
  switch (order) {
    case "ALPHABETICAL":
      return "title";
    case "ALPHABETICAL_DESC":
      return "titlereverse";
    case "NEWEST":
      return "latest";
    case "POPULARITY":
      return "popular";
    default:
      return "update";
  }
}
function typeSlug(t) {
  switch (t) {
    case "MANGA":
      return "manga";
    case "MANHWA":
      return "manhwa";
    case "MANHUA":
      return "manhua";
    case "COMICS":
      return "comic";
    default:
      return void 0;
  }
}
function stateSlug(state) {
  return state === "FINISHED" ? "completed" : state === "PAUSED" ? "hiatus" : "ongoing";
}
function infoValue(doc, label) {
  const cell = doc.first(`.infotable td:contains(${label})`);
  if (cell !== null) {
    const value = nonEmpty(cell.nextSibling()?.text());
    if (value !== void 0) return value;
  }
  const row = doc.first(`.tsinfo div:contains(${label})`);
  if (row === null) return void 0;
  return nonEmpty(replaceAll(row.text(), label, "").trim());
}
function readerRunArgument(body) {
  const marker = body.indexOf("ts_reader.run(");
  if (marker < 0) return void 0;
  const call = marker + "ts_reader.run(".length;
  const brace = body.indexOf("{", call);
  if (brace < 0) return void 0;
  return balancedSlice(body, brace, ['"', "'"]);
}
function readerScriptImages(doc) {
  for (const script of doc.select("script")) {
    let body = script.data();
    if (body === "") {
      const src = script.attr("src");
      const prefix = "data:text/javascript;base64,";
      if (!src.startsWith(prefix)) continue;
      const bytes = crypto2.base64Decode(src.slice(prefix.length));
      if (bytes === null) continue;
      body = crypto2.utf8Decode(bytes);
    }
    const json = readerRunArgument(body);
    if (json === void 0) continue;
    let root;
    try {
      root = JSON.parse(json);
    } catch {
      continue;
    }
    const sources = root?.sources;
    if (!Array.isArray(sources) || !sources.every((s) => typeof s === "object" && s !== null && !Array.isArray(s))) continue;
    const first = sources[0];
    const images = first?.images;
    if (!Array.isArray(images)) continue;
    if (!images.every((i) => typeof i === "string")) continue;
    return images;
  }
  return void 0;
}
var index_default = defineSource((ctx) => {
  const params = ctx.params;
  const pageSize = typeof params["pageSize"] === "number" ? params["pageSize"] : 20;
  const listPath = typeof params["listUrl"] === "string" ? params["listUrl"] : "/manga";
  const datePattern = typeof params["datePattern"] === "string" ? params["datePattern"] : "MMMM d, yyyy";
  const selectChapter = typeof params["selectChapter"] === "string" ? params["selectChapter"] : "#chapterlist > ul > li";
  function listPageUrl(page, order, filter) {
    const domain = ctx.domain();
    const query = filter.query === null || filter.query === void 0 ? "" : trimSpaces(filter.query);
    if (query !== "") {
      return `https://${domain}/page/${page}/?s=${urlEncode(query)}`;
    }
    let built = `https://${domain}${listPath}/?order=${orderSlug(order)}`;
    for (const tag of filter.tags) built += `&genre%5B%5D=${urlEncode(tag.id)}`;
    const state = filter.states[0];
    if (state !== void 0) built += `&status=${stateSlug(state)}`;
    for (const t of filter.contentTypes) {
      const slug = typeSlug(t);
      if (slug !== void 0) {
        built += `&type=${slug}`;
        break;
      }
    }
    return built + `&page=${page}`;
  }
  function parseList(source, base) {
    const doc = html2.parse(source, base);
    let items = [];
    for (const css of [".postbody .listupd .bs .bsx", ".listupd .bs .bsx", ".listupd .bsx", ".bsx"]) {
      items = doc.select(css);
      if (items.length > 0) break;
    }
    const out = [];
    for (const item of items) {
      const a = item.first("a");
      if (a === null) continue;
      const href = nonEmpty(a.attr("href"));
      if (href === void 0) continue;
      const title = nonEmpty(item.first("div.tt")?.text()) ?? a.attr("title");
      if (title === "") continue;
      const scoreText = nonEmpty(item.first(".numscore")?.text());
      const score = scoreText === void 0 ? void 0 : parseF32(scoreText);
      const cover = item.first("img.ts-post-image")?.imageSrc();
      out.push({
        url: href,
        title,
        rating: score === void 0 ? -1 : Math.fround(score / 10),
        coverUrl: cover === null || cover === void 0 ? null : ctx.absoluteUrl(cover)
      });
    }
    return out;
  }
  function tagOf(element) {
    const href = element.attr("href");
    const rest = href.split("/genres/")[1];
    const fromHref = rest === void 0 ? void 0 : nonEmpty(rest.split("/")[0]);
    const label = nonEmpty(element.text());
    const key = fromHref ?? (label === void 0 ? void 0 : replaceAll(label.toLowerCase(), " ", "-"));
    if (key === void 0) return void 0;
    const title = element.text();
    if (title === "") return void 0;
    return { id: key, title: text2.titleCase(title) };
  }
  return {
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL", "ALPHABETICAL_DESC", "NEWEST"],
    filterCapabilities: {
      isSearchSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: pageSize,
    async getList(offset, order, filter) {
      const url = listPageUrl(Math.floor(offset / pageSize) + 1, order, filter);
      const body = await http2.getText(url);
      return parseList(body, url);
    },
    async getDetails(manga) {
      const url = ctx.absoluteUrl(manga.url);
      const doc = await http2.getHtml(url);
      const chapters = [];
      [...doc.select(selectChapter)].reverse().forEach((li, i) => {
        const a = li.first("a");
        if (a === null) return;
        const href = nonEmpty(a.attr("href"));
        if (href === void 0) return;
        const name = nonEmpty(li.first(".chapternum")?.text()) ?? a.text();
        const dateText = nonEmpty(li.first(".chapterdate")?.text());
        chapters.push({
          url: href,
          name: nonEmpty(name) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: dateText === void 0 ? 0 : dates.parse(datePattern, dateText)
        });
      });
      const status = infoValue(doc, "Status");
      const author = infoValue(doc, "Author") ?? infoValue(doc, "Artist");
      let tags = doc.select(".wd-full .mgen > a").flatMap((a) => tagOf(a) ?? []);
      if (tags.length === 0) tags = doc.select(".seriestugenre > a").flatMap((a) => tagOf(a) ?? []);
      const cover = doc.first(".thumb img")?.imageSrc();
      return {
        url: manga.url,
        title: nonEmpty(doc.first("h1.entry-title")?.text()) ?? nonEmpty(doc.first("h1")?.text()) ?? manga.title,
        isNsfw: manga.isNsfw || doc.exists(".restrictcontainer") || doc.exists(".info-right .alr") || doc.exists(".postbody .alr"),
        coverUrl: cover === null || cover === void 0 ? manga.coverUrl : ctx.absoluteUrl(cover),
        tags: uniqueBy([...manga.tags, ...tags], (t) => t.id),
        state: (status === void 0 ? null : text2.stateFromExactLabel(status)) ?? null,
        author: author ?? manga.author,
        chapters,
        description: nonEmpty(doc.first("div.entry-content")?.text()) ?? null
      };
    },
    async getPages(chapter) {
      const fullUrl = ctx.absoluteUrl(chapter.url);
      const doc = await fetchDoc(fullUrl);
      const scripted = readerScriptImages(doc);
      if (scripted !== void 0 && scripted.length > 0) return scripted.map((u) => ({ url: u }));
      const pages = [];
      for (const img of doc.select("div#readerarea img")) {
        const src = img.imageSrc();
        if (src !== null) pages.push({ url: ctx.absoluteUrl(src) });
      }
      if (pages.length === 0) {
        const content = doc.first("div.epcontent, div.entry-content");
        const contentText = content === null ? "" : content.text();
        const looksLikeNovel = chapter.url.includes("-novel-") || charCount(contentText) > 400;
        if (looksLikeNovel && content !== null) {
          const paragraphs = chapterParagraphs(content);
          if (paragraphs !== void 0) throw errors2.textChapter(paragraphs);
        }
        throw errors2.unsupported(
          looksLikeNovel ? "This is a text novel, not a comic \u2014 the reader has no pages to show." : `No images found for ${fullUrl}`
        );
      }
      return pages;
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}${listPath}/`;
      const doc = await fetchDoc(url);
      const tags = [];
      for (const li of doc.select("ul.genrez > li")) {
        const key = nonEmpty(li.first("input")?.attr("value"));
        const label = nonEmpty(li.text());
        if (key === void 0 || label === void 0) continue;
        tags.push({ id: key, title: text2.titleCase(label) });
      }
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  index_default as default
};
