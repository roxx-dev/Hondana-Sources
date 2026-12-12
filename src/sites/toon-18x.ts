import {
  dates,
  defineSource,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type Manga,
  type MangaInput,
  type MangaState,
  type PageInput,
  type Tag,
} from "hondana";
import { get, strOf } from "../lib/json";
import { arrOf, intOf, nonEmptyStr, numOf } from "../lib/json";
import { formatNumber, spaced, uniqueBy } from "../lib/text";
import { urlEncode } from "../lib/url";

/**
 * Toon18x: the site's own `/api/v1`; `is_premium` chapters are left out.
 *
 * The Rust source gave each chapter the id `generate_uid("toon18x-<id>")`. Scripts can't set ids
 * (the runtime hashes the chapter URL), so the chapter URL is `toon18x-<id>`: the same hash.
 * `getPages` accepts that and the bare `<id>` older saved chapters carry.
 */
/** The API's `per_page` cap. */
const PAGE_SIZE = 24;
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA"];
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
const CHAPTER_PREFIX = "toon18x-";

function statusKey(state: MangaState): string | undefined {
  switch (state) {
    case "ONGOING":
      return "ongoing";
    case "FINISHED":
      return "completed";
    case "PAUSED":
      return "hiatus";
    case "ABANDONED":
      return "cancelled";
    default:
      return undefined;
  }
}

/** The type's lowercased name, as the site's filter expects. */
function typeKey(t: ContentType): string {
  return t.toLowerCase();
}

/** Entries are plain names or `{name}`/`{title}` objects. */
function names(list: unknown, key: string): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const v of list) {
    const s = typeof v === "string" ? v : strOf(v, key);
    if (s !== undefined && s !== "") out.push(s);
  }
  return out;
}

function tagOf(row: unknown): Tag | null {
  const id = nonEmptyStr(row, "slug");
  const title = nonEmptyStr(row, "name");
  return id === undefined || title === undefined ? null : { id, title };
}

export default defineSource((ctx) => {
  async function json(path: string): Promise<unknown> {
    const domain = ctx.domain();
    return http.getJson(`https://${domain}/api/v1${path}`, {
      Referer: `https://${domain}/`,
      Accept: "application/json",
    });
  }

  function mangaFrom(row: unknown, base?: Manga): MangaInput | null {
    const slug = nonEmptyStr(row, "slug");
    const title = nonEmptyStr(row, "title");
    if (slug === undefined || title === undefined) return null;
    const url = `/manga/${slug}`;
    const tags = uniqueBy(
      arrOf(row, "genres").flatMap((g) => tagOf(g) ?? []),
      (t) => t.id,
    );
    const avg = numOf(row, "rating_avg");
    const rating = avg !== undefined && avg > 0 ? Math.fround(avg / 5) : undefined;
    const people = [...names(get(row, "authors"), "name"), ...names(get(row, "artists"), "name")];
    const status = strOf(row, "status");
    return {
      url,
      title,
      altTitle: names(get(row, "alternative_titles"), "title")[0] ?? base?.altTitle ?? null,
      publicUrl: `https://${ctx.domain()}${url}`,
      rating: rating ?? base?.rating ?? -1,
      isNsfw: true,
      coverUrl: nonEmptyStr(row, "cover_image_url") ?? base?.coverUrl ?? null,
      tags: tags.length === 0 ? (base?.tags ?? []) : tags,
      state: (status === undefined ? null : text.stateFromLabel(status)) ?? base?.state ?? null,
      author: people[0] ?? base?.author ?? null,
      description: nonEmptyStr(row, "synopsis") ?? base?.description ?? null,
    };
  }

  function chapters(list: unknown): ChapterInput[] {
    let rows = arrOf(list, "data").filter((r) => get(r, "is_premium") !== true && get(r, "is_published") !== false);
    rows = uniqueBy(rows, (r) => intOf(get(r, "id")) ?? null);
    const out: (ChapterInput & { number: number })[] = [];
    for (const row of rows) {
      const id = intOf(row, "id");
      if (id === undefined) continue;
      const number = Math.fround(numOf(row, "chapter_number") ?? 0);
      const title = spaced(strOf(row, "title"));
      const volume = intOf(row, "volume_number");
      const published = strOf(row, "published_at");
      out.push({
        url: `${CHAPTER_PREFIX}${id}`,
        name: `Chapter ${formatNumber(number)}` + (title === undefined ? "" : ` – ${title}`),
        number,
        volume: volume ?? 0,
        uploadDate: published === undefined ? 0 : dates.parseIso(published),
      });
    }
    return out.sort((a, b) => (a.number < b.number ? -1 : a.number > b.number ? 1 : 0));
  }

  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "RATING"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const query = [`page=${Math.floor(offset / PAGE_SIZE) + 1}`, `per_page=${PAGE_SIZE}`];
      const q = spaced(filter.query);
      if (q !== undefined) query.push(`q=${urlEncode(q)}`);
      if (order === "UPDATED") query.push("sort=updated");
      else if (order === "POPULARITY") query.push("sort=views");
      else if (order === "RATING") query.push("sort=rating");
      // newest is the default
      const tag = filter.tags[0];
      if (tag !== undefined) query.push(`genre=${urlEncode(tag.id)}`);
      const state = filter.states[0];
      const status = state === undefined ? undefined : statusKey(state);
      if (status !== undefined) query.push(`status=${status}`);
      const type = filter.contentTypes[0];
      if (type !== undefined && TYPES.includes(type)) query.push(`type=${typeKey(type)}`);
      const root = await json(`/manga?${query.join("&")}`);
      const out: MangaInput[] = [];
      for (const r of arrOf(root, "data")) {
        const m = mangaFrom(r);
        if (m !== null) out.push(m);
      }
      return out;
    },

    async getDetails(manga) {
      const parts = manga.url.split("/").filter((s) => s !== "");
      const slug = parts[parts.length - 1] ?? "";
      const [info, list] = await Promise.all([json(`/manga/${slug}`), json(`/manga/${slug}/chapters`)]);
      const data = get(info, "data");
      const details = typeof data === "object" && data !== null && !Array.isArray(data) ? mangaFrom(data, manga) : null;
      return { ...(details ?? { url: manga.url, title: manga.title }), chapters: chapters(list) };
    },

    async getPages(chapter) {
      const id = chapter.url.startsWith(CHAPTER_PREFIX) ? chapter.url.slice(CHAPTER_PREFIX.length) : chapter.url;
      const root = await json(`/chapters/${id}`);
      const rows = [...arrOf(get(root, "data"), "pages")].sort(
        (a, b) => (intOf(a, "page_number") ?? 0) - (intOf(b, "page_number") ?? 0),
      );
      const pages: PageInput[] = [];
      for (const r of rows) {
        const u = nonEmptyStr(r, "image_url");
        if (u !== undefined) pages.push({ url: u });
      }
      return pages;
    },

    async getFilterOptions() {
      const root = await json("/genres");
      const tags: Tag[] = [];
      for (const r of arrOf(root, "data")) {
        const t = tagOf(r);
        if (t !== null) tags.push(t);
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
