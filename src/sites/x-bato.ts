import {
  type ChapterInput,
  type ContentType,
  dates,
  defineSource,
  html,
  http,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type SortOrder,
  type Tag,
  text,
} from "hondana";
import { requirePages } from "../lib/chapters";
import { attrOpt, textOpt } from "../lib/dom";
import { formatNumber, trimNonEmpty, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode, urlPath } from "../lib/url";

/**
 * Xbato. The title page shows only the latest 20 chapters; the full list is the reader's dropdown.
 * Moved to bato1.co.uk with a new layout (Nov 2026): `article.mt-card` lists, `mt-comic-*` details.
 * Listings lead with "Coming Soon!" placeholder titles that have no chapters yet (an empty
 * `ul.mt-chap-list` on the card); those are skipped. The site caps every listing at 5 pages.
 */

const PAGE_SIZE = 20;
/** Every listing stops at page 5, so a run of placeholder-only pages is at most this long. */
const MAX_LIST_PAGES = 5;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
const CONTENT_TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA"];
const ADULT_GENRES = ["hentai", "smut", "adult", "mature"];

const statusSlug = (s: MangaState): string | undefined =>
  s === "ONGOING" ? "releasing" : s === "FINISHED" ? "completed" : s === "PAUSED" ? "on_hiatus" : s === "ABANDONED" ? "discontinued" : undefined;

const typeSlug = (t: ContentType): string | undefined =>
  t === "MANGA" ? "manga" : t === "MANHWA" ? "manhwa" : t === "MANHUA" ? "manhua" : undefined;

function filterQuery(page: number, order: SortOrder, filter: ListFilter): string {
  const params = [`page=${page}`];
  if (order === "NEWEST") params.push("sort=recently_added");
  const query = trimNonEmpty(filter.query);
  if (query !== undefined) params.push(`keyword=${urlEncode(query)}`);
  params.push(...filter.tags.map((t) => `genre%5B%5D=${urlEncode(t.id)}`));
  params.push(...filter.states.map(statusSlug).filter((s): s is string => s !== undefined).map((s) => `status%5B%5D=${s}`));
  params.push(...filter.contentTypes.map(typeSlug).filter((s): s is string => s !== undefined).map((s) => `type%5B%5D=${s}`));
  return params.join("&");
}

/**
 * Chapter rows (url, label) in reading order, deduped. The number comes from the label, else the
 * URL; past the first row, one without a positive number takes its position.
 */
function buildChapters(rows: [string, string | undefined][], recentDates: Map<string, number>): ChapterInput[] {
  return uniqueBy([...rows].reverse(), (r) => r[0]).map(([url, label], index) => {
    const number = (label === undefined ? null : text.chapterNumber(label)) ?? text.chapterNumberInUrl(url);
    return {
      url,
      name: label ?? `Chapter ${formatNumber(number)}`,
      number: number > 0 || index === 0 ? number : index + 1,
      volume: 0,
      uploadDate: recentDates.get(url) ?? 0,
    };
  });
}

export default defineSource((ctx) => {
  /** The page's titles, and whether the page had any cards at all (placeholders included). */
  function parseList(source: string, base: string): { list: MangaInput[]; hadCards: boolean } {
    const doc = html.parse(source, base);
    const domain = ctx.domain();
    const cards = doc.select("article.mt-card");
    const list: MangaInput[] = [];
    for (const card of cards) {
      if (textOpt(card.first(".mt-type-badge"))?.toLowerCase() === "novel") continue;
      // "Coming Soon!": listed, but no chapters yet.
      if (card.first("ul.mt-chap-list") !== null && card.first("ul.mt-chap-list li") === null) continue;
      const link = card.first("a.mt-card-title[href*='/manga/']");
      const url = urlPath(attrOpt(link, "href"));
      const title = textOpt(link);
      if (url === undefined || title === undefined) continue;
      const cover = card.first("a.mt-card-cover img")?.imageSrc();
      list.push({
        url,
        title,
        publicUrl: toAbsoluteUrl(url, domain),
        coverUrl: cover === null || cover === undefined ? null : toAbsoluteUrl(cover, domain),
      });
    }
    return { list, hadCards: cards.length > 0 };
  }

  return {
    // `title_az` returns nothing, so A–Z isn't offered.
    sortOrders: ["UPDATED", "NEWEST"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: CONTENT_TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      // A page of placeholders only would end the list early, so read on to the next real titles.
      // A later page then repeats them, which hosts already treat as the end.
      let page = Math.floor(offset / PAGE_SIZE) + 1;
      for (;;) {
        const url = `https://${ctx.domain()}/filter?${filterQuery(page, order, filter)}`;
        const { list, hadCards } = parseList(await http.getText(url), url);
        if (list.length > 0 || !hadCards || page >= MAX_LIST_PAGES) return list;
        page += 1;
      }
    },

    async getDetails(manga) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(manga.url, domain);
      const doc = html.parse(await http.getText(url), url);

      // The latest 20, with relative dates.
      const recentDates = new Map<string, number>();
      const recent: string[] = [];
      const fallbackRows: [string, string | undefined][] = [];
      for (const a of doc.select("#chapter-list li a")) {
        const path = urlPath(attrOpt(a, "href"));
        if (path === undefined) continue;
        recentDates.set(path, dates.parseRelativeEnglish(a.last("span")?.text()));
        recent.push(path);
        fallbackRows.push([path, attrOpt(a, "title")]);
      }
      const tags: Tag[] = [];
      for (const a of doc.select("a.mt-genre-chip[href*='/genre/']")) {
        const href = a.attr("href");
        const key = href.slice(href.lastIndexOf("/genre/") + "/genre/".length);
        const title = textOpt(a);
        if (key === "" || title === undefined) continue;
        tags.push({ id: key, title });
      }
      const uniqueTags = uniqueBy(tags, (t) => t.id);
      const title = textOpt(doc.first("h1.mt-comic-title"));
      const altRaw = textOpt(doc.first(".mt-comic-alt"));
      const alt = altRaw !== undefined && altRaw !== title ? altRaw : undefined;
      const authors = doc
        .select("a[itemprop=author]")
        .map(textOpt)
        .filter((a): a is string => a !== undefined && a !== "Unknown");
      const coverRaw = doc.first(".mt-comic-poster img")?.imageSrc();
      const cover = coverRaw === null || coverRaw === undefined ? undefined : toAbsoluteUrl(coverRaw, domain);
      const status = textOpt(doc.first(".mt-status-tag"));
      const description = textOpt(doc.first(".mt-comic-synopsis p")) ?? textOpt(doc.first("#synopsisModal p"));

      let rows: [string, string | undefined][] = [];
      const newest = recent[0];
      if (newest !== undefined) {
        const readerUrl = toAbsoluteUrl(newest, domain);
        const reader = html.parse(await http.getText(readerUrl), readerUrl);
        for (const o of reader.select("#chapter-dropdown option")) {
          const path = urlPath(o.attr("value"));
          if (path !== undefined) rows.push([path, textOpt(o)]);
        }
      }
      if (rows.length === 0) rows = fallbackRows;
      const chapters = buildChapters(rows, recentDates);

      const adult = uniqueTags.some((t) => ADULT_GENRES.includes(t.id));
      return {
        url: manga.url,
        title: title ?? manga.title,
        altTitle: alt ?? manga.altTitle ?? null,
        publicUrl: toAbsoluteUrl(manga.url, domain),
        isNsfw: manga.isNsfw || adult,
        coverUrl: manga.coverUrl ?? cover ?? null,
        tags: uniqueTags,
        state: status === undefined ? null : text.stateFromLabel(status),
        author: authors.length === 0 ? null : authors.join(", "),
        chapters,
        description: description ?? null,
        largeCoverUrl: cover ?? null,
      };
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = html.parse(await http.getText(url), url);
      // Numbered images only: banners share the container.
      const urls: string[] = [];
      for (const i of doc.select(".chapter-images-container .page img[data-number]")) {
        if (!/^[+-]?\d+$/.test(i.attr("data-number"))) continue;
        const src = i.imageSrc();
        if (src !== null) urls.push(toAbsoluteUrl(src, domain));
      }
      return requirePages(urls, chapter.url, domain);
    },

    async getFilterOptions() {
      const url = `https://${ctx.domain()}/filter`;
      const doc = html.parse(await http.getText(url), url);
      const tags: Tag[] = [];
      for (const input of doc.select("input[name='genre[]']")) {
        const key = attrOpt(input, "value");
        if (key === undefined) continue;
        const label = doc.first(`label[for='${input.attr("id")}']`);
        tags.push({ id: key, title: attrOpt(label, "data-name") ?? textOpt(label) ?? key });
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: CONTENT_TYPES };
    },
  };
});
