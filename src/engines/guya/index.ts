import {
  SINGLE_PAGE_LIST_SIZE,
  defineSource,
  errors,
  http,
  text,
  type ChapterInput,
  type MangaInput,
  type PageInput,
  type SortOrder,
} from "hondana";
import { parseF32, parseInt32 } from "../../lib/text";
import { get, isObject, numOf, strOf } from "../../lib/json";

/** Guya reader engine: one call returns the whole catalogue. No per-site settings. */
export default defineSource((ctx) => {
  const apiBase = () => `https://${ctx.domain()}/api/series`;

  function catalogue(root: unknown, query: string | null | undefined, order: SortOrder): MangaInput[] {
    if (!isObject(root)) return [];
    const q = query?.trim().toLowerCase() ?? "";
    const list: { updated: number; manga: MangaInput }[] = [];
    for (const [title, entry] of Object.entries(root)) {
      if (!isObject(entry)) continue;
      const slug = strOf(entry, "slug");
      if (slug === undefined) continue;
      if (q !== "" && !title.toLowerCase().includes(q)) continue;
      const cover = strOf(entry, "cover");
      const author = strOf(entry, "author");
      const description = strOf(entry, "description");
      list.push({
        updated: numOf(entry, "last_updated") ?? 0,
        manga: {
          url: `${apiBase()}/${slug}/`,
          title,
          publicUrl: `https://${ctx.domain()}/read/manga/${slug}`,
          coverUrl: cover === undefined ? null : ctx.absoluteUrl(cover),
          author: author ? author : null,
          description: description === undefined ? null : text.stripHtml(description),
        },
      });
    }
    // Alphabetical first (stable), then newest-updated first for UPDATED.
    const key = (m: MangaInput) => m.title.toLowerCase();
    list.sort((a, b) => (key(a.manga) < key(b.manga) ? -1 : key(a.manga) > key(b.manga) ? 1 : 0));
    if (order === "UPDATED") list.sort((a, b) => b.updated - a.updated);
    return list.map((x) => x.manga);
  }

  /** Numeric order; keys that aren't numbers go last. */
  function chapterKeysInOrder(keys: string[]): string[] {
    const value = (k: string) => parseF32(k) ?? 3.4028234663852886e38;
    return [...keys].sort((a, b) => value(a) - value(b));
  }

  function slugOfSeriesUrl(url: string): string {
    const parts = url.split("/api/series/");
    return (parts[parts.length - 1] ?? "").split("/")[0] ?? "";
  }

  function chaptersFrom(root: unknown, seriesUrl: string): ChapterInput[] {
    const chapters = get(root, "chapters");
    if (!isObject(chapters)) return [];
    const slug = slugOfSeriesUrl(seriesUrl);
    const out: ChapterInput[] = [];
    chapterKeysInOrder(Object.keys(chapters)).forEach((key, i) => {
      const entry = chapters[key];
      if (!isObject(entry)) return;
      const title = strOf(entry, "title");
      // Keyed by group; any date will do.
      let released: number | undefined;
      const dates = get(entry, "release_date");
      if (isObject(dates)) {
        for (const v of Object.values(dates)) {
          if (typeof v === "number" && (released === undefined || v > released)) released = v;
        }
      }
      const volume = strOf(entry, "volume");
      out.push({
        url: `https://${ctx.domain()}/api/series/${slug}/${key}`,
        name: title ? `Chapter ${key} – ${title}` : `Chapter ${key}`,
        number: parseF32(key) ?? i + 1,
        volume: (volume === undefined ? undefined : parseInt32(volume)) ?? 0,
        uploadDate: released === undefined ? 0 : Math.trunc(released * 1000),
      });
    });
    return out;
  }

  return {
    sortOrders: ["ALPHABETICAL", "UPDATED"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: SINGLE_PAGE_LIST_SIZE,

    async getList(offset, order, filter) {
      if (offset !== 0) return [];
      const root = await http.getJson(`https://${ctx.domain()}/api/get_all_series/`);
      return catalogue(root, filter.query, order);
    },

    async getDetails(manga) {
      const root = await http.getJson(manga.url);
      const chapters = chaptersFrom(root, manga.url);
      const cover = strOf(root, "cover");
      const author = strOf(root, "author");
      const description = strOf(root, "description");
      // Null/omitted fields keep the list values (the host merges only returned non-null fields).
      return {
        url: manga.url,
        title: strOf(root, "title") ?? manga.title,
        coverUrl: cover === undefined ? null : ctx.absoluteUrl(cover),
        author: author ? author : null,
        description: description === undefined ? null : text.stripHtml(description),
        chapters,
      };
    },

    async getPages(chapter) {
      // Pages are in the series payload. Strip only the trailing "/<key>": a slug can start
      // with the chapter number (key "1", slug "1-punch").
      const slash = chapter.url.lastIndexOf("/");
      if (slash < 0) throw errors.parse(`Bad chapter URL ${chapter.url}`);
      const key = chapter.url.slice(slash + 1);
      const seriesUrl = chapter.url.slice(0, slash + 1);
      const slug = slugOfSeriesUrl(seriesUrl);

      const root = await http.getJson(seriesUrl);
      const noPages = () => errors.parse(`No pages for chapter ${key}`);
      const entry = get(get(root, "chapters"), key);
      if (!isObject(entry)) throw noPages();
      const folder = strOf(entry, "folder");
      const groups = get(entry, "groups");
      if (folder === undefined || !isObject(groups)) throw noPages();
      const groupKey = Object.keys(groups).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[0];
      if (groupKey === undefined) throw noPages();
      const files = groups[groupKey];
      if (!Array.isArray(files) || !files.every((f): f is string => typeof f === "string")) throw noPages();
      const pages: PageInput[] = files.map((f) => ({
        url: `https://${ctx.domain()}/media/manga/${slug}/chapters/${folder}/${groupKey}/${f}`,
      }));
      return pages;
    },
  };
});
