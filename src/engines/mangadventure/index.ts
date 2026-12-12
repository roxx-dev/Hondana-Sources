import {
  defineSource,
  errors,
  http,
  text,
  type ChapterInput,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type SortOrder,
  type Tag,
} from "hondana";
import { get, isObject, numOf, strOf } from "../../lib/json";
import { tag } from "../../lib/dom";
import { formatNumber, parseF64, uniqueBy } from "../../lib/text";
import { toAbsoluteUrl, urlEncode } from "../../lib/url";

const PAGE_SIZE = 20;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "ABANDONED", "PAUSED"];

function sortSlug(order: SortOrder): string {
  switch (order) {
    case "ALPHABETICAL": return "title";
    case "ALPHABETICAL_DESC": return "-title";
    case "POPULARITY": return "-views";
    case "POPULARITY_ASC": return "views";
    case "UPDATED_ASC": return "latest_upload";
    default: return "-latest_upload";
  }
}

function statusSlug(state: MangaState): string {
  switch (state) {
    case "FINISHED": return "completed";
    case "ABANDONED": return "canceled";
    case "PAUSED": return "hiatus";
    default: return "ongoing";
  }
}

/** Everything after `page=N`. */
function listParams(order: SortOrder, filter: ListFilter): string {
  let params = "";
  const query = filter.query?.trim() ?? "";
  if (query !== "") params += `&title=${urlEncode(query)}`;
  const author = filter.author?.trim() ?? "";
  if (author !== "") params += `&author=${urlEncode(author)}`;
  // Included categories match any of them; a leading '-' excludes one.
  const categories = [
    ...filter.tags.map((t) => urlEncode(t.id)),
    ...filter.tagsExclude.map((t) => `-${urlEncode(t.id)}`),
  ];
  if (categories.length > 0) params += `&categories=${categories.join(",")}`;
  const state = filter.states[0];
  params += `&status=${state === undefined ? "any" : statusSlug(state)}`;
  return `${params}&sort=${sortSlug(order)}`;
}

/** An array of objects only (all-or-nothing, like the Rust `objects`). */
function objects(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) && v.every(isObject) ? (v as Record<string, unknown>[]) : [];
}

/** An array of strings only, else undefined. */
function strs(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x): x is string => typeof x === "string") ? v : undefined;
}

/** A chapter number as a label: whole numbers keep ".0" ("Chapter 3.0"). */
function floatLabel(n: number): string {
  return Number.isFinite(n) && Number.isInteger(n) && Math.abs(n) < 1e16 ? n.toFixed(1) : formatNumber(n);
}

/** An integer, or a float with no fractional part. */
function intOf(v: unknown, key: string): number | undefined {
  const n = numOf(v, key);
  return n !== undefined && Number.isInteger(n) && Math.abs(n) < 9.0e15 ? n : undefined;
}

/** MangAdventure: a JSON API (`/api/v2`) for everything. */
export default defineSource((ctx) => {
  const apiBase = () => `https://${ctx.domain()}/api/v2`;

  function mangaFrom(entry: Record<string, unknown>, domain: string): MangaInput | undefined {
    const slug = strOf(entry, "slug");
    const title = strOf(entry, "title");
    if (slug === undefined || title === undefined) return undefined;
    return {
      url: slug,
      title,
      publicUrl: toAbsoluteUrl(strOf(entry, "url") ?? `/reader/${slug}/`, domain),
      coverUrl: strOf(entry, "cover") ?? null,
    };
  }

  function chaptersFrom(results: Record<string, unknown>[]): ChapterInput[] {
    const out: ChapterInput[] = [];
    results.forEach((entry, i) => {
      const url = strOf(entry, "url");
      if (url === undefined) return;
      const number = Math.fround(numOf(entry, "number") ?? i + 1);
      // Milliseconds, returned as a string.
      const publishedText = strOf(entry, "published");
      const published = (publishedText === undefined ? undefined : parseF64(publishedText)) ?? numOf(entry, "published");
      const groups = strs(get(entry, "groups"));
      const fullTitle = strOf(entry, "full_title");
      const title = strOf(entry, "title");
      out.push({
        url,
        name:
          (fullTitle !== undefined && fullTitle !== "" ? fullTitle : undefined) ??
          (title !== undefined && title !== "" ? title : undefined) ??
          `Chapter ${floatLabel(number)}`,
        number,
        volume: intOf(entry, "volume") ?? 0,
        scanlator: groups === undefined ? null : groups.join(", "),
        uploadDate: published === undefined ? 0 : Math.trunc(published),
      });
    });
    return out;
  }

  return {
    sortOrders: ["UPDATED", "UPDATED_ASC", "POPULARITY", "POPULARITY_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      // Trailing slash gives "Invalid API endpoint".
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const params = listParams(order, filter);
      const api = apiBase();
      const pageUrl = (n: number) => `${api}/series?page=${n}${params}`;
      let root: unknown;
      try {
        root = await http.getJson(pageUrl(page));
      } catch (error) {
        // Past the last page the API answers 404 "Invalid page.". Only call it the end when the
        // previous page says `last: true`; any other 404 is a real failure and is shown.
        if (errors.httpStatus(error) === 404 && page > 1) {
          let previous: unknown;
          try {
            previous = await http.getJson(pageUrl(page - 1));
          } catch {
            previous = undefined;
          }
          if (get(previous, "last") === true) return [];
        }
        throw error;
      }
      const domain = ctx.domain();
      const out: MangaInput[] = [];
      for (const e of objects(get(root, "results"))) {
        const m = mangaFrom(e, domain);
        if (m !== undefined) out.push(m);
      }
      return out;
    },

    async getDetails(manga) {
      const api = apiBase();
      const [detailsR, chaptersR] = await Promise.allSettled([
        http.getJson(`${api}/series/${manga.url}`),
        http.getJson(`${api}/series/${manga.url}/chapters?date_format=timestamp`),
      ]);
      if (detailsR.status === "rejected") throw detailsR.reason;
      if (chaptersR.status === "rejected") throw chaptersR.reason;
      const details = detailsR.value;
      const chapters = chaptersFrom(objects(get(chaptersR.value, "results")));

      const authors = [...(strs(get(details, "authors")) ?? []), ...(strs(get(details, "artists")) ?? [])];
      const tags: Tag[] = (strs(get(details, "categories")) ?? []).map((c) => tag(c, text.titleCase(c)));
      const stateLabel = strOf(details, "status");
      const description = strOf(details, "description");
      return {
        url: manga.url,
        title: strOf(details, "title") ?? manga.title,
        altTitle: strs(get(details, "aliases"))?.[0] ?? null,
        coverUrl: strOf(details, "cover") ?? undefined,
        tags: uniqueBy(tags, (t) => t.id),
        state: stateLabel === undefined ? null : text.stateFromLabel(stateLabel),
        author: authors[0] ?? null,
        chapters,
        description: description === undefined ? null : text.stripHtml(description),
      };
    },

    async getPages(chapter) {
      // The pages endpoint keys on the chapter's API id, which the script is not given: find it
      // by the chapter's reader URL in its series' chapter list (`/reader/<series>/<vol>/<ch>/`).
      const path = chapter.url.replace(/^https?:\/\/[^/]+/, "");
      const parts = path.split("/").filter((p) => p !== "");
      const readerAt = parts.indexOf("reader");
      const series = readerAt >= 0 ? parts[readerAt + 1] : undefined;
      if (series === undefined) throw errors.parse(`Bad chapter URL ${chapter.url}`);
      const listing = await http.getJson(`${apiBase()}/series/${series}/chapters?date_format=timestamp`);
      const wanted = parts.join("/");
      let id: number | undefined;
      for (const entry of objects(get(listing, "results"))) {
        const url = strOf(entry, "url");
        if (url === undefined || url.replace(/^https?:\/\/[^/]+/, "").split("/").filter((p) => p !== "").join("/") !== wanted) continue;
        id = intOf(entry, "id");
        break;
      }
      if (id === undefined) throw errors.parse(`No chapter id for ${chapter.url}`);

      const root = await http.getJson(`${apiBase()}/chapters/${id}/pages?track=true`);
      const pages: { url: string }[] = [];
      for (const e of objects(get(root, "results"))) {
        const image = strOf(e, "image");
        if (image !== undefined) pages.push({ url: image });
      }
      return pages;
    },

    async getFilterOptions() {
      const root = await http.getJson(`${apiBase()}/categories`);
      const tags: Tag[] = [];
      for (const e of objects(get(root, "results"))) {
        const name = strOf(e, "name") ?? strOf(e, "id");
        if (name === undefined) continue;
        tags.push(tag(name.toLowerCase(), text.titleCase(name)));
      }
      return { availableTags: tags, availableStates: STATES };
    },
  };
});
