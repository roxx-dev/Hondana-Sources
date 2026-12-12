import {
  type ChapterInput,
  type ContentType,
  dates,
  defineSource,
  errors,
  http,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type SortOrder,
  type Tag,
  text,
} from "hondana";
import { get, isObject, numOf, strOf } from "../lib/json";
import { intOf, objects, strings } from "../lib/json";
import { formatNumber, queryText, uniqueBy } from "../lib/text";
import { urlEncode } from "../lib/url";

const PAGE_SIZE = 24;
const CHAPTER_BATCH = 100;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
const TYPES: ContentType[] = ["MANHWA", "MANGA", "MANHUA"];

/** The API pages by cursor, the app by offset: cursors are kept per query and page. */
const cursors = new Map<string, string>();

function cursorParam(cursor: string | null): string {
  return cursor === null ? "" : `&cursor=${urlEncode(cursor)}`;
}

/** The listing path without a cursor; also the cursor store's key prefix. */
function listBase(order: SortOrder, filter: ListFilter): string {
  let base = `/series?limit=${PAGE_SIZE}`;
  const q = queryText(filter);
  if (q !== undefined) base += `&q=${urlEncode(q)}`;
  switch (order) {
    case "NEWEST": base += "&sort=latest"; break;
    case "NEWEST_ASC": base += "&sort=latest&dir=asc"; break;
    case "POPULARITY": base += "&sort=popularity"; break;
    case "POPULARITY_ASC": base += "&sort=popularity&dir=asc"; break;
    case "RATING": base += "&sort=rating"; break;
    case "RATING_ASC": base += "&sort=rating&dir=asc"; break;
    case "UPDATED_ASC": base += "&sort=updated&dir=asc"; break;
    default: base += "&sort=updated";
  }
  // Genres match any by default; the app's multi-select means all.
  for (const tag of filter.tags) base += `&genre=${urlEncode(tag.id)}`;
  if (filter.tags.length > 1) base += "&genreMatch=all";
  for (const tag of filter.tagsExclude) base += `&excludeGenre=${urlEncode(tag.id)}`;
  for (const state of filter.states) {
    switch (state) {
      case "ONGOING": base += "&status=ongoing"; break;
      case "FINISHED": base += "&status=completed"; break;
      case "PAUSED": base += "&status=hiatus"; break;
      case "ABANDONED": base += "&status=cancelled"; break;
    }
  }
  for (const kind of filter.contentTypes) {
    switch (kind) {
      case "MANHWA": base += "&type=manhwa"; break;
      case "MANGA": base += "&type=manga"; break;
      case "MANHUA": base += "&type=manhua"; break;
    }
  }
  const year = filter.year;
  if (year !== null && year !== undefined && year >= 1900 && year <= 2100) base += `&year=${year}`;
  const author = filter.author?.trim();
  if (author) base += `&creator=${urlEncode(author)}`;
  return base;
}

/** Fropi: a small translation site with a public JSON API. Coin-locked chapters are left out. */
export default defineSource((ctx) => {
  async function api(path: string): Promise<unknown> {
    const domain = ctx.domain();
    const root = await http.getJson(`https://${domain}/api/v1${path}`, { Referer: `https://${domain}/` });
    const error = get(root, "error");
    if (isObject(error)) throw errors.parse(`Fropi: ${strOf(error, "message") ?? "request failed"}`);
    return root;
  }

  function mangaFrom(row: unknown, domain: string): MangaInput | null {
    const slug = strOf(row, "slug");
    const title = strOf(row, "title");
    if (!slug || !title) return null;
    const url = `/series/${slug}`;
    const tags: Tag[] = uniqueBy((strings(get(row, "genres")) ?? []).map((g) => ({ id: g, title: g })), (t) => t.id);
    const rating = numOf(row, "rating") ?? 0;
    const cover = strOf(get(row, "cover"), "url");
    const description = strOf(row, "description")?.trim();
    const alt = strings(get(row, "altTitles"))?.[0];
    const state = text.stateFromLabel(strOf(row, "status") ?? "");
    const m: MangaInput = { url, title, publicUrl: `https://${domain}${url}` };
    // Fields left out keep the value of `base` (the host merges only returned fields).
    if (alt !== undefined) m.altTitle = alt;
    if (rating > 0) m.rating = Math.fround(rating / 5);
    if (cover) m.coverUrl = cover;
    if (tags.length > 0) m.tags = tags;
    if (state !== null) m.state = state;
    if (description) m.description = description;
    return m;
  }

  async function loadChapters(seriesPath: string): Promise<ChapterInput[]> {
    const rows: Record<string, unknown>[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 50; i++) {
      const root: unknown = await api(`${seriesPath}/chapters?limit=${CHAPTER_BATCH}${cursorParam(cursor)}`);
      rows.push(...objects(get(root, "items")));
      const next = strOf(root, "nextCursor");
      if (next === undefined) break;
      cursor = next;
    }
    const chapters: ChapterInput[] = [];
    for (const row of rows) {
      if (get(get(row, "access"), "locked") === true) continue;
      const id = strOf(row, "id");
      if (!id) continue;
      const number = Math.fround(numOf(row, "number") ?? 0);
      const numberText = formatNumber(number);
      const title = strOf(row, "title")?.trim();
      const translator = strOf(row, "translator");
      const published = strOf(row, "publishedAt");
      chapters.push({
        url: `${seriesPath}/chapters/${id}`,
        name: title ? `Chapter ${numberText}: ${title}` : `Chapter ${numberText}`,
        number,
        volume: intOf(row, "season") ?? 0,
        scanlator: translator ? translator : null,
        uploadDate: published === undefined ? 0 : dates.parseIsoStrict(published, true),
      });
    }
    chapters.sort((a, b) => (a.volume ?? 0) - (b.volume ?? 0) || (a.number ?? 0) - (b.number ?? 0));
    return chapters;
  }

  return {
    sortOrders: ["UPDATED", "UPDATED_ASC", "NEWEST", "NEWEST_ASC", "POPULARITY", "POPULARITY_ASC", "RATING", "RATING_ASC"],
    // `creator` matches a full author or artist name.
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
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const base = listBase(order, filter);
      const target = Math.floor(offset / PAGE_SIZE);
      let page = 0;
      let cursor: string | null = null;
      for (let known = target; known >= 1; known--) {
        const saved = cursors.get(`${base}#${known}`);
        if (saved !== undefined) {
          page = known;
          cursor = saved;
          break;
        }
      }
      for (;;) {
        const root: unknown = await api(base + cursorParam(cursor));
        const next: string | null = strOf(root, "nextCursor") ?? null;
        const key = `${base}#${page + 1}`;
        if (next === null) cursors.delete(key);
        else cursors.set(key, next);
        if (page === target) {
          const domain = ctx.domain();
          const out: MangaInput[] = [];
          for (const row of objects(get(root, "items"))) {
            const m = mangaFrom(row, domain);
            if (m) out.push(m);
          }
          return out;
        }
        if (next === null) return [];
        cursor = next;
        page += 1;
      }
    },

    async getDetails(manga) {
      const [series, chapters] = await Promise.all([api(manga.url), loadChapters(manga.url)]);
      const details = mangaFrom(series, ctx.domain()) ?? { url: manga.url, title: manga.title };
      return { ...details, url: manga.url, title: details.title || manga.title, chapters };
    },

    async getPages(chapter) {
      const root = await api(chapter.url);
      const rows = objects(get(root, "pages"));
      const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => (intOf(a.r, "index") ?? 0) - (intOf(b.r, "index") ?? 0) || a.i - b.i);
      const pages = [];
      for (const { r } of sorted) {
        const url = strOf(r, "url");
        if (url) pages.push({ url });
      }
      return pages;
    },

    async getFilterOptions() {
      const names = new Set<string>();
      // The genre list lives on the API host only.
      try {
        const root = await http.getJson(`https://api.${ctx.domain()}/v1/genres`);
        for (const n of strings(get(root, "items")) ?? []) names.add(n);
      } catch {
        // Falls back to scanning the first pages.
      }
      // Otherwise the small catalogue's genres come from its first pages.
      const scanPages = names.size === 0 ? 4 : 0;
      let cursor: string | null = null;
      for (let i = 0; i < scanPages; i++) {
        const root: unknown = await api(`/series?limit=50&sort=popularity${cursorParam(cursor)}`);
        for (const row of objects(get(root, "items"))) for (const n of strings(get(row, "genres")) ?? []) names.add(n);
        const next = strOf(root, "nextCursor");
        if (next === undefined) break;
        cursor = next;
      }
      return {
        availableTags: [...names].sort().map((n) => ({ id: n, title: n })),
        availableStates: STATES,
        availableContentTypes: TYPES,
      };
    },
  };
});
