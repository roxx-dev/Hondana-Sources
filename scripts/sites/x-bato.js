// src/sites/x-bato.ts
import {
  dates,
  defineSource,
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

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function trimNonEmpty(s) {
  const t = s?.trim() ?? "";
  return t === "" ? void 0 : t;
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
function expandExponent(s) {
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(s);
  if (!m) return s;
  const sign = m[1];
  const intPart = m[2];
  const digits = intPart + (m[3] ?? "");
  const point = intPart.length + Number(m[4]);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}
function formatNumber(n) {
  const f = Math.fround(n);
  if (!Number.isFinite(f)) return String(f);
  if (Number.isInteger(f) && Math.abs(f) < 1e15) return String(f);
  for (let p = 1; p <= 9; p++) {
    const candidate = Number(f.toPrecision(p));
    if (Math.fround(candidate) === f) return expandExponent(String(candidate));
  }
  return expandExponent(String(f));
}

// src/lib/chapters.ts
function noImages(chapterUrl, domain) {
  return errors.parse(`No images for ${toAbsoluteUrl(chapterUrl, domain)}`);
}
function requirePages(urls, chapterUrl, domain) {
  const unique = uniqueBy(urls, (u) => u);
  if (unique.length === 0) throw noImages(chapterUrl, domain);
  return unique.map((url) => ({ url }));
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

// src/sites/x-bato.ts
var PAGE_SIZE = 20;
var MAX_LIST_PAGES = 5;
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
var CONTENT_TYPES = ["MANGA", "MANHWA", "MANHUA"];
var ADULT_GENRES = ["hentai", "smut", "adult", "mature"];
var statusSlug = (s) => s === "ONGOING" ? "releasing" : s === "FINISHED" ? "completed" : s === "PAUSED" ? "on_hiatus" : s === "ABANDONED" ? "discontinued" : void 0;
var typeSlug = (t) => t === "MANGA" ? "manga" : t === "MANHWA" ? "manhwa" : t === "MANHUA" ? "manhua" : void 0;
function filterQuery(page, order, filter) {
  const params = [`page=${page}`];
  if (order === "NEWEST") params.push("sort=recently_added");
  const query = trimNonEmpty(filter.query);
  if (query !== void 0) params.push(`keyword=${urlEncode(query)}`);
  params.push(...filter.tags.map((t) => `genre%5B%5D=${urlEncode(t.id)}`));
  params.push(...filter.states.map(statusSlug).filter((s) => s !== void 0).map((s) => `status%5B%5D=${s}`));
  params.push(...filter.contentTypes.map(typeSlug).filter((s) => s !== void 0).map((s) => `type%5B%5D=${s}`));
  return params.join("&");
}
function buildChapters(rows, recentDates) {
  return uniqueBy([...rows].reverse(), (r) => r[0]).map(([url, label], index) => {
    const number = (label === void 0 ? null : text2.chapterNumber(label)) ?? text2.chapterNumberInUrl(url);
    return {
      url,
      name: label ?? `Chapter ${formatNumber(number)}`,
      number: number > 0 || index === 0 ? number : index + 1,
      volume: 0,
      uploadDate: recentDates.get(url) ?? 0
    };
  });
}
var x_bato_default = defineSource((ctx) => {
  function parseList(source, base) {
    const doc = html2.parse(source, base);
    const domain = ctx.domain();
    const cards = doc.select("article.mt-card");
    const list = [];
    for (const card of cards) {
      if (textOpt(card.first(".mt-type-badge"))?.toLowerCase() === "novel") continue;
      if (card.first("ul.mt-chap-list") !== null && card.first("ul.mt-chap-list li") === null) continue;
      const link = card.first("a.mt-card-title[href*='/manga/']");
      const url = urlPath(attrOpt(link, "href"));
      const title = textOpt(link);
      if (url === void 0 || title === void 0) continue;
      const cover = card.first("a.mt-card-cover img")?.imageSrc();
      list.push({
        url,
        title,
        publicUrl: toAbsoluteUrl(url, domain),
        coverUrl: cover === null || cover === void 0 ? null : toAbsoluteUrl(cover, domain)
      });
    }
    return { list, hadCards: cards.length > 0 };
  }
  return {
    // `title_az` returns nothing, so A–Z isn't offered.
    sortOrders: ["UPDATED", "NEWEST"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: CONTENT_TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      let page = Math.floor(offset / PAGE_SIZE) + 1;
      for (; ; ) {
        const url = `https://${ctx.domain()}/filter?${filterQuery(page, order, filter)}`;
        const { list, hadCards } = parseList(await http2.getText(url), url);
        if (list.length > 0 || !hadCards || page >= MAX_LIST_PAGES) return list;
        page += 1;
      }
    },
    async getDetails(manga) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(manga.url, domain);
      const doc = await fetchDoc(url);
      const recentDates = /* @__PURE__ */ new Map();
      const recent = [];
      const fallbackRows = [];
      for (const a of doc.select("#chapter-list li a")) {
        const path = urlPath(attrOpt(a, "href"));
        if (path === void 0) continue;
        recentDates.set(path, dates.parseRelativeEnglish(a.last("span")?.text()));
        recent.push(path);
        fallbackRows.push([path, attrOpt(a, "title")]);
      }
      const tags = [];
      for (const a of doc.select("a.mt-genre-chip[href*='/genre/']")) {
        const href = a.attr("href");
        const key = href.slice(href.lastIndexOf("/genre/") + "/genre/".length);
        const title2 = textOpt(a);
        if (key === "" || title2 === void 0) continue;
        tags.push({ id: key, title: title2 });
      }
      const uniqueTags = uniqueBy(tags, (t) => t.id);
      const title = textOpt(doc.first("h1.mt-comic-title"));
      const altRaw = textOpt(doc.first(".mt-comic-alt"));
      const alt = altRaw !== void 0 && altRaw !== title ? altRaw : void 0;
      const authors = doc.select("a[itemprop=author]").map(textOpt).filter((a) => a !== void 0 && a !== "Unknown");
      const coverRaw = doc.first(".mt-comic-poster img")?.imageSrc();
      const cover = coverRaw === null || coverRaw === void 0 ? void 0 : toAbsoluteUrl(coverRaw, domain);
      const status = textOpt(doc.first(".mt-status-tag"));
      const description = textOpt(doc.first(".mt-comic-synopsis p")) ?? textOpt(doc.first("#synopsisModal p"));
      let rows = [];
      const newest = recent[0];
      if (newest !== void 0) {
        const readerUrl = toAbsoluteUrl(newest, domain);
        const reader = await fetchDoc(readerUrl);
        for (const o of reader.select("#chapter-dropdown option")) {
          const path = urlPath(o.attr("value"));
          if (path !== void 0) rows.push([path, textOpt(o)]);
        }
      }
      if (rows.length === 0) rows = fallbackRows;
      const chapters = buildChapters(rows, recentDates);
      const adult = uniqueTags.some((t) => ADULT_GENRES.includes(t.id));
      return {
        url: manga.url,
        title: title ?? manga.title,
        altTitle: alt ?? manga.altTitle ?? null,
        publicUrl: toAbsoluteUrl(manga.url, domain),
        isNsfw: manga.isNsfw || adult,
        coverUrl: manga.coverUrl ?? cover ?? null,
        tags: uniqueTags,
        state: status === void 0 ? null : text2.stateFromLabel(status),
        author: authors.length === 0 ? null : authors.join(", "),
        chapters,
        description: description ?? null,
        largeCoverUrl: cover ?? null
      };
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = await fetchDoc(url);
      const urls = [];
      for (const i of doc.select(".chapter-images-container .page img[data-number]")) {
        if (!/^[+-]?\d+$/.test(i.attr("data-number"))) continue;
        const src = i.imageSrc();
        if (src !== null) urls.push(toAbsoluteUrl(src, domain));
      }
      return requirePages(urls, chapter.url, domain);
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}/filter`;
      const doc = await fetchDoc(url);
      const tags = [];
      for (const input of doc.select("input[name='genre[]']")) {
        const key = attrOpt(input, "value");
        if (key === void 0) continue;
        const label = doc.first(`label[for='${input.attr("id")}']`);
        tags.push({ id: key, title: attrOpt(label, "data-name") ?? textOpt(label) ?? key });
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: CONTENT_TYPES };
    }
  };
});
export {
  x_bato_default as default
};
