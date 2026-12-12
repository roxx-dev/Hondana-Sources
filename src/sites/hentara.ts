import {
  type ChapterInput,
  dates,
  defineSource,
  http,
  type MangaInput,
  type PageInput,
  type SortOrder,
  type Tag,
  text,
} from "hondana";
import { get, isObject, strOf, type JsonObject } from "../lib/json";
import { intOf, nonEmptyStr, objects, strings } from "../lib/json";
import { queryText, uniqueBy } from "../lib/text";
import { toAbsoluteUrl } from "../lib/url";

/**
 * Hentara serves its whole catalogue as static JSON, so listing, search and filters run here
 * over one cached index.
 */
const PAGE_SIZE = 60;
const INDEX_LIFETIME_MS = 10 * 60 * 1000;

/** `genres` holds `{slug, name}` objects or bare names (keyed by their lowercase form). */
function genres(comic: unknown): [string, string][] {
  const items = get(comic, "genres");
  if (!Array.isArray(items)) return [];
  const out: [string, string][] = [];
  for (const item of items) {
    if (isObject(item)) {
      const slug = strOf(item, "slug");
      if (slug !== undefined) out.push([slug, strOf(item, "name") ?? slug]);
    } else if (typeof item === "string") {
      out.push([item.toLowerCase(), item]);
    }
  }
  return out;
}

/** Position in the index's `featured.popular` list; the first occurrence wins. */
function popularRank(index: unknown): Map<string, number> {
  const featured = strings(get(get(index, "featured"), "popular")) ?? [];
  const rank = new Map<string, number>();
  featured.forEach((slug, i) => {
    if (!rank.has(slug)) rank.set(slug, i);
  });
  return rank;
}

function updated(comic: JsonObject): string {
  return strOf(comic, "updated_at") ?? "";
}

function cmp<T extends string | number>(a: T, b: T): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export default defineSource((ctx) => {
  let cached: { at: number; value: unknown } | null = null;

  const data = () => `https://${ctx.domain()}/r2-data`;

  async function index(): Promise<unknown> {
    if (cached !== null && Date.now() - cached.at < INDEX_LIFETIME_MS) return cached.value;
    const root: unknown = await http.getJson(`${data()}/index.json`);
    const value = isObject(root) ? root : {};
    cached = { at: Date.now(), value };
    return value;
  }

  function mangaFrom(json: JsonObject): (MangaInput & { tags: Tag[] }) | null {
    const slug = nonEmptyStr(json, "slug");
    const title = nonEmptyStr(json, "title");
    if (slug === undefined || title === undefined) return null;
    const url = `/comic/${slug}`;
    const tags = genres(json).map(([id, name]) => ({ id, title: text.titleCase(name) }));
    const cover = "cover_url" in json ? json["cover_url"] : json["thumbnail_url"];
    const description = strOf(json, "description");
    const stripped = description === undefined ? "" : text.stripHtml(description);
    return {
      url,
      title,
      publicUrl: toAbsoluteUrl(url, ctx.domain()),
      isNsfw: true,
      coverUrl: typeof cover === "string" && cover !== "" ? cover : null,
      tags: uniqueBy(tags, (t) => t.id),
      description: stripped === "" ? null : stripped,
    };
  }

  return {
    sortOrders: ["POPULARITY", "UPDATED", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order: SortOrder, filter) {
      const root = await index();
      let comics = objects(get(root, "comics"));

      const query = queryText(filter)?.toLowerCase();
      if (query !== undefined) {
        comics = comics.filter((c) => {
          const title = strOf(c, "title");
          return title !== undefined && title.toLowerCase().includes(query);
        });
      }
      if (filter.tags.length > 0) {
        comics = comics.filter((comic) => {
          const have = new Set(genres(comic).map(([slug]) => slug));
          return filter.tags.every((t) => have.has(t.id));
        });
      }

      if (order === "UPDATED") {
        comics = [...comics].sort((a, b) => cmp(updated(b), updated(a)));
      } else if (order === "ALPHABETICAL") {
        comics = [...comics].sort((a, b) => cmp((strOf(a, "title") ?? "").toLowerCase(), (strOf(b, "title") ?? "").toLowerCase()));
      } else {
        // Site's "popular" picks, then views (mostly zero), then newest.
        const rank = popularRank(root);
        const rankOf = (c: JsonObject) => rank.get(strOf(c, "slug") ?? "") ?? Infinity;
        const views = (c: JsonObject) => intOf(c, "view_count") ?? 0;
        comics = [...comics].sort(
          (l, r) => cmp(rankOf(l), rankOf(r)) || cmp(views(r), views(l)) || cmp(updated(r), updated(l)),
        );
      }

      if (offset >= comics.length) return [];
      const out: MangaInput[] = [];
      for (const c of comics.slice(offset, offset + PAGE_SIZE)) {
        const m = mangaFrom(c);
        if (m !== null) out.push(m);
      }
      return out;
    },

    async getDetails(manga) {
      const slug = manga.url.slice(manga.url.lastIndexOf("/") + 1);
      const root: unknown = await http.getJson(`${data()}/comics/${slug}.json`);
      const comic = get(root, "comic");
      const details = isObject(comic) ? mangaFrom(comic) : null;

      const chapters: (ChapterInput & { number: number })[] = [];
      for (const episode of objects(get(root, "episodes"))) {
        if (!("episode_number" in episode)) continue;
        const raw = episode["episode_number"];
        const number = intOf(raw) ?? (typeof raw === "number" ? Math.trunc(raw) : undefined);
        if (number === undefined) continue;
        const title = strOf(episode, "title")?.trim();
        chapters.push({
          url: `/episodes/${slug}/${number}`,
          name: `Episode ${number}` + (title ? ` – ${title}` : ""),
          number: Math.fround(number),
          uploadDate: dates.parseIsoStrict(strOf(episode, "created_at"), true),
        });
      }
      chapters.sort((a, b) => cmp(a.number, b.number));

      return {
        url: manga.url,
        title: details?.title ?? manga.title,
        isNsfw: true,
        coverUrl: manga.coverUrl ?? details?.coverUrl ?? null,
        tags: details !== null && details.tags.length > 0 ? details.tags : manga.tags,
        chapters,
        description: details?.description ?? manga.description ?? null,
        largeCoverUrl: details?.coverUrl ?? null,
      };
    },

    async getPages(chapter) {
      const root: unknown = await http.getJson(`${data()}${chapter.url}.json`);
      const rows = [...objects(get(root, "pages"))].sort((a, b) => cmp(intOf(a, "page_number") ?? 0, intOf(b, "page_number") ?? 0));
      const pages: PageInput[] = [];
      for (const p of rows) {
        const u = nonEmptyStr(p, "image_url");
        if (u !== undefined) pages.push({ url: u });
      }
      return pages;
    },

    async getFilterOptions() {
      const root = await index();
      const tags: Tag[] = [];
      for (const genre of objects(get(root, "genres"))) {
        const slug = strOf(genre, "slug");
        if (slug === undefined) continue;
        tags.push({ id: slug, title: text.titleCase(strOf(genre, "name") ?? slug) });
      }
      return { availableTags: tags };
    },
  };
});
