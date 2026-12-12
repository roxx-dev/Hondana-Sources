// src/sites/webtoons.ts
import {
  SINGLE_PAGE_LIST_SIZE,
  defineSource,
  errors,
  html as html2,
  http as http2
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
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}
function strings(v) {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : void 0;
}

// src/lib/async.ts
async function join2(a, b) {
  const [ra, rb] = await Promise.allSettled([a, b]);
  if (ra.status === "rejected") throw ra.reason;
  if (rb.status === "rejected") throw rb.reason;
  return [ra.value, rb.value];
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

// src/sites/webtoons.ts
var MOBILE_API_DOMAIN = "m.webtoons.com";
var STATIC_DOMAIN = "webtoon-phinf.pstatic.net";
var LANGUAGE = "en";
var GENRES = [
  ["action", "Action"],
  ["comedy", "Comedy"],
  ["drama", "Drama"],
  ["fantasy", "Fantasy"],
  ["graphic_novel", "Graphic Novel"],
  ["heartwarming", "Heartwarming"],
  ["historical", "Historical"],
  ["horror", "Horror"],
  ["tiptoon", "Informative"],
  ["mystery", "Mystery"],
  ["romance", "Romance"],
  ["sf", "Sci-fi"],
  ["slice_of_life", "Slice of Life"],
  ["sports", "Sports"],
  ["super_hero", "Superhero"],
  ["supernatural", "Supernatural"],
  ["thriller", "Thriller"]
];
function genreSlug(id) {
  const slug = id.trim().toLowerCase().replace(/[ -]/g, "_");
  return slug === "sci_fi" ? "sf" : slug === "superhero" ? "super_hero" : slug === "informative" ? "tiptoon" : slug;
}
function titleNo(url) {
  const key = "title_no=";
  const i = url.indexOf(key);
  if (i < 0) return void 0;
  const digits = /^\p{N}*/u.exec(url.slice(i + key.length))[0];
  const n = Number(digits);
  return digits === "" || !Number.isFinite(n) ? void 0 : n;
}
var webtoons_default = defineSource((ctx) => {
  const referer = () => `https://${ctx.domain()}/`;
  const getHtmlText = (url) => http2.getText(url, { Referer: referer() });
  function parseGrid(source, base) {
    const doc = html2.parse(source, base);
    const domain = ctx.domain();
    let links = doc.select(".webtoon_list li a, .card_wrap .card_item a");
    if (links.length === 0) links = doc.select("a[href*=title_no=]");
    const out = [];
    for (const a of links) {
      const href = a.attr("href");
      const no = titleNo(href);
      if (no === void 0) continue;
      const title = textOpt(a.first(".title, .card_title, strong.title, p.subj")) ?? attrOpt(a, "title") ?? attrOpt(a.first("img"), "alt");
      if (title === void 0) continue;
      const genre = textOpt(a.first(".genre"));
      out.push({
        // A title's id is its `title_no`; a chapter's, the hash of `<title_no>-<episode>`.
        id: no,
        url: String(no),
        title,
        // A real page: hosts derive the hotlink Referer from it. Grid links point at
        // m.webtoons.com; the desktop page has the details markup.
        publicUrl: href.includes(MOBILE_API_DOMAIN) ? href.split(MOBILE_API_DOMAIN).join(domain) : toAbsoluteUrl(href, domain),
        coverUrl: a.first("img")?.imageSrc() ?? null,
        tags: genre === void 0 ? [] : [{ id: genre.toLowerCase(), title: genre }]
      });
    }
    return out;
  }
  async function search(query) {
    const domain = ctx.domain();
    const root = await http2.getJson(`https://${domain}/${LANGUAGE}/search/immediate?keyword=${urlEncode(query)}`, {
      Referer: referer()
    });
    const list = get(get(root, "result"), "searchedList");
    const results = Array.isArray(list) ? list : [];
    const out = [];
    for (const entry of results) {
      const no = intOf(entry, "titleNo");
      const title = strOf(entry, "title");
      if (no === void 0 || title === void 0) continue;
      const thumb = strOf(entry, "thumbnailMobile") ?? strOf(entry, "thumbnail");
      const names = strings(get(entry, "authorNameList"));
      out.push({
        id: no,
        url: String(no),
        title,
        publicUrl: `https://${domain}/${LANGUAGE}/list?title_no=${no}`,
        coverUrl: thumb === void 0 ? null : thumb.startsWith("http") ? thumb : `https://${STATIC_DOMAIN}${thumb}`,
        author: names === void 0 ? null : names.join(", ")
      });
    }
    return out;
  }
  async function episodeList(no, kind) {
    const root = await http2.getJson(`https://${MOBILE_API_DOMAIN}/api/v1/${kind}/${no}/episodes?pageSize=99999`, {
      Referer: referer()
    });
    const list = get(get(root, "result"), "episodeList");
    return Array.isArray(list) ? list : [];
  }
  async function fetchEpisodes(no, canvas) {
    let list = await episodeList(no, canvas ? "canvas" : "webtoon");
    if (list.length === 0) list = await episodeList(no, canvas ? "webtoon" : "canvas");
    const out = [];
    for (const entry of list) {
      const number = intOf(entry, "episodeNo");
      const link = strOf(entry, "viewerLink");
      if (number === void 0 || link === void 0) continue;
      const released = numOf(entry, "exposureDateMillis");
      const title = strOf(entry, "episodeTitle");
      out.push({
        id: `${no}-${number}`,
        url: link,
        name: title !== void 0 && title !== "" ? title : `Episode ${number}`,
        number: Math.fround(number),
        uploadDate: released === void 0 ? 0 : Math.trunc(released)
      });
    }
    return out;
  }
  return {
    sortOrders: ["POPULARITY", "UPDATED", "RATING"],
    filterCapabilities: { isSearchSupported: true, availableStates: ["FINISHED"] },
    listPageSize: SINGLE_PAGE_LIST_SIZE,
    async getFilterOptions() {
      return {
        availableTags: GENRES.map(([id, title]) => ({ id, title })),
        availableStates: ["FINISHED"]
      };
    },
    async getList(offset, order, filter) {
      if (offset !== 0) return [];
      const q = filter.query === void 0 || filter.query === null ? "" : trimSpaces(filter.query);
      if (q !== "") return search(q);
      const domain = ctx.domain();
      const sort = order === "UPDATED" ? "UPDATE" : order === "RATING" ? "LIKEIT" : void 0;
      const finished = filter.states.includes("FINISHED");
      let single;
      const tag = filter.tags[0];
      if (tag !== void 0) {
        if (finished) throw errors.unsupported("Webtoons can't combine a genre with Completed.");
        single = `https://${domain}/${LANGUAGE}/genres/${genreSlug(tag.id)}?sortOrder=${sort ?? "MANA"}`;
      } else if (finished) {
        single = `https://${domain}/${LANGUAGE}/originals/complete?sortOrder=${sort ?? "MANA"}`;
      }
      if (single !== void 0) {
        const source = await getHtmlText(single);
        return uniqueBy(parseGrid(source, single), (m) => m.url);
      }
      const [originalsUrl, canvasUrl] = sort !== void 0 ? [
        `https://${domain}/${LANGUAGE}/originals?sortOrder=${sort}`,
        `https://${domain}/${LANGUAGE}/canvas/list?genreTab=ALL&sortOrder=${sort}`
      ] : [`https://${domain}/${LANGUAGE}/originals`, `https://${domain}/${LANGUAGE}/canvas`];
      const [originals, canvas] = await join2(getHtmlText(originalsUrl), getHtmlText(canvasUrl));
      const all = [...parseGrid(originals, originalsUrl), ...parseGrid(canvas, canvasUrl)];
      return uniqueBy(all, (m) => m.url);
    },
    async getDetails(manga) {
      const canvas = manga.publicUrl.includes("/canvas/");
      const [chapters, source] = await join2(fetchEpisodes(manga.url, canvas), getHtmlText(manga.publicUrl));
      const doc = html2.parse(source, manga.publicUrl);
      const dayInfo = textOpt(doc.first("#_asideDetail p.day_info")) ?? textOpt(doc.first(".day_info"));
      const tags = [...manga.tags];
      for (const e of doc.select(".detail_header .info .genre, h2.genre")) {
        const t = textOpt(e);
        if (t !== void 0) tags.push({ id: t.toLowerCase(), title: t });
      }
      return {
        url: manga.url,
        title: doc.meta("og:title") ?? manga.title,
        coverUrl: doc.meta("og:image") ?? manga.coverUrl ?? null,
        tags: uniqueBy(tags, (t) => t.id),
        // No status field; the schedule line says "Completed".
        state: dayInfo === void 0 ? null : dayInfo.toLowerCase().includes("completed") ? "FINISHED" : "ONGOING",
        author: doc.meta("com-linewebtoon:webtoon:author") ?? textOpt(doc.first(".detail_header .info .author")) ?? textOpt(doc.first(".author_area")) ?? manga.author ?? null,
        chapters,
        description: doc.meta("og:description") ?? textOpt(doc.first("#_asideDetail p.summary")) ?? textOpt(doc.first(".detail_header .summary")) ?? null,
        largeCoverUrl: null
      };
    },
    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const source = await getHtmlText(url);
      const doc = html2.parse(source, url);
      const selectors = ["div#_imageList img", "canvas[data-url]", `img[data-url*=${STATIC_DOMAIN}]`];
      for (const selector of selectors) {
        const pages = [];
        for (const e of doc.select(selector)) {
          const u = attrOpt(e, "data-url") ?? e.imageSrc();
          if (u === null || u === void 0) continue;
          if (u.includes(STATIC_DOMAIN) || u.startsWith("http")) pages.push({ url: u });
        }
        if (pages.length > 0) return pages;
      }
      throw errors.parse(`No images in ${url}`);
    }
  };
});
export {
  webtoons_default as default
};
