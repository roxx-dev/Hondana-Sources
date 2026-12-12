// src/sites/like-manga.ts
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
function idKey(n) {
  return n !== void 0 && Number.isSafeInteger(n) && n >= 0 ? n : void 0;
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
async function joinAll(promises) {
  return (await settleAll(promises)).map(unwrap);
}
async function chunked(tasks, limit) {
  const out = [];
  const step = Math.max(1, limit);
  for (let i = 0; i < tasks.length; i += step) {
    out.push(...await joinAll(tasks.slice(i, i + step).map((t) => t())));
  }
  return out;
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
      for (const b of crypto2.utf8Encode(ch)) bytes.push(b);
      i += ch.length;
    }
  }
  return crypto2.utf8Decode(Uint8Array.from(bytes));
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
function nonEmpty(s) {
  return s === void 0 || s === null || s === "" ? void 0 : s;
}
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
function parseF32(s) {
  return FLOAT.test(s) ? Math.fround(Number(s)) : void 0;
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

// src/sites/like-manga.ts
var PAGE_SIZE = 24;
var CHAPTER_BATCH = 50;
var ADULT_GENRES = ["smut", "adult", "hentai", "mature", "ecchi", "yaoi", "yuri"];
var isAnime = (url) => url.startsWith("/manga/anime-");
var like_manga_default = defineSource((ctx) => {
  const api = () => `https://${ctx.domain()}/wp-json`;
  function mangaOf(url, title, cover, rating, domain) {
    return {
      url,
      title,
      publicUrl: toAbsoluteUrl(url, domain),
      rating,
      coverUrl: cover === void 0 ? null : toAbsoluteUrl(cover, domain)
    };
  }
  async function advancedFilter(page, order, filter) {
    const sort = order === "UPDATED" ? "updated" : order === "RATING" ? "rating" : order === "NEWEST" ? "new" : order === "NEWEST_ASC" ? "old" : order === "ALPHABETICAL" ? "title" : order === "ALPHABETICAL_DESC" ? "title_desc" : "views";
    const query = [`sort=${sort}`];
    const q = trimNonEmpty(filter.query);
    if (q !== void 0) query.push(`q=${urlEncode(q)}`);
    query.push(...filter.tags.map((t) => `genre%5B%5D=${urlEncode(t.id)}`));
    query.push(...filter.tagsExclude.map((t) => `genre_ex%5B%5D=${urlEncode(t.id)}`));
    const pagePath = page > 1 ? `page/${page}/` : "";
    const domain = ctx.domain();
    const url = `https://${domain}/advanced-filter/${pagePath}?${query.join("&")}`;
    let source;
    try {
      source = await http2.getText(url);
    } catch (e) {
      if (errors2.httpStatus(e) === 404 && page > 1) return [];
      throw e;
    }
    const doc = html2.parse(source, url);
    const out = [];
    for (const card of doc.select("div.manga-item-details")) {
      const a = card.first("h2 a");
      const path = urlPath(attrOpt(a, "href"));
      const title = textOpt(a);
      if (path === void 0 || title === void 0) continue;
      const cover = card.first("img")?.imageSrc() ?? void 0;
      const m = mangaOf(path, title, cover, -1, domain);
      if (!isAnime(m.url)) out.push(m);
    }
    return out;
  }
  return {
    sortOrders: ["POPULARITY", "UPDATED", "RATING", "NEWEST", "NEWEST_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    // The advanced filter's status field matches nothing but "ongoing", so it isn't offered.
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const filtered = filter.tags.length > 0 || filter.tagsExclude.length > 0;
      const plainOrder = order === "POPULARITY" || order === "UPDATED";
      const query = trimNonEmpty(filter.query);
      if (filtered || query === void 0 && !plainOrder) return advancedFilter(page, order, filter);
      if (query !== void 0) {
        if (page !== 1) return [];
        const json = await http2.getJson(`${api()}/initlise/v1/search?term=${urlEncode(query)}`);
        const domain2 = ctx.domain();
        const out2 = [];
        for (const hit of Array.isArray(json) ? json : []) {
          if (strOf(hit, "post_type") !== "manga") continue;
          const path = urlPath(strOf(hit, "url"));
          const rawTitle = strOf(hit, "title");
          const title = nonEmpty(rawTitle === void 0 ? void 0 : text2.stripHtml(rawTitle));
          if (path === void 0 || title === void 0) continue;
          const m = mangaOf(path, title, strOf(hit, "thumb"), -1, domain2);
          if (!isAnime(m.url)) out2.push(m);
        }
        return out2;
      }
      const listing = order === "UPDATED" ? "recently-updated" : "manga-ranking";
      const domain = ctx.domain();
      let url = `https://${domain}/${listing}/`;
      if (page > 1) url += `page/${page}/`;
      const doc = await fetchDoc(url);
      const out = [];
      for (const card of doc.select("div.manga-item-grid")) {
        const a = card.first("h2 a");
        const path = urlPath(attrOpt(a, "href"));
        const title = textOpt(a);
        if (path === void 0 || title === void 0) continue;
        const statText = textOpt(card.first(".manga-stats-bar span"))?.trim();
        const stars = statText === void 0 ? void 0 : parseF32(statText);
        const cover = card.first("img")?.imageSrc() ?? void 0;
        const m = mangaOf(path, title, cover, stars === void 0 ? -1 : Math.fround(stars / 5), domain);
        if (!isAnime(m.url)) out.push(m);
      }
      return out;
    },
    async getFilterOptions() {
      const root = await http2.getJson(`${api()}/wp/v2/genre?per_page=100&_fields=slug,name`);
      const tags = [];
      for (const g of Array.isArray(root) ? root : []) {
        const slug = strOf(g, "slug");
        if (slug === void 0 || slug === "") continue;
        if (slug === "anime") continue;
        const rawName = strOf(g, "name");
        const name = nonEmpty(rawName === void 0 ? void 0 : text2.stripHtml(rawName));
        if (name === void 0) continue;
        tags.push({ id: slug, title: name });
      }
      return { availableTags: tags };
    },
    async getDetails(manga) {
      const base = api();
      const segments = manga.url.split("/").filter((s) => s !== "");
      const slug = segments[segments.length - 1] ?? "";
      const posts = await http2.getJson(`${base}/wp/v2/manga?slug=${slug}&_fields=id,title,content,class_list`);
      const post = Array.isArray(posts) ? posts[0] : void 0;
      const id = post === void 0 ? void 0 : intOf(post, "id");
      if (post === void 0 || id === void 0) throw errors2.notFound(manga.publicUrl);
      const classes = get(post, "class_list");
      const classList = Array.isArray(classes) && classes.every((c) => typeof c === "string") ? classes : [];
      const genreSlugs = classList.filter((c) => c.startsWith("genre-")).map((c) => c.slice("genre-".length));
      const tags = uniqueBy(
        genreSlugs.map((s) => ({ id: s, title: text2.titleCase(s.replace(/-/g, " ")) })),
        (t) => t.id
      );
      const rendered = (key) => {
        const r = strOf(get(post, key), "rendered");
        return nonEmpty(r === void 0 ? void 0 : text2.stripHtml(r));
      };
      const description = rendered("content");
      const title = rendered("title");
      const pageUrl = (page) => `${base}/initmanga/v1/chapters?manga_id=${id}&per_page=${CHAPTER_BATCH}&paged=${page}`;
      const first = await http2.getJson(pageUrl(1));
      const itemsOf = (root) => {
        const items = get(root, "items");
        return Array.isArray(items) ? items : [];
      };
      const entries = [...itemsOf(first)];
      const totalPages = Math.min(intOf(first, "total_pages") ?? 1, 100);
      const fetches = [];
      for (let p = 2; p <= totalPages; p++) fetches.push(() => http2.getJson(pageUrl(p)));
      for (const root of await chunked(fetches, PAGE_FETCH_LIMIT)) entries.push(...itemsOf(root));
      const chapters = [];
      for (const e of entries) {
        if ((strOf(e, "lock_type") ?? "none") !== "none") continue;
        const chapterSlug = strOf(e, "slug");
        if (chapterSlug === void 0 || chapterSlug === "") continue;
        const prefix = manga.url.endsWith("/") ? manga.url : `${manga.url}/`;
        const number = Math.fround(typeof get(e, "number") === "number" ? get(e, "number") : 0);
        const rawName = strOf(e, "title")?.trim();
        const created = strOf(e, "created_at");
        chapters.push({
          id: idKey(intOf(e, "id")),
          url: `${prefix}${chapterSlug}/`,
          name: `Chapter ${formatNumber(number)}` + (rawName !== void 0 && rawName !== "" ? ` \u2013 ${rawName}` : ""),
          number,
          volume: 0,
          uploadDate: created === void 0 ? 0 : dates.parse("yyyy-MM-dd", [...created].slice(0, 10).join(""))
        });
      }
      chapters.sort((a, b) => cmp(a.number ?? 0, b.number ?? 0));
      const adult = genreSlugs.some((g) => ADULT_GENRES.includes(g));
      return {
        url: manga.url,
        title: title ?? manga.title,
        isNsfw: manga.isNsfw || adult,
        tags,
        chapters,
        description: description ?? manga.description ?? null
      };
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = await fetchDoc(url);
      const pages = [];
      for (const img of doc.select("#chapter-content img")) {
        const src = attrOpt(img, "data-original-src") ?? img.imageSrc();
        if (src === null || src === void 0) continue;
        const abs = toAbsoluteUrl(src, domain);
        if (abs.startsWith("data:")) continue;
        pages.push(abs);
      }
      const unique = pages.map((p) => ({ url: p }));
      if (unique.length === 0) return requirePages([], chapter.url, domain);
      return unique;
    }
  };
});
export {
  like_manga_default as default
};
