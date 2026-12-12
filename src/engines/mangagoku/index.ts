import {
  dates,
  defineSource,
  html,
  http,
  text,
  type ChapterInput,
  type ListFilter,
  type MangaInput,
  type SortOrder,
  type Tag,
} from "hondana";
import { get, isObject, numOf, strOf } from "../../lib/json";
import { attrOpt, textOpt } from "../../lib/dom";
import { objects } from "../../lib/json";
import { capitalizeFirst, trimSpaces, uniqueBy } from "../../lib/text";
import { toAbsoluteUrl, urlEncode } from "../../lib/url";

const PAGE_SIZE = 24;

/**
 * Mangakakalot (→ mangagoku.com) and Manganato (→ saiyanmanga.com) moved to the same rebuilt Next.js
 * platform. Which pages sit behind the bot check differs per site; the app solves it when asked.
 * Listings are server-rendered `/manga-list/…` and `/genre/<slug>?filter=N` pages (`/genre/all`
 * always sits behind the bot check, so it isn't used), chapters come from the same
 * `/api/manga/<slug>/chapters` route the old Mangabox engine used, and pages are plain `<img>` tags.
 * Images on 2xstorage.com need the site as Referer, which the app sends.
 */
export default defineSource((ctx) => {
  function listUrl(page: number, order: SortOrder, filter: ListFilter): string {
    const base = `https://${ctx.domain()}`;
    const finished = filter.states.includes("FINISHED");
    const q = filter.query === null || filter.query === undefined ? "" : trimSpaces(filter.query);
    if (q !== "") return `${base}/search?q=${urlEncode(q)}&page=${page}`;
    const tag = filter.tags[0];
    if (tag) {
      // One `filter` value per listing: the status filter wins over the sort order.
      let code: number | null;
      if (finished) code = 5;
      else if (order === "NEWEST") code = 1;
      else if (order === "POPULARITY") code = 7;
      else code = null; // latest updates
      return `${base}/genre/${tag.id}?${code === null ? "" : `filter=${code}&`}page=${page}`;
    }
    let list: string;
    if (finished) list = "completed";
    else if (order === "NEWEST") list = "new";
    else if (order === "POPULARITY") list = "hot";
    else list = "latest";
    return `${base}/manga-list/${list}-manga?page=${page}`;
  }

  function parseCards(doc: ReturnType<typeof html.parse>): MangaInput[] {
    const domain = ctx.domain();
    const cards: MangaInput[] = [];
    for (const a of doc.select("h3 > a[href^=/manga/]")) {
      const href = attrOpt(a, "href");
      if (href === undefined) continue;
      // /manga/<slug> only.
      if (href.split("/").filter((s) => s !== "").length !== 2) continue;
      const title = attrOpt(a, "title") ?? textOpt(a);
      if (title === undefined) continue;
      // The card is the h3's parent: its first child holds the cover.
      const card = a.parent()?.parent();
      const cover = card?.first("img")?.imageSrc();
      cards.push({
        url: href,
        title: text.decodeHtmlEntities(title),
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: cover ? toAbsoluteUrl(cover, domain) : null,
      });
    }
    return uniqueBy(cards, (m) => m.url);
  }

  /** Newest first from the API; `limit=9999` returns the whole list in one go. */
  async function fetchChapters(mangaUrl: string): Promise<ChapterInput[]> {
    const slug = mangaUrl.split("/").filter((s) => s !== "").pop();
    if (slug === undefined) return [];
    const domain = ctx.domain();
    const referer = toAbsoluteUrl(mangaUrl, domain);
    const rows: Record<string, unknown>[] = [];
    let offset = 0;
    for (let i = 0; i < 20; i++) {
      const root = await http.getJson(`https://${domain}/api/manga/${slug}/chapters?limit=9999&offset=${offset}`, {
        Accept: "application/json",
        Referer: referer,
      });
      const data = get(root, "data");
      if (!isObject(data)) break;
      const hasMore = get(get(data, "pagination"), "has_more") === true;
      const page = objects(get(data, "chapters"));
      if (page.length === 0) break;
      offset += page.length;
      rows.push(...page);
      if (!hasMore) break;
    }
    const seen = new Set<string>();
    const out: ChapterInput[] = [];
    [...rows].reverse().forEach((row, index) => {
      const chapterSlug = strOf(row, "chapter_slug");
      if (!chapterSlug) return;
      if (seen.has(chapterSlug)) return;
      seen.add(chapterSlug);
      const num = numOf(row, "chapter_num");
      const updated = strOf(row, "updated_at");
      const name = strOf(row, "chapter_name");
      out.push({
        url: `/manga/${slug}/${chapterSlug}`,
        name: name ? name : `Chapter ${index + 1}`,
        number: num !== undefined ? Math.fround(num) : index + 1,
        uploadDate: updated === undefined ? 0 : dates.parse("yyyy-MM-dd HH:mm:ss", updated, { utc: true }),
      });
    });
    return out;
  }

  return {
    sortOrders: ["UPDATED", "POPULARITY", "NEWEST"],
    filterCapabilities: { isSearchSupported: true, availableStates: ["FINISHED"] },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const url = listUrl(Math.floor(offset / PAGE_SIZE) + 1, order, filter);
      return parseCards(await http.getHtml(url));
    },

    async getDetails(manga) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(manga.url, domain);
      const chaptersPromise = fetchChapters(manga.url);
      chaptersPromise.catch(() => undefined); // the page's own error is reported first
      const doc = await http.getHtml(url);

      const detail = (label: string) => textOpt(doc.first(`span:containsOwn(${label}) + span`));
      // Genre chips under the summary; the menu's genre links use other classes.
      const tags: Tag[] = [];
      for (const a of doc.select("a.max-w-full.rounded[href^=/genre/]")) {
        const key = text.lastPathSegment(a.attr("href"));
        const title = textOpt(a);
        if (key === "" || title === undefined || key === "all") continue;
        tags.push({ id: key, title });
      }
      const h1 = textOpt(doc.first("h1"));
      const cover = doc.first("img[src*=/thumb/]")?.imageSrc();
      const statusText = detail("Status");
      const state = statusText === undefined ? null : text.stateFromLabel(statusText);
      const author = detail("Authors");
      const description = textOpt(doc.first("div.prose-summary"));

      const chapters = await chaptersPromise;
      const uniqueTags = uniqueBy(tags, (t) => t.id);
      // Fields left out keep the list values.
      const result: MangaInput = {
        url: manga.url,
        title: h1 === undefined ? manga.title : text.decodeHtmlEntities(h1),
        chapters,
      };
      if (cover) result.coverUrl = cover;
      if (uniqueTags.length > 0) result.tags = uniqueTags;
      if (state !== null) result.state = state;
      if (author !== undefined) result.author = author;
      if (description !== undefined) result.description = description;
      return result;
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const doc = await http.getHtml(toAbsoluteUrl(chapter.url, domain));
      // Reader images are alt-labelled "<Title> Chapter N page K - MangaGoku"; the rest are thumbnails.
      const pages = [];
      for (const img of doc.select("img[alt]")) {
        if (!/ page \d+/.test(img.attr("alt"))) continue;
        const src = img.imageSrc();
        if (src) pages.push({ url: toAbsoluteUrl(src, domain) });
      }
      return pages;
    },

    /** Read from a genre page: `/genre/all` sits behind the bot check more often. */
    async getFilterOptions() {
      const doc = await http.getHtml(`https://${ctx.domain()}/genre/action`);
      const seen = new Set<string>();
      const tags: Tag[] = [];
      for (const a of doc.select("a[href^=/genre/]")) {
        const href = a.attr("href");
        if (href.includes("?")) continue;
        const key = text.lastPathSegment(href);
        if (key === "" || key === "all" || seen.has(key)) continue;
        seen.add(key);
        const name = textOpt(a)?.split("_").join(" ");
        if (name === undefined) continue;
        tags.push({ id: key, title: capitalizeFirst(name) });
      }
      tags.sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
      return { availableTags: tags, availableStates: ["FINISHED"] };
    },
  };
});
