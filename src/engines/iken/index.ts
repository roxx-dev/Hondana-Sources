import {
  defineSource,
  dates,
  errors,
  html,
  http,
  log,
  text,
  type ChapterInput,
  type ContentType,
  type FilterOptions,
  type ListFilter,
  type Manga,
  type MangaInput,
  type MangaState,
  type PageInput,
  type SortOrder,
  type Tag,
} from "hondana";
import { get, isObject, numOf, strOf } from "../../lib/json";
import { errorKind } from "../../lib/errors";
import { balancedSlice, formatNumber, nonEmpty, uniqueBy } from "../../lib/text";
import { seriesChapterSlugs, seriesSlugIn, urlEncode } from "../../lib/url";

/**
 * Iken (Next.js reader): a JSON API for lists and chapters; pages from the API or the Next.js payload.
 * The API lives on `api.<domain>`. No per-site settings.
 *
 * The Rust source keyed titles and chapters by the API's numeric ids; scripts can't set ids, so these
 * are derived from the urls. `getDetails` looks the post id up from the slug (`/api/post?postSlug=`).
 */

const PAGE_SIZE = 18;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "ABANDONED", "PAUSED", "UPCOMING"];
const TYPES: ContentType[] = ["MANHWA", "MANHUA", "MANGA"];

/** The API's status values for a state; the site groups several under one heading. */
function statusValues(state: MangaState): string[] {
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

/** `(orderBy, orderDirection)` as the site's own archive sends them. */
function orderParams(order: SortOrder): [string, string] {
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

/** An integer, or a float with no fractional part (as the Rust JSON helpers read ids). */
function intOf(v: unknown, key: string): number | undefined {
  const n = numOf(v, key);
  return n !== undefined && Number.isInteger(n) && Math.abs(n) < 9.0e15 ? n : undefined;
}

/** The array's objects, empty unless every element is one. */
function objects(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) && v.every(isObject) ? (v as Record<string, unknown>[]) : [];
}

function isLockedForUs(v: unknown): boolean {
  const accessible = get(v, "isAccessible");
  return get(v, "isLocked") === true && !(typeof accessible === "boolean" ? accessible : true);
}

/** The array after "images", found by bracket-matching: the escaped JSON around it isn't valid alone. */
function imagesFromNextPayload(scripts: string[]): string[] | undefined {
  for (const data of scripts) {
    const escaped = data.indexOf('\\"images\\"');
    const plain = data.indexOf('"images"');
    let keyEnd: number;
    if (escaped >= 0) keyEnd = escaped + '\\"images\\"'.length;
    else if (plain >= 0) keyEnd = plain + '"images"'.length;
    else continue;
    const start = data.indexOf("[", keyEnd);
    if (start < 0) continue;
    // Not string-aware: the quotes are mostly `\"`-escaped here.
    const array = balancedSlice(data, start, []);
    if (array === undefined) continue;
    const json = array.split('\\"').join('"').split("\\/").join("/");
    let entries: unknown;
    try {
      entries = JSON.parse(json);
    } catch {
      continue;
    }
    if (!Array.isArray(entries) || !entries.every(isObject)) continue;
    const urls = entries.flatMap((e) => strOf(e, "url") ?? []);
    if (urls.length > 0) return urls;
  }
  return undefined;
}

export default defineSource((ctx) => {
  const apiDomain = () => `api.${ctx.domain()}`;

  function listUrl(offset: number, order: SortOrder, filter: ListFilter): string {
    const ids = (tags: Tag[]) => tags.map((t) => t.id).join(",");
    let url =
      `https://${apiDomain()}/api/query?page=${Math.floor(offset / PAGE_SIZE) + 1}&perPage=${PAGE_SIZE}` +
      `&searchTerm=${urlEncode(filter.query ?? "")}`;
    // Included genres match any of them.
    if (filter.tags.length > 0) url += `&genreIds=${ids(filter.tags)}`;
    if (filter.tagsExclude.length > 0) url += `&excludedGenreIds=${ids(filter.tagsExclude)}`;
    const types = filter.contentTypes.flatMap((t) => typeValue(t) ?? []);
    url += `&seriesType=${types.join(",")}`;
    const statuses = filter.states.flatMap(statusValues);
    url += `&seriesStatus=${statuses.join(",")}`;
    const [by, direction] = orderParams(order);
    return url + `&orderBy=${by}&orderDirection=${direction}`;
  }

  function mangaFrom(json: unknown): MangaInput | undefined {
    const slug = strOf(json, "slug");
    const title = strOf(json, "postTitle");
    if (slug === undefined || title === undefined) return undefined;
    const status = strOf(json, "seriesStatus");
    const description = strOf(json, "postContent");
    return {
      url: `/series/${slug}`,
      title,
      altTitle: strOf(json, "alternativeTitles") ?? null,
      // `hot` marks adult series.
      isNsfw: ctx.isNsfw || get(json, "hot") === true,
      coverUrl: strOf(json, "featuredImage") ?? null,
      state: status === undefined ? null : text.stateFromLabel(status),
      author: nonEmpty(strOf(json, "author")) ?? null,
      description: description === undefined ? null : text.stripHtml(description),
    };
  }

  function chaptersFrom(root: unknown, manga: Manga): ChapterInput[] {
    const post = get(root, "post");
    const seriesSlug = nonEmpty(strOf(post, "slug"));
    // Newest first. Early-access chapters need coins until they unlock.
    const readable = objects(get(post, "chapters")).filter((e) => !isLockedForUs(e));
    const out: ChapterInput[] = [];
    [...readable].reverse().forEach((entry, i) => {
      const chapterSlug = strOf(entry, "slug");
      if (chapterSlug === undefined) return;
      const slug = seriesSlug ?? strOf(get(entry, "mangaPost"), "slug") ?? seriesSlugIn(manga.url);
      const n = numOf(entry, "number");
      const number = n === undefined ? i + 1 : Math.fround(n);
      const created = strOf(entry, "createdAt")?.split("T")[0];
      const title = nonEmpty(strOf(entry, "title")?.trim());
      out.push({
        url: `/series/${slug}/${chapterSlug}`,
        name: `Chapter ${formatNumber(number)}` + (title === undefined ? "" : ` – ${title}`),
        number,
        uploadDate: created === undefined ? 0 : dates.parse("yyyy-MM-dd", created),
      });
    });
    return out;
  }

  const lockedError = () => errors.unsupported(`This chapter is locked on ${ctx.title} — it unlocks for free later.`);

  async function apiPages(chapterUrl: string): Promise<PageInput[] | undefined> {
    const slugs = seriesChapterSlugs(chapterUrl);
    if (slugs === undefined) return undefined;
    const [series, chapterSlug] = slugs;
    const url = `https://${apiDomain()}/api/chapter?mangaslug=${series}&chapterslug=${chapterSlug}`;
    const root = await http.getJson(url);
    const info = get(root, "chapter");
    if (!isObject(info)) return undefined;
    if (isLockedForUs(info)) throw lockedError();
    const images = objects(info["images"]).map((img, i) => ({ img, i, order: intOf(img, "order") ?? 0 }));
    images.sort((a, b) => a.order - b.order || a.i - b.i);
    return images.flatMap(({ img }) => {
      const u = strOf(img, "url");
      return u === undefined || u === "" ? [] : [{ url: u }];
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
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const root = await http.getJson(listUrl(offset, order, filter));
      // Light novels share some catalogues.
      let posts = objects(get(root, "posts")).filter((p) => strOf(p, "seriesType") !== "NOVEL");
      // Hide series with no chapters yet, but only when this install lists chapters at all;
      // an empty page would read as the end of the list.
      const chapterCount = (p: unknown) => {
        const c = get(p, "chapters");
        return Array.isArray(c) ? c.length : 0;
      };
      if (posts.some((p) => chapterCount(p) > 0)) posts = posts.filter((p) => chapterCount(p) > 0);
      return posts.flatMap((p) => mangaFrom(p) ?? []);
    },

    async getDetails(manga) {
      // The chapter API is keyed by the post's numeric id, which the url doesn't carry.
      const slug = seriesSlugIn(manga.url);
      const post = await http.getJson(`https://${apiDomain()}/api/post?postSlug=${urlEncode(slug)}`);
      const postId = intOf(get(post, "post"), "id");
      if (postId === undefined) throw errors.parse(`No post id for ${manga.url}`);
      const url = `https://${apiDomain()}/api/chapters?postId=${postId}&skip=0&take=900&order=desc&userid=`;
      const root = await http.getJson(url);
      return { url: manga.url, title: manga.title, chapters: chaptersFrom(root, manga), largeCoverUrl: null };
    },

    async getPages(chapter) {
      // The API first; the reader page for installs without the endpoint.
      try {
        const pages = await apiPages(chapter.url);
        if (pages !== undefined && pages.length > 0) return pages;
      } catch (e) {
        const kind = errorKind(e);
        if (kind === "unsupported" || kind === "cancelled") throw e;
        log.info(`iken chapter API failed host=${apiDomain()} — using the reader page: ${e instanceof Error ? e.message : String(e)}`);
      }
      const url = ctx.absoluteUrl(chapter.url);
      const body = await http.getText(url);
      const doc = html.parse(body, url);
      if (doc.exists("svg.lucide-lock")) throw lockedError();
      const fromPayload = imagesFromNextPayload(doc.scripts());
      if (fromPayload !== undefined && fromPayload.length > 0) return fromPayload.map((u): PageInput => ({ url: u }));
      const pages: PageInput[] = [];
      for (const img of doc.select("main section img")) {
        const src = img.imageSrc();
        if (src !== null) pages.push({ url: ctx.absoluteUrl(src) });
      }
      if (pages.length === 0) throw errors.parse(`No images for ${ctx.absoluteUrl(chapter.url)}`);
      return pages;
    },

    async getFilterOptions(): Promise<FilterOptions> {
      // The API host answers where the site itself sits behind a challenge.
      const root = await http.getJson(`https://${apiDomain()}/api/genres`);
      const tags: Tag[] = [];
      if (Array.isArray(root)) {
        for (const genre of root) {
          const id = intOf(genre, "id");
          const name = strOf(genre, "name")?.trim();
          if (id === undefined || name === undefined || name === "") continue;
          tags.push({ id: String(id), title: text.titleCase(name) });
        }
      }
      const unique = uniqueBy(tags, (t) => t.id);
      unique.sort((a, b) => {
        const x = a.title.toLowerCase();
        const y = b.title.toLowerCase();
        return x < y ? -1 : x > y ? 1 : 0;
      });
      return { availableTags: unique, availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
