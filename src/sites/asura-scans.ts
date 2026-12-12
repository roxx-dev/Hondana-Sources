import {
  dates,
  defineSource,
  errors,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type MangaInput,
  type MangaState,
  type PageInput,
  type Tag,
} from "hondana";
import { get, isObject, strOf } from "../lib/json";
import { nonEmptyStr, numOf, objects, strings } from "../lib/json";
import { formatNumber, queryText, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/** Asura Scans: the site's public JSON API (api.asurascans.com). */
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
const TYPES: ContentType[] = ["MANHWA", "MANHUA", "MANGA"];

/** Strips tags, then decodes three entities in this order (`&amp;quot;` ends as `"`). */
function strippingTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .split("&amp;")
    .join("&")
    .split("&quot;")
    .join('"')
    .split("&#39;")
    .join("'")
    .trim();
}

export default defineSource((ctx) => {
  /** The site's own domain (the API lives on its `api.` subdomain), not the catalogue's API host. */
  const siteDomain = () => {
    const domain = ctx.domain();
    return domain.startsWith("api.") ? domain.slice(4) : domain;
  };
  const apiBase = () => `https://api.${siteDomain()}/api`;

  function tagOf(g: unknown): Tag | null {
    const name = strOf(g, "name");
    const id = nonEmptyStr(g, "slug");
    return name === undefined || id === undefined ? null : { id, title: name };
  }

  function mangaFrom(json: unknown, chapters?: ChapterInput[]): MangaInput | null {
    const slug = nonEmptyStr(json, "slug");
    const title = nonEmptyStr(json, "title");
    if (slug === undefined || title === undefined) return null;
    const domain = siteDomain();
    const publicUrl = strOf(json, "public_url");
    const rating = numOf(json, "rating");
    const status = strOf(json, "status");
    const description = strOf(json, "description");
    const out: MangaInput = {
      url: `/series/${slug}`,
      title,
      altTitle: strings(get(json, "alt_titles"))?.[0] ?? null,
      publicUrl: publicUrl !== undefined ? toAbsoluteUrl(publicUrl, domain) : `https://${domain}/comics/${slug}`,
      rating: rating === undefined ? -1 : Math.fround(rating / 10),
      isNsfw: false,
      coverUrl: strOf(json, "cover") ?? null,
      tags: uniqueBy(
        objects(get(json, "genres")).flatMap((g) => tagOf(g) ?? []),
        (t) => t.id,
      ),
      state: status === undefined ? null : text.stateFromLabel(status),
      author: nonEmptyStr(json, "author") ?? nonEmptyStr(json, "artist") ?? null,
      description: description === undefined ? null : strippingTags(description),
    };
    if (chapters !== undefined) out.chapters = chapters;
    return out;
  }

  return {
    // The browse page's sorts. "Popular" ascending isn't offered: the API answers it by rating.
    sortOrders: ["UPDATED", "POPULARITY", "RATING", "RATING_ASC", "NEWEST", "NEWEST_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: 20,

    async getList(offset, order, filter) {
      let sort = "latest";
      let dir = "desc";
      switch (order) {
        case "POPULARITY":
          [sort, dir] = ["popular", "desc"];
          break;
        case "RATING":
          [sort, dir] = ["rating", "desc"];
          break;
        case "RATING_ASC":
          [sort, dir] = ["rating", "asc"];
          break;
        case "NEWEST":
          [sort, dir] = ["newest", "desc"];
          break;
        case "NEWEST_ASC":
          [sort, dir] = ["newest", "asc"];
          break;
        case "ALPHABETICAL":
          [sort, dir] = ["title", "asc"];
          break;
        case "ALPHABETICAL_DESC":
          [sort, dir] = ["title", "desc"];
          break;
        default:
          break;
      }
      // `page` is accepted but ignored. Genres are ANDed; status and type take one value each.
      let url = `${apiBase()}/series?offset=${offset}&limit=20&sort=${sort}&order=${dir}`;
      const query = queryText(filter);
      if (query !== undefined) url += `&search=${urlEncode(query)}`;
      if (filter.tags.length > 0) url += `&genres=${urlEncode(filter.tags.map((t) => t.id).join(","))}`;
      const author = filter.author?.trim();
      if (author) url += `&author=${urlEncode(author)}`;
      for (const t of filter.contentTypes) {
        const kind = t === "MANHWA" ? "manhwa" : t === "MANHUA" ? "manhua" : t === "MANGA" ? "manga" : undefined;
        if (kind !== undefined) {
          url += `&type=${kind}`;
          break;
        }
      }
      const state = filter.states[0];
      if (state !== undefined) {
        const status = state === "FINISHED" ? "completed" : state === "PAUSED" ? "hiatus" : state === "ABANDONED" ? "dropped" : "ongoing";
        url += `&status=${status}`;
      }
      const root: unknown = await http.getJson(url);
      const out: MangaInput[] = [];
      for (const m of objects(get(root, "data"))) {
        const manga = mangaFrom(m);
        if (manga !== null) out.push(manga);
      }
      return out;
    },

    async getDetails(manga) {
      const afterSeries = manga.url.split("/series/").pop() ?? manga.url;
      const slug = afterSeries.split("/")[0] ?? "";
      const api = apiBase();
      const [seriesJson, chapterJson] = await Promise.all([
        http.getJson(`${api}/series/${slug}`),
        http.getJson(`${api}/series/${slug}/chapters`),
      ]);

      const list = objects(get(chapterJson, "data"));
      const chapters: ChapterInput[] = [];
      [...list].reverse().forEach((jo, i) => {
        const chapterSlug = nonEmptyStr(jo, "slug");
        if (chapterSlug === undefined) return;
        const number = Math.fround(numOf(jo, "number") ?? i + 1);
        const title = strOf(jo, "title")?.trim();
        const published = strOf(jo, "published_at");
        chapters.push({
          url: `/series/${slug}/chapters/${chapterSlug}`,
          name: `Chapter ${formatNumber(number)}` + (title ? ` – ${title}` : ""),
          number,
          uploadDate: published === undefined ? 0 : dates.parseIso(published),
        });
      });

      const series = get(seriesJson, "series");
      if (isObject(series)) {
        const merged = mangaFrom(series, chapters);
        if (merged !== null) return merged;
      }
      return { url: manga.url, title: manga.title, chapters };
    },

    async getPages(chapter) {
      const path = chapter.url.startsWith("/") ? chapter.url.slice(1) : chapter.url;
      const root: unknown = await http.getJson(`${apiBase()}/${path}`);
      const data = get(root, "data");

      // New chapters sit behind a paid early-access window.
      if (get(data, "is_locked") === true) {
        throw errors.unsupported("This chapter is in paid early access on AsuraScans — it unlocks for free later.");
      }

      const pages: PageInput[] = [];
      for (const p of objects(get(get(data, "chapter"), "pages"))) {
        const u = nonEmptyStr(p, "url");
        if (u !== undefined) pages.push({ url: u });
      }
      return pages;
    },

    async getFilterOptions() {
      const root: unknown = await http.getJson(`${apiBase()}/genres`);
      const tags: Tag[] = [];
      for (const g of objects(get(root, "data"))) {
        const t = tagOf(g);
        if (t !== null) tags.push(t);
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
