import {
  dates,
  defineSource,
  errors,
  http,
  text,
  type ChapterInput,
  type MangaInput,
  type SortOrder,
  type Tag,
} from "hondana";
import {
  asInt,
  formatNumber,
  httpStatusOf,
  lastPathSegment,
  objects,
  prop,
  queryText,
  sortedJson,
  strings,
  toAbsoluteUrl,
  uniqueBy,
  urlEncode,
} from "../lib/sites-4-util";

/**
 * hiperdex.com: a JS app on a tRPC API. Catalogue, details and chapter lists come from its open
 * procedures; chapter pages are served only to the site's own reader, so chapters open on the site
 * (`ReadOnWebsite`) in an ad-blocked web view.
 *
 * Since Nov 2026 the API refuses calls ("Invalid or missing API Key") without the `__st` cookie the
 * home page sets (it lasts 3 days). On a refusal the home page is loaded once, the host keeps the
 * cookie, and the call is retried. The frontend's own `x-cfg-auth` header is sent too, as the site does.
 */

const PAGE_SIZE = 30;

/** The header the site's frontend adds to every API call (`main.tsx`, Nov 2026). */
const FRONTEND_HEADER = { "x-cfg-auth": "yceqt7qgu004" };

/** The site's own sort values (its catalog page offers exactly these). */
function sortValue(order: SortOrder): string {
  switch (order) {
    case "UPDATED": return "recent";
    case "POPULARITY": return "popular";
    case "RATING": return "score";
    case "NEWEST": return "newest";
    case "ALPHABETICAL": return "alphabetical";
    default: return "relevance";
  }
}

/** A list in search hits, a JSON-encoded string in series details. */
function alternativeTitles(value: unknown): string[] {
  if (value === undefined) return [];
  const list = strings(value);
  if (list !== null) return list;
  if (typeof value === "string") {
    try {
      return strings(JSON.parse(value)) ?? [];
    } catch (_) {
      return [];
    }
  }
  return [];
}

/** Names arrive as strings or as `{name: …}` objects. */
function names(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const v of value) {
    if (typeof v === "string") out.push(v);
    else {
      const n = prop(v, "name");
      if (typeof n === "string") out.push(n);
    }
  }
  return out;
}

/** Titles mix languages (e.g. English and Brazilian Portuguese): English when there is any. */
function chaptersOf(rows: Record<string, unknown>[], slug: string): ChapterInput[] {
  const live = rows.filter((r) => prop(r, "isDeleted") !== true && (typeof prop(r, "status") === "string" ? prop(r, "status") : "published") === "published");
  const english = live.filter((r) => {
    const l = prop(r, "language");
    return typeof l === "string" && l.toLowerCase().startsWith("en");
  });
  const chosen = english.length === 0 ? live : english;
  const chapters: ChapterInput[] = [];
  for (const row of chosen) {
    const id = asInt(prop(row, "id"));
    const rawNumber = prop(row, "number");
    if (id === undefined || typeof rawNumber !== "number") continue;
    const number = Math.fround(rawNumber);
    const shown = formatNumber(number);
    const titleRaw = prop(row, "title");
    const title = typeof titleRaw === "string" && titleRaw !== "" ? titleRaw : null;
    // `?id=` pins the exact upload; a number alone can match another language's chapter.
    const url = `/manga/${slug}/${shown}?id=${id}`;
    const createdAt = prop(row, "createdAt");
    const language = prop(row, "language");
    chapters.push({
      url,
      name: title !== null ? `Chapter ${shown}: ${title}` : `Chapter ${shown}`,
      number,
      volume: 0,
      uploadDate: typeof createdAt === "string" && createdAt.charAt(19) === "." ? dates.parseIso(createdAt) : 0,
      branch: english.length === 0 && typeof language === "string" ? language : null,
    });
  }
  chapters.sort((a, b) => a.number! - b.number!);
  return chapters;
}

export default defineSource((ctx) => {
  /** GET `/api/trpc/<procedure>?input={"json":…}`; the answer is `result.data.json`. */
  async function call(procedure: string, input?: unknown): Promise<unknown> {
    const domain = ctx.domain();
    let url = `https://${domain}/api/trpc/${procedure}`;
    if (input !== undefined) url += `?input=${urlEncode(sortedJson({ json: input }))}`;
    let root: unknown;
    try {
      root = await http.getJson(url, FRONTEND_HEADER);
    } catch (e) {
      const status = httpStatusOf(e);
      if (status !== 401 && status !== 403) throw e;
      // Earn the site's `__st` cookie the way a visitor does, then try once more.
      await http.get(`https://${domain}/`);
      root = await http.getJson(url, FRONTEND_HEADER);
    }
    const data = prop(prop(prop(root, "result"), "data"), "json");
    if (data === undefined) throw errors.parse(`${domain} answered ${procedure} without data`);
    return data;
  }

  function tagNamed(name: string): Tag {
    // The catalogue filters by slug or name alike.
    return { id: name.toLowerCase().replace(/ /g, "-"), title: name };
  }

  function mangaFrom(item: unknown, domain: string): MangaInput | null {
    const slug = prop(item, "slug");
    const title = prop(item, "title");
    if (typeof slug !== "string" || slug === "" || typeof title !== "string" || title === "") return null;
    const url = `/manga/${slug}`;
    const tags = (strings(prop(item, "genres")) ?? []).map(tagNamed);
    const score = prop(item, "score");
    const cover = prop(item, "coverUrl");
    const status = prop(item, "status");
    const synopsis = prop(item, "synopsis");
    return {
      url,
      title,
      altTitle: alternativeTitles(prop(item, "alternativeTitles"))[0] ?? null,
      publicUrl: toAbsoluteUrl(url, domain),
      rating: typeof score === "number" ? Math.fround(score / 5) : -1,
      isNsfw: true,
      coverUrl: typeof cover === "string" ? cover : null,
      tags: uniqueBy(tags, (t) => t.id),
      state: typeof status === "string" ? text.stateFromLabel(status) : null,
      author: names(prop(item, "authors"))[0] ?? null,
      description: typeof synopsis === "string" ? synopsis : null,
    };
  }

  return {
    sortOrders: ["UPDATED", "POPULARITY", "RATING", "NEWEST", "ALPHABETICAL", "RELEVANCE"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const filters: Record<string, unknown> = {};
      if (filter.tags.length > 0) filters["genres"] = filter.tags.map((t) => t.id);
      const input = {
        q: queryText(filter) ?? "",
        sort: sortValue(order),
        filters,
        limit: PAGE_SIZE,
        offset,
        maxRating: "pornographic",
      };
      const json = await call("search.query", input);
      const domain = ctx.domain();
      return objects(prop(json, "hits"))
        .map((h) => mangaFrom(h, domain))
        .filter((m): m is MangaInput => m !== null);
    },

    async getDetails(manga) {
      const slug = lastPathSegment(manga.url);
      const series = await call("series.bySlugWithGenres", { slug });
      const seriesId = asInt(prop(series, "id"));
      if (seriesId === undefined) throw errors.parse(`No series data for ${slug}`);
      const base = mangaFrom(series, ctx.domain());
      const rows = await call("series.chapters", { seriesId });
      const chapters = chaptersOf(objects(rows), slug);
      if (base === null) return { url: manga.url, title: manga.title, isNsfw: true, chapters };
      const out: MangaInput = {
        url: manga.url,
        title: base.title,
        rating: base.rating ?? -1,
        isNsfw: true,
        tags: base.tags ?? [],
        chapters,
      };
      if (base.altTitle) out.altTitle = base.altTitle;
      if (base.coverUrl) out.coverUrl = base.coverUrl;
      if (base.state) out.state = base.state;
      if (base.author) out.author = base.author;
      if (base.description !== null && base.description !== undefined) out.description = base.description;
      return out;
    },

    async getPages(chapter) {
      throw errors.readOnWebsite(toAbsoluteUrl(chapter.url, ctx.domain()));
    },

    async getFilterOptions() {
      const rows = await call("search.genres");
      const tags: Tag[] = [];
      for (const row of objects(rows)) {
        const slug = prop(row, "slug");
        const name = prop(row, "name");
        if (typeof slug !== "string" || slug === "" || typeof name !== "string") continue;
        tags.push({ id: slug, title: name });
      }
      return { availableTags: tags };
    },
  };
});
