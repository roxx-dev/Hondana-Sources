// src/engines/iken/index.ts
import {
  defineSource,
  dates,
  errors,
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
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}
function idKey(n) {
  return n !== void 0 && Number.isSafeInteger(n) && n >= 0 ? n : void 0;
}
function objects(v) {
  return Array.isArray(v) && v.every(isObject) ? v : [];
}

// src/lib/errors.ts
function errorKind(e) {
  const wire = e?.__hondana;
  return typeof wire?.kind === "string" ? wire.kind : void 0;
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
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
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
function seriesSlugIn(url) {
  const parts = url.split("/series/");
  return (parts[parts.length - 1] ?? "").split("/")[0] ?? "";
}
function seriesChapterSlugs(url) {
  const parts = url.split("/").filter((p) => p !== "");
  const n = parts.length;
  if (n >= 3 && parts[n - 3] === "series") return [parts[n - 2], parts[n - 1]];
  return void 0;
}

// src/lib/dom.ts
import { html, http, text } from "hondana";
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/engines/iken/index.ts
var PAGE_SIZE = 18;
var STATES = ["ONGOING", "FINISHED", "ABANDONED", "PAUSED", "UPCOMING"];
var TYPES = ["MANHWA", "MANHUA", "MANGA"];
function statusValues(state) {
  switch (state) {
    case "ONGOING":
      return ["ONGOING"];
    case "FINISHED":
      return ["COMPLETED", "MASS_RELEASED", "ONE_SHOT"];
    case "ABANDONED":
      return ["DROPPED", "CANCELLED"];
    case "PAUSED":
      return ["HIATUS"];
    case "UPCOMING":
      return ["COMING_SOON"];
  }
}
function typeValue(t) {
  switch (t) {
    case "MANGA":
      return "MANGA";
    case "MANHWA":
      return "MANHWA";
    case "MANHUA":
      return "MANHUA";
    default:
      return void 0;
  }
}
function orderParams(order) {
  switch (order) {
    case "POPULARITY":
      return ["totalViews", "desc"];
    case "POPULARITY_ASC":
      return ["totalViews", "asc"];
    case "NEWEST":
      return ["createdAt", "desc"];
    case "NEWEST_ASC":
      return ["createdAt", "asc"];
    case "ALPHABETICAL":
      return ["postTitle", "asc"];
    case "ALPHABETICAL_DESC":
      return ["postTitle", "desc"];
    case "UPDATED_ASC":
      return ["lastChapterAddedAt", "asc"];
    default:
      return ["lastChapterAddedAt", "desc"];
  }
}
function isLockedForUs(v) {
  const accessible = get(v, "isAccessible");
  return get(v, "isLocked") === true && !(typeof accessible === "boolean" ? accessible : true);
}
function imagesFromNextPayload(scripts) {
  for (const data of scripts) {
    const escaped = data.indexOf('\\"images\\"');
    const plain = data.indexOf('"images"');
    let keyEnd;
    if (escaped >= 0) keyEnd = escaped + '\\"images\\"'.length;
    else if (plain >= 0) keyEnd = plain + '"images"'.length;
    else continue;
    const start = data.indexOf("[", keyEnd);
    if (start < 0) continue;
    const array = balancedSlice(data, start, []);
    if (array === void 0) continue;
    const json = array.split('\\"').join('"').split("\\/").join("/");
    let entries;
    try {
      entries = JSON.parse(json);
    } catch {
      continue;
    }
    if (!Array.isArray(entries) || !entries.every(isObject)) continue;
    const urls = entries.flatMap((e) => strOf(e, "url") ?? []);
    if (urls.length > 0) return urls;
  }
  return void 0;
}
var index_default = defineSource((ctx) => {
  const apiDomain = () => `api.${ctx.domain()}`;
  function listUrl(offset, order, filter) {
    const ids = (tags) => tags.map((t) => t.id).join(",");
    let url = `https://${apiDomain()}/api/query?page=${Math.floor(offset / PAGE_SIZE) + 1}&perPage=${PAGE_SIZE}&searchTerm=${urlEncode(filter.query ?? "")}`;
    if (filter.tags.length > 0) url += `&genreIds=${ids(filter.tags)}`;
    if (filter.tagsExclude.length > 0) url += `&excludedGenreIds=${ids(filter.tagsExclude)}`;
    const types = filter.contentTypes.flatMap((t) => typeValue(t) ?? []);
    url += `&seriesType=${types.join(",")}`;
    const statuses = filter.states.flatMap(statusValues);
    url += `&seriesStatus=${statuses.join(",")}`;
    const [by, direction] = orderParams(order);
    return url + `&orderBy=${by}&orderDirection=${direction}`;
  }
  function mangaFrom(json) {
    const slug = strOf(json, "slug");
    const title = strOf(json, "postTitle");
    if (slug === void 0 || title === void 0) return void 0;
    const status = strOf(json, "seriesStatus");
    const description = strOf(json, "postContent");
    return {
      id: idKey(intOf(json, "id")),
      url: `/series/${slug}`,
      title,
      altTitle: strOf(json, "alternativeTitles") ?? null,
      // `hot` marks adult series.
      isNsfw: ctx.isNsfw || get(json, "hot") === true,
      coverUrl: strOf(json, "featuredImage") ?? null,
      state: status === void 0 ? null : text2.stateFromLabel(status),
      author: nonEmpty(strOf(json, "author")) ?? null,
      description: description === void 0 ? null : text2.stripHtml(description)
    };
  }
  function chaptersFrom(root, manga) {
    const post = get(root, "post");
    const seriesSlug = nonEmpty(strOf(post, "slug"));
    const readable = objects(get(post, "chapters")).filter((e) => !isLockedForUs(e));
    const out = [];
    [...readable].reverse().forEach((entry, i) => {
      const chapterSlug = strOf(entry, "slug");
      if (chapterSlug === void 0) return;
      const slug = seriesSlug ?? strOf(get(entry, "mangaPost"), "slug") ?? seriesSlugIn(manga.url);
      const n = numOf(entry, "number");
      const number = n === void 0 ? i + 1 : Math.fround(n);
      const created = strOf(entry, "createdAt")?.split("T")[0];
      const title = nonEmpty(strOf(entry, "title")?.trim());
      out.push({
        id: idKey(intOf(entry, "id")),
        url: `/series/${slug}/${chapterSlug}`,
        name: `Chapter ${formatNumber(number)}` + (title === void 0 ? "" : ` \u2013 ${title}`),
        number,
        uploadDate: created === void 0 ? 0 : dates.parse("yyyy-MM-dd", created)
      });
    });
    return out;
  }
  const lockedError = () => errors.unsupported(`This chapter is locked on ${ctx.title} \u2014 it unlocks for free later.`);
  async function apiPages(chapterUrl) {
    const slugs = seriesChapterSlugs(chapterUrl);
    if (slugs === void 0) return void 0;
    const [series, chapterSlug] = slugs;
    const url = `https://${apiDomain()}/api/chapter?mangaslug=${series}&chapterslug=${chapterSlug}`;
    const root = await http2.getJson(url);
    const info = get(root, "chapter");
    if (!isObject(info)) return void 0;
    if (isLockedForUs(info)) throw lockedError();
    const images = objects(info["images"]).map((img, i) => ({ img, i, order: intOf(img, "order") ?? 0 }));
    images.sort((a, b) => a.order - b.order || a.i - b.i);
    return images.flatMap(({ img }) => {
      const u = strOf(img, "url");
      return u === void 0 || u === "" ? [] : [{ url: u }];
    });
  }
  return {
    sortOrders: ["UPDATED", "UPDATED_ASC", "POPULARITY", "POPULARITY_ASC", "NEWEST", "NEWEST_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const root = await http2.getJson(listUrl(offset, order, filter));
      let posts = objects(get(root, "posts")).filter((p) => strOf(p, "seriesType") !== "NOVEL");
      const chapterCount = (p) => {
        const c = get(p, "chapters");
        return Array.isArray(c) ? c.length : 0;
      };
      if (posts.some((p) => chapterCount(p) > 0)) posts = posts.filter((p) => chapterCount(p) > 0);
      return posts.flatMap((p) => mangaFrom(p) ?? []);
    },
    async getDetails(manga) {
      const slug = seriesSlugIn(manga.url);
      const post = await http2.getJson(`https://${apiDomain()}/api/post?postSlug=${urlEncode(slug)}`);
      const postId = intOf(get(post, "post"), "id");
      if (postId === void 0) throw errors.parse(`No post id for ${manga.url}`);
      const url = `https://${apiDomain()}/api/chapters?postId=${postId}&skip=0&take=900&order=desc&userid=`;
      const root = await http2.getJson(url);
      return { url: manga.url, title: manga.title, chapters: chaptersFrom(root, manga), largeCoverUrl: null };
    },
    async getPages(chapter) {
      try {
        const pages2 = await apiPages(chapter.url);
        if (pages2 !== void 0 && pages2.length > 0) return pages2;
      } catch (e) {
        const kind = errorKind(e);
        if (kind === "unsupported" || kind === "cancelled") throw e;
        log.info(`iken chapter API failed host=${apiDomain()} \u2014 using the reader page: ${e instanceof Error ? e.message : String(e)}`);
      }
      const url = ctx.absoluteUrl(chapter.url);
      const doc = await fetchDoc(url);
      if (doc.exists("svg.lucide-lock")) throw lockedError();
      const fromPayload = imagesFromNextPayload(doc.scripts());
      if (fromPayload !== void 0 && fromPayload.length > 0) return fromPayload.map((u) => ({ url: u }));
      const pages = [];
      for (const img of doc.select("main section img")) {
        const src = img.imageSrc();
        if (src !== null) pages.push({ url: ctx.absoluteUrl(src) });
      }
      if (pages.length === 0) throw errors.parse(`No images for ${ctx.absoluteUrl(chapter.url)}`);
      return pages;
    },
    async getFilterOptions() {
      const root = await http2.getJson(`https://${apiDomain()}/api/genres`);
      const tags = [];
      if (Array.isArray(root)) {
        for (const genre of root) {
          const id = intOf(genre, "id");
          const name = strOf(genre, "name")?.trim();
          if (id === void 0 || name === void 0 || name === "") continue;
          tags.push({ id: String(id), title: text2.titleCase(name) });
        }
      }
      const unique = uniqueBy(tags, (t) => t.id);
      unique.sort((a, b) => {
        const x = a.title.toLowerCase();
        const y = b.title.toLowerCase();
        return cmp(x, y);
      });
      return { availableTags: unique, availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  index_default as default
};
