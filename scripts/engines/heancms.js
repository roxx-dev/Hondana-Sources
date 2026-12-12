// src/engines/heancms/index.ts
import {
  dates,
  defineSource,
  errors,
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

// src/lib/dom.ts
import { html, http, text } from "hondana";
function tag(id, title) {
  return { id, title };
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
var INT = /^[+-]?\d+$/;
function parseInt64(s) {
  if (!INT.test(s)) return void 0;
  const n = Number(s);
  return Math.abs(n) < 2 ** 63 ? n : void 0;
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
function seriesChapterSlugs(url) {
  const parts = url.split("/").filter((p) => p !== "");
  const n = parts.length;
  if (n >= 3 && parts[n - 3] === "series") return [parts[n - 2], parts[n - 1]];
  return void 0;
}

// src/engines/heancms/index.ts
function uidText(key) {
  let hash = BigInt(0);
  for (const c of key) hash = BigInt.asIntN(64, hash * BigInt(31) + BigInt(c.codePointAt(0) ?? 0));
  return String(hash === BigInt(0) ? BigInt(-1) : hash);
}
var PAGE_SIZE = 12;
var STATES = ["ONGOING", "FINISHED", "ABANDONED", "PAUSED"];
function orderParams(order) {
  switch (order) {
    case "POPULARITY":
      return "total_views&order=desc";
    case "POPULARITY_ASC":
      return "total_views&order=asc";
    case "NEWEST":
      return "created_at&order=desc";
    case "NEWEST_ASC":
      return "created_at&order=asc";
    case "UPDATED_ASC":
      return "latest&order=asc";
    case "ALPHABETICAL":
      return "title&order=asc";
    case "ALPHABETICAL_DESC":
      return "title&order=desc";
    default:
      return "latest&order=desc";
  }
}
function statusName(state) {
  switch (state) {
    case "FINISHED":
      return "Completed";
    case "ABANDONED":
      return "Dropped";
    case "PAUSED":
      return "Hiatus";
    default:
      return "Ongoing";
  }
}
function idOf(v) {
  const n = intOf(v, "id");
  if (n !== void 0) return n;
  const s = strOf(v, "id");
  return s === void 0 ? void 0 : parseInt64(s);
}
var index_default = defineSource((ctx) => {
  const apiDomain = () => `api.${ctx.domain()}`;
  function listUrl(offset, order, filter) {
    let url = `https://${apiDomain()}/query?query_string=${urlEncode(filter.query ?? "")}&series_type=Comic&perPage=${PAGE_SIZE}`;
    const state = filter.states[0];
    if (state !== void 0) url += `&status=${statusName(state)}`;
    url += `&orderBy=${orderParams(order)}`;
    if (filter.tags.length > 0) url += `&tags_ids=%5B${filter.tags.map((t) => t.id).join(",")}%5D`;
    return `${url}&page=${Math.floor(offset / PAGE_SIZE) + 1}`;
  }
  function mangaFrom(json, domain) {
    const slug = strOf(json, "series_slug");
    const title = strOf(json, "title");
    if (slug === void 0 || title === void 0) return void 0;
    const id = idOf(json);
    const thumbnail = strOf(json, "thumbnail") ?? "";
    const alt = strOf(json, "alternative_names");
    const rating = numOf(json, "rating");
    const status = strOf(json, "status");
    const description = strOf(json, "description");
    return {
      id: idKey(id) ?? slug,
      url: id === void 0 ? uidText(slug) : String(id),
      title,
      altTitle: alt !== void 0 && alt !== "" ? alt : null,
      publicUrl: toAbsoluteUrl(`/series/${slug}`, domain),
      rating: rating === void 0 ? void 0 : Math.fround(rating / 5),
      isNsfw: true,
      coverUrl: thumbnail.startsWith("https://") ? thumbnail : `https://${apiDomain()}/${thumbnail}`,
      state: status === void 0 ? null : text2.stateFromLabel(status),
      description: description === void 0 ? null : text2.stripHtml(description)
    };
  }
  function chaptersFrom(entries, manga) {
    const out = [];
    [...entries].reverse().forEach((entry, i) => {
      const chapterSlug = strOf(entry, "chapter_slug");
      if (chapterSlug === void 0) return;
      const parts = manga.publicUrl.split("/series/");
      const series = strOf(get(entry, "series"), "series_slug") ?? parts[parts.length - 1] ?? "";
      const url = `/series/${series}/${chapterSlug}`;
      const created = strOf(entry, "created_at");
      const day = created === void 0 ? void 0 : created.split("T")[0];
      const name = strOf(entry, "chapter_name");
      out.push({
        id: idKey(idOf(entry)),
        url,
        name: name !== void 0 && name !== "" ? name : `Chapter ${i + 1}`,
        number: i + 1,
        uploadDate: day === void 0 ? 0 : dates.parse("yyyy-MM-dd", day)
      });
    });
    return out;
  }
  async function apiPages(chapter) {
    const slugs = seriesChapterSlugs(chapter.url);
    if (slugs === void 0) return void 0;
    const api = apiDomain();
    const root = await http2.getJson(`https://${api}/chapter/${slugs[0]}/${slugs[1]}`);
    const data = get(get(root, "chapter"), "chapter_data");
    const images = isObject(data) && Array.isArray(data.images) ? data.images : [];
    const out = [];
    for (const item of images) {
      const raw = typeof item === "string" ? item : strOf(item, "src");
      if (raw === void 0) continue;
      const src = raw.trim();
      if (src === "") continue;
      out.push({ url: src.startsWith("http") ? src : toAbsoluteUrl(src, api) });
    }
    return out;
  }
  return {
    sortOrders: [
      "POPULARITY",
      "POPULARITY_ASC",
      "UPDATED",
      "UPDATED_ASC",
      "NEWEST",
      "NEWEST_ASC",
      "ALPHABETICAL",
      "ALPHABETICAL_DESC"
    ],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const root = await http2.getJson(listUrl(offset, order, filter));
      const domain = ctx.domain();
      const out = [];
      for (const j of objects(get(root, "data"))) {
        const m = mangaFrom(j, domain);
        if (m !== void 0) out.push(m);
      }
      return out;
    },
    async getDetails(manga) {
      const seriesId = parseInt64(manga.url);
      if (seriesId === void 0) throw errors.parse(`Not a series id: ${manga.url}`);
      const root = await http2.getJson(`https://${apiDomain()}/chapter/query?page=1&perPage=9999&series_id=${seriesId}`);
      return {
        url: manga.url,
        title: manga.title,
        isNsfw: true,
        chapters: chaptersFrom(objects(get(root, "data")), manga)
      };
    },
    async getPages(chapter) {
      try {
        const pages2 = await apiPages(chapter);
        if (pages2 !== void 0 && pages2.length > 0) return pages2;
      } catch {
      }
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = await http2.getHtml(url);
      let pages = [];
      for (const img of doc.select(".flex > img:not([alt])")) {
        const src = img.imageSrc();
        if (src !== null) pages.push({ url: toAbsoluteUrl(src, domain) });
      }
      if (pages.length === 0) {
        const seen = /* @__PURE__ */ new Set();
        pages = [];
        for (const img of doc.select("img")) {
          if (img.attr("alt") !== "") continue;
          const raw = img.imageSrc();
          if (raw === null) continue;
          const src = toAbsoluteUrl(raw, domain);
          if (!(src.includes("/file/") || src.includes("media.")) || seen.has(src)) continue;
          seen.add(src);
          pages.push({ url: src });
        }
      }
      if (pages.length === 0) throw errors.parse(`No images for ${url}`);
      return pages;
    },
    async getFilterOptions() {
      const root = await http2.getJson(`https://${apiDomain()}/tags`);
      let tags = [];
      if (Array.isArray(root)) {
        for (const genre of root) {
          const id = idOf(genre);
          const name = strOf(genre, "name")?.trim();
          if (id === void 0 || name === void 0 || name === "") continue;
          tags.push(tag(String(id), text2.titleCase(name)));
        }
      }
      tags = uniqueBy(tags, (t) => t.id);
      const keyed = tags.map((t) => ({ t, k: t.title.toLowerCase() }));
      keyed.sort((a, b) => cmp(a.k, b.k));
      return { availableTags: keyed.map((x) => x.t), availableStates: STATES };
    }
  };
});
export {
  index_default as default
};
