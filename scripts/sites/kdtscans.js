// src/sites/kdtscans.ts
import {
  dates,
  defineSource,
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
function numOf(v, key) {
  const x = get(v, key);
  return typeof x === "number" ? x : void 0;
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
function capitalizeFirst(s) {
  const cs = Array.from(s);
  return cs.length === 0 ? "" : cs[0].toUpperCase() + cs.slice(1).join("");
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
function queryItemEncode(s) {
  try {
    return encodeURIComponent(s).replace(/%(?:24|2C|2F|3A|3B|3F|40)/g, (m) => String.fromCharCode(parseInt(m.slice(1), 16)));
  } catch {
    return encodeWith(s, (c) => /[A-Za-z0-9\-._~!$'()*,;:@/?]/.test(c));
  }
}
function toAbsoluteUrl(path, host) {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

// src/sites/kdtscans.ts
var PAGE_SIZE = 24;
var ADULT_GENRES = ["adult", "erotica", "mature", "smut", "hentai"];
var STATES = ["ONGOING", "FINISHED"];
function queryValue(s) {
  return queryItemEncode(s).replace(/%2B/g, "+");
}
function flightPayload(page) {
  let out = "";
  for (const c of page.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)) {
    try {
      out += JSON.parse(`"${c[1]}"`);
    } catch {
    }
  }
  return out;
}
function jsonArray(key, payload) {
  const at = payload.indexOf(key);
  if (at < 0) return null;
  const start = at + key.length;
  if (payload[start] !== "[") return null;
  const array = balancedSlice(payload, start, ['"']);
  if (array === void 0) return null;
  try {
    const rows = JSON.parse(array);
    if (Array.isArray(rows) && rows.every((r) => typeof r === "object" && r !== null && !Array.isArray(r))) {
      return rows;
    }
  } catch {
  }
  return null;
}
function numberText(row) {
  const v = row["chapter_no"];
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "1" : "0";
  return null;
}
var kdtscans_default = defineSource((ctx) => {
  function listUrl(offset, filter) {
    const items = [];
    const q = filter.query === null || filter.query === void 0 ? "" : trimSpaces(filter.query);
    if (q !== "") items.push(["q", q]);
    const tag = filter.tags[0];
    if (tag) items.push(["genre", tag.id]);
    if (filter.states[0] === "ONGOING") items.push(["status", "ongoing"]);
    else if (filter.states[0] === "FINISHED") items.push(["status", "completed"]);
    const page = Math.floor(offset / PAGE_SIZE) + 1;
    if (page > 1) items.push(["page", String(page)]);
    let url = `https://${ctx.domain()}/search/`;
    if (items.length > 0) url += "?" + items.map(([k, v]) => `${k}=${queryValue(v)}`).join("&");
    return url;
  }
  return {
    sortOrders: ["UPDATED"],
    filterCapabilities: { isSearchSupported: true, isSearchWithFiltersSupported: true, availableStates: STATES },
    listPageSize: PAGE_SIZE,
    async getList(offset, _order, filter) {
      const url = listUrl(offset, filter);
      const doc = await http2.getHtml(url);
      const domain = ctx.domain();
      const items = [];
      for (const a of doc.select("a.block[href^=/series/]")) {
        const href = attrOpt(a, "href");
        if (href === void 0) continue;
        const h = a.first("h3");
        const title = h ? attrOpt(h, "title") ?? textOpt(h) : void 0;
        if (title === void 0) continue;
        const src = a.first("img");
        const cover = src ? attrOpt(src, "src") : void 0;
        items.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          isNsfw: href.includes("-r18"),
          coverUrl: cover === void 0 ? null : toAbsoluteUrl(cover, domain)
        });
      }
      return uniqueBy(items, (m) => m.url);
    },
    async getDetails(manga) {
      const pageUrl = toAbsoluteUrl(manga.url, ctx.domain());
      const body = (await http2.get(pageUrl)).text();
      const doc = html2.parse(body, pageUrl);
      const flight = flightPayload(body);
      const tags = [];
      for (const a of doc.select("a[href^=/search/?genre=]")) {
        const parts = a.attr("href").split("genre=");
        const key = parts[parts.length - 1] ?? "";
        const name = textOpt(a);
        if (name === void 0 || key === "") continue;
        tags.push({ id: key, title: name });
      }
      const uniqueTags = uniqueBy(tags, (t) => t.id);
      const dt = doc.select("dt").find((d) => d.text().toLowerCase() === "status");
      const statusText = dt?.nextSibling()?.text() ?? null;
      const seriesPath = manga.url.endsWith("/") ? manga.url : `${manga.url}/`;
      const rows = (jsonArray('"chapters":', flight) ?? []).map((r, i) => ({ r, i }));
      rows.sort((a, b) => (numOf(a.r, "sort_key") ?? 0) - (numOf(b.r, "sort_key") ?? 0) || a.i - b.i);
      const seen = /* @__PURE__ */ new Set();
      const chapters = [];
      rows.forEach(({ r: row }, index) => {
        const slug = strOf(row, "slug");
        if (!slug) return;
        if (seen.has(slug)) return;
        seen.add(slug);
        const nt = numberText(row);
        let name = nt === null ? `Chapter ${index + 1}` : `Chapter ${nt}`;
        const subtitle = trimSpaces(strOf(row, "subtitle") ?? "");
        if (subtitle !== "") name += `: ${subtitle}`;
        const sortKey = numOf(row, "sort_key");
        const timeAgo = strOf(row, "time_ago");
        chapters.push({
          url: `${seriesPath}${slug}/`,
          name,
          number: (nt === null ? void 0 : parseF32(nt)) ?? (sortKey === void 0 ? void 0 : Math.fround(sortKey)) ?? index + 1,
          volume: 0,
          // "7 months": approximate by nature.
          uploadDate: timeAgo === void 0 ? 0 : dates.parseRelative(`${timeAgo} ago`)
        });
      });
      const isAdult = uniqueTags.some((t) => ADULT_GENRES.includes(t.id));
      const og = doc.first("meta[property=og:description]");
      return {
        url: manga.url,
        title: textOpt(doc.first("h1")) ?? manga.title,
        isNsfw: manga.isNsfw || isAdult,
        tags: uniqueTags,
        state: statusText === null ? null : text2.stateFromLabel(statusText),
        author: null,
        chapters,
        description: og ? attrOpt(og, "content") : null
      };
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const body = (await http2.get(toAbsoluteUrl(chapter.url, domain))).text();
      const rows = jsonArray('"pages":', flightPayload(body)) ?? [];
      const urls = [];
      for (const r of rows) {
        const u = strOf(r, "url");
        if (u) urls.push(toAbsoluteUrl(u, domain));
      }
      return uniqueBy(urls, (u) => u).map((url) => ({ url }));
    },
    async getFilterOptions() {
      const doc = await http2.getHtml(`https://${ctx.domain()}/search/`);
      const seen = /* @__PURE__ */ new Set();
      const tags = [];
      for (const option of doc.select("option[value]")) {
        const key = option.attr("value");
        if (key === "" || key === "completed" || seen.has(key)) continue;
        seen.add(key);
        const name = option.text().replace(/\s*\(\d+\)$/, "");
        if (name === "") continue;
        tags.push({ id: key, title: capitalizeFirst(name) });
      }
      return { availableTags: tags, availableStates: STATES };
    }
  };
});
export {
  kdtscans_default as default
};
