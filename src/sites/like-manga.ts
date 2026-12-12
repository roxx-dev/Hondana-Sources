import {
  dates,
  defineSource,
  errors,
  html,
  http,
  text,
  type ChapterInput,
  type ListFilter,
  type MangaInput,
  type PageInput,
  type SortOrder,
  type Tag,
} from "hondana";
import { get, idKey, intOf, strOf } from "../lib/json";
import { PAGE_FETCH_LIMIT, chunked } from "../lib/async";
import { requirePages } from "../lib/chapters";
import { attrOpt, textOpt } from "../lib/dom";
import { formatNumber, nonEmpty, toTitleCase, trimNonEmpty, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode, urlPath } from "../lib/url";

/** LikeManga (mgread.io), WordPress "Init Manga" theme: HTML lists, JSON search/details/chapters. */

const PAGE_SIZE = 24;
const CHAPTER_BATCH = 50;
const ADULT_GENRES = ["smut", "adult", "hentai", "mature", "ecchi", "yaoi", "yuri"];

/** Anime posts live under /manga/anime-… and have no pages. */
const isAnime = (url: string) => url.startsWith("/manga/anime-");

export default defineSource((ctx) => {
  const api = () => `https://${ctx.domain()}/wp-json`;

  function mangaOf(url: string, title: string, cover: string | undefined, rating: number, domain: string): MangaInput {
    return {
      url,
      title,
      publicUrl: toAbsoluteUrl(url, domain),
      rating,
      coverUrl: cover === undefined ? null : toAbsoluteUrl(cover, domain),
    };
  }

  /** `/advanced-filter/`: genres (all must match), excluded genres, title search and every sort. */
  async function advancedFilter(page: number, order: SortOrder, filter: ListFilter): Promise<MangaInput[]> {
    const sort =
      order === "UPDATED"
        ? "updated"
        : order === "RATING"
          ? "rating"
          : order === "NEWEST"
            ? "new"
            : order === "NEWEST_ASC"
              ? "old"
              : order === "ALPHABETICAL"
                ? "title"
                : order === "ALPHABETICAL_DESC"
                  ? "title_desc"
                  : "views";
    const query = [`sort=${sort}`];
    const q = trimNonEmpty(filter.query);
    if (q !== undefined) query.push(`q=${urlEncode(q)}`);
    query.push(...filter.tags.map((t) => `genre%5B%5D=${urlEncode(t.id)}`));
    query.push(...filter.tagsExclude.map((t) => `genre_ex%5B%5D=${urlEncode(t.id)}`));
    const pagePath = page > 1 ? `page/${page}/` : "";
    const domain = ctx.domain();
    const url = `https://${domain}/advanced-filter/${pagePath}?${query.join("&")}`;
    let source: string;
    try {
      source = await http.getText(url);
    } catch (e) {
      // Past the last page.
      if (errors.httpStatus(e) === 404 && page > 1) return [];
      throw e;
    }
    const doc = html.parse(source, url);
    const out: MangaInput[] = [];
    for (const card of doc.select("div.manga-item-details")) {
      const a = card.first("h2 a");
      const path = urlPath(attrOpt(a, "href"));
      const title = textOpt(a);
      if (path === undefined || title === undefined) continue;
      const cover = card.first("img")?.imageSrc() ?? undefined;
      const m = mangaOf(path, title, cover, -1, domain);
      if (!isAnime(m.url)) out.push(m);
    }
    return out;
  }

  return {
    sortOrders: ["POPULARITY", "UPDATED", "RATING", "NEWEST", "NEWEST_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    // The advanced filter's status field matches nothing but "ongoing", so it isn't offered.
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const filtered = filter.tags.length > 0 || filter.tagsExclude.length > 0;
      const plainOrder = order === "POPULARITY" || order === "UPDATED";
      const query = trimNonEmpty(filter.query);
      if (filtered || (query === undefined && !plainOrder)) return advancedFilter(page, order, filter);
      // The live search is looser than the filter's title match, but has no paging.
      if (query !== undefined) {
        // No paging on this endpoint.
        if (page !== 1) return [];
        const json = await http.getJson(`${api()}/initlise/v1/search?term=${urlEncode(query)}`);
        const domain = ctx.domain();
        const out: MangaInput[] = [];
        for (const hit of Array.isArray(json) ? json : []) {
          if (strOf(hit, "post_type") !== "manga") continue;
          const path = urlPath(strOf(hit, "url"));
          const rawTitle = strOf(hit, "title");
          const title = nonEmpty(rawTitle === undefined ? undefined : text.stripHtml(rawTitle));
          if (path === undefined || title === undefined) continue;
          const m = mangaOf(path, title, strOf(hit, "thumb"), -1, domain);
          if (!isAnime(m.url)) out.push(m);
        }
        return out;
      }

      const listing = order === "UPDATED" ? "recently-updated" : "manga-ranking";
      const domain = ctx.domain();
      let url = `https://${domain}/${listing}/`;
      if (page > 1) url += `page/${page}/`;
      const doc = html.parse(await http.getText(url), url);
      const out: MangaInput[] = [];
      for (const card of doc.select("div.manga-item-grid")) {
        const a = card.first("h2 a");
        const path = urlPath(attrOpt(a, "href"));
        const title = textOpt(a);
        if (path === undefined || title === undefined) continue;
        const statText = textOpt(card.first(".manga-stats-bar span"))?.trim();
        const stars = statText !== undefined && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(statText) ? Math.fround(Number(statText)) : undefined;
        const cover = card.first("img")?.imageSrc() ?? undefined;
        const m = mangaOf(path, title, cover, stars === undefined ? -1 : Math.fround(stars / 5), domain);
        if (!isAnime(m.url)) out.push(m);
      }
      return out;
    },

    async getFilterOptions() {
      const root = await http.getJson(`${api()}/wp/v2/genre?per_page=100&_fields=slug,name`);
      const tags: Tag[] = [];
      for (const g of Array.isArray(root) ? root : []) {
        const slug = strOf(g, "slug");
        if (slug === undefined || slug === "") continue;
        // Anime posts have no pages and are dropped from lists.
        if (slug === "anime") continue;
        const rawName = strOf(g, "name");
        const name = nonEmpty(rawName === undefined ? undefined : text.stripHtml(rawName));
        if (name === undefined) continue;
        tags.push({ id: slug, title: name });
      }
      return { availableTags: tags };
    },

    async getDetails(manga) {
      const base = api();
      const segments = manga.url.split("/").filter((s) => s !== "");
      const slug = segments[segments.length - 1] ?? "";
      const posts = await http.getJson(`${base}/wp/v2/manga?slug=${slug}&_fields=id,title,content,class_list`);
      const post: unknown = Array.isArray(posts) ? posts[0] : undefined;
      const id = post === undefined ? undefined : intOf(post, "id");
      if (post === undefined || id === undefined) throw errors.notFound(manga.publicUrl);

      // One non-string entry voids the whole list.
      const classes = get(post, "class_list");
      const classList = Array.isArray(classes) && classes.every((c) => typeof c === "string") ? (classes as string[]) : [];
      const genreSlugs = classList.filter((c) => c.startsWith("genre-")).map((c) => c.slice("genre-".length));
      const tags = uniqueBy(
        genreSlugs.map((s) => ({ id: s, title: toTitleCase(s.replace(/-/g, " ")) })),
        (t) => t.id,
      );
      const rendered = (key: string): string | undefined => {
        const r = strOf(get(post, key), "rendered");
        return nonEmpty(r === undefined ? undefined : text.stripHtml(r));
      };
      const description = rendered("content");
      const title = rendered("title");

      const pageUrl = (page: number) =>
        `${base}/initmanga/v1/chapters?manga_id=${id}&per_page=${CHAPTER_BATCH}&paged=${page}`;
      const first = await http.getJson(pageUrl(1));
      const itemsOf = (root: unknown): unknown[] => {
        const items = get(root, "items");
        return Array.isArray(items) ? items : [];
      };
      const entries = [...itemsOf(first)];
      // The first answer gives the page count: fetch the rest together.
      const totalPages = Math.min(intOf(first, "total_pages") ?? 1, 100);
      const fetches: (() => Promise<unknown>)[] = [];
      for (let p = 2; p <= totalPages; p++) fetches.push(() => http.getJson(pageUrl(p)));
      for (const root of await chunked(fetches, PAGE_FETCH_LIMIT)) entries.push(...itemsOf(root));

      const chapters: ChapterInput[] = [];
      for (const e of entries) {
        // Locked chapters need an account.
        if ((strOf(e, "lock_type") ?? "none") !== "none") continue;
        const chapterSlug = strOf(e, "slug");
        if (chapterSlug === undefined || chapterSlug === "") continue;
        const prefix = manga.url.endsWith("/") ? manga.url : `${manga.url}/`;
        const number = Math.fround(typeof get(e, "number") === "number" ? (get(e, "number") as number) : 0);
        const rawName = strOf(e, "title")?.trim();
        const created = strOf(e, "created_at");
        chapters.push({
          id: idKey(intOf(e, "id")),
          url: `${prefix}${chapterSlug}/`,
          name: `Chapter ${formatNumber(number)}` + (rawName !== undefined && rawName !== "" ? ` – ${rawName}` : ""),
          number,
          volume: 0,
          uploadDate: created === undefined ? 0 : dates.parse("yyyy-MM-dd", [...created].slice(0, 10).join("")),
        });
      }
      chapters.sort((a, b) => ((a.number ?? 0) < (b.number ?? 0) ? -1 : (a.number ?? 0) > (b.number ?? 0) ? 1 : 0));

      const adult = genreSlugs.some((g) => ADULT_GENRES.includes(g));
      return {
        url: manga.url,
        title: title ?? manga.title,
        isNsfw: manga.isNsfw || adult,
        tags,
        chapters,
        description: description ?? manga.description ?? null,
      };
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = html.parse(await http.getText(url), url);
      // Lazy images carry `data-original-src`.
      const pages: string[] = [];
      for (const img of doc.select("#chapter-content img")) {
        const src = attrOpt(img, "data-original-src") ?? img.imageSrc();
        if (src === null || src === undefined) continue;
        const abs = toAbsoluteUrl(src, domain);
        if (abs.startsWith("data:")) continue;
        pages.push(abs);
      }
      const unique: PageInput[] = pages.map((p) => ({ url: p }));
      if (unique.length === 0) return requirePages([], chapter.url, domain);
      return unique;
    },
  };
});
