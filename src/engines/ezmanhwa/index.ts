import {
  defineSource,
  dates,
  errors,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type FilterOptions,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type SortOrder,
  type Tag,
} from "hondana";
import { get, isObject, numOf, strOf } from "../../lib/json";
import { chunked, PAGE_FETCH_LIMIT } from "../../lib/async";
import { formatNumber, nonEmpty, uniqueBy } from "../../lib/text";
import { seriesSlugIn, urlEncode } from "../../lib/url";

/**
 * EZmanhwa: one JSON API for everything.
 *
 * `params`: `apiBase` (optional) is the API root; without it the API is `https://api.<domain>/api/v1`.
 * The domain is the site's own, not the API host.
 *
 * The Rust source keyed chapters by the API's numeric ids; scripts can't set ids, so they are derived
 * from the urls.
 */

const PAGE_SIZE = 20;
const CHAPTER_PAGE_SIZE = 100;
const JSON_HEADERS = { Accept: "application/json, text/plain, */*" };
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA"];

function sortValue(order: SortOrder): string {
  switch (order) {
    case "POPULARITY":
      return "popular";
    case "NEWEST":
      return "newest";
    case "ALPHABETICAL":
      return "alphabetical";
    default:
      return "latest";
  }
}

function statusValue(state: MangaState): string {
  switch (state) {
    case "FINISHED":
      return "COMPLETED";
    case "PAUSED":
      return "HIATUS";
    case "ABANDONED":
      return "DROPPED";
    default:
      return "ONGOING";
  }
}

function typeValue(t: ContentType): string | undefined {
  switch (t) {
    case "MANGA":
      return "MANGA";
    case "MANHWA":
      return "MANHWA";
    case "MANHUA":
      return "MANHUA";
    default:
      return undefined;
  }
}

/** The array's objects, empty unless every element is one. */
function objects(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) && v.every(isObject) ? (v as Record<string, unknown>[]) : [];
}

export default defineSource((ctx) => {
  const configuredBase = ctx.params["apiBase"];
  const apiBase = () => (typeof configuredBase === "string" ? configuredBase : `https://api.${ctx.domain()}/api/v1`);

  function listUrl(offset: number, order: SortOrder, filter: ListFilter): string {
    const page = Math.floor(offset / PAGE_SIZE) + 1;
    const api = apiBase();
    const query = filter.query?.trim();
    if (query) return `${api}/series/search?q=${urlEncode(query)}&page=${page}&perPage=${PAGE_SIZE}`;
    let url = `${api}/series?page=${page}&perPage=${PAGE_SIZE}&sort=${sortValue(order)}`;
    // Comma-separated genre slugs; a series must have all of them.
    if (filter.tags.length > 0) url += "&genres=" + filter.tags.map((t) => urlEncode(t.id)).join(",");
    const state = filter.states[0];
    if (state !== undefined) url += `&status=${statusValue(state)}`;
    const first = filter.contentTypes[0];
    const type = first === undefined ? undefined : typeValue(first);
    if (type !== undefined) url += `&type=${type}`;
    return url;
  }

  function mangaFrom(json: unknown): MangaInput | undefined {
    const slug = nonEmpty(strOf(json, "slug"));
    const title = nonEmpty(strOf(json, "title"));
    if (slug === undefined || title === undefined) return undefined;
    const tags: Tag[] = [];
    for (const genre of objects(get(json, "genres"))) {
      const name = nonEmpty(strOf(genre, "name"));
      if (name === undefined) continue;
      tags.push({ id: strOf(genre, "slug") ?? name.toLowerCase(), title: text.titleCase(name) });
    }
    const authors = uniqueBy(
      [strOf(json, "author"), strOf(json, "artist")].flatMap((a) => nonEmpty(a?.trim()) ?? []),
      (a) => a,
    );
    const rating = numOf(json, "avgRating");
    const rawDescription = strOf(json, "description");
    const description = rawDescription === undefined ? undefined : nonEmpty(text.stripHtml(rawDescription));
    return {
      url: `/series/${slug}`,
      title,
      altTitle: nonEmpty(strOf(json, "alternativeTitles")) ?? null,
      rating: rating === undefined ? -1 : Math.fround(rating / 5),
      coverUrl: nonEmpty(strOf(json, "cover")) ?? null,
      tags: uniqueBy(tags, (t) => t.id),
      state: (() => {
        const status = strOf(json, "status");
        return status === undefined ? null : text.stateFromLabel(status);
      })(),
      author: nonEmpty(authors.join(", ")) ?? null,
      description: description ?? null,
    };
  }

  function chaptersFrom(slug: string, entries: Record<string, unknown>[]): ChapterInput[] {
    // Newest first; coin-only chapters can't be opened.
    const readable = [...entries].reverse().filter((e) => get(e, "requiresPurchase") !== true);
    const out: ChapterInput[] = [];
    readable.forEach((entry, index) => {
      const chapterSlug = nonEmpty(strOf(entry, "slug"));
      if (chapterSlug === undefined) return;
      const n = numOf(entry, "number");
      const number = n === undefined ? index + 1 : Math.fround(n);
      const title = nonEmpty(strOf(entry, "title")?.trim());
      const created = strOf(entry, "createdAt");
      out.push({
        url: `/series/${slug}/chapters/${chapterSlug}`,
        name: `Chapter ${formatNumber(number)}` + (title === undefined ? "" : ` – ${title}`),
        number,
        uploadDate: created === undefined ? 0 : dates.parse("yyyy-MM-dd", Array.from(created).slice(0, 10).join("")),
      });
    });
    return out;
  }

  return {
    sortOrders: ["POPULARITY", "UPDATED", "NEWEST", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const root = await http.getJson(listUrl(offset, order, filter), JSON_HEADERS);
      return objects(get(root, "data")).flatMap((j) => mangaFrom(j) ?? []);
    },

    async getFilterOptions(): Promise<FilterOptions> {
      const root = await http.getJson(`${apiBase()}/series/genres`, JSON_HEADERS);
      const tags: Tag[] = [];
      if (Array.isArray(root)) {
        for (const genre of root) {
          const id = strOf(genre, "slug")?.trim();
          const name = strOf(genre, "name")?.trim();
          if (id === undefined || id === "" || name === undefined || name === "") continue;
          tags.push({ id, title: text.titleCase(name) });
        }
      }
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES, availableContentTypes: TYPES };
    },

    async getDetails(manga) {
      const slug = seriesSlugIn(manga.url);
      const api = apiBase();
      const pageUrl = (page: number) => `${api}/series/${slug}/chapters?page=${page}&perPage=${CHAPTER_PAGE_SIZE}&sort=desc`;
      const [info, first] = await Promise.all([
        http.getJson(`${api}/series/${slug}`, JSON_HEADERS),
        http.getJson(pageUrl(1), JSON_HEADERS),
      ]);
      const details = mangaFrom(info);
      const entries = objects(get(first, "data"));
      // The first answer gives the page count: fetch the rest together.
      const totalPagesRaw = numOf(first, "totalPages");
      const totalPages = Math.min(totalPagesRaw !== undefined && Number.isInteger(totalPagesRaw) ? totalPagesRaw : 1, 100);
      const urls: string[] = [];
      for (let p = 2; p <= totalPages; p++) urls.push(pageUrl(p));
      for (const root of await chunked(urls.map((u) => () => http.getJson(u, JSON_HEADERS)), PAGE_FETCH_LIMIT)) {
        entries.push(...objects(get(root, "data")));
      }
      const chapters = chaptersFrom(slug, entries);

      if (details === undefined) {
        return { url: manga.url, title: manga.title, chapters };
      }
      return {
        url: manga.url,
        title: details.title,
        altTitle: details.altTitle ?? manga.altTitle,
        rating: details.rating,
        coverUrl: details.coverUrl ?? manga.coverUrl,
        tags: details.tags && details.tags.length > 0 ? details.tags : manga.tags,
        state: details.state ?? manga.state,
        author: details.author ?? manga.author,
        chapters,
        description: details.description ?? manga.description,
      };
    },

    async getPages(chapter) {
      const root = await http.getJson(`${apiBase()}${chapter.url}`, JSON_HEADERS);
      if (get(root, "requiresPurchase") === true) {
        throw errors.unsupported(`This chapter needs coins on ${ctx.title}.`);
      }
      const images = objects(get(root, "images")).map((img, i) => {
        const order = numOf(img, "order");
        return { img, i, order: order !== undefined && Number.isInteger(order) ? order : 0 };
      });
      images.sort((a, b) => a.order - b.order || a.i - b.i);
      const pages = images.flatMap(({ img }) => {
        const u = nonEmpty(strOf(img, "url"));
        return u === undefined ? [] : [{ url: u }];
      });
      if (pages.length === 0) throw errors.parse(`No images for ${ctx.absoluteUrl(chapter.url)}`);
      return pages;
    },
  };
});
