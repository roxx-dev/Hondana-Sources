import {
  dates,
  defineSource,
  http,
  text,
  type ChapterInput,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type SortOrder,
  type Tag,
} from "hondana";
import { PAGE_FETCH_LIMIT, settleAll, settleChunked } from "../lib/async";
import { noImages } from "../lib/chapters";
import { get, intOf, nonEmptyStr, objects, strings } from "../lib/json";
import { cmpStr, formatNumber, parseF32, queryText, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/** StoneScape: the site's JSON API (`/api/series`); novels are filtered out. */

const PAGE_SIZE = 24;
/** The API's largest page. */
const CATALOGUE_PAGE = 50;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
/** How many pages of a paged list to request at once. */

/** `/api/series?…`; `contentType` skips the novels. */
function listPath(offset: number, order: SortOrder, filter: ListFilter): string {
  let url = `/api/series?page=${Math.floor(offset / PAGE_SIZE) + 1}&limit=${PAGE_SIZE}&contentType=manhwa`;
  switch (order) {
    case "POPULARITY": url += "&sort=popular_month"; break;
    case "ALPHABETICAL": url += "&sort=title"; break;
    case "ALPHABETICAL_DESC": url += "&sort=title_desc"; break;
    default: break; // latest
  }
  const query = queryText(filter);
  if (query !== undefined) url += `&search=${urlEncode(query)}`;
  if (filter.tags.length > 0) {
    const ids = filter.tags.map((t) => t.id).sort(cmpStr);
    url += `&genres=${ids.join(",")}`;
  }
  const status = (() => {
    switch (filter.states[0]) {
      case "ONGOING": return "ongoing";
      case "FINISHED": return "completed";
      case "PAUSED": return "hiatus";
      case "ABANDONED": return "dropped";
      default: return undefined;
    }
  })();
  if (status !== undefined) url += `&status=${status}`;
  return url;
}

export default defineSource((ctx) => {
  const base = () => `https://${ctx.domain()}`;

  function mangaFrom(json: unknown, domain: string): MangaInput | null {
    const slug = nonEmptyStr(json, "slug");
    const title = nonEmptyStr(json, "title");
    if (slug === undefined || title === undefined) return null;
    const url = `/series/${slug}`;
    const tags: Tag[] = (strings(get(json, "genres")) ?? []).map((g) => ({
      id: g,
      title: text.titleCase(g.replace(/-/g, " ")),
    }));
    const people = [get(json, "author"), get(json, "artist")]
      .filter((p): p is string => typeof p === "string")
      .map((p) => p.trim())
      .filter((p) => p !== "");
    const author = uniqueBy(people, (p) => p).join(", ");
    const rating = get(json, "averageRating");
    const cover = nonEmptyStr(json, "coverUrl");
    const description = typeof get(json, "description") === "string" ? text.stripHtml(get(json, "description") as string) : "";
    const status = get(json, "publicationStatus");
    return {
      url,
      title,
      altTitle: nonEmptyStr(json, "originalTitle") ?? null,
      publicUrl: toAbsoluteUrl(url, domain),
      rating: typeof rating === "number" && rating > 0 ? Math.fround(rating / 5) : -1,
      coverUrl: cover === undefined ? null : toAbsoluteUrl(cover, domain),
      tags: uniqueBy(tags, (t) => t.id),
      state: typeof status === "string" ? text.stateFromLabel(status) : null,
      author: author === "" ? null : author,
      description: description === "" ? null : description,
    };
  }

  return {
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const root = await http.getJson(`${base()}${listPath(offset, order, filter)}`);
      const domain = ctx.domain();
      return objects(get(root, "data"))
        .map((m) => mangaFrom(m, domain))
        .filter((m): m is MangaInput => m !== null);
    },

    async getDetails(manga) {
      const parts = manga.url.split("/series/");
      const slug = (parts[parts.length - 1] ?? "").replace(/^\/+|\/+$/g, "");
      const root = base();
      // Both at once; the info request's failure is ignored, the chapters' is not.
      const [info, chaptersRoot] = await settleAll<unknown>([
        http.getJson(`${root}/api/series/by-slug/${slug}`),
        http.getJson(`${root}/api/series/by-slug/${slug}/chapters`),
      ]);
      if (!chaptersRoot!.ok) throw chaptersRoot!.error;
      const chaptersJson = chaptersRoot!.value;
      const details =
        info!.ok && typeof info!.value === "object" && info!.value !== null && !Array.isArray(info!.value)
          ? mangaFrom(info!.value, ctx.domain())
          : null;

      const entries = objects(get(chaptersJson, "chapters")).filter((e) => get(e, "locked") !== true);
      const chapters: ChapterInput[] = [];
      entries.forEach((entry, index) => {
        const id = nonEmptyStr(entry, "chapterId");
        if (id === undefined) return;
        const rawNumber = get(entry, "chapterNumber");
        const number =
          (typeof rawNumber === "string" ? parseF32(rawNumber) : undefined) ??
          (typeof rawNumber === "number" ? Math.fround(rawNumber) : undefined) ??
          index + 1;
        const titleRaw = get(entry, "title");
        const title = typeof titleRaw === "string" ? titleRaw.trim() : "";
        // `publishedAt`, else `createdAt` only when the key is absent.
        const when = get(entry, "publishedAt") !== undefined ? get(entry, "publishedAt") : get(entry, "createdAt");
        chapters.push({
          url: `/chapters/${id}`,
          name: `Chapter ${formatNumber(number)}` + (title !== "" ? ` – ${title}` : ""),
          number,
          uploadDate: typeof when === "string" ? dates.parse("yyyy-MM-dd", Array.from(when).slice(0, 10).join("")) : 0,
        });
      });
      chapters.sort((a, b) => a.number! - b.number!);

      const out: MangaInput = { url: manga.url, title: details?.title ?? manga.title, chapters };
      if (details?.altTitle) out.altTitle = details.altTitle;
      if (details && details.rating !== undefined) out.rating = details.rating;
      if (details?.coverUrl) out.coverUrl = details.coverUrl;
      if (details && details.tags && details.tags.length > 0) out.tags = details.tags;
      if (details?.state) out.state = details.state;
      if (details?.author) out.author = details.author;
      if (details?.description) out.description = details.description;
      return out;
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const root = await http.getJson(`${base()}/api${chapter.url}/pages`);
      const rows = objects(get(root, "pages"));
      // Stable, like `sort_by_key`.
      const sorted = rows
        .map((row, i) => ({ row, i, n: intOf(row, "pageNumber") ?? 0 }))
        .sort((a, b) => a.n - b.n || a.i - b.i)
        .map((x) => x.row);
      const pages = sorted
        // Non-"public" pages need a signed-in session.
        .filter((p) => (typeof get(p, "delivery") === "string" ? get(p, "delivery") : "public") === "public")
        .map((p) => nonEmptyStr(p, "url"))
        .filter((u): u is string => u !== undefined)
        .map((u) => ({ url: toAbsoluteUrl(u, domain) }));
      if (pages.length === 0) throw noImages(chapter.url, domain);
      return pages;
    },

    async getFilterOptions() {
      const root = base();
      // The genre list includes ones no comic uses (only novels, or none): keep those in the catalogue
      // (its first 10 pages: page 1 with the genres, then the rest together).
      const pageUrl = (page: number) => `${root}/api/series?page=${page}&limit=${CATALOGUE_PAGE}&contentType=manhwa`;
      const [genres, first] = await settleAll<unknown>([http.getJson(`${root}/api/genres`), http.getJson(pageUrl(1))]);
      if (!genres!.ok) throw genres!.error;
      const used = new Set<string>();
      const addUsed = (series: unknown) => {
        for (const m of objects(get(series, "data"))) for (const g of strings(get(m, "genres")) ?? []) used.add(g);
      };
      if (first!.ok) {
        addUsed(first!.value);
        const pages = Math.min(intOf(get(first!.value, "pagination"), "totalPages") ?? 0, 10);
        const tasks: (() => Promise<unknown>)[] = [];
        for (let p = 2; p <= pages; p++) tasks.push(() => http.getJson(pageUrl(p)));
        for (const series of await settleChunked(tasks, PAGE_FETCH_LIMIT)) {
          if (!series.ok) break;
          addUsed(series.value);
        }
      }
      const tags: Tag[] = [];
      for (const g of objects(get(genres!.value, "genres"))) {
        const slug = get(g, "slug");
        const label = get(g, "label");
        if (typeof slug !== "string" || typeof label !== "string") continue;
        if (used.size === 0 || used.has(slug)) tags.push({ id: slug, title: label });
      }
      return { availableTags: tags, availableStates: STATES };
    },
  };
});
