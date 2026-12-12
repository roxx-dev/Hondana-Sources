import {
  dates,
  defineSource,
  html,
  http,
  text,
  type ChapterInput,
  type Document,
  type Element,
  type FilterOptions,
  type ListFilter,
  type MangaInput,
  type SortOrder,
  type Tag,
} from "hondana";
import { parseF32 } from "../../lib/json";
import { httpStatusOf, toAbsoluteUrl, uniqueBy, urlEncode } from "../../lib/sites1-util";

/**
 * Manga18Fx's custom (non-WordPress) theme, shared by MangaDass, MangaDNA, Manga18Fx and Manhwa18.cc.
 *
 * These rows were Madara sites; the theme kept Madara's detail-page markup (`.post-title`,
 * `.summary_image`, `li.a-h`) but its listings are its own: `/search?q=`, `/<genre-dir>/<slug>`,
 * `/completed`, `?orderby=latest|trending|alphabet|rating`, 24 cards a page. Each site pages its
 * listings differently (`/page/2`, `/manga/page/2`, `/webtoons/2`, `/manga-genre/x/2`,
 * `/hot-manga?page=2`), so the page-URL pattern is read from the first page's own pager.
 *
 * Params (per site):
 * - `mangaDir`: path segment of title pages (`manga` or `webtoon`)
 * - `genreDir`: path segment of genre pages
 * - `listPath`: the full catalogue ("/" for Manga18Fx, whose home page is the "latest" listing)
 * - `sorts`: the sort orders that work without a genre
 * - `popularPath`: a separate "popular" listing, used for POPULARITY without other filters
 * - `completed`: has a `/completed` listing
 * - `rawPath`: the raw (untranslated) Korean listing, offered as a pseudo-genre
 */

const PAGE_SIZE = 24;
/** Listing cards: MangaDass, MangaDNA, Manga18Fx, Manhwa18.cc. */
const CARDS = "div.page-item-detail, div.home-item, div.bsx-item, div.manga-item";
/** A pseudo-genre whose id is a listing path rather than a genre slug. */
const RAW_TAG_TITLE = "Raw";
/** Every search adds a listing: the map starts over past this many, rather than growing for good. */
const MAX_PAGERS = 256;

const textOpt = (e: Element | null | undefined): string | undefined => {
  const t = e?.text() ?? "";
  return t === "" ? undefined : t;
};

function orderKey(order: SortOrder): string {
  switch (order) {
    case "POPULARITY":
      return "trending";
    case "ALPHABETICAL":
      return "alphabet";
    case "RATING":
      return "rating";
    default:
      return "latest";
  }
}

/** `https://host/a/b?c` → `/a/b?c`; already-relative paths pass through. */
function relativePath(href: string): string {
  const h = href.trim();
  const at = h.indexOf("://");
  if (at < 0) return h;
  const rest = h.slice(at + 3);
  const slash = rest.indexOf("/");
  return slash < 0 ? "/" : rest.slice(slash);
}

/**
 * The page-URL template for a listing, from its first page's URL and the pager's page-2 link:
 * the `2` in `page=2` or the last `/2` path segment becomes `{page}`. Query parameters of the
 * first page that the pager drops (e.g. `orderby`) are kept.
 */
function pageTemplate(first: string, page2: string): string | undefined {
  const pageParam = /([?&]page=)2(&|#|$)/;
  const pageSegment = /\/2(\/?)(\?|#|$)/g;
  let template: string;
  if (pageParam.test(page2)) {
    template = page2.replace(pageParam, "$1{page}$2");
  } else {
    let last: RegExpExecArray | undefined;
    for (const m of page2.matchAll(pageSegment)) last = m;
    if (last === undefined) return undefined;
    const start = last.index as number;
    const tail = page2.slice(start + 2);
    template = `${page2.slice(0, start)}/{page}${tail}`;
  }
  const q = first.indexOf("?");
  if (q >= 0) {
    for (const pair of first.slice(q + 1).split("&")) {
      if (pair === "") continue;
      const key = pair.split("=")[0];
      const tq = template.indexOf("?");
      const present = tq >= 0 && template.slice(tq + 1).split("&").some((p) => p.split("=")[0] === key);
      if (!present) {
        template += template.includes("?") ? "&" : "?";
        template += pair;
      }
    }
  }
  return template;
}

/** "20 Aug 2022" (MangaDass, Manhwa18.cc) or "20 Sep 25" (MangaDNA, Manga18Fx). */
function parseDate(value: string | undefined): number {
  const parts = (value ?? "").trim().split(" ");
  const year = parts[parts.length - 1] ?? "";
  const shortYear = value !== undefined && year.length === 2;
  return dates.parseChapterDate(shortYear ? "dd MMM yy" : "dd MMM yyyy", value);
}

interface Params {
  mangaDir: string;
  genreDir: string;
  listPath: string;
  sorts: SortOrder[];
  popularPath?: string;
  completed: boolean;
  rawPath: string;
}

export default defineSource((ctx) => {
  const site = ctx.params as unknown as Params;
  /** First-page URL → that listing's page-URL template (`{page}` stands for the number). */
  const pagers = new Map<string, string | null>();

  function rememberPager(first: string, template: string | null): void {
    if (pagers.size >= MAX_PAGERS) pagers.clear();
    pagers.set(first, template);
  }

  function firstPageUrl(order: SortOrder, filter: ListFilter): string {
    const base = `https://${ctx.domain()}`;
    const query = filter.query?.trim();
    if (query) return `${base}/search?q=${urlEncode(query)}`;
    let path: string;
    const tag = filter.tags[0];
    if (tag !== undefined) {
      path = tag.id.startsWith("/") ? tag.id : `/${site.genreDir}/${tag.id}`;
    } else if (site.completed && filter.states.includes("FINISHED")) {
      path = "/completed";
    } else if (site.popularPath !== undefined && order === "POPULARITY") {
      return `${base}${site.popularPath}`;
    } else {
      path = site.listPath;
    }
    return `${base}${path}?orderby=${orderKey(order)}`;
  }

  function parseList(doc: Document): MangaInput[] {
    const domain = ctx.domain();
    const items: MangaInput[] = [];
    for (const card of doc.select(CARDS)) {
      const a = card.first("h3 a") ?? card.first("a[href]");
      const rawHref = a?.attr("href") ?? "";
      if (a === null || rawHref === "") continue;
      const href = relativePath(rawHref);
      if (!href.startsWith(`/${site.mangaDir}/`)) continue;
      const title = textOpt(a) ?? (a.attr("title") || undefined);
      if (title === undefined) continue;
      const ratingRaw = card.first("[data-rating]")?.attr("data-rating");
      const parsed = ratingRaw === undefined ? undefined : parseF32(ratingRaw.trim());
      const item: MangaInput = {
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        isNsfw: true,
        coverUrl: card.first("img")?.imageSrc() ?? null,
      };
      if (parsed !== undefined) item.rating = Math.fround(parsed / 5);
      items.push(item);
    }
    return uniqueBy(items, (m) => m.url);
  }

  /** Cards on one listing page, plus that listing's page-URL template. */
  async function fetchListing(url: string): Promise<[MangaInput[], string | null]> {
    let body: string;
    try {
      body = await http.getText(url);
    } catch (e) {
      if (httpStatusOf(e) === 404) return [[], null];
      throw e;
    }
    const doc = html.parse(body, url);
    const link = doc.first("ul.pagination a[data-page='1']") ?? doc.first("ul.pagination li.next a");
    const page2 = link?.absUrl("href") ?? null;
    const template = page2 === null ? undefined : pageTemplate(url, page2);
    return [parseList(doc), template ?? null];
  }

  function tagOf(a: Element): Tag | undefined {
    const href = relativePath(a.attr("href"));
    const prefix = `/${site.genreDir}/`;
    if (!href.startsWith(prefix)) return undefined;
    const slug = href.slice(prefix.length).replace(/\/+$/, "");
    // Skip the genre pages' own pager links (`/manga-genre/action/4`).
    if (slug === "" || slug.includes("/")) return undefined;
    const title = textOpt(a);
    if (title === undefined) return undefined;
    return { id: slug, title: text.titleCase(title.trim()) };
  }

  const availableStates = () => (site.completed ? ["FINISHED" as const] : []);

  return {
    sortOrders: site.sorts,
    filterCapabilities: { isSearchSupported: true, availableStates: availableStates() },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const first = firstPageUrl(order, filter);
      if (page === 1) {
        const [list, template] = await fetchListing(first);
        rememberPager(first, template);
        return list;
      }
      let template = pagers.get(first);
      if (template === undefined) {
        const [, fetched] = await fetchListing(first);
        rememberPager(first, fetched);
        template = fetched;
      }
      // No pager: the listing has one page.
      if (template === null) return [];
      return (await fetchListing(template.replace("{page}", String(page))))[0];
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const body = await http.getText(url);
      const doc = html.parse(body, url);
      const item = (label: string) =>
        textOpt(doc.first(`div.post-content_item:contains(${label}) .summary-content`));
      const tags = doc
        .select(".genres-content a")
        .map(tagOf)
        .filter((t): t is Tag => t !== undefined);
      const authors = doc
        .select(".author-content a")
        .map((a) => textOpt(a))
        .filter((t): t is string => t !== undefined);

      const rows: { url: string; name: string; date: number }[] = [];
      for (const li of doc.select("ul.row-content-chapter li.a-h")) {
        const a = li.first("a");
        const rawHref = a?.attr("href") ?? "";
        if (a === null || rawHref === "") continue;
        rows.push({
          url: relativePath(rawHref),
          name: textOpt(a) ?? "",
          date: parseDate(textOpt(li.first("span.chapter-time"))),
        });
      }
      // Rows are listed newest first; chapters go oldest first, numbered by position.
      const chapters: ChapterInput[] = uniqueBy(rows, (r) => r.url)
        .reverse()
        .map((r, index) => ({
          url: r.url,
          name: r.name === "" ? `Chapter ${index + 1}` : r.name,
          number: index + 1,
          uploadDate: r.date,
        }));

      const averageText = textOpt(doc.first("#averagerate, span.avgrate"));
      const average = averageText === undefined ? undefined : parseF32(averageText.trim());
      const cover = doc.first("div.summary_image img")?.imageSrc();
      const status = item("Status");
      const description = doc
        .select("div.ss-manga, div.dsct")
        .map((e) => e.innerHtml())
        .join("\n")
        .trim();
      const alt = item("Alternative");
      return {
        url: manga.url,
        title: textOpt(doc.first("div.post-title h1")) ?? manga.title,
        ...(alt !== undefined ? { altTitle: alt } : {}),
        ...(average !== undefined ? { rating: Math.fround(average / 5) } : {}),
        ...(cover ? { coverUrl: cover } : {}),
        tags: uniqueBy(tags, (t) => t.id),
        state: status === undefined ? null : text.stateFromExactLabel(status),
        ...(authors.length > 0 ? { author: authors.join(", ") } : {}),
        description: description === "" ? null : description,
        chapters,
      };
    },

    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const body = await http.getText(url);
      const doc = html.parse(body, url);
      const urls: string[] = [];
      for (const img of doc.select("div.read-content img")) {
        const src = img.imageSrc();
        if (src !== null) urls.push(src);
      }
      return uniqueBy(urls, (u) => u).map((u) => ({ url: u }));
    },

    async getFilterOptions(): Promise<FilterOptions> {
      const url = `https://${ctx.domain()}/`;
      const body = await http.getText(url);
      const doc = html.parse(body, url);
      let tags: Tag[] = doc
        .select(`a[href*='/${site.genreDir}/']`)
        .map(tagOf)
        .filter((t): t is Tag => t !== undefined);
      tags = uniqueBy(tags, (t) => t.id);
      tags.sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
      tags.push({ id: site.rawPath, title: RAW_TAG_TITLE });
      return { availableTags: tags, availableStates: availableStates() };
    },
  };
});
