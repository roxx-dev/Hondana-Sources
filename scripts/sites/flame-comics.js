// src/sites/flame-comics.ts
import {
  SINGLE_PAGE_LIST_SIZE,
  defineSource,
  errors as errors2,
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
function strings(v) {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : void 0;
}

// src/lib/chapters.ts
import { errors } from "hondana";

// src/lib/url.ts
import { crypto as crypto2 } from "hondana";
function toAbsoluteUrl(path, host) {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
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

// src/sites/flame-comics.ts
var CDN = "https://cdn.flamecomics.xyz/uploads/images/series";
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED", "UPCOMING"];
var TYPES = ["MANHWA", "MANGA", "MANHUA", "COMICS", "OTHER"];
var CATALOGUE_LIFETIME_MS = 10 * 60 * 1e3;
var BUILD_MANIFEST = /\/_next\/static\/([^/"]+)\/_buildManifest\.js/;
function contentType(kind) {
  switch (kind) {
    case "Manhwa":
      return "MANHWA";
    case "Manga":
      return "MANGA";
    case "Manhua":
      return "MANHUA";
    case "Comic":
      return "COMICS";
    case "Russian":
      return "OTHER";
    default:
      return void 0;
  }
}
var sortTitle = (entry) => (strOf(entry, "title") ?? "").toLowerCase();
function imageNames(images) {
  let entries;
  if (isObject(images) && Object.values(images).every(isObject)) {
    const pairs = Object.entries(images).sort((a, b) => cmp(a[0], b[0]));
    const order = (k) => /^[+-]?\d+$/.test(k) ? Number(k) : 0;
    pairs.sort((a, b) => order(a[0]) - order(b[0]));
    entries = pairs.map((p) => p[1]);
  } else {
    entries = objects(images);
  }
  const names = [];
  for (const e of entries) {
    const name = strOf(e, "name");
    if (name !== void 0 && name !== "") names.push(name);
  }
  return names;
}
var flame_comics_default = defineSource((ctx) => {
  let cachedBuildId = null;
  let cachedCatalogue = null;
  async function buildId(refresh) {
    if (!refresh && cachedBuildId !== null) return cachedBuildId;
    const page = await http.getText(`https://${ctx.domain()}/`);
    const id = BUILD_MANIFEST.exec(page)?.[1];
    if (id === void 0) throw errors2.parse("Flame Comics build id not found");
    cachedBuildId = id;
    return id;
  }
  async function pageProps(path) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const id = await buildId(attempt > 0);
      try {
        const root = await http.getJson(`https://${ctx.domain()}/_next/data/${id}/${path}`);
        const props = get(root, "pageProps");
        return isObject(props) ? props : {};
      } catch (e) {
        if (errors2.httpStatus(e) === 404 && attempt === 0) continue;
        throw e;
      }
    }
    return {};
  }
  async function catalogue() {
    if (cachedCatalogue !== null && Date.now() - cachedCatalogue.fetched < CATALOGUE_LIFETIME_MS) {
      return cachedCatalogue.value;
    }
    const value = await pageProps("browse.json");
    cachedCatalogue = { fetched: Date.now(), value };
    return value;
  }
  function mangaFrom(json, domain) {
    const seriesId = json.series_id;
    let id = typeof seriesId === "number" && Number.isInteger(seriesId) ? seriesId : void 0;
    if (id === void 0 && typeof seriesId === "string" && /^[+-]?\d+$/.test(seriesId)) id = Number(seriesId);
    if (id === void 0) return void 0;
    const title = strOf(json, "title");
    if (title === void 0 || title === "") return void 0;
    const url = `/series/${id}`;
    const categories = strings("categories" in json ? json.categories : json.tags) ?? [];
    const tags = uniqueBy(
      categories.map((c) => ({ id: c, title: c })),
      (t) => t.id
    );
    const people = [...strings(json.author) ?? [], ...strings(json.artist) ?? []];
    const author = uniqueBy(people, (p) => p).join(", ");
    const cover = strOf(json, "cover");
    const alt = strings(json.altTitles)?.[0];
    const status = strOf(json, "status");
    const descRaw = strOf(json, "description");
    const description = descRaw === void 0 ? "" : text.stripHtml(descRaw);
    return {
      url,
      title,
      altTitle: alt !== void 0 && alt !== "" ? alt : null,
      publicUrl: toAbsoluteUrl(url, domain),
      coverUrl: cover !== void 0 && cover !== "" ? `${CDN}/${id}/${cover}` : null,
      tags,
      state: status === void 0 ? null : text.stateFromLabel(status),
      author: author !== "" ? author : null,
      description: description !== "" ? description : null
    };
  }
  return {
    sortOrders: ["POPULARITY", "POPULARITY_ASC", "UPDATED", "NEWEST", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    // Filtering runs here over the whole catalogue, so it goes a little past the site's own
    // (excluded genres, author).
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isYearSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: SINGLE_PAGE_LIST_SIZE,
    async getList(offset, order, filter) {
      if (offset !== 0) return [];
      const props = await catalogue();
      let items = objects(props.series);
      const query = filter.query?.trim().toLowerCase();
      if (query !== void 0 && query !== "") {
        items = items.filter((entry) => {
          const titles = [...strOf(entry, "title") === void 0 ? [] : [strOf(entry, "title")], ...strings(entry.altTitles) ?? []];
          return titles.some((t) => t.toLowerCase().includes(query));
        });
      }
      if (filter.tags.length > 0 || filter.tagsExclude.length > 0) {
        items = items.filter((entry) => {
          const have = new Set(strings(entry.categories) ?? []);
          return filter.tags.every((t) => have.has(t.id)) && !filter.tagsExclude.some((t) => have.has(t.id));
        });
      }
      if (filter.contentTypes.length > 0) {
        items = items.filter((entry) => {
          const kind = strOf(entry, "type");
          const t = kind === void 0 ? void 0 : contentType(kind);
          return t !== void 0 && filter.contentTypes.includes(t);
        });
      }
      if (filter.year !== void 0 && filter.year !== null && filter.year > 0) {
        const year = filter.year;
        items = items.filter((entry) => intOf(entry, "year") === year);
      }
      const author = filter.author?.trim().toLowerCase();
      if (author !== void 0 && author !== "") {
        items = items.filter(
          (entry) => [...strings(entry.author) ?? [], ...strings(entry.artist) ?? []].some((p) => p.toLowerCase().includes(author))
        );
      }
      if (filter.states.length > 0) {
        items = items.filter((entry) => {
          const status = strOf(entry, "status");
          const s = status === void 0 ? null : text.stateFromLabel(status);
          return s !== null && filter.states.includes(s);
        });
      }
      const number = (entry, key) => numOf(entry, key) ?? 0;
      if (order === "UPDATED") {
        items.sort((a, b) => number(b, "last_edit") - number(a, "last_edit"));
      } else if (order === "NEWEST") {
        items.sort((a, b) => number(b, "time") - number(a, "time"));
      } else if (order === "ALPHABETICAL") {
        items.sort((a, b) => cmp(sortTitle(a), sortTitle(b)));
      } else if (order === "ALPHABETICAL_DESC") {
        items.sort((a, b) => cmp(sortTitle(b), sortTitle(a)));
      } else {
        const rank = (e) => number(e, "popularityRank") !== 0 ? number(e, "popularityRank") : Infinity;
        items.sort((a, b) => cmp(rank(a), rank(b)));
        if (order === "POPULARITY_ASC") {
          let ranked = items.findIndex((e) => rank(e) === Infinity);
          if (ranked < 0) ranked = items.length;
          items = [...items.slice(0, ranked).reverse(), ...items.slice(ranked)];
        }
      }
      const domain = ctx.domain();
      return items.map((e) => mangaFrom(e, domain)).filter((m) => m !== void 0);
    },
    async getDetails(manga) {
      const id = manga.url.slice(manga.url.lastIndexOf("/") + 1);
      const props = await pageProps(`series/${id}.json?id=${id}`);
      const series = isObject(props.series) ? props.series : void 0;
      const d = series === void 0 ? void 0 : mangaFrom(series, ctx.domain());
      const chapters = [];
      for (const entry of objects(props.chapters)) {
        const token = strOf(entry, "token");
        if (token === void 0 || token === "") continue;
        const chapterField = strOf(entry, "chapter");
        const number = Math.fround(
          (chapterField === void 0 ? void 0 : parseF32(chapterField)) ?? numOf(entry, "chapter") ?? 0
        );
        const rawTitle = strOf(entry, "title")?.trim();
        const released = numOf(entry, "release_date");
        chapters.push({
          id: idKey(intOf(entry, "chapter_id")),
          url: `/series/${id}/${token}`,
          name: `Chapter ${formatNumber(number)}` + (rawTitle !== void 0 && rawTitle !== "" ? ` \u2013 ${rawTitle}` : ""),
          number,
          uploadDate: released === void 0 ? 0 : Math.trunc(released * 1e3)
        });
      }
      chapters.sort((a, b) => cmp(a.number, b.number));
      return {
        url: manga.url,
        title: d?.title ?? manga.title,
        altTitle: d?.altTitle ?? manga.altTitle ?? null,
        coverUrl: d?.coverUrl ?? manga.coverUrl ?? null,
        tags: d !== void 0 && (d.tags ?? []).length > 0 ? d.tags : manga.tags,
        state: d?.state ?? manga.state ?? null,
        author: d?.author ?? manga.author ?? null,
        description: d?.description ?? manga.description ?? null,
        chapters
      };
    },
    async getPages(chapter) {
      const parts = chapter.url.split("/").filter((p) => p !== "");
      if (parts.length < 3) return requirePages([], chapter.url, ctx.domain());
      const id = parts[parts.length - 2];
      const token = parts[parts.length - 1];
      const props = await pageProps(`series/${id}/${token}.json?id=${id}&token=${token}`);
      const names = imageNames(get(props.chapter, "images"));
      return requirePages(names.map((n) => `${CDN}/${id}/${token}/${n}`), chapter.url, ctx.domain());
    },
    async getFilterOptions() {
      const props = await catalogue();
      const names = /* @__PURE__ */ new Set();
      for (const s of objects(props.series)) for (const c of strings(s.categories) ?? []) names.add(c);
      const sorted = [...names].sort(cmp);
      return { availableTags: sorted.map((n) => ({ id: n, title: n })), availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  flame_comics_default as default
};
