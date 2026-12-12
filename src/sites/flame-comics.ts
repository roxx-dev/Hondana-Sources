import {
  SINGLE_PAGE_LIST_SIZE,
  defineSource,
  errors,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type MangaInput,
  type MangaState,
  type Tag,
} from "hondana";
import { get, isObject, numOf, strOf, type JsonObject } from "../lib/json";
import { requirePages } from "../lib/chapters";
import { intOf, strings } from "../lib/json";
import { formatNumber, uniqueBy } from "../lib/text";
import { toAbsoluteUrl } from "../lib/url";

/**
 * Flame Comics: Next.js data JSON. The whole catalogue is one response, so listing and filters
 * run here. The build id changes per deploy; it's re-read once when a data URL 404s.
 */

const CDN = "https://cdn.flamecomics.xyz/uploads/images/series";
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED", "UPCOMING"];
const TYPES: ContentType[] = ["MANHWA", "MANGA", "MANHUA", "COMICS", "OTHER"];

/** The whole catalogue backs every listing and the genre list: kept briefly instead of re-downloaded. */
const CATALOGUE_LIFETIME_MS = 10 * 60 * 1000;

const BUILD_MANIFEST = /\/_next\/static\/([^/"]+)\/_buildManifest\.js/;

/** The catalogue's `type`; novels aren't listed as series. */
function contentType(kind: string): ContentType | undefined {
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
      return undefined;
  }
}

/** Objects of an array, empty unless every element is one. */
function objects(v: unknown): JsonObject[] {
  return Array.isArray(v) && v.every(isObject) ? (v as JsonObject[]) : [];
}

/** Case-insensitive title order (case-folded; no locale collation). */
const sortTitle = (entry: JsonObject): string => (strOf(entry, "title") ?? "").toLowerCase();

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function parseF32(s: string): number | undefined {
  return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s) ? Math.fround(Number(s)) : undefined;
}

/** The reader's images: a map keyed by page index ("0", "1", …) or a plain array. */
function imageNames(images: unknown): string[] {
  let entries: JsonObject[];
  if (isObject(images) && Object.values(images).every(isObject)) {
    const pairs = Object.entries(images).sort((a, b) => cmp(a[0], b[0]));
    const order = (k: string) => (/^[+-]?\d+$/.test(k) ? Number(k) : 0);
    pairs.sort((a, b) => order(a[0]) - order(b[0]));
    entries = pairs.map((p) => p[1] as JsonObject);
  } else {
    entries = objects(images);
  }
  const names: string[] = [];
  for (const e of entries) {
    const name = strOf(e, "name");
    if (name !== undefined && name !== "") names.push(name);
  }
  return names;
}

export default defineSource((ctx) => {
  let cachedBuildId: string | null = null;
  let cachedCatalogue: { fetched: number; value: JsonObject } | null = null;

  async function buildId(refresh: boolean): Promise<string> {
    if (!refresh && cachedBuildId !== null) return cachedBuildId;
    const page = await http.getText(`https://${ctx.domain()}/`);
    const id = BUILD_MANIFEST.exec(page)?.[1];
    if (id === undefined) throw errors.parse("Flame Comics build id not found");
    cachedBuildId = id;
    return id;
  }

  async function pageProps(path: string): Promise<JsonObject> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const id = await buildId(attempt > 0);
      try {
        const root = await http.getJson(`https://${ctx.domain()}/_next/data/${id}/${path}`);
        const props = get(root, "pageProps");
        return isObject(props) ? props : {};
      } catch (e) {
        if (errors.httpStatus(e) === 404 && attempt === 0) continue;
        throw e;
      }
    }
    return {};
  }

  /** `browse.json`'s props: every series. */
  async function catalogue(): Promise<JsonObject> {
    if (cachedCatalogue !== null && Date.now() - cachedCatalogue.fetched < CATALOGUE_LIFETIME_MS) {
      return cachedCatalogue.value;
    }
    const value = await pageProps("browse.json");
    cachedCatalogue = { fetched: Date.now(), value };
    return value;
  }

  function mangaFrom(json: JsonObject, domain: string): MangaInput | undefined {
    const seriesId = json.series_id;
    let id: number | undefined = typeof seriesId === "number" && Number.isInteger(seriesId) ? seriesId : undefined;
    if (id === undefined && typeof seriesId === "string" && /^[+-]?\d+$/.test(seriesId)) id = Number(seriesId);
    if (id === undefined) return undefined;
    const title = strOf(json, "title");
    if (title === undefined || title === "") return undefined;
    const url = `/series/${id}`;
    const categories = strings("categories" in json ? json.categories : json.tags) ?? [];
    const tags: Tag[] = uniqueBy(
      categories.map((c) => ({ id: c, title: c })),
      (t) => t.id,
    );
    const people = [...(strings(json.author) ?? []), ...(strings(json.artist) ?? [])];
    const author = uniqueBy(people, (p) => p).join(", ");
    const cover = strOf(json, "cover");
    const alt = strings(json.altTitles)?.[0];
    const status = strOf(json, "status");
    const descRaw = strOf(json, "description");
    const description = descRaw === undefined ? "" : text.stripHtml(descRaw);
    return {
      url,
      title,
      altTitle: alt !== undefined && alt !== "" ? alt : null,
      publicUrl: toAbsoluteUrl(url, domain),
      coverUrl: cover !== undefined && cover !== "" ? `${CDN}/${id}/${cover}` : null,
      tags,
      state: status === undefined ? null : text.stateFromLabel(status),
      author: author !== "" ? author : null,
      description: description !== "" ? description : null,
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
      availableContentTypes: TYPES,
    },
    listPageSize: SINGLE_PAGE_LIST_SIZE,

    async getList(offset, order, filter) {
      if (offset !== 0) return [];
      const props = await catalogue();
      let items = objects(props.series);

      const query = filter.query?.trim().toLowerCase();
      if (query !== undefined && query !== "") {
        items = items.filter((entry) => {
          const titles = [...(strOf(entry, "title") === undefined ? [] : [strOf(entry, "title")!]), ...(strings(entry.altTitles) ?? [])];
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
          const t = kind === undefined ? undefined : contentType(kind);
          return t !== undefined && filter.contentTypes.includes(t);
        });
      }
      if (filter.year !== undefined && filter.year !== null && filter.year > 0) {
        const year = filter.year;
        items = items.filter((entry) => intOf(entry, "year") === year);
      }
      const author = filter.author?.trim().toLowerCase();
      if (author !== undefined && author !== "") {
        items = items.filter((entry) =>
          [...(strings(entry.author) ?? []), ...(strings(entry.artist) ?? [])].some((p) => p.toLowerCase().includes(author)),
        );
      }
      if (filter.states.length > 0) {
        items = items.filter((entry) => {
          const status = strOf(entry, "status");
          const s = status === undefined ? null : text.stateFromLabel(status);
          return s !== null && filter.states.includes(s);
        });
      }

      const number = (entry: JsonObject, key: string) => numOf(entry, key) ?? 0;
      if (order === "UPDATED") {
        items.sort((a, b) => number(b, "last_edit") - number(a, "last_edit"));
      } else if (order === "NEWEST") {
        items.sort((a, b) => number(b, "time") - number(a, "time"));
      } else if (order === "ALPHABETICAL") {
        items.sort((a, b) => cmp(sortTitle(a), sortTitle(b)));
      } else if (order === "ALPHABETICAL_DESC") {
        items.sort((a, b) => cmp(sortTitle(b), sortTitle(a)));
      } else {
        // Unranked (0) last either way.
        const rank = (e: JsonObject) => (number(e, "popularityRank") !== 0 ? number(e, "popularityRank") : Infinity);
        items.sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0));
        if (order === "POPULARITY_ASC") {
          let ranked = items.findIndex((e) => rank(e) === Infinity);
          if (ranked < 0) ranked = items.length;
          items = [...items.slice(0, ranked).reverse(), ...items.slice(ranked)];
        }
      }
      const domain = ctx.domain();
      return items.map((e) => mangaFrom(e, domain)).filter((m): m is MangaInput => m !== undefined);
    },

    async getDetails(manga) {
      const id = manga.url.slice(manga.url.lastIndexOf("/") + 1);
      const props = await pageProps(`series/${id}.json?id=${id}`);
      const series = isObject(props.series) ? props.series : undefined;
      const d = series === undefined ? undefined : mangaFrom(series, ctx.domain());

      const chapters: (ChapterInput & { number: number })[] = [];
      for (const entry of objects(props.chapters)) {
        const token = strOf(entry, "token");
        if (token === undefined || token === "") continue;
        const chapterField = strOf(entry, "chapter");
        const number = Math.fround(
          (chapterField === undefined ? undefined : parseF32(chapterField)) ?? numOf(entry, "chapter") ?? 0,
        );
        const rawTitle = strOf(entry, "title")?.trim();
        const released = numOf(entry, "release_date");
        chapters.push({
          url: `/series/${id}/${token}`,
          name: `Chapter ${formatNumber(number)}` + (rawTitle !== undefined && rawTitle !== "" ? ` – ${rawTitle}` : ""),
          number,
          uploadDate: released === undefined ? 0 : Math.trunc(released * 1000),
        });
      }
      chapters.sort((a, b) => (a.number < b.number ? -1 : a.number > b.number ? 1 : 0));

      return {
        url: manga.url,
        title: d?.title ?? manga.title,
        altTitle: d?.altTitle ?? manga.altTitle ?? null,
        coverUrl: d?.coverUrl ?? manga.coverUrl ?? null,
        tags: d !== undefined && (d.tags ?? []).length > 0 ? d.tags : manga.tags,
        state: d?.state ?? manga.state ?? null,
        author: d?.author ?? manga.author ?? null,
        description: d?.description ?? manga.description ?? null,
        chapters,
      };
    },

    async getPages(chapter) {
      const parts = chapter.url.split("/").filter((p) => p !== "");
      if (parts.length < 3) return requirePages([], chapter.url, ctx.domain());
      const id = parts[parts.length - 2]!;
      const token = parts[parts.length - 1]!;
      const props = await pageProps(`series/${id}/${token}.json?id=${id}&token=${token}`);
      const names = imageNames(get(props.chapter, "images"));
      return requirePages(names.map((n) => `${CDN}/${id}/${token}/${n}`), chapter.url, ctx.domain());
    },

    async getFilterOptions() {
      const props = await catalogue();
      const names = new Set<string>();
      for (const s of objects(props.series)) for (const c of strings(s.categories) ?? []) names.add(c);
      const sorted = [...names].sort(cmp);
      return { availableTags: sorted.map((n) => ({ id: n, title: n })), availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
