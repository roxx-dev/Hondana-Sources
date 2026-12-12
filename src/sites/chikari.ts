import {
  type ChapterInput,
  type ContentType,
  dates,
  defineSource,
  errors,
  http,
  type Manga,
  type MangaInput,
  type MangaState,
  type PageInput,
  type Tag,
  text,
} from "hondana";
import { get, isObject, strOf } from "../lib/json";
import { boolOf, intOf, nonEmptyStr, numOf, objects, strings } from "../lib/json";
import { formatNumberF64, parseInt32, queryText, uniqueBy } from "../lib/text";
import { urlEncode } from "../lib/url";
import { PAGE_FETCH_LIMIT } from "../lib/async";

/**
 * chikari.moe: a JSON API aggregator. Several groups can share a chapter number; the API picks
 * one scan to read, so each number is one chapter credited to every group that has it.
 *
 * The Rust source gave each chapter the id `generate_uid("<series path>/<number>")`. Scripts can't
 * set ids (the runtime hashes the chapter URL), so a chapter's URL is `<series path>/<number>`:
 * the same hash. `getPages` accepts that and the `<series path>/chapters/<number>` older saved
 * chapters carry.
 */
const PAGE_SIZE = 24;
const CHAPTER_BATCH = 200;
/** How many chapter batches to request at once. */
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED", "UPCOMING"];
/** `COMICS` is the site's OEL (original English-language) type. */
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA", "COMICS"];

export default defineSource((ctx) => {
  async function get_(path: string): Promise<unknown> {
    const domain = ctx.domain();
    return http.getJson(`https://${domain}/api${path}`, { Referer: `https://${domain}/` });
  }

  function tagOf(genre: unknown): Tag | null {
    const id = nonEmptyStr(genre, "slug");
    const title = nonEmptyStr(genre, "name");
    return id === undefined || title === undefined ? null : { id, title };
  }

  function mangaFrom(row: unknown, base?: Manga): MangaInput | null {
    const slug = nonEmptyStr(row, "slug");
    const title = nonEmptyStr(row, "title");
    if (slug === undefined || title === undefined) return null;
    const url = `/series/${slug}`;
    const tags = uniqueBy(
      objects(get(row, "genres")).flatMap((g) => tagOf(g) ?? []),
      (t) => t.id,
    );
    const authors = objects(get(row, "authors")).flatMap((a) => strOf(a, "name") ?? []);
    const rating = numOf(row, "rating");
    const status = strOf(row, "status");
    return {
      url,
      title,
      altTitle: strings(get(row, "alt_titles"))?.[0] ?? base?.altTitle ?? null,
      publicUrl: `https://${ctx.domain()}${url}`,
      rating: rating === undefined ? (base?.rating ?? -1) : Math.fround(rating / 10),
      isNsfw: boolOf(row, "is_nsfw") ?? base?.isNsfw ?? false,
      coverUrl: nonEmptyStr(row, "cover_url") ?? base?.coverUrl ?? null,
      tags: tags.length === 0 ? (base?.tags ?? []) : tags,
      state: (status === undefined ? null : text.stateFromLabel(status)) ?? base?.state ?? null,
      author: authors.length === 0 ? (base?.author ?? null) : authors.join(", "),
      description: strOf(row, "description")?.trim() || (base?.description ?? null),
    };
  }

  async function loadChapters(seriesPath: string): Promise<ChapterInput[]> {
    const path = (offset: number) => `${seriesPath}/chapters?limit=${CHAPTER_BATCH}&offset=${offset}`;
    const first = await get_(path(0));
    const rows = [...objects(get(first, "items"))];
    // The first answer gives the total and the batch size: fetch the rest together (at most 50 batches).
    const step = rows.length;
    const total = Math.max(intOf(first, "total") ?? 0, 0);
    if (step > 0 && step < total) {
      const paths: string[] = [];
      for (let k = 1; k < 50 && k * step < total; k++) paths.push(path(k * step));
      for (let i = 0; i < paths.length; i += PAGE_FETCH_LIMIT) {
        const roots = await Promise.all(paths.slice(i, i + PAGE_FETCH_LIMIT).map((p) => get_(p)));
        for (const root of roots) rows.push(...objects(get(root, "items")));
      }
    }

    const seen = new Set<string>();
    const out: ChapterInput[] = [];
    for (const row of [...rows].reverse()) {
      const number = numOf(row, "number");
      if (number === undefined) continue;
      const key = formatNumberF64(number);
      if (seen.has(key)) continue;
      seen.add(key);
      const title = strOf(row, "title")?.trim();
      const groups = objects(get(row, "scans")).flatMap((s) => strOf(s, "name") ?? []);
      const volume = strOf(row, "volume");
      out.push({
        url: `${seriesPath}/${key}`,
        name: title ? `Chapter ${key}: ${title}` : `Chapter ${key}`,
        number: Math.fround(number),
        volume: (volume === undefined ? undefined : parseInt32(volume)) ?? 0,
        scanlator: groups.length === 0 ? null : groups.join(", "),
        uploadDate: dates.parseIsoStrict(strOf(row, "created_at"), true),
      });
    }
    return out;
  }

  return {
    sortOrders: ["UPDATED", "POPULARITY", "RATING", "NEWEST"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isYearSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const query = [`limit=${PAGE_SIZE}`, `offset=${offset}`];
      if (order === "POPULARITY") query.push("sort=popular");
      else if (order === "RATING") query.push("sort=top_rated");
      else if (order === "NEWEST") query.push("sort=added");
      const q = queryText(filter);
      if (q !== undefined) query.push(`q=${urlEncode(q)}`);
      // Genres are ANDed; repeated statuses, types and years are ORed.
      for (const t of filter.tags) query.push(`genre=${urlEncode(t.id)}`);
      for (const t of filter.tagsExclude) query.push(`genre_exclude=${urlEncode(t.id)}`);
      for (const s of filter.states) {
        const status =
          s === "ONGOING"
            ? "releasing"
            : s === "FINISHED"
              ? "completed"
              : s === "PAUSED"
                ? "hiatus"
                : s === "ABANDONED"
                  ? "cancelled"
                  : "upcoming";
        query.push(`status=${status}`);
      }
      for (const t of filter.contentTypes) {
        if (t === "MANGA") query.push("type=manga");
        else if (t === "MANHWA") query.push("type=manhwa");
        else if (t === "MANHUA") query.push("type=manhua");
        else if (t === "COMICS") query.push("type=oel");
      }
      if (typeof filter.year === "number" && filter.year > 0) query.push(`year=${filter.year}`);
      const root = await get_(`/series?${query.join("&")}`);
      const out: MangaInput[] = [];
      for (const m of objects(get(root, "items"))) {
        const manga = mangaFrom(m);
        if (manga !== null) out.push(manga);
      }
      return out;
    },

    async getDetails(manga) {
      const [series, chapters] = await Promise.all([get_(manga.url), loadChapters(manga.url)]);
      if (!isObject(series)) throw errors.notFound(manga.publicUrl);
      const details = mangaFrom(series, manga) ?? { url: manga.url, title: manga.title };
      return { ...details, chapters };
    },

    async getPages(chapter) {
      // `<series>/chapters/<number>` as saved before, or `<series>/<number>`.
      const slash = chapter.url.lastIndexOf("/");
      const series = chapter.url.slice(0, slash);
      const path = series.endsWith("/chapters") ? chapter.url : `${series}/chapters/${chapter.url.slice(slash + 1)}`;
      const root = await get_(path);
      const pages: PageInput[] = (strings(get(root, "pages")) ?? []).filter((p) => p !== "").map((p) => ({ url: p }));
      return pages;
    },

    async getFilterOptions() {
      const genres = await get_("/genres");
      const tags: Tag[] = [];
      for (const g of objects(genres)) {
        const t = tagOf(g);
        if (t !== null) tags.push(t);
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
