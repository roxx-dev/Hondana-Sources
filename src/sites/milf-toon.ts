import {
  dates,
  defineSource,
  http,
  type ChapterInput,
  type MangaInput,
  type MangaState,
  type PageInput,
  type Tag,
} from "hondana";
import { get, strOf } from "../lib/json";
import { arrOf, numOf, trimmedStr } from "../lib/json";
import { queryText } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/**
 * MilfToon (milftoon.xxx). Was a Madara site; by Nov 2026 it is a Vue app over its own JSON API:
 * `/api/catalog` (36 a page; `orderby`, `q`, repeated `genre` (all must match), `status`, `page`,
 * with genre facets), `/api/comics/<slug>` and `/api/comics/<slug>/<chapter>`. Public pages are
 * `/comics/<slug>[/<chapter>]`; those paths are the stored urls, and the API mirrors them.
 */
const PAGE_SIZE = 36;
/** Where the API's relative `coverPath`s live (the app's own constant). */
const CDN = "https://fdc1.azhentai.com";
const STATES: MangaState[] = ["ONGOING", "FINISHED"];

function cdnUrl(path: string): string {
  return path.startsWith("http://") || path.startsWith("https://") ? path : `${CDN}/${path.replace(/^\/+/, "")}`;
}

function stateOf(item: unknown): MangaState | null {
  const status = strOf(item, "status");
  return status === "end" ? "FINISHED" : status === "ongoing" ? "ONGOING" : null;
}

/** List items carry `rating` (0–5, or null); comics carry `ratingSum` / `ratingCount`. */
function rating(item: unknown): number {
  let stars = numOf(item, "rating");
  if (stars === undefined) {
    const count = numOf(item, "ratingCount");
    const sum = numOf(item, "ratingSum");
    if (count !== undefined && count > 0 && sum !== undefined) stars = sum / count;
  }
  return stars === undefined ? -1 : Math.fround(stars / 5);
}

export default defineSource((ctx) => {
  const api = (path: string) => `https://${ctx.domain()}/api${path}`;

  function tagOf(genre: unknown): Tag | null {
    const id = trimmedStr(genre, "slug");
    const title = trimmedStr(genre, "name");
    return id === undefined || title === undefined ? null : { id, title };
  }

  function mangaOf(item: unknown): MangaInput | null {
    const slug = strOf(item, "slug");
    const title = trimmedStr(item, "title");
    if (slug === undefined || title === undefined) return null;
    const url = `/comics/${slug}`;
    const cover = strOf(item, "coverPath");
    return {
      url,
      title,
      altTitle: trimmedStr(item, "altTitles") ?? null,
      publicUrl: toAbsoluteUrl(url, ctx.domain()),
      rating: rating(item),
      isNsfw: true,
      coverUrl: cover === undefined ? null : cdnUrl(cover),
      tags: arrOf(item, "genres").flatMap((g) => tagOf(g) ?? []),
      state: stateOf(item),
      author: trimmedStr(item, "author") ?? null,
    };
  }

  return {
    // `orderby=new` exists but lists in the same order as `latest`.
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const orderby = order === "POPULARITY" ? "views" : order === "ALPHABETICAL" ? "alphabet" : "latest";
      let url = `${api("/catalog")}?orderby=${orderby}&page=${Math.floor(offset / PAGE_SIZE) + 1}`;
      const query = queryText(filter);
      if (query !== undefined) url += `&q=${urlEncode(query)}`;
      for (const tag of filter.tags) url += `&genre=${urlEncode(tag.id)}`;
      // One status at a time; both together is the plain catalogue.
      if (filter.states.length === 1) {
        if (filter.states[0] === "FINISHED") url += "&status=end";
        else if (filter.states[0] === "ONGOING") url += "&status=ongoing";
      }
      const json: unknown = await http.getJson(url);
      const out: MangaInput[] = [];
      for (const i of arrOf(json, "items")) {
        const m = mangaOf(i);
        if (m !== null) out.push(m);
      }
      return out;
    },

    async getDetails(manga) {
      const json: unknown = await http.getJson(api(manga.url));
      const base = mangaOf(json);
      const rows = [...arrOf(json, "chapters")].sort(
        (a, b) => Math.trunc(numOf(a, "position") ?? 0) - Math.trunc(numOf(b, "position") ?? 0),
      );
      const chapters: ChapterInput[] = [];
      rows.forEach((c, i) => {
        const slug = strOf(c, "slug");
        if (slug === undefined) return;
        const name = trimmedStr(c, "name") ?? `Chapter ${i + 1}`;
        const extra = trimmedStr(c, "nameExtend");
        const published = strOf(c, "publishedAt");
        const position = numOf(c, "position");
        chapters.push({
          url: `${manga.url}/${slug}`,
          name: extra === undefined ? name : `${name} ${extra}`,
          number: position === undefined ? i + 1 : Math.fround(position),
          uploadDate: published === undefined ? 0 : dates.parseIso(published),
        });
      });
      const description = trimmedStr(json, "synopsisHtml") ?? null;
      if (base === null) return { url: manga.url, title: manga.title, description, chapters };
      return { ...base, description, chapters, rating: base.rating === -1 ? manga.rating : base.rating };
    },

    async getPages(chapter) {
      const json: unknown = await http.getJson(api(chapter.url));
      const pages: PageInput[] = [];
      for (const p of arrOf(json, "pages")) {
        const src = strOf(p, "src");
        if (src !== undefined) pages.push({ url: cdnUrl(src) });
      }
      return pages;
    },

    async getFilterOptions() {
      const json: unknown = await http.getJson(`${api("/catalog")}?orderby=latest`);
      const tags: Tag[] = [];
      for (const g of arrOf(get(json, "facets"), "genres")) {
        const t = tagOf(g);
        if (t !== null) tags.push(t);
      }
      tags.sort((a, b) => (a.title.toLowerCase() < b.title.toLowerCase() ? -1 : a.title.toLowerCase() > b.title.toLowerCase() ? 1 : 0));
      return { availableTags: tags, availableStates: STATES };
    },
  };
});
