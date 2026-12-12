// src/sites/hentai-nexus.ts
import {
  crypto as crypto2,
  dates,
  defineSource,
  errors as errors2,
  http as http3,
  text as text3
} from "hondana";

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
function capitalized(s) {
  let out = "";
  let prev;
  for (const c of s) {
    const startsWord = prev === void 0 || !(/\p{L}/u.test(prev) || prev === "'" || prev === "\u2019");
    out += startsWord ? c.toUpperCase() : c.toLowerCase();
    prev = c;
  }
  return out;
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
function percentDecodeStrict(s) {
  const bytes = [];
  const units = Array.from(s);
  for (let i = 0; i < units.length; i++) {
    const c = units[i];
    if (c === "%") {
      const hex = (units[i + 1] ?? "") + (units[i + 2] ?? "");
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else {
      bytes.push(...utf8Bytes(c));
    }
  }
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i];
    let need = 0;
    let cp = 0;
    if (b < 128) {
      cp = b;
    } else if (b >= 194 && b < 224) {
      need = 1;
      cp = b & 31;
    } else if (b >= 224 && b < 240) {
      need = 2;
      cp = b & 15;
    } else if (b >= 240 && b < 245) {
      need = 3;
      cp = b & 7;
    } else {
      return null;
    }
    for (let k = 1; k <= need; k++) {
      const n = bytes[i + k];
      if (n === void 0 || (n & 192) !== 128) return null;
      cp = cp << 6 | n & 63;
    }
    if (need === 2 && cp < 2048 || need === 3 && (cp < 65536 || cp > 1114111) || cp >= 55296 && cp < 57344) {
      return null;
    }
    out += String.fromCodePoint(cp);
    i += need + 1;
  }
  return out;
}
function toAbsoluteUrl(path, host) {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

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
function tag(id, title) {
  return { id, title };
}
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/lib/gallery.ts
import {
  errors,
  html as html2,
  http as http2,
  text as text2
} from "hondana";
var SELECT_URL_CHAPTER = "#cover a, .cover a, .left_cover a, .g_thumb a, .gallery_left a, .gt_left a";
function cleanTitle(raw) {
  return raw.replace(/\[[^\]]+\]|\([^)]+\)/g, "").replace(/\s+/g, " ").trim();
}
function pageCount(label) {
  const MAX_PAGES = 5e3;
  const m = /[0-9][0-9,]*/.exec(label);
  if (m === null) return void 0;
  const digits = m[0].replace(/,/g, "");
  const n = Number(digits);
  return Math.min(n, MAX_PAGES);
}
function pagePaths(chapterUrl, total) {
  const segments = chapterUrl.replace(/^\/+|\/+$/g, "").split("/");
  const base = segments.slice(0, segments.length - 1).join("/");
  const out = [];
  for (let n = 1; n <= total; n++) out.push(`/${base}/${n}/`);
  return out;
}
function galleryAdults(ctx, cfg, pageSize) {
  function parseList(source, base) {
    const doc = html2.parse(source, base);
    const domain = ctx.domain();
    const out = [];
    for (const div of doc.select(cfg.selectGallery)) {
      const href = attrOpt(div.first(cfg.selectGalleryLink), "href");
      if (href === void 0) continue;
      const title = cleanTitle(
        div.select(cfg.selectGalleryTitle).map((e) => e.text()).join(" ")
      );
      if (title === "") continue;
      const img = div.first("img")?.imageSrc();
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        isNsfw: true,
        coverUrl: img == null ? null : toAbsoluteUrl(img, domain)
      });
    }
    return out;
  }
  async function list(offset, filter) {
    const page = Math.floor(offset / pageSize) + 1;
    let url = `https://${ctx.domain()}`;
    const query = filter.query?.trim() ?? "";
    const firstTag = filter.tags[0];
    if (query !== "") url += `/search/?q=${urlEncode(query)}&`;
    else if (firstTag !== void 0) url += `/tag/${firstTag.id}/?`;
    else url += "/?";
    url += `page=${page}`;
    return parseList(await http2.getText(url), url);
  }
  async function details(manga) {
    const url = toAbsoluteUrl(manga.url, ctx.domain());
    const doc = await http2.getHtml(url);
    const readerUrl = attrOpt(doc.first(SELECT_URL_CHAPTER), "href") ?? manga.url;
    const tags = [];
    for (const a of doc.first(cfg.selectTag)?.select("a") ?? []) {
      const key = text2.lastPathSegment(a.attr("href"));
      const name = ownTextOpt(a) ?? a.text();
      if (key === "" || name === "") continue;
      tags.push(tag(key, text2.titleCase(name)));
    }
    const chapter = { id: manga.url, url: readerUrl, name: manga.title, number: 1, volume: 0, uploadDate: 0 };
    const rawTitle = textOpt(doc.first(cfg.selectTitle));
    return {
      url: manga.url,
      title: rawTitle === void 0 ? manga.title : cleanTitle(rawTitle),
      isNsfw: true,
      tags: uniqueBy(tags, (t) => t.id),
      author: ownTextOpt(doc.first(cfg.selectAuthor)),
      chapters: [chapter]
    };
  }
  async function pages(chapter) {
    const url = toAbsoluteUrl(chapter.url, ctx.domain());
    const doc = await http2.getHtml(url);
    const label = textOpt(doc.first(cfg.selectTotalPage));
    const total = label === void 0 ? void 0 : pageCount(label);
    if (total === void 0 || total <= 0) throw errors.parse(`No page count for ${url}`);
    return pagePaths(chapter.url, total).map((p) => ({ url: p }));
  }
  async function pageUrl(page) {
    const domain = ctx.domain();
    const doc = await http2.getHtml(toAbsoluteUrl(page.url, domain));
    const img = doc.byId("gimg")?.imageSrc();
    if (img == null) throw errors.parse(`No image on ${page.url}`);
    return toAbsoluteUrl(img, domain);
  }
  async function filterOptions() {
    const tags = [];
    for (let page = 1; page <= 3; page++) {
      let doc;
      try {
        doc = await http2.getHtml(`https://${ctx.domain()}/tags/popular/?page=${page}`);
      } catch {
        break;
      }
      for (const a of doc.first(".tags_page ul.tags li")?.select("a") ?? []) {
        const key = text2.lastPathSegment(a.attr("href"));
        const name = ownTextOpt(a) ?? a.text();
        if (key === "" || name === "") continue;
        tags.push(tag(key, text2.titleCase(name)));
      }
    }
    return { availableTags: uniqueBy(tags, (t) => t.id) };
  }
  return { parseList, list, details, pages, pageUrl, filterOptions };
}

// src/sites/hentai-nexus.ts
var PAGE_SIZE = 30;
var CONFIG = {
  selectGallery: "div.container div.columns div.column",
  selectGalleryLink: "a",
  selectGalleryTitle: ".card-header",
  selectTitle: ".title",
  selectTag: "tr:contains(Tags) td:nth-child(2)",
  selectAuthor: "tr:contains(Artist) td:nth-child(2) a",
  selectTotalPage: ".section div.container:nth-child(2) > div.box > div.columns div.column"
};
var COMMON_TAGS = [
  "ahegao",
  "anal",
  "big breasts",
  "big dick",
  "blowjob",
  "bondage",
  "booty",
  "bukkake",
  "bunny girl",
  "busty",
  "chubby",
  "co-workers",
  "color",
  "comedy",
  "condom",
  "cosplay",
  "creampie",
  "cunnilingus",
  "dark skin",
  "deity",
  "ecchi",
  "exhibitionism",
  "facial",
  "fangs",
  "fantasy",
  "femdom",
  "ffm threesome",
  "fingering",
  "first time",
  "glasses",
  "group",
  "gyaru",
  "handjob",
  "harem",
  "heart pupils",
  "huge boobs",
  "humiliation",
  "illustration",
  "impregnation",
  "isekai",
  "kemonomimi",
  "kimono",
  "kuudere",
  "leg lock",
  "light hair",
  "lingerie",
  "maid",
  "masturbation",
  "mating press",
  "monster girl",
  "muscles",
  "non-h",
  "ojousama",
  "older woman",
  "osananajimi",
  "outdoors",
  "paizuri",
  "pantyhose",
  "petite",
  "piercing",
  "ponytail",
  "pubic hair",
  "rimjob",
  "schoolgirl outfit",
  "short hair",
  "slice of life",
  "socks",
  "spirit",
  "sportswear",
  "squirting",
  "stockings",
  "story arc",
  "swallowing",
  "tanlines",
  "thicc",
  "thigh job",
  "threesome",
  "tomboy",
  "toys",
  "twintails",
  "uncensored",
  "university",
  "vanilla",
  "very long hair",
  "x-ray"
];
var SELECT_READ_URL = "a:contains(Read Online)";
var SELECT_PUBLISHER = "tr:contains(Publisher) td:nth-child(2)";
var SELECT_PUBLISHED_DATE = "tr:contains(Published) td:nth-child(2)";
var SELECT_DESCRIPTION = "tr:contains(Description) td:nth-child(2)";
var PUBLISHER_COUNT = / \([\d,]+\)/g;
function searchValue(href) {
  const value = href.split(":")[1];
  if (value === void 0) return "";
  const decoded = percentDecodeStrict(value);
  return decoded === null ? value : decoded.replace(/^"+|"+$/g, "");
}
function readerEntries(json) {
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    return void 0;
  }
  if (!Array.isArray(parsed)) return void 0;
  if (!parsed.every((e) => typeof e === "object" && e !== null && !Array.isArray(e))) return void 0;
  const out = [];
  for (const e of parsed) {
    const pick = [e["image"], e["image_fallback"], e["image_avif"]].find((v) => typeof v === "string");
    if (pick !== void 0) out.push(pick);
  }
  return out;
}
var PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53];
function decrypt(encoded) {
  const XOR_KEY = "hentainexus.com";
  const data = crypto2.base64Decode(encoded);
  if (data === null || data.length <= 64) return "";
  const bytes = Array.from(data);
  for (let i2 = 0; i2 < Math.min(XOR_KEY.length, 64); i2++) {
    bytes[i2] = bytes[i2] ^ XOR_KEY.charCodeAt(i2);
  }
  let hash = 0;
  for (let k = 0; k < 64; k++) {
    hash ^= bytes[k];
    for (let n = 0; n < 8; n++) hash = hash & 1 ? hash >> 1 ^ 12 : hash >> 1;
  }
  hash &= 7;
  const s = [];
  for (let i2 = 0; i2 < 256; i2++) s.push(i2);
  let j = 0;
  for (let i2 = 0; i2 < 256; i2++) {
    j = (j + s[i2] + bytes[i2 % 64]) % 256;
    const t = s[i2];
    s[i2] = s[j];
    s[j] = t;
  }
  const result = new Uint8Array(bytes.length - 64);
  let i = 0;
  let keyStream = 0;
  let rnd = 0;
  j = 0;
  const step = PRIMES[hash];
  for (let n = 64; n < bytes.length; n++) {
    i = (i + step) % 256;
    j = (keyStream + s[(j + s[i]) % 256]) % 256;
    keyStream = (keyStream + i + s[i]) % 256;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
    rnd = s[(j + s[(i + s[(rnd + keyStream) % 256]) % 256]) % 256];
    result[n - 64] = (bytes[n] ^ rnd) & 255;
  }
  return crypto2.utf8Decode(result);
}
var hentai_nexus_default = defineSource((ctx) => {
  const gallery = galleryAdults(ctx, CONFIG, PAGE_SIZE);
  let cache = null;
  async function readerImages(readerPath) {
    if (cache !== null && cache.path === readerPath && cache.images.length > 0) return cache.images;
    const url = toAbsoluteUrl(readerPath, ctx.domain());
    const doc = await fetchDoc(url);
    const scripts = doc.select("script:not([src])").map((s) => s.data());
    for (const data of scripts) {
      const start = data.indexOf('initReader("');
      if (start < 0) continue;
      const from = start + 'initReader("'.length;
      const end = data.indexOf('",', from);
      if (end < 0) continue;
      const decrypted = decrypt(data.slice(from, end)).split("\\/").join("/");
      const images = readerEntries(decrypted);
      if (images === void 0) continue;
      if (images.length > 0) {
        cache = { path: readerPath, images };
        return images;
      }
    }
    throw errors2.parse(`No reader payload at ${readerPath}`);
  }
  return {
    sortOrders: ["UPDATED"],
    // Filters are search terms (`tag:"x" artist:"y"`); several tags must all match.
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isAuthorSupported: true
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, _order, filter) {
      const terms = [];
      const query = filter.query?.trim();
      if (query) terms.push(query);
      for (const t of filter.tags) terms.push(`tag:"${t.id}"`);
      const author = filter.author?.trim();
      if (author) terms.push(`artist:"${author}"`);
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      let url = `https://${ctx.domain()}/`;
      if (page > 1) url += `page/${page}`;
      if (terms.length > 0) url += `?q=${urlEncode(terms.join(" "))}`;
      const body = await http3.getText(url);
      return gallery.parseList(body, url);
    },
    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await fetchDoc(url);
      const tags = [];
      for (const a of doc.select(`${CONFIG.selectTag} span.tag a`)) {
        const value = searchValue(a.attr("href"));
        if (value === "") continue;
        tags.push({ id: value, title: text3.titleCase(value) });
      }
      const authorLink = doc.select(CONFIG.selectAuthor)[0];
      const author = authorLink === void 0 ? void 0 : searchValue(authorLink.attr("href"));
      const readUrl = doc.first(SELECT_READ_URL)?.attr("href");
      const readerUrl = readUrl ? readUrl : manga.url;
      const publisherText = textOpt(doc.first(SELECT_PUBLISHER));
      const publisher = publisherText === void 0 ? void 0 : publisherText.replace(PUBLISHER_COUNT, "");
      const publishedText = textOpt(doc.first(SELECT_PUBLISHED_DATE));
      const uploadDate = publishedText === void 0 ? 0 : dates.parse("dd MMMM yyyy", publishedText);
      const title = textOpt(doc.first(CONFIG.selectTitle));
      return {
        url: manga.url,
        title: title === void 0 ? manga.title : cleanTitle(title),
        isNsfw: true,
        tags: uniqueBy(tags, (t) => t.id),
        ...author ? { author } : {},
        chapters: [
          {
            id: manga.url,
            url: readerUrl,
            name: manga.title,
            number: 1,
            volume: 0,
            scanlator: publisher ? publisher : null,
            uploadDate
          }
        ],
        description: textOpt(doc.first(SELECT_DESCRIPTION)) ?? null
      };
    },
    async getPages(chapter) {
      return (await readerImages(chapter.url)).map((u) => ({ url: u }));
    },
    // The reader's image URLs are already images; `getPageUrl` keeps the default (`page.url`).
    async getFilterOptions() {
      return { availableTags: COMMON_TAGS.map((t) => ({ id: t, title: capitalized(t) })) };
    }
  };
});
export {
  hentai_nexus_default as default
};
