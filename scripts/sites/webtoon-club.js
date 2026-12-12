// src/sites/webtoon-club.ts
import {
  dates,
  defineSource,
  errors as errors2,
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
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}

// src/lib/chapters.ts
import { errors } from "hondana";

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
var FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
function parseF64(s) {
  return FLOAT.test(s) ? Number(s) : void 0;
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

// src/sites/webtoon-club.ts
var PAGE_SIZE = 24;
var STATES = ["ONGOING", "FINISHED", "PAUSED"];
var TYPES = ["MANHWA", "MANGA", "MANHUA"];
var statusKey = (s) => s === "ONGOING" ? "ongoing" : s === "FINISHED" ? "completed" : s === "PAUSED" ? "hiatus" : void 0;
var typeKey = (t) => t === "MANHWA" ? "manhwa" : t === "MANGA" ? "manga" : t === "MANHUA" ? "manhua" : void 0;
var PAGE_ENTRY = /"filename":"([^"]+)"[^{}]*?"sortOrder":(\d+)/g;
var COMIC_ID = /comicId\\?":(\d+)/;
function flightPages(source) {
  const flight = source.split('\\"').join('"');
  const byOrder = /* @__PURE__ */ new Map();
  for (const m of flight.matchAll(PAGE_ENTRY)) {
    const order = Number(m[2]);
    if (!Number.isSafeInteger(order)) continue;
    if (!byOrder.has(order)) byOrder.set(order, m[1]);
  }
  return [...byOrder.keys()].sort((a, b) => a - b).map((k) => byOrder.get(k));
}
function longest(texts) {
  let best;
  for (const t of texts) {
    if (best === void 0 || [...best].length < [...t].length) best = t;
  }
  return best;
}
var webtoon_club_default = defineSource((ctx) => {
  function listUrl(offset, order, filter) {
    let url = `https://${ctx.domain()}`;
    const text0 = filter.query === void 0 || filter.query === null ? "" : trimSpaces(filter.query);
    const tag = filter.tags[0];
    if (text0 !== "") {
      url += `/search?q=${urlEncode(text0)}&view=grid`;
      if (order === "NEWEST") url += "&sort=newest";
      else if (order === "POPULARITY") url += "&sort=popular";
    } else if (tag !== void 0 && order === "NEWEST" && filter.states.length === 0) {
      url += `/genre/${tag.id}?sort=new`;
      const t = filter.contentTypes.map(typeKey).find((x) => x !== void 0);
      if (t !== void 0) url += `&type=${t}`;
    } else {
      const sort = order === "NEWEST" ? "newest" : order === "POPULARITY" ? "popular" : order === "RATING" ? "rating" : "latest";
      url += `/webtoons?sort=${sort}`;
      if (tag !== void 0) url += `&genre=${urlEncode(tag.id)}`;
      const status = filter.states.map(statusKey).find((x) => x !== void 0);
      if (status !== void 0) url += `&status=${status}`;
      const t = filter.contentTypes.map(typeKey).find((x) => x !== void 0);
      if (t !== void 0) url += `&type=${t}`;
    }
    return url + `${url.includes("?") ? "&" : "?"}page=${Math.floor(offset / PAGE_SIZE) + 1}`;
  }
  function parseList(source, base) {
    const doc = html2.parse(source, base);
    const domain = ctx.domain();
    const items = [];
    for (const a of doc.select("a[href^=/webtoon/]")) {
      const href = attrOpt(a, "href");
      if (href === void 0) continue;
      if (href.split("/").filter((s) => s !== "").length !== 2) continue;
      const img = a.first("img") ?? (a.children().length === 0 ? a.parent()?.first("img") ?? null : null);
      if (img === null) continue;
      const title = trimSpaces(attrOpt(img, "alt") ?? a.attr("aria-label"));
      if (title === "") continue;
      const cover = img.imageSrc();
      items.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        isNsfw: img.hasAttr("data-nsfw"),
        coverUrl: cover === null ? null : toAbsoluteUrl(cover, domain)
      });
    }
    return uniqueBy(items, (m) => m.url);
  }
  function genreTags(doc) {
    const tags = [];
    for (const a of doc.select("a[href^=/genre/]")) {
      const key = text2.lastPathSegment(a.attr("href"));
      const name = textOpt(a.first("span > span")) ?? textOpt(a);
      if (name === void 0 || key === "") continue;
      tags.push({ id: key, title: name });
    }
    return tags;
  }
  async function chapters(comicId, mangaUrl) {
    const domain = ctx.domain();
    const root = await http2.getJson(`https://${domain}/api/comics/${comicId}/chapters`, {
      Referer: toAbsoluteUrl(mangaUrl, domain)
    });
    const list = get(root, "chapters");
    const rows = uniqueBy(Array.isArray(list) ? list : [], (r) => intOf(r, "id"));
    const out = [];
    for (const row of rows) {
      const id = intOf(row, "id");
      const slug = strOf(row, "slug");
      if (id === void 0 || slug === void 0 || slug === "") continue;
      const numField = strOf(row, "chapterNumber");
      const parsed = numField === void 0 ? void 0 : parseF64(numField);
      const rawNum = get(row, "chapterNumber");
      const number = Math.fround(parsed ?? (typeof rawNum === "number" ? rawNum : 0));
      const rawTitle = strOf(row, "title");
      const title = rawTitle === void 0 ? "" : trimSpaces(rawTitle);
      const date = strOf(row, "date");
      out.push({
        id: `webtoonclub-${id}`,
        url: `${mangaUrl}/${slug}`,
        name: `Chapter ${formatNumber(number)}` + (title !== "" ? ` \u2013 ${title}` : ""),
        number,
        uploadDate: date === void 0 ? 0 : dates.parseIsoStrict(date, true)
      });
    }
    out.sort((a, b) => cmp(a.number ?? 0, b.number ?? 0));
    return out;
  }
  return {
    // The site's A–Z link (`sort=title`) returns the default order.
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "RATING"],
    filterCapabilities: { isSearchSupported: true, availableStates: STATES, availableContentTypes: TYPES },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const url = listUrl(offset, order, filter);
      return parseList(await http2.getText(url), url);
    },
    async getDetails(manga) {
      const domain = ctx.domain();
      const source = await http2.getText(toAbsoluteUrl(manga.url, domain));
      const doc = html2.parse(source, `https://${domain}/`);
      const fields = /* @__PURE__ */ new Map();
      for (const row of doc.select("dl > div")) {
        const key = textOpt(row.first("dt"));
        const value = textOpt(row.first("dd"));
        if (key !== void 0 && value !== void 0) fields.set(key.toLowerCase(), value);
      }
      const paragraphs = doc.select("p").filter((p) => (p.parent()?.tag ?? "") !== "header").map((p) => p.text());
      const longestParagraph = longest(paragraphs);
      const description = longestParagraph !== void 0 && [...longestParagraph].length > 60 ? longestParagraph : void 0;
      const cover = doc.first("img[data-cover]");
      const coverSrc = cover?.imageSrc();
      const status = fields.get("status");
      const details = {
        url: manga.url,
        title: textOpt(doc.first("h1")) ?? manga.title,
        altTitle: fields.get("original title") ?? manga.altTitle ?? null,
        isNsfw: cover === null ? manga.isNsfw : cover.hasAttr("data-nsfw"),
        coverUrl: (coverSrc === null || coverSrc === void 0 ? void 0 : toAbsoluteUrl(coverSrc, domain)) ?? manga.coverUrl ?? null,
        tags: uniqueBy(genreTags(doc), (t) => t.id),
        state: status === void 0 ? null : text2.stateFromLabel(status),
        author: fields.get("author") ?? null,
        description: description ?? manga.description ?? null
      };
      const comicId = COMIC_ID.exec(source)?.[1];
      if (comicId === void 0) throw errors2.parse(`WebtoonClub: no comic id on ${manga.publicUrl}`);
      details.chapters = await chapters(comicId, manga.url);
      return details;
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const source = await http2.getText(toAbsoluteUrl(chapter.url, domain));
      let urls = flightPages(source).map((f) => `https://${domain}/uploads/${f}`);
      if (urls.length === 0) {
        const doc = html2.parse(source, `https://${domain}/`);
        urls = doc.select("img[src*=/uploads/chapters/]").map((i) => i.imageSrc()).filter((s) => s !== null).map((s) => toAbsoluteUrl(s, domain));
      }
      return requirePages(urls, chapter.url, domain);
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}/genres`;
      const doc = await fetchDoc(url);
      return {
        availableTags: uniqueBy(genreTags(doc), (t) => t.id),
        availableStates: STATES,
        availableContentTypes: TYPES
      };
    }
  };
});
export {
  webtoon_club_default as default
};
