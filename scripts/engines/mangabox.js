// src/engines/mangabox/index.ts
import {
  defineSource,
  dates,
  errors,
  html as html2,
  http as http2,
  log,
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

// src/lib/dates.ts
function startOfToday() {
  const d = /* @__PURE__ */ new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
function daysInMonth(year, month) {
  return new Date(year, month + 1, 0).getDate();
}
function ago(unit, n) {
  if (!Number.isFinite(n)) return void 0;
  const now = /* @__PURE__ */ new Date();
  let t;
  if (unit === "month" || unit === "year") {
    const months = unit === "year" ? n * 12 : n;
    if (!Number.isSafeInteger(months) || Math.abs(months) > 4e6) return void 0;
    const total = now.getFullYear() * 12 + now.getMonth() - months;
    const year = Math.floor(total / 12);
    const month = total - year * 12;
    const day = Math.min(now.getDate(), daysInMonth(year, month));
    const then = new Date(now.getTime());
    then.setFullYear(year, month, day);
    t = then.getTime();
  } else {
    const ms = unit === "second" ? 1e3 : unit === "minute" ? 6e4 : unit === "hour" ? 36e5 : unit === "day" ? 864e5 : 6048e5;
    t = now.getTime() - n * ms;
  }
  return Number.isFinite(t) && Math.abs(t) <= 864e13 ? t : void 0;
}
function parseRelativeWith(input, style) {
  const text3 = input.toLowerCase();
  let n;
  if (style.number === "digits") {
    const m = /\d+/.exec(text3);
    if (m === null) return void 0;
    n = Number(m[0]);
  } else {
    const first = text3.split(" ")[0] ?? "";
    n = /^[+-]?\d+$/.test(first) ? Number(first) : 1;
  }
  let unit;
  for (const [word, u] of style.units) {
    if (text3.includes(word)) {
      unit = u;
      break;
    }
  }
  if (unit === void 0 && style.shortSuffixes) {
    if (text3.endsWith(" h")) unit = "hour";
    else if (text3.endsWith(" d")) unit = "day";
  }
  unit ?? (unit = style.fallback);
  return unit === void 0 ? void 0 : ago(unit, n);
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
function replaceAll(s, needle, by) {
  return s.split(needle).join(by);
}
function removeOrdinalSuffixes(s) {
  return s.replace(/(\d+)(st|nd|rd|th)/gi, "$1");
}
function afterLast(s, sep) {
  const i = s.lastIndexOf(sep);
  return i < 0 ? s : s.slice(i + sep.length);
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

// src/lib/dom.ts
import { html, http, text } from "hondana";
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/engines/mangabox/index.ts
var PAGE_SIZE = 24;
var SEARCH_URL = "/search/story/";
var DATE_PATTERN = "MMM dd,yy";
var SELECT_LIST_ITEM = "div.list-comic-item-wrap";
var SELECT_LIST_ITEM_ALT = "div.story_item";
var SELECT_DESC = "div#noidungm, div#panel-story-info-description";
var SELECT_STATE = "li:contains(status), td:containsOwn(status) + td";
var SELECT_ALT = ".story-alternative, tr:has(.info-alternative) h2";
var SELECT_AUTHOR = "li:contains(author) a, td:contains(author) + td a";
var SELECT_TAG = "div.manga-info-top li:contains(genres) a, td:containsOwn(genres) + td a";
var SELECT_CHAPTER = "div.chapter-list div.row, ul.row-content-chapter li";
var SELECT_PAGE = "div#vungdoc img, div.container-chapter-reader img";
var STATES = ["ONGOING", "FINISHED"];
var RELATIVE = {
  units: [
    ["second", "second"],
    ["min", "minute"],
    ["hour", "hour"],
    ["day", "day"],
    ["week", "week"],
    ["month", "month"],
    ["year", "year"]
  ],
  shortSuffixes: true,
  number: "digits"
};
function selectText(doc, css) {
  return doc.select(css).map((e) => e.text()).join(" ");
}
function slug(s) {
  return urlEncode(replaceAll(s, " ", "_"));
}
function filterCode(order, state) {
  const base = order === "NEWEST" ? 1 : order === "POPULARITY" ? 7 : 4;
  return base + (state === "FINISHED" ? 1 : state === "ONGOING" ? 2 : 0);
}
function parseChapterDate(pattern, input) {
  const raw = input?.trim();
  if (raw === void 0 || raw === "") return 0;
  const d = raw.toLowerCase();
  if (d.endsWith(" ago") || d.endsWith(" h") || d.endsWith(" d")) {
    return parseRelativeWith(d, RELATIVE) ?? 0;
  }
  if (d.startsWith("today")) return startOfToday();
  return dates.parse(pattern, removeOrdinalSuffixes(raw)) || dates.parse(pattern, raw);
}
var index_default = defineSource((ctx) => {
  function listUrl(page, order, filter) {
    const domain = ctx.domain();
    if (filter.query) {
      const cleaned = filter.query.replace(/[^A-Za-z0-9 ]/g, "");
      return `https://${domain}${SEARCH_URL}${slug(cleaned)}/?page=${page}`;
    }
    const genre = filter.tags[0]?.id ?? "all";
    return `https://${domain}/genre/${genre}?filter=${filterCode(order, filter.states[0])}&page=${page}`;
  }
  function parseList(source, base) {
    const doc = html2.parse(source, base);
    let items = doc.select(SELECT_LIST_ITEM);
    if (items.length === 0) items = doc.select(SELECT_LIST_ITEM_ALT);
    const out = [];
    for (const div of items) {
      const a = div.first("a");
      if (a === null) continue;
      const href = nonEmpty(a.attr("href"));
      if (href === void 0) continue;
      if (href === "#" || div.hasAttr("hidden")) continue;
      const img = div.first("img");
      const title = nonEmpty(div.first("h3")?.text()) ?? nonEmpty(a.text()) ?? nonEmpty(a.attr("title")) ?? (img === null ? void 0 : nonEmpty(img.attr("alt")));
      if (title === void 0) continue;
      out.push({ url: href, title, coverUrl: img?.imageSrc() ?? null });
    }
    return out;
  }
  function makeTag(a) {
    let href = a.attr("href");
    if (href.endsWith("/")) href = href.slice(0, -1);
    const key = href.includes("category=") ? afterLast(href, "category=").split("&")[0] ?? "" : afterLast(href, "/");
    const title = a.text();
    if (key === "" || title === "") return void 0;
    return { id: key, title: text2.titleCase(title) };
  }
  async function apiChapters(mangaUrl) {
    const mangaSlug = mangaUrl.split("/").pop();
    if (mangaSlug === void 0 || mangaSlug === "") return [];
    const domain = ctx.domain();
    const list = [];
    let offset = 0;
    for (let n = 0; n < 40; n++) {
      const url = `https://${domain}/api/manga/${mangaSlug}/chapters?limit=9999&offset=${offset}`;
      let root;
      try {
        root = await http2.getJson(url);
      } catch {
        break;
      }
      const data = get(root, "data");
      if (!isObject(data)) break;
      const chapters = data["chapters"];
      if (!Array.isArray(chapters) || chapters.length === 0 || !chapters.every(isObject)) break;
      list.push(...chapters);
      const hasMore = get(get(data, "pagination"), "has_more");
      if (hasMore !== true) break;
      offset += chapters.length;
    }
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    [...list].reverse().forEach((jo, i) => {
      const chapterSlug = strOf(jo, "chapter_slug");
      if (chapterSlug === void 0 || chapterSlug === "") return;
      if (seen.has(chapterSlug)) return;
      seen.add(chapterSlug);
      const number = numOf(jo, "chapter_num");
      const updated = strOf(jo, "updated_at");
      out.push({
        url: `/manga/${mangaSlug}/${chapterSlug}`,
        name: nonEmpty(strOf(jo, "chapter_name")) ?? `Chapter ${i + 1}`,
        number: number === void 0 ? i + 1 : Math.fround(number),
        uploadDate: updated === void 0 ? 0 : dates.parseIso(updated)
      });
    });
    return out;
  }
  function scrapeChapters(doc) {
    const out = [];
    [...doc.select(SELECT_CHAPTER)].reverse().forEach((li, i) => {
      const a = li.first("a");
      if (a === null) return;
      const href = nonEmpty(a.attr("href"));
      if (href === void 0) return;
      const dateText = nonEmpty(li.last("span")?.text());
      const pattern = dateText !== void 0 && dateText.includes("-") ? "MMM-dd-yy" : DATE_PATTERN;
      out.push({
        url: href,
        name: nonEmpty(a.text()) ?? `Chapter ${i + 1}`,
        number: i + 1,
        uploadDate: parseChapterDate(pattern, dateText)
      });
    });
    return out;
  }
  return {
    sortOrders: ["UPDATED", "POPULARITY", "NEWEST"],
    // One genre per listing; search takes no filters.
    filterCapabilities: { isSearchSupported: true, availableStates: STATES },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const url = listUrl(Math.floor(offset / PAGE_SIZE) + 1, order, filter);
      const body = await http2.getText(url);
      return parseList(body, url);
    },
    async getDetails(manga) {
      const domain = ctx.domain();
      const url = ctx.absoluteUrl(manga.url);
      const doc = await http2.getHtml(url);
      const alt = nonEmpty(replaceAll(selectText(doc, SELECT_ALT), "Alternative : ", "").trim());
      const tags = uniqueBy(
        doc.select(SELECT_TAG).flatMap((a) => makeTag(a) ?? []),
        (t) => t.id
      );
      const stateLabel = selectText(doc, SELECT_STATE);
      const state = stateLabel === "" ? null : text2.stateFromLabel(stateLabel);
      const author = nonEmpty(doc.first(SELECT_AUTHOR)?.text());
      const description = nonEmpty(doc.first(SELECT_DESC)?.innerHtml());
      const scraped = scrapeChapters(doc);
      let chapters = await apiChapters(manga.url);
      if (chapters.length === 0) chapters = scraped;
      if (chapters.length === 0) {
        log.info(`no chapters in static HTML host=${domain} \u2014 retrying with rendered page`);
        const rendered = await http2.renderedHtml(ctx.absoluteUrl(manga.url));
        if (rendered !== null) chapters = scrapeChapters(rendered);
      }
      return {
        url: manga.url,
        title: manga.title,
        altTitle: alt ?? manga.altTitle,
        tags: tags.length === 0 ? manga.tags : tags,
        state: state ?? manga.state,
        author: author ?? manga.author,
        chapters,
        description: description ?? null
      };
    },
    async getPages(chapter) {
      const fullUrl = ctx.absoluteUrl(chapter.url);
      const body = await http2.getText(fullUrl);
      const imageSrcs = (doc) => doc.select(SELECT_PAGE).map((i) => i.imageSrc());
      let images = imageSrcs(html2.parse(body, fullUrl));
      if (images.length === 0) {
        const rendered = await http2.renderedHtml(fullUrl);
        if (rendered !== null) images = imageSrcs(rendered);
      }
      if (images.length === 0) throw errors.parse(`No images found for ${fullUrl}`);
      const pages = [];
      for (const u of images) if (u !== null) pages.push({ url: ctx.absoluteUrl(u) });
      return pages;
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}`;
      const doc = await fetchDoc(url);
      const tags = [];
      doc.select("td a[href*='/genre/']").slice(1).forEach((a) => {
        const href = a.attr("href");
        const key = afterLast(href, "/genre/").split("?")[0] ?? "";
        const name = a.text();
        if (key === "" || key === "all" || name === "") return;
        tags.push({ id: key, title: text2.titleCase(name) });
      });
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES };
    }
  };
});
export {
  index_default as default
};
