import {
  dates,
  defineSource,
  errors,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type SortOrder,
  type Tag,
} from "hondana";
import { get, isObject, strOf } from "../lib/json";
import { intOf, objects, strings, trimmedStr } from "../lib/json";
import { queryText, uniqueBy } from "../lib/text";
import { urlEncode, urlPath } from "../lib/url";

const API = "https://api.comizy.io";
const PAGE_SIZE = 20;
const MAX_PAGE = 500;
const ADULT_GENRES = ["adult", "smut", "hentai"];
const STATES: MangaState[] = ["ONGOING", "FINISHED"];
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA"];

function typeParam(kind: ContentType): string | null {
  switch (kind) {
    case "MANGA": return "manga";
    case "MANHWA": return "manhwa";
    case "MANHUA": return "manhua";
    default: return null;
  }
}

/** `/slug` or `/slug/chapter-slug` → its segments. */
function segments(url: string): string[] {
  return (urlPath(url) ?? url).split("/").filter((s) => s !== "");
}

function names(v: unknown): string[] {
  return objects(v).flatMap((o) => trimmedStr(o, "name") ?? []);
}

function genreTags(v: unknown): Tag[] {
  return objects(v).flatMap((g) => {
    const slug = strOf(g, "slug");
    const name = strOf(g, "name");
    return slug === undefined || name === undefined ? [] : [{ id: slug, title: text.titleCase(name) }];
  });
}

/**
 * comizy.io (formerly MangaBuddy): a Next.js front end on a JSON API at api.comizy.io.
 * - list: `titles/search` (20 a page, at most 500 pages deep);
 * - details: `titles/by-slug/<slug>?include=details`, whose chapter list stops at the newest 50,
 *   so the whole list comes from `titles/<id>/chapters`;
 * - pages: `titles/by-slug/<slug>/chapters/<chapter>?include=details`.
 *
 * The catalogue mixes in a large adult section (smut, hentai): this general source leaves the
 * `adult`, `smut` and `hentai` genres out. Page images need the site as referer (403 otherwise);
 * the reader sends it.
 */
export default defineSource((ctx) => {
  async function api(path: string): Promise<unknown> {
    const json = await http.getJson(`${API}/${path}`, {
      Accept: "application/json",
      Referer: `https://${ctx.domain()}/`,
    });
    if (get(json, "success") === false) {
      throw errors.parse(`Comizy: ${strOf(json, "message") ?? "request refused"}`);
    }
    const data = get(json, "data");
    return data === undefined ? null : data;
  }

  function mangaFrom(row: unknown): MangaInput | null {
    const slug = strOf(row, "slug");
    const rawName = trimmedStr(row, "name");
    if (!slug || rawName === undefined) return null;
    const title = text.decodeHtmlEntities(rawName);
    if (title === "") return null;
    const url = `/${slug}`;
    const state = text.stateFromLabel(strOf(row, "status") ?? "");
    return {
      url,
      title,
      altTitle: trimmedStr(row, "alt_name") ?? names(get(row, "alt_names"))[0] ?? null,
      publicUrl: `https://${ctx.domain()}${url}`,
      coverUrl: trimmedStr(row, "cover") ?? null,
      isNsfw: get(row, "is_adult") === true,
      state,
      tags: genreTags(get(row, "genres")),
      description: trimmedStr(row, "summary") ?? null,
    };
  }

  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "RATING", "RELEVANCE"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset: number, order: SortOrder, filter: ListFilter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      // The API refuses to go deeper than page 500 ("maximum browsable depth").
      if (page > MAX_PAGE) return [];
      let path = `titles/search?page=${page}&limit=${PAGE_SIZE}`;
      const query = queryText(filter);
      if (query !== undefined) path += `&q=${urlEncode(query)}`;
      // No sort parameter is the site's "best match"; without a query it lists latest updates.
      if (order === "RELEVANCE" && query !== undefined) path += "";
      else if (order === "NEWEST") path += "&sort=newest";
      else if (order === "POPULARITY") path += "&sort=views";
      else if (order === "RATING") path += "&sort=rating";
      else path += "&sort=latest";
      if (filter.tags.length > 0) path += `&genres=${filter.tags.map((t) => urlEncode(t.id)).join(",")}`;
      let excluded = [...ADULT_GENRES, ...filter.tagsExclude.map((t) => t.id)];
      excluded = excluded.filter((g) => !filter.tags.some((t) => t.id === g));
      if (excluded.length > 0) path += `&exclude=${excluded.map((g) => urlEncode(g)).join(",")}`;
      // One status at a time; both picked is no filter.
      if (filter.states.length === 1) {
        const state = filter.states[0];
        if (state === "ONGOING") path += "&status=ongoing";
        else if (state === "FINISHED") path += "&status=completed";
        else return [];
      }
      for (const t of filter.contentTypes) {
        const kind = typeParam(t);
        if (kind !== null) {
          path += `&type=${kind}`;
          break;
        }
      }
      const author = filter.author?.trim();
      if (author) path += `&author=${urlEncode(author)}`;

      let data: unknown;
      try {
        data = await api(path);
      } catch (e) {
        // A page past the end is refused rather than empty.
        if (page > 1) return [];
        throw e;
      }
      const items = get(data, "items");
      return Array.isArray(items) ? items.flatMap((row) => mangaFrom(row) ?? []) : [];
    },

    async getDetails(manga) {
      const firstSlug = segments(manga.url)[0] ?? "";
      const data = await api(`titles/by-slug/${urlEncode(firstSlug)}?include=details`);
      const title = get(data, "title");
      if (!isObject(title)) throw errors.parse(`Comizy: no title ${firstSlug}`);
      const id = strOf(title, "id") ?? "";
      const slug = strOf(title, "slug") || firstSlug;

      // The details carry only the newest 50 chapters; the list endpoint has them all.
      let full: unknown = null;
      if (id !== "") {
        try {
          full = await api(`titles/${urlEncode(id)}/chapters`);
        } catch {
          full = null;
        }
      }
      const fullRows = full === null ? undefined : get(full, "chapters");
      const titleRows = get(title, "chapters");
      const rowsRaw = Array.isArray(fullRows) && fullRows.length > 0 ? fullRows : Array.isArray(titleRows) ? titleRows : [];
      // Newest first; the API's `number` counts uploads, not the chapter's own number.
      const parsed: { url: string; name: string; date: number }[] = [];
      for (const c of rowsRaw) {
        const chapterSlug = strOf(c, "slug");
        if (!chapterSlug) continue;
        const dateRaw = strOf(c, "updated_at") ?? strOf(c, "updatedAt");
        parsed.push({
          url: `/${slug}/${chapterSlug}`,
          name: trimmedStr(c, "name") ?? "",
          date: dateRaw === undefined ? 0 : dates.parseIso(dateRaw),
        });
      }
      const chapters: ChapterInput[] = uniqueBy(parsed, (r) => r.url)
        .reverse()
        .map((r, index) => {
          const position = index + 1;
          const fromName = text.chapterNumberInUrl(r.name);
          const fromUrl = text.chapterNumberInUrl(r.url);
          return {
            url: r.url,
            name: r.name === "" ? `Chapter ${position}` : r.name,
            number: fromName > 0 ? fromName : fromUrl > 0 ? fromUrl : position,
            uploadDate: r.date,
          };
        });

      const people = names(get(title, "authors")).filter((a) => a.toLowerCase() !== "updating");
      const typeSlug = strOf(get(title, "type"), "slug");
      const hasKind = typeSlug === "manga" || typeSlug === "manhwa" || typeSlug === "manhua";
      const tags = genreTags(get(title, "genres")).filter((t) => !hasKind || !["manga", "manhwa", "manhua"].includes(t.id));
      const base = mangaFrom(title);
      const state = text.stateFromLabel(strOf(title, "status") ?? "");
      const result: MangaInput = {
        url: manga.url,
        title: trimmedStr(title, "name") ?? manga.title,
        isNsfw: base !== null ? base.isNsfw : manga.isNsfw,
        chapters,
      };
      // Fields left out keep the list values.
      if (base?.altTitle) result.altTitle = base.altTitle;
      if (base?.coverUrl) result.coverUrl = base.coverUrl;
      if (tags.length > 0) result.tags = tags;
      if (state !== null) result.state = state;
      if (people.length > 0) result.author = people.join(", ");
      const summary = trimmedStr(title, "summary");
      if (summary !== undefined) result.description = summary;
      return result;
    },

    async getPages(chapter) {
      const parts = segments(chapter.url);
      if (parts.length !== 2) throw errors.parse(`Comizy: odd chapter url ${chapter.url}`);
      const [slug, chapterSlug] = parts as [string, string];
      const data = await api(`titles/by-slug/${urlEncode(slug)}/chapters/${urlEncode(chapterSlug)}?include=details`);
      const chapterJson = get(data, "chapter");
      let urls = strings(get(chapterJson, "images")) ?? [];
      if (urls.length === 0) urls = objects(get(chapterJson, "pages")).flatMap((p) => trimmedStr(p, "url") ?? []);
      return uniqueBy(urls, (u) => u).map((url) => ({ url }));
    },

    async getFilterOptions() {
      const data = await api("genres");
      const items = get(data, "items");
      const tags: Tag[] = [];
      if (Array.isArray(items)) {
        for (const g of items) {
          if ((intOf(g, "titles_count") ?? 1) <= 0) continue;
          const slug = strOf(g, "slug");
          if (ADULT_GENRES.includes(slug ?? "")) continue;
          const name = strOf(g, "name");
          if (slug === undefined || name === undefined) continue;
          tags.push({ id: slug, title: text.titleCase(name) });
        }
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
