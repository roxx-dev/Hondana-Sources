import {
  dates,
  defineSource,
  errors,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type ListFilter,
  type Manga,
  type MangaInput,
  type MangaState,
  type PageInput,
  type SortOrder,
  type Tag,
} from "hondana";
import { get, isObject, numOf } from "../../lib/json";
import { intOf, objects } from "../../lib/json";
import { queryText, trimSpaces, uniqueBy } from "../../lib/text";
import { urlEncode } from "../../lib/url";

const PAGE_SIZE = 24;
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA"];
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];

/** A non-empty string value. */
function nonEmptyIn(row: unknown, key: string): string | undefined {
  const v = get(row, key);
  return typeof v === "string" && v !== "" ? v : undefined;
}

/** Drops the trailing Markdown "Links:" block. */
function cleanSummary(s: string): string {
  return (s.split("\n---")[0] ?? s).trim();
}

const byteSort = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The Next.js platform behind MangaK and ToonTop (data in `__NEXT_DATA__`). A title page has only
 * the newest 50 chapters; the full list comes from the site's own keyless API.
 */
export default defineSource((ctx) => {
  const referer = () => `https://${ctx.domain()}/`;

  /** The JSON in `<script id="__NEXT_DATA__">`, at `props.pageProps`. */
  function pagePropsIn(page: string, url: string): Record<string, unknown> {
    const fail = () => errors.parse(`No page data at ${url}`);
    const start = page.indexOf('<script id="__NEXT_DATA__"');
    if (start < 0) throw fail();
    const gt = page.indexOf(">", start);
    if (gt < 0) throw fail();
    const open = gt + 1;
    const closeAt = page.indexOf("</script>", open);
    if (closeAt < 0) throw fail();
    let root: unknown;
    try {
      root = JSON.parse(page.slice(open, closeAt));
    } catch {
      throw fail();
    }
    const props = get(get(root, "props"), "pageProps");
    if (!isObject(props)) throw fail();
    return props;
  }

  async function pageProps(path: string): Promise<Record<string, unknown>> {
    const page = await http.getText(`https://${ctx.domain()}${path}`, { Referer: referer() });
    return pagePropsIn(page, path);
  }

  function tagOf(genre: unknown): Tag | null {
    const id = nonEmptyIn(genre, "slug");
    const title = nonEmptyIn(genre, "name");
    return id !== undefined && title !== undefined ? { id, title } : null;
  }

  function mangaFrom(row: unknown, base: Manga | null, domain: string): MangaInput | null {
    const slug = nonEmptyIn(row, "slug");
    const title = nonEmptyIn(row, "name");
    if (slug === undefined || title === undefined) return null;
    if (get(row, "isDeleted") === true) return null;
    const url = `/${slug}`;
    const tags = uniqueBy(objects(get(row, "genres")).flatMap((g) => tagOf(g) ?? []), (t) => t.id);
    const authors = objects(get(row, "authors")).flatMap((a) => nonEmptyIn(a, "name") ?? []);
    const rating = numOf(row, "rating");
    const adult = get(row, "isAdult");
    const stateLabel = get(row, "status");
    const state = typeof stateLabel === "string" ? text.stateFromLabel(stateLabel) : null;
    const summary = get(row, "summary");
    const description = typeof summary === "string" ? cleanSummary(summary) : "";
    return {
      url,
      title,
      altTitle: nonEmptyIn(row, "altName") ?? base?.altTitle ?? null,
      publicUrl: `https://${domain}${url}`,
      rating: rating !== undefined ? Math.fround(rating / 5) : base?.rating ?? -1,
      isNsfw: typeof adult === "boolean" ? adult : base?.isNsfw ?? false,
      coverUrl: nonEmptyIn(row, "cover") ?? base?.coverUrl ?? null,
      tags: tags.length === 0 ? base?.tags ?? [] : tags,
      state: state ?? base?.state ?? null,
      author: authors.length === 0 ? base?.author ?? null : authors.join(", "),
      description: description !== "" ? description : base?.description ?? null,
    };
  }

  function chaptersOf(rows: Record<string, unknown>[]): ChapterInput[] {
    // `number` is the site's reading position, not the printed chapter number.
    const ordered = rows
      .map((r, i) => ({ r, i }))
      .sort((a, b) => (intOf(a.r, "number") ?? 0) - (intOf(b.r, "number") ?? 0) || a.i - b.i)
      .map((x) => x.r);
    const seen = new Set<string>();
    const out: ChapterInput[] = [];
    ordered.forEach((row, index) => {
      const url = nonEmptyIn(row, "url");
      if (url === undefined) return;
      if (seen.has(url)) return;
      seen.add(url);
      const rawName = get(row, "name");
      const trimmed = typeof rawName === "string" ? trimSpaces(rawName) : "";
      const name = trimmed !== "" ? trimmed : `Chapter ${index + 1}`;
      const dateRaw = get(row, "updated_at");
      const date = typeof dateRaw === "string" ? dateRaw : get(row, "updatedAt");
      const group = get(row, "group");
      const scanlator = isObject(group) ? nonEmptyIn(group, "name") : undefined;
      out.push({
        url,
        name,
        number: text.chapterNumber(name) ?? index + 1,
        scanlator: scanlator ?? null,
        uploadDate: typeof date === "string" ? dates.parseIso(date) : 0,
      });
    });
    return out;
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
      const query = [`page=${Math.floor(offset / PAGE_SIZE) + 1}`];
      const q = queryText(filter) ?? "";
      if (q !== "") query.push(`q=${urlEncode(q)}`);
      // No sort is the site's "best match".
      let sort: string | null;
      switch (order) {
        case "NEWEST": sort = "newest"; break;
        case "POPULARITY": sort = "popular"; break;
        case "RATING": sort = "rating"; break;
        case "RELEVANCE": sort = q !== "" ? null : "latest"; break;
        default: sort = "latest";
      }
      if (sort !== null) query.push(`sort=${sort}`);
      if (filter.tags.length > 0) query.push(`genres=${urlEncode(filter.tags.map((t) => t.id).sort(byteSort).join(","))}`);
      if (filter.tagsExclude.length > 0) {
        query.push(`exclude=${urlEncode(filter.tagsExclude.map((t) => t.id).sort(byteSort).join(","))}`);
      }
      for (const t of filter.contentTypes) {
        const kind = t === "MANGA" ? "manga" : t === "MANHWA" ? "manhwa" : t === "MANHUA" ? "manhua" : null;
        if (kind !== null) {
          query.push(`type=${kind}`);
          break;
        }
      }
      const author = filter.author?.trim();
      if (author) query.push(`author=${urlEncode(author)}`);
      const state = filter.states[0];
      if (state !== undefined) {
        const status = state === "ONGOING" ? "ongoing" : state === "FINISHED" ? "completed" : state === "PAUSED" ? "hiatus" : state === "ABANDONED" ? "cancelled" : null;
        if (status !== null) query.push(`status=${status}`);
      }
      const props = await pageProps(`/search?${query.join("&")}`);
      const domain = ctx.domain();
      return objects(get(props, "ssrItems")).flatMap((r) => mangaFrom(r, null, domain) ?? []);
    },

    async getDetails(manga) {
      const props = await pageProps(manga.url);
      const row = get(props, "initialManga");
      if (!isObject(row)) throw errors.notFound(manga.publicUrl);
      const domain = ctx.domain();
      const details: MangaInput = mangaFrom(row, manga, domain) ?? { url: manga.url, title: manga.title };

      // Falls back to the page's 50 if the API doesn't answer.
      const id = nonEmptyIn(row, "id");
      let rows = objects(get(row, "chapters"));
      if (id !== undefined) {
        let full: Record<string, unknown>[] = [];
        try {
          const api = await http.getJson(`https://api.${domain}/titles/${id}/chapters`, {
            Referer: referer(),
            Origin: `https://${domain}`,
          });
          full = objects(get(get(api, "data"), "chapters"));
        } catch {
          // The page's own list stands in.
        }
        if (full.length >= rows.length) rows = full;
      }
      return { ...details, url: manga.url, chapters: chaptersOf(rows) };
    },

    async getPages(chapter) {
      const props = await pageProps(chapter.url);
      const images = get(get(props, "initialChapter"), "images");
      const pages: PageInput[] = [];
      if (Array.isArray(images)) {
        for (const item of images) {
          const url = typeof item === "string" ? item : get(item, "url");
          if (typeof url === "string" && url !== "") pages.push({ url });
        }
      }
      return pages;
    },

    async getFilterOptions() {
      const props = await pageProps("/genres");
      return {
        availableTags: objects(get(props, "genres")).flatMap((g) => tagOf(g) ?? []),
        availableStates: STATES,
        availableContentTypes: TYPES,
      };
    },
  };
});
