// src/engines/pornhwa/index.ts
import {
  dates,
  defineSource,
  errors,
  html as html2,
  http as http2,
  text as text2
} from "hondana";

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
function charCount(s) {
  let n = 0;
  for (const _ of s) n++;
  return n;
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
function slugAfter(href, prefix) {
  const at = href.indexOf(prefix);
  if (at < 0) return void 0;
  const rest = href.slice(at + prefix.length).replace(/^\/+|\/+$/g, "");
  return rest.split("/")[0];
}

// src/lib/dom.ts
import { html, http, text } from "hondana";
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/engines/pornhwa/index.ts
var TYPE_BROWSE = ["MANHWA", "MANGA"];
function typeBrowseSlug(t) {
  return t === "MANHWA" ? "manhwa" : t === "MANGA" ? "manga" : void 0;
}
function cleanTitle(raw) {
  return raw.startsWith("Comic ") ? raw.slice("Comic ".length) : raw;
}
function capitalizeWords(s) {
  let out = "";
  let wordStart = true;
  for (const c of s) {
    if (/[\p{L}\p{N}]/u.test(c)) {
      out += wordStart ? c.toUpperCase() : c.toLowerCase();
      wordStart = false;
    } else {
      out += c;
      wordStart = true;
    }
  }
  return out;
}
function largestDirectoryGroup(urls) {
  const dir = (u) => {
    const i = u.lastIndexOf("/");
    return i < 0 ? "" : u.slice(0, i);
  };
  const groups = [];
  for (const u of urls) {
    const d = dir(u);
    const existing = groups.find(([k]) => k === d);
    if (existing === void 0) groups.push([d, [u]]);
    else existing[1].push(u);
  }
  let best;
  for (const [, g] of groups) if (best === void 0 || best.length < g.length) best = g;
  return new Set(best ?? []);
}
function jsonLdSeries(doc) {
  for (const script of doc.select("script[type=application/ld+json]")) {
    try {
      const v = JSON.parse(script.data());
      if (typeof v === "object" && v !== null && !Array.isArray(v)) {
        const type = v["@type"];
        if (typeof type === "string" && type.endsWith("Series")) return v;
      }
    } catch {
    }
  }
  return void 0;
}
function chapterRow(a) {
  const href = a.attr("href");
  const spans = a.select("span");
  const label = spans.length > 0 ? spans[0].text() : a.text();
  const lower = label.toLowerCase();
  const isButton = lower.startsWith("first") || lower.startsWith("last") || lower.startsWith("read");
  return {
    number: Math.fround(text2.chapterNumberInUrl(href)),
    url: href,
    name: isButton ? void 0 : nonEmpty(label),
    date: spans.length > 1 ? spans[spans.length - 1].text() : void 0
  };
}
var index_default = defineSource((ctx) => {
  const params = ctx.params;
  const seriesPath = typeof params["seriesPath"] === "string" ? params["seriesPath"] : "/read/";
  const pageSize = typeof params["pageSize"] === "number" ? params["pageSize"] : 40;
  const listPath = typeof params["listPath"] === "string" ? params["listPath"] : "/lists";
  const queryPaging = params["pageStyle"] === "query";
  const genreBrowse = params["genreBrowse"] === true;
  const typeBrowse = params["typeBrowse"] === true;
  function parseList(source, base) {
    const doc = html2.parse(source, base);
    const order = [];
    const titles = /* @__PURE__ */ new Map();
    const covers = /* @__PURE__ */ new Map();
    for (const a of doc.select(`a[href*='${seriesPath}']`)) {
      const href = nonEmpty(a.attr("href"));
      if (href === void 0) continue;
      const slug = slugAfter(href, seriesPath);
      if (slug === void 0 || slug === "" || href.includes("/chapter-")) continue;
      if (!titles.has(href) && !covers.has(href)) order.push(href);
      const img = a.first("img");
      if (img !== null) {
        const src = img.imageSrc();
        if (src !== null) covers.set(href, src);
        const alt = nonEmpty(img.attr("alt"));
        if (alt !== void 0 && !titles.has(href)) titles.set(href, alt);
      }
      const attr = nonEmpty(a.attr("title"));
      if (attr !== void 0) {
        titles.set(href, cleanTitle(attr));
      } else {
        const t = nonEmpty(a.text());
        if (t !== void 0 && charCount(t) > 1 && !titles.has(href)) titles.set(href, t);
      }
    }
    const out = [];
    for (const href of order) {
      const title = titles.get(href);
      if (title === void 0 || title === "") continue;
      const cover = covers.get(href);
      out.push({ url: href, title, isNsfw: true, coverUrl: cover === void 0 ? null : ctx.absoluteUrl(cover) });
    }
    return out;
  }
  return {
    sortOrders: ["UPDATED"],
    filterCapabilities: {
      isSearchSupported: true,
      // Only .pro browses by type; neither site has a genre index.
      availableContentTypes: typeBrowse ? TYPE_BROWSE : []
    },
    listPageSize: pageSize,
    async getList(offset, _order, filter) {
      const page = Math.floor(offset / pageSize) + 1;
      const query = filter.query?.trim();
      let base;
      const tag = filter.tags[0];
      let kind;
      if (typeBrowse) {
        for (const t of filter.contentTypes) {
          kind = typeBrowseSlug(t);
          if (kind !== void 0) break;
        }
      }
      if (query) base = `/search/${urlEncode(query)}`;
      else if (tag !== void 0 && genreBrowse) base = `/genre/${tag.id}`;
      else if (kind !== void 0) base = `/type/${kind}/`;
      else base = listPath;
      const suffix = page > 1 ? queryPaging ? `?page=${page}` : `/${page}` : "";
      const url = `https://${ctx.domain()}${base}${suffix}`;
      const body = await http2.getText(url);
      return parseList(body, url);
    },
    async getDetails(manga) {
      const url = ctx.absoluteUrl(manga.url);
      const doc = await http2.getHtml(url);
      const series = jsonLdSeries(doc);
      const seen = /* @__PURE__ */ new Set();
      const rows = [];
      for (const a of doc.select("a[href*='/chapter-']")) {
        const href = nonEmpty(a.attr("href"));
        if (href === void 0 || seen.has(href)) continue;
        seen.add(href);
        rows.push(chapterRow(a));
      }
      rows.sort((a, b) => a.number - b.number);
      const chapters = rows.map((row, i) => ({
        url: row.url,
        name: row.name ?? `Chapter ${formatNumber(row.number)}`,
        number: row.number > 0 ? row.number : i + 1,
        uploadDate: dates.parseRelativeEnglish(row.date)
      }));
      const found = [];
      for (const a of doc.select("a[href*='/genre/']")) {
        const key = slugAfter(a.attr("href"), "/genre/");
        if (key === void 0 || key === "") continue;
        found.push({ id: key, title: nonEmpty(a.text()) ?? capitalizeWords(key) });
      }
      const seriesStr = (key) => {
        const v = series?.[key];
        return typeof v === "string" ? v : void 0;
      };
      return {
        url: manga.url,
        title: seriesStr("name") ?? manga.title,
        isNsfw: true,
        coverUrl: seriesStr("image") ?? doc.meta("og:image") ?? manga.coverUrl,
        tags: uniqueBy([...manga.tags, ...found], (t) => t.id),
        state: null,
        chapters,
        description: seriesStr("description") ?? doc.meta("og:description")
      };
    },
    async getPages(chapter) {
      const url = ctx.absoluteUrl(chapter.url);
      const doc = await fetchDoc(url);
      let imgs = doc.select("img.chapter-img");
      if (imgs.length === 0) imgs = doc.select("img[data-src]");
      const seen = /* @__PURE__ */ new Set();
      const urls = [];
      for (const img of imgs) {
        const raw = img.imageSrc();
        if (raw === null) continue;
        const src = ctx.absoluteUrl(raw);
        if (src.startsWith("http") && !seen.has(src)) {
          seen.add(src);
          urls.push(src);
        }
      }
      const group = largestDirectoryGroup(urls);
      if (group.size === 0) throw errors.parse(`No images for ${url}`);
      return urls.filter((u) => group.has(u)).map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      return { availableTags: [], availableContentTypes: typeBrowse ? TYPE_BROWSE : [] };
    }
  };
});
export {
  index_default as default
};
