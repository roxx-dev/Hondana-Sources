// src/sites/x-comic.ts
import {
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
function parseF64(s) {
  return FLOAT.test(s) ? Number(s) : void 0;
}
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
async function settleChunked(tasks, limit) {
  const out = [];
  const step = Math.max(1, limit);
  for (let i = 0; i < tasks.length; i += step) {
    out.push(...await settleAll(tasks.slice(i, i + step).map((t) => t())));
  }
  return out;
}

// src/lib/dates.ts
function parseRfc2822(input) {
  const m = /^(?:[A-Za-z]{3},\s*)?(\d{1,2})\s+([A-Za-z]{3})\s+(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([A-Za-z]+|[+-]\d{4})?$/.exec(
    input.trim()
  );
  if (!m) return void 0;
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const month = months.indexOf(m[2].toLowerCase());
  if (month < 0) return void 0;
  let year = Number(m[3]);
  if (m[3].length === 2) year += year < 50 ? 2e3 : 1900;
  else if (m[3].length === 3) year += 1900;
  const zone = m[7] ?? "GMT";
  const named = { GMT: 0, UT: 0, UTC: 0, Z: 0, EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360, PST: -480, PDT: -420 };
  let offset;
  if (/^[+-]\d{4}$/.test(zone)) {
    offset = (zone.startsWith("-") ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3, 5)));
  } else {
    const o = named[zone.toUpperCase()];
    offset = o === void 0 ? 0 : o;
  }
  const ms = Date.UTC(year, month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] ?? "0"));
  return ms - offset * 6e4;
}

// src/lib/dom.ts
import { html, http, text } from "hondana";
function textOpt(el) {
  const t = el?.text() ?? "";
  return t === "" ? void 0 : t;
}

// src/sites/x-comic.ts
var PAGE_SIZE = 48;
var ADULT_RATINGS = ["erotica", "pornographic"];
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
var TYPES = ["MANGA", "MANHWA", "MANHUA", "COMICS", "OTHER"];
var LOCALES = ["ja", "ko", "zh", "en"];
var TYPE_SLUGS = ["cartoon", "imageset", "manga", "manhua", "manhwa", "other", "western"];
var DEMOGRAPHICS = [
  "shounen",
  "shoujo",
  "seinen",
  "josei",
  "kodomo",
  "silver_golden",
  "non_human",
  "male_oriented",
  "female_oriented",
  "male_demographic_with_female_author",
  "male_demographic_with_female_lead",
  "female_demographic_with_male_lead"
];
var CATEGORY = /0,"([a-z0-9_]+)",5,\[1,122,1,\d+,1,124,0,"([^"]+)"/g;
var QUOTED_URL = /"(https?:\/\/[^"]+)"/g;
var KEYED_CHAPTER = /(?:chapter|ch\.?)\s*(\d+(?:\.\d+)?)/i;
function categorySlug(name) {
  let plain = "";
  let depth = 0;
  for (const c of name.toLowerCase()) {
    if (c === "(") depth += 1;
    else if (c === ")") depth = Math.max(depth - 1, 0);
    else if (c === "'" || c === "\u2019") continue;
    else if (depth > 0) continue;
    else if (/^[a-z0-9]$/.test(c)) plain += c;
    else plain += " ";
  }
  return plain.split(/\s+/).filter((s) => s !== "").join("_");
}
function statusKey(state) {
  switch (state) {
    case "ONGOING":
      return "releasing";
    case "FINISHED":
      return "completed";
    case "PAUSED":
      return "hiatus";
    case "ABANDONED":
      return "cancelled";
    default:
      return void 0;
  }
}
function typeKey(t) {
  switch (t) {
    case "MANGA":
      return "manga";
    case "MANHWA":
      return "manhwa";
    case "MANHUA":
      return "manhua";
    case "COMICS":
      return "western";
    case "OTHER":
      return "other";
    default:
      return void 0;
  }
}
function titlePath(href) {
  const rest = Array.from(href).slice("/title/".length).join("");
  const id = rest.split(/[-/?]/).find((s) => s !== "");
  return id === void 0 ? href : `/title/${id}`;
}
function keyedChapterNumber(label) {
  const m = KEYED_CHAPTER.exec(label);
  return m ? parseF32(m[1]) : void 0;
}
function imageUrls(page) {
  const marker = '"imageUrls",4,[';
  const at = page.indexOf(marker);
  if (at < 0) return [];
  const start = at + marker.length;
  const len = page.indexOf("]", start);
  if (len < 0) return [];
  const body = page.slice(start, len);
  const urls = [];
  for (const m of body.matchAll(QUOTED_URL)) urls.push(m[1]);
  return uniqueBy(urls, (u) => u);
}
function openTag(block, name) {
  const needle = `<${name}`;
  let from = 0;
  for (; ; ) {
    const i = block.indexOf(needle, from);
    if (i < 0) return null;
    const after = i + needle.length;
    const rest = block.slice(after);
    const first = Array.from(rest)[0];
    if (first === ">") return { end: after + 1, selfClosing: false };
    if (first === "/" && rest.slice(1).startsWith(">")) return { end: after + 2, selfClosing: true };
    if (first !== void 0 && /\s/.test(first)) {
      const close = rest.indexOf(">");
      if (close < 0) return null;
      return { end: after + close + 1, selfClosing: rest.slice(0, close).endsWith("/") };
    }
    from = after;
  }
}
var removeTags = (s) => s.replace(/<[^>]+>/g, "");
function xmlChildText(block, name) {
  const open = openTag(block, name);
  if (open === null || open.selfClosing) return void 0;
  const closeTag = `</${name}>`;
  const endRel = block.slice(open.end).indexOf(closeTag);
  if (endRel < 0) return void 0;
  const inner = block.slice(open.end, open.end + endRel);
  let out = "";
  let cursor = 0;
  for (const m of inner.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)) {
    const start = m.index;
    out += text2.decodeHtmlEntities(removeTags(inner.slice(cursor, start)));
    out += m[1];
    cursor = start + m[0].length;
  }
  out += text2.decodeHtmlEntities(removeTags(inner.slice(cursor)));
  const joined = out.split(/\s+/).filter((s) => s !== "").join(" ");
  return joined === "" ? void 0 : joined;
}
function feedItems(xml) {
  const items = [];
  for (const m of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/g)) {
    const block = m[1];
    items.push({
      title: xmlChildText(block, "title"),
      link: xmlChildText(block, "link"),
      description: xmlChildText(block, "description"),
      pubDate: xmlChildText(block, "pubDate")
    });
  }
  return items;
}
var isRegionalIndicator = (c) => {
  if (c === void 0) return false;
  const cp = c.codePointAt(0) ?? 0;
  return cp >= 127462 && cp <= 127487;
};
function chaptersFromFeed(xml) {
  const rows = [];
  for (const item of feedItems(xml)) {
    if (item.link === void 0) continue;
    const pos = item.link.indexOf("/chapter/");
    if (pos < 0) continue;
    let title = item.title ?? "";
    const chars = Array.from(title);
    if (isRegionalIndicator(chars[0])) {
      if (!title.startsWith("\u{1F1EC}\u{1F1E7}")) continue;
      chars.shift();
      if (isRegionalIndicator(chars[0])) chars.shift();
      title = chars.join("").trim();
    }
    const cut = title.lastIndexOf(" - ");
    const label = cut < 0 ? title : title.slice(cut + 3);
    const subtitle = item.description !== void 0 && Array.from(item.description).length <= 80 ? item.description : void 0;
    rows.push({
      id: item.link.slice(pos + "/chapter/".length),
      name: subtitle !== void 0 ? `${label}: ${subtitle}` : label,
      number: keyedChapterNumber(label),
      date: (item.pubDate !== void 0 ? parseRfc2822(item.pubDate) : void 0) ?? 0
    });
  }
  const byNumber = /* @__PURE__ */ new Map();
  const unnumbered = [];
  for (const row of rows) {
    if (row.number === void 0) {
      unnumbered.push(row);
      continue;
    }
    const existing = byNumber.get(row.number);
    if (existing !== void 0 && existing.date >= row.date) continue;
    byNumber.set(row.number, row);
  }
  const ordered = [...byNumber.values()].sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  unnumbered.sort((a, b) => a.date - b.date);
  ordered.push(...unnumbered);
  return ordered.map((row, index) => ({
    url: `/chapter/${row.id}`,
    name: row.name,
    number: row.number ?? index + 1,
    volume: 0,
    uploadDate: row.date
  }));
}
function englishSources(doc) {
  const out = [];
  for (const card of doc.select("div.border:has(a[href^=/source/])")) {
    if (textOpt(card.first("span.font-family-NotoColorEmoji")) !== "\u{1F1EC}\u{1F1E7}") continue;
    const link = card.first("a[href^=/source/]");
    if (link === null) continue;
    const id = link.attr("href").split("/").filter((s) => s !== "").pop();
    if (id === void 0) continue;
    const countText = card.select("span.opacity-60").map((e) => textOpt(e)).find((t) => t !== void 0 && t.includes("chapters")) ?? "";
    const lead = /^[0-9]+/.exec(countText);
    const count = lead ? Number(lead[0]) : 0;
    const group = card.select("div.absolute span.rounded-box").map((e) => textOpt(e)).find((t) => t !== void 0 && !t.startsWith("#"));
    if (count > 0) out.push({ id, group, count });
  }
  return out;
}
function bestSource(sources) {
  let best;
  for (const s of sources) if (best === void 0 || s.count > best.count) best = s;
  return best;
}
var x_comic_default = defineSource((ctx) => {
  function parseList(page, base) {
    const doc = html2.parse(page, base);
    const domain = ctx.domain();
    const items = [];
    for (const cover of doc.select("a[href^=/title/]:has(img)")) {
      const rawHref = cover.attr("href");
      if (rawHref === "") continue;
      const href = titlePath(rawHref);
      const img = cover.first("img");
      if (img === null) continue;
      const title = text2.decodeHtmlEntities(img.attr("alt")).trim();
      if (title === "") continue;
      items.push({ url: href, title, publicUrl: toAbsoluteUrl(href, domain), coverUrl: img.absUrl("src") });
    }
    return uniqueBy(items, (m) => m.url);
  }
  function facts(page, base) {
    const doc = html2.parse(page, base);
    const info = doc.first("div.space-y-3 > div.flex-wrap.text-sm");
    const rating = textOpt(info?.first("div.text-error"))?.toLowerCase();
    const status = (info?.select("div > span.font-variant-small-caps") ?? []).map((e) => textOpt(e)?.toLowerCase()).filter((t) => t !== void 0);
    const has = (s) => status.includes(s);
    let state = null;
    if (has("completed")) state = "FINISHED";
    else if (has("releasing") || has("ongoing")) state = "ONGOING";
    else if (has("hiatus")) state = "PAUSED";
    else if (has("cancelled")) state = "ABANDONED";
    const genres = (info?.select("span.whitespace-nowrap[style]") ?? []).map((e) => textOpt(e)).filter((t) => t !== void 0);
    const tags = uniqueBy(
      genres.map((g) => ({ id: g.toLowerCase(), title: g })),
      (t) => t.id
    );
    const people = uniqueBy(
      doc.select("a[href^=/search?word=]").map((a) => textOpt(a)).filter((t) => t !== void 0),
      (p) => p
    );
    const altNames = doc.select("div.overflow-hidden > ul.p-3 > li").map((e) => textOpt(e)).filter((t) => t !== void 0);
    return {
      bestSource: bestSource(englishSources(doc)),
      title: textOpt(doc.first("h1 a, h1")),
      altTitle: altNames.length === 0 ? void 0 : altNames.join(" / "),
      adult: rating !== void 0 && ADULT_RATINGS.includes(rating) || genres.some((g) => ["adult", "hentai", "smut"].includes(g.toLowerCase())),
      cover: doc.first("img.not-prose")?.absUrl("src") ?? void 0,
      tags,
      state,
      author: people.length === 0 ? void 0 : people.join(", "),
      description: textOpt(doc.first("div.limit-html"))
    };
  }
  async function loadSource(source) {
    const MAX_PAGES = 30;
    const domain = ctx.domain();
    const pageUrl = (page) => `https://${domain}/source/${source.id}?page=${page}`;
    const rows = [];
    const seen = /* @__PURE__ */ new Set();
    const addPage = (page, url) => {
      const doc = html2.parse(page, url);
      let added = 0;
      for (const a of doc.select("div.break-inside-avoid a[href^=/chapter/]")) {
        const href = a.attr("href");
        if (href === "") continue;
        if (seen.has(href)) continue;
        seen.add(href);
        const stamp = a.parent()?.parent()?.first("time")?.attr("data-time");
        const ms = stamp === void 0 ? void 0 : parseF64(stamp);
        rows.push({ url: href, name: a.text(), date: ms === void 0 ? 0 : Math.trunc(ms) });
        added += 1;
      }
      return added;
    };
    const firstUrl = pageUrl(1);
    const first = await http2.getText(firstUrl);
    const perPage = addPage(first, firstUrl);
    if (perPage > 0 && rows.length < source.count) {
      const pages = Math.min(Math.max(Math.ceil(source.count / perPage), 1), MAX_PAGES);
      const urls = [];
      for (let p = 2; p <= pages; p++) urls.push(pageUrl(p));
      const results = await settleChunked(
        urls.map((u) => () => http2.getText(u)),
        PAGE_FETCH_LIMIT
      );
      for (let i = 0; i < urls.length; i++) {
        const body = unwrap(results[i]);
        if (addPage(body, urls[i]) === 0 || rows.length >= source.count) break;
      }
    }
    return chaptersOldestFirst(rows, "Chapter", (_, name) => keyedChapterNumber(name)).map((chapter) => ({
      ...chapter,
      scanlator: source.group ?? null
    }));
  }
  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "RATING", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isYearSupported: true,
      isOriginalLocaleSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getFilterOptions() {
      const body = await http2.getText(`https://${ctx.domain()}/search`);
      const pairs = [];
      for (const m of body.matchAll(CATEGORY)) pairs.push([m[1], text2.decodeHtmlEntities(m[2])]);
      const kept = pairs.filter(([slug]) => !TYPE_SLUGS.includes(slug) && !ADULT_RATINGS.includes(slug));
      const tags = uniqueBy(kept, (p) => p[0]).map(([slug, name]) => ({ id: slug, title: name }));
      const key = (t) => t.title.toLowerCase();
      tags.sort((a, b) => cmp(key(a), key(b)));
      return {
        availableTags: tags,
        availableLocales: LOCALES,
        availableStates: STATES,
        availableContentTypes: TYPES
      };
    },
    async getList(offset, order, filter) {
      let sort;
      switch (order) {
        case "NEWEST":
          sort = "field_create";
          break;
        case "POPULARITY":
          sort = "field_follow";
          break;
        case "RATING":
          sort = "field_score";
          break;
        case "ALPHABETICAL":
          sort = "field_name_asc";
          break;
        case "ALPHABETICAL_DESC":
          sort = "field_name_desc";
          break;
        default:
          sort = "field_update";
      }
      const query = [`page=${Math.floor(offset / PAGE_SIZE) + 1}`, `sortby=${sort}`];
      const word = filter.query?.trim();
      if (word) query.push(`word=${urlEncode(word)}`);
      const join = (items) => items.map((i) => urlEncode(i)).join(",");
      const demographics = [];
      const genres = [];
      for (const t of filter.tags) {
        const slug = categorySlug(t.id);
        (DEMOGRAPHICS.includes(slug) ? demographics : genres).push(slug);
      }
      const excluded = filter.tagsExclude.map((t) => categorySlug(t.id)).filter((s) => !DEMOGRAPHICS.includes(s));
      const types = filter.contentTypes.map(typeKey).filter((t) => t !== void 0);
      const statuses = filter.states.map(statusKey).filter((s) => s !== void 0);
      const groups = [
        ["genres_in", genres],
        ["genres_ex", excluded],
        ["demographic", demographics],
        ["types", types],
        ["status", statuses]
      ];
      for (const [key, values] of groups) {
        if (values.length > 0) query.push(`${key}=${join(values)}`);
      }
      const locale = filter.locale?.trim();
      if (locale) query.push(`orig=${urlEncode(locale.toLowerCase())}`);
      if (filter.year !== void 0 && filter.year !== null && filter.year > 0) {
        query.push(`year_min=${filter.year}&year_max=${filter.year}`);
      }
      const url = `https://${ctx.domain()}/search?${query.join("&")}`;
      const page = await http2.getText(url);
      return parseList(page, url);
    },
    async getDetails(manga) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(manga.url, domain);
      const page = await http2.getText(url);
      const f = facts(page, url);
      let chapters;
      if (f.bestSource !== void 0) {
        chapters = await loadSource(f.bestSource);
      } else {
        const id = Array.from(manga.url).slice("/title/".length).join("");
        const xml = await http2.getText(`https://${domain}/rss/title/${id}.xml`);
        chapters = chaptersFromFeed(xml);
      }
      return {
        url: manga.url,
        title: f.title ?? manga.title,
        ...f.altTitle !== void 0 ? { altTitle: f.altTitle } : {},
        isNsfw: manga.isNsfw || f.adult,
        ...f.cover !== void 0 ? { coverUrl: f.cover } : {},
        tags: f.tags,
        state: f.state,
        author: f.author ?? null,
        chapters,
        description: f.description ?? null
      };
    },
    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const page = await http2.getText(url);
      const urls = imageUrls(page);
      if (urls.length === 0) throw errors2.parse(`No images for ${url}`);
      return urls.map((u) => ({ url: u }));
    }
  };
});
export {
  x_comic_default as default
};
