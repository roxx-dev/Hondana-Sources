// src/sites/manga-go.ts
import {
  crypto as crypto2,
  dates,
  defineSource,
  errors as errors2,
  html as html2,
  http as http2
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

// src/lib/chapters.ts
function noImages(chapterUrl, domain) {
  return errors.parse(`No images for ${toAbsoluteUrl(chapterUrl, domain)}`);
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

// src/sites/manga-go.ts
var PAGE_SIZE = 48;
var STATES = ["ONGOING", "FINISHED"];
var DESKTOP = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"
};
var IMAGE_KEY = "e11adc3949ba59abbe56e057f20f883e";
var IMAGE_IV = "1234567890abcdef1234567890abcdef";
var IMGSRCS = /var imgsrcs\s*=\s*'([^']+)'/;
function stripSearchSuffix(title) {
  for (const suffix of [" Manga", " Manhwa", " Manhua"]) {
    if (title.endsWith(suffix)) return title.slice(0, -suffix.length);
  }
  return title;
}
function decryptPageList(source) {
  const encrypted = IMGSRCS.exec(source)?.[1];
  if (encrypted === void 0) return null;
  const ciphertext = crypto2.base64Decode(encrypted);
  const key = crypto2.hexDecode(IMAGE_KEY);
  const iv = crypto2.hexDecode(IMAGE_IV);
  if (!ciphertext || !key || !iv) return null;
  const plain = crypto2.aesCbcDecrypt(ciphertext, key, iv, "zero");
  if (!plain) return null;
  return crypto2.utf8Decode(plain).split(",").map((s) => s.trim()).filter((s) => s.startsWith("http"));
}
var manga_go_default = defineSource((ctx) => {
  const fetch = (url) => http2.getText(url, DESKTOP);
  function parseList(doc, isSearch) {
    const domain = ctx.domain();
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const a of doc.select("a.thm-effect")) {
      const href = attrOpt(a, "href");
      if (href === void 0 || !href.includes("/read-manga/") || seen.has(href)) continue;
      seen.add(href);
      const img = a.first("img");
      const raw = attrOpt(a, "title") ?? attrOpt(img, "alt");
      if (raw === void 0) continue;
      const cover = img?.imageSrc();
      out.push({
        url: href,
        title: isSearch ? stripSearchSuffix(raw) : raw,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: cover ? toAbsoluteUrl(cover, domain) : null
      });
    }
    return out;
  }
  function genreTag(a) {
    const href = a.attr("href");
    const parts = href.split("/genre/");
    const key = (parts[parts.length - 1] ?? "").replace(/^\/+|\/+$/g, "");
    if (key === "" || key.includes("/")) return null;
    return { id: key, title: textOpt(a) ?? key };
  }
  return {
    sortOrders: ["UPDATED", "POPULARITY", "NEWEST", "RATING"],
    filterCapabilities: {
      isSearchSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      availableStates: STATES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const query = queryText(filter);
      if (query !== void 0) {
        const url2 = `https://${domain}/r/l_search/?name=${urlEncode(query)}&page=${page}`;
        return parseList(html2.parse(await fetch(url2), url2), true);
      }
      const join = (tags) => tags.map((t) => urlEncode(t.id)).join(",");
      const genre = filter.tags.length === 0 ? "All" : join(filter.tags);
      const excluded = join(filter.tagsExclude);
      const has = (s) => filter.states.length === 0 || filter.states.includes(s);
      const f = has("FINISHED") ? 1 : 0;
      const o = has("ONGOING") ? 1 : 0;
      let sort;
      switch (order) {
        case "POPULARITY":
          sort = "view";
          break;
        case "NEWEST":
          sort = "create_date";
          break;
        case "RATING":
          sort = "comment_count";
          break;
        default:
          sort = "update_date";
      }
      const url = `https://${domain}/genre/${genre}/${page}/?f=${f}&o=${o}&sortby=${sort}&e=${excluded}`;
      return parseList(html2.parse(await fetch(url), url), false);
    },
    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = html2.parse(await fetch(url), url);
      const rows = doc.select("table#chapter_table tr").reverse();
      const seen = /* @__PURE__ */ new Set();
      const chapters = rows.flatMap((row, i) => {
        const a = row.first("a.chico");
        const href = attrOpt(a, "href");
        if (!a || href === void 0 || seen.has(href)) return [];
        seen.add(href);
        const cells = row.select("td.no");
        const last = cells[cells.length - 1];
        return [
          {
            url: href,
            name: a.text().trim() || `Chapter ${i + 1}`,
            number: i + 1,
            uploadDate: last ? dates.parse("MMM d, yyyy", last.text().trim()) : 0
          }
        ];
      });
      const tags = [...manga.tags];
      for (const a of doc.select(".manga_right a[href*='/genre/']")) {
        const t = genreTag(a);
        if (t) tags.push(t);
      }
      const statusText = (textOpt(doc.first(".manga_right")) ?? "").toLowerCase();
      const out = {
        url: manga.url,
        title: manga.title,
        tags: uniqueBy(tags, (t) => t.id),
        state: statusText.includes("completed") ? "FINISHED" : statusText.includes("ongoing") ? "ONGOING" : null,
        chapters,
        description: textOpt(doc.first(".manga_summary")) ?? doc.meta("og:description")
      };
      const cover = doc.meta("og:image");
      if (cover) out.coverUrl = cover;
      const author = textOpt(doc.first(".manga_right a[href*='/author/']"));
      if (author !== void 0) out.author = author;
      return out;
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const urls = decryptPageList(await fetch(url));
      if (urls === null) throw errors2.parse(`Could not read the page list for ${url}`);
      if (urls.length === 0) throw noImages(chapter.url, domain);
      return urls.map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}/genre/all/`;
      const doc = html2.parse(await fetch(url), url);
      const tags = [];
      for (const a of doc.select("a[href*='/genre/']")) {
        const t = genreTag(a);
        if (t && t.id.toLowerCase() !== "all") tags.push(t);
      }
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES };
    }
  };
});
export {
  manga_go_default as default
};
