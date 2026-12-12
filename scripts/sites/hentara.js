// src/sites/hentara.ts
import {
  dates,
  defineSource,
  http,
  text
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
function nonEmptyStr(v, key) {
  const x = get(v, key);
  return typeof x === "string" && x !== "" ? x : void 0;
}
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}
function objects(v) {
  return Array.isArray(v) && v.every(isObject) ? v : [];
}
function strings(v) {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : void 0;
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
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// src/lib/url.ts
import { crypto as crypto2 } from "hondana";
function toAbsoluteUrl(path, host) {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

// src/sites/hentara.ts
var PAGE_SIZE = 60;
var INDEX_LIFETIME_MS = 10 * 60 * 1e3;
function genres(comic) {
  const items = get(comic, "genres");
  if (!Array.isArray(items)) return [];
  const out = [];
  for (const item of items) {
    if (isObject(item)) {
      const slug = strOf(item, "slug");
      if (slug !== void 0) out.push([slug, strOf(item, "name") ?? slug]);
    } else if (typeof item === "string") {
      out.push([item.toLowerCase(), item]);
    }
  }
  return out;
}
function popularRank(index) {
  const featured = strings(get(get(index, "featured"), "popular")) ?? [];
  const rank = /* @__PURE__ */ new Map();
  featured.forEach((slug, i) => {
    if (!rank.has(slug)) rank.set(slug, i);
  });
  return rank;
}
function updated(comic) {
  return strOf(comic, "updated_at") ?? "";
}
var hentara_default = defineSource((ctx) => {
  let cached = null;
  const data = () => `https://${ctx.domain()}/r2-data`;
  async function index() {
    if (cached !== null && Date.now() - cached.at < INDEX_LIFETIME_MS) return cached.value;
    const root = await http.getJson(`${data()}/index.json`);
    const value = isObject(root) ? root : {};
    cached = { at: Date.now(), value };
    return value;
  }
  function mangaFrom(json) {
    const slug = nonEmptyStr(json, "slug");
    const title = nonEmptyStr(json, "title");
    if (slug === void 0 || title === void 0) return null;
    const url = `/comic/${slug}`;
    const tags = genres(json).map(([id, name]) => ({ id, title: text.titleCase(name) }));
    const cover = "cover_url" in json ? json["cover_url"] : json["thumbnail_url"];
    const description = strOf(json, "description");
    const stripped = description === void 0 ? "" : text.stripHtml(description);
    return {
      url,
      title,
      publicUrl: toAbsoluteUrl(url, ctx.domain()),
      isNsfw: true,
      coverUrl: typeof cover === "string" && cover !== "" ? cover : null,
      tags: uniqueBy(tags, (t) => t.id),
      description: stripped === "" ? null : stripped
    };
  }
  return {
    sortOrders: ["POPULARITY", "UPDATED", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const root = await index();
      let comics = objects(get(root, "comics"));
      const query = queryText(filter)?.toLowerCase();
      if (query !== void 0) {
        comics = comics.filter((c) => {
          const title = strOf(c, "title");
          return title !== void 0 && title.toLowerCase().includes(query);
        });
      }
      if (filter.tags.length > 0) {
        comics = comics.filter((comic) => {
          const have = new Set(genres(comic).map(([slug]) => slug));
          return filter.tags.every((t) => have.has(t.id));
        });
      }
      if (order === "UPDATED") {
        comics = [...comics].sort((a, b) => cmp(updated(b), updated(a)));
      } else if (order === "ALPHABETICAL") {
        comics = [...comics].sort((a, b) => cmp((strOf(a, "title") ?? "").toLowerCase(), (strOf(b, "title") ?? "").toLowerCase()));
      } else {
        const rank = popularRank(root);
        const rankOf = (c) => rank.get(strOf(c, "slug") ?? "") ?? Infinity;
        const views = (c) => intOf(c, "view_count") ?? 0;
        comics = [...comics].sort(
          (l, r) => cmp(rankOf(l), rankOf(r)) || cmp(views(r), views(l)) || cmp(updated(r), updated(l))
        );
      }
      if (offset >= comics.length) return [];
      const out = [];
      for (const c of comics.slice(offset, offset + PAGE_SIZE)) {
        const m = mangaFrom(c);
        if (m !== null) out.push(m);
      }
      return out;
    },
    async getDetails(manga) {
      const slug = manga.url.slice(manga.url.lastIndexOf("/") + 1);
      const root = await http.getJson(`${data()}/comics/${slug}.json`);
      const comic = get(root, "comic");
      const details = isObject(comic) ? mangaFrom(comic) : null;
      const chapters = [];
      for (const episode of objects(get(root, "episodes"))) {
        if (!("episode_number" in episode)) continue;
        const raw = episode["episode_number"];
        const number = intOf(raw) ?? (typeof raw === "number" ? Math.trunc(raw) : void 0);
        if (number === void 0) continue;
        const title = strOf(episode, "title")?.trim();
        chapters.push({
          url: `/episodes/${slug}/${number}`,
          name: `Episode ${number}` + (title ? ` \u2013 ${title}` : ""),
          number: Math.fround(number),
          uploadDate: dates.parseIsoStrict(strOf(episode, "created_at"), true)
        });
      }
      chapters.sort((a, b) => cmp(a.number, b.number));
      return {
        url: manga.url,
        title: details?.title ?? manga.title,
        isNsfw: true,
        coverUrl: manga.coverUrl ?? details?.coverUrl ?? null,
        tags: details !== null && details.tags.length > 0 ? details.tags : manga.tags,
        chapters,
        description: details?.description ?? manga.description ?? null,
        largeCoverUrl: details?.coverUrl ?? null
      };
    },
    async getPages(chapter) {
      const root = await http.getJson(`${data()}${chapter.url}.json`);
      const rows = [...objects(get(root, "pages"))].sort((a, b) => cmp(intOf(a, "page_number") ?? 0, intOf(b, "page_number") ?? 0));
      const pages = [];
      for (const p of rows) {
        const u = nonEmptyStr(p, "image_url");
        if (u !== void 0) pages.push({ url: u });
      }
      return pages;
    },
    async getFilterOptions() {
      const root = await index();
      const tags = [];
      for (const genre of objects(get(root, "genres"))) {
        const slug = strOf(genre, "slug");
        if (slug === void 0) continue;
        tags.push({ id: slug, title: text.titleCase(strOf(genre, "name") ?? slug) });
      }
      return { availableTags: tags };
    }
  };
});
export {
  hentara_default as default
};
