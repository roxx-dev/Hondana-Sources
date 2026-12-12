// src/sites/panda-chaika.ts
import {
  archive,
  defineSource,
  http,
  text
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
function trimSpaces(s) {
  return s.replace(TRIM_SPACES, "");
}
function spaced(s) {
  const t = s == null ? "" : trimSpaces(s);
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
var FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
var INT = /^[+-]?\d+$/;
function parseF32(s) {
  return FLOAT.test(s) ? Math.fround(Number(s)) : void 0;
}
function parseInt64(s) {
  if (!INT.test(s)) return void 0;
  const n = Number(s);
  return Math.abs(n) < 2 ** 63 ? n : void 0;
}

// src/lib/chapters.ts
function noImages(chapterUrl, domain) {
  return errors.parse(`No images for ${toAbsoluteUrl(chapterUrl, domain)}`);
}

// src/lib/json.ts
import { crypto as crypto2 } from "hondana";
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
function arrOf(v, key) {
  const x = get(v, key);
  return Array.isArray(x) ? x : [];
}
function strings(v) {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : void 0;
}

// src/sites/panda-chaika.ts
var PAGE_SIZE = 100;
var CHAPTER_ID_PREFIX = "panda-";
var COMMON_TAGS = [
  "female:ahegao",
  "female:anal",
  "female:big_breasts",
  "female:blowjob",
  "female:bondage",
  "female:bunny_girl",
  "female:catgirl",
  "female:cheating",
  "female:collar",
  "female:dark_skin",
  "female:defloration",
  "female:demon_girl",
  "female:elf",
  "female:exhibitionism",
  "female:femdom",
  "female:futanari",
  "female:glasses",
  "female:gyaru",
  "female:hairy",
  "female:harem",
  "female:huge_breasts",
  "female:incest",
  "female:kemonomimi",
  "female:kissing",
  "female:maid",
  "female:masturbation",
  "female:milf",
  "female:mind_break",
  "female:monster_girl",
  "female:nakadashi",
  "female:netorare",
  "female:paizuri",
  "female:pantyhose",
  "female:pregnant",
  "female:schoolgirl_uniform",
  "female:small_breasts",
  "female:sole_female",
  "female:stockings",
  "female:sweating",
  "female:swimsuit",
  "female:tentacles",
  "female:tomboy",
  "female:twintails",
  "female:x-ray",
  "female:yuri",
  "male:sole_male",
  "male:yaoi",
  "other:full_color",
  "other:mosaic_censorship",
  "other:multi-work_series",
  "other:story_arc",
  "other:uncensored"
];
function tagOf(id) {
  return { id, title: (id.split(":").pop() ?? id).split("_").join(" ") };
}
function archiveId(row) {
  const n = intOf(row, "id");
  if (n !== void 0) return n;
  const s = strOf(row, "id");
  return s === void 0 ? void 0 : parseInt64(s);
}
function sortParams(order) {
  switch (order) {
    case "NEWEST":
      return ["public_date", "desc"];
    case "NEWEST_ASC":
      return ["public_date", "asc"];
    case "ALPHABETICAL":
      return ["title", "asc"];
    case "ALPHABETICAL_DESC":
      return ["title", "desc"];
    case "POPULARITY_ASC":
      return ["rating", "asc"];
    default:
      return ["rating", "desc"];
  }
}
var panda_chaika_default = defineSource((ctx) => {
  const referer = () => `https://${ctx.domain()}/`;
  const jsonHeaders = () => ({ Referer: referer(), Accept: "application/json" });
  function mangaFrom(row, domain) {
    const id = archiveId(row);
    const title = strOf(row, "title");
    if (id === void 0 || title === void 0 || title === "") return void 0;
    const tagStrings = strings(get(row, "tags")) ?? [];
    const artists = tagStrings.filter((t) => t.startsWith("artist:")).map((t) => text.titleCase(t.slice("artist:".length)));
    const tags = uniqueBy(
      tagStrings.filter((t) => !t.startsWith("language:") && !t.startsWith("artist:")).slice(0, 30).map(tagOf),
      (t) => t.id
    );
    const rating = numOf(row, "rating");
    const ratingText = strOf(row, "rating");
    const parsed = ratingText === void 0 ? void 0 : parseF32(ratingText);
    const stars = rating !== void 0 ? rating / 5 : parsed !== void 0 ? parsed / 5 : void 0;
    const alt = strOf(row, "title_jpn");
    const cover = strOf(row, "thumbnail");
    return {
      url: String(id),
      title,
      altTitle: alt === void 0 || alt === "" ? null : alt,
      publicUrl: `https://${domain}/archive/${id}/`,
      rating: stars === void 0 ? void 0 : Math.fround(stars),
      isNsfw: true,
      coverUrl: cover === void 0 || cover === "" ? null : cover,
      tags,
      state: "FINISHED",
      author: artists.length === 0 ? null : artists.join(", ")
    };
  }
  return {
    sortOrders: ["POPULARITY", "POPULARITY_ASC", "NEWEST", "NEWEST_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isAuthorSupported: true
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const [sort, dir] = sortParams(order);
      const tags = ["english", ...filter.tags.map((t) => t.id), ...filter.tagsExclude.map((t) => `-${t.id}`)];
      const author = spaced(filter.author);
      if (author !== void 0) tags.push(`artist:${author.toLowerCase().split(" ").join("_")}`);
      let url = `https://${ctx.domain()}/search/?tags=${urlEncode(tags.join(","))}&sort=${sort}&asc_desc=${dir}&apply=&json=&page=${Math.floor(offset / PAGE_SIZE) + 1}`;
      const query = spaced(filter.query);
      if (query !== void 0) url += `&title=${urlEncode(query)}`;
      const root = await http.getJson(url, jsonHeaders());
      const domain = ctx.domain();
      return arrOf(root, "archives").flatMap((row) => mangaFrom(row, domain) ?? []);
    },
    async getFilterOptions() {
      const tags = COMMON_TAGS.map(tagOf);
      tags.sort((a, b) => cmp(a.title, b.title));
      return { availableTags: tags };
    },
    async getDetails(manga) {
      const domain = ctx.domain();
      const root = await http.getJson(`https://${domain}/api?archive=${manga.url}`, jsonHeaders());
      const fresh = isObject(root) && get(root, "title") !== void 0 ? mangaFrom({ ...root, id: manga.url }, domain) : void 0;
      const posted = numOf(root, "posted");
      const count = intOf(root, "filecount") ?? 0;
      const tags = fresh?.tags ?? manga.tags;
      const titles = tags.map((t) => t.title).sort(cmp);
      return {
        url: manga.url,
        title: fresh?.title ?? manga.title,
        altTitle: fresh?.altTitle ?? manga.altTitle ?? null,
        // A fresh read replaces the rating, "unknown" included.
        rating: fresh === void 0 ? manga.rating : fresh.rating ?? -1,
        isNsfw: true,
        description: tags.length > 0 ? titles.join(", ") : null,
        tags: tags.length > 0 ? tags : manga.tags,
        state: "FINISHED",
        author: fresh?.author ?? manga.author ?? null,
        chapters: [
          {
            id: `${CHAPTER_ID_PREFIX}${manga.url}`,
            url: manga.url,
            name: count > 0 ? `Gallery (${count} pages)` : "Gallery",
            number: 1,
            uploadDate: posted === void 0 ? 0 : Math.trunc(posted * 1e3)
          }
        ]
      };
    },
    async getPages(chapter) {
      const pages = await archive.zipImages(`https://${ctx.domain()}/archive/${chapter.url}/download/`, {
        Referer: referer()
      });
      if (pages.length === 0) throw noImages(chapter.url, ctx.domain());
      return pages;
    },
    getPageUrl(page) {
      return archive.zipPageFile(page.url, { Referer: referer() });
    }
  };
});
export {
  panda_chaika_default as default
};
