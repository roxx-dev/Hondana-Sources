import {
  defineSource,
  dates,
  errors,
  html,
  http,
  log,
  text,
  type ChapterInput,
  type Document,
  type Element,
  type FilterOptions,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type PageInput,
  type SortOrder,
  type Tag,
} from "hondana";
import { get, isObject, numOf, strOf } from "../../lib/json";
import { type RelativeStyle, parseRelativeWith, startOfToday } from "../../lib/dates";
import { afterLast, nonEmpty, removeOrdinalSuffixes, replaceAll, uniqueBy } from "../../lib/text";
import { urlEncode } from "../../lib/url";

/** The redesigned Mangakakalot/Natomanga engine: /genre/ listings plus a JSON chapter API. No per-site settings. */

const PAGE_SIZE = 24;
const SEARCH_URL = "/search/story/";
const DATE_PATTERN = "MMM dd,yy";
const SELECT_LIST_ITEM = "div.list-comic-item-wrap";
const SELECT_LIST_ITEM_ALT = "div.story_item";
const SELECT_DESC = "div#noidungm, div#panel-story-info-description";
const SELECT_STATE = "li:contains(status), td:containsOwn(status) + td";
const SELECT_ALT = ".story-alternative, tr:has(.info-alternative) h2";
const SELECT_AUTHOR = "li:contains(author) a, td:contains(author) + td a";
const SELECT_TAG = "div.manga-info-top li:contains(genres) a, td:containsOwn(genres) + td a";
const SELECT_CHAPTER = "div.chapter-list div.row, ul.row-content-chapter li";
const SELECT_PAGE = "div#vungdoc img, div.container-chapter-reader img";
const STATES: MangaState[] = ["ONGOING", "FINISHED"];

/** English unit words, or the compact "5 h" / "2 d". */
const RELATIVE: RelativeStyle = {
  units: [
    ["second", "second"],
    ["min", "minute"],
    ["hour", "hour"],
    ["day", "day"],
    ["week", "week"],
    ["month", "month"],
    ["year", "year"],
  ],
  shortSuffixes: true,
  number: "digits",
};

/** Each match's text, space-joined. */
function selectText(doc: Document, css: string): string {
  return doc.select(css).map((e) => e.text()).join(" ");
}

function slug(s: string): string {
  return urlEncode(replaceAll(s, " ", "_"));
}

/** The listing's one `filter` number: 1/4/7 for newest/latest/top read, plus 1 for completed or 2 for ongoing. */
function filterCode(order: SortOrder, state: MangaState | undefined): number {
  const base = order === "NEWEST" ? 1 : order === "POPULARITY" ? 7 : 4;
  return base + (state === "FINISHED" ? 1 : state === "ONGOING" ? 2 : 0);
}

function parseChapterDate(pattern: string, input: string | undefined): number {
  const raw = input?.trim();
  if (raw === undefined || raw === "") return 0;
  const d = raw.toLowerCase();
  if (d.endsWith(" ago") || d.endsWith(" h") || d.endsWith(" d")) {
    return parseRelativeWith(d, RELATIVE) ?? 0;
  }
  if (d.startsWith("today")) return startOfToday();
  return dates.parse(pattern, removeOrdinalSuffixes(raw)) || dates.parse(pattern, raw);
}

export default defineSource((ctx) => {
  function listUrl(page: number, order: SortOrder, filter: ListFilter): string {
    const domain = ctx.domain();
    if (filter.query) {
      const cleaned = filter.query.replace(/[^A-Za-z0-9 ]/g, "");
      return `https://${domain}${SEARCH_URL}${slug(cleaned)}/?page=${page}`;
    }
    // Genres are paths here; ?category=, ?state= and ?type= are ignored.
    const genre = filter.tags[0]?.id ?? "all";
    return `https://${domain}/genre/${genre}?filter=${filterCode(order, filter.states[0])}&page=${page}`;
  }

  function parseList(source: string, base: string): MangaInput[] {
    const doc = html.parse(source, base);
    let items = doc.select(SELECT_LIST_ITEM);
    if (items.length === 0) items = doc.select(SELECT_LIST_ITEM_ALT);
    const out: MangaInput[] = [];
    for (const div of items) {
      const a = div.first("a");
      if (a === null) continue;
      const href = nonEmpty(a.attr("href"));
      if (href === undefined) continue;
      // Hidden ad cards (mangabats.com).
      if (href === "#" || div.hasAttr("hidden")) continue;
      const img = div.first("img");
      const title =
        nonEmpty(div.first("h3")?.text()) ??
        nonEmpty(a.text()) ??
        nonEmpty(a.attr("title")) ??
        (img === null ? undefined : nonEmpty(img.attr("alt")));
      if (title === undefined) continue;
      out.push({ url: href, title, coverUrl: img?.imageSrc() ?? null });
    }
    return out;
  }

  function makeTag(a: Element): Tag | undefined {
    let href = a.attr("href");
    if (href.endsWith("/")) href = href.slice(0, -1);
    const key = href.includes("category=") ? (afterLast(href, "category=").split("&")[0] ?? "") : afterLast(href, "/");
    const title = a.text();
    if (key === "" || title === "") return undefined;
    return { id: key, title: text.titleCase(title) };
  }

  /** The details page shows a placeholder; chapters come from /api/manga/<slug>/chapters, newest first. */
  async function apiChapters(mangaUrl: string): Promise<ChapterInput[]> {
    const mangaSlug = mangaUrl.split("/").pop();
    if (mangaSlug === undefined || mangaSlug === "") return [];
    const domain = ctx.domain();
    const list: Record<string, unknown>[] = [];
    let offset = 0;
    for (let n = 0; n < 40; n++) {
      const url = `https://${domain}/api/manga/${mangaSlug}/chapters?limit=9999&offset=${offset}`;
      let root: unknown;
      try {
        root = await http.getJson(url);
      } catch {
        break;
      }
      const data = get(root, "data");
      if (!isObject(data)) break;
      const chapters = data["chapters"];
      if (!Array.isArray(chapters) || chapters.length === 0 || !chapters.every(isObject)) break;
      list.push(...(chapters as Record<string, unknown>[]));
      const hasMore = get(get(data, "pagination"), "has_more");
      if (hasMore !== true) break;
      offset += chapters.length;
    }
    // The API can repeat a slug (natomanga).
    const seen = new Set<string>();
    const out: ChapterInput[] = [];
    [...list].reverse().forEach((jo, i) => {
      const chapterSlug = strOf(jo, "chapter_slug");
      if (chapterSlug === undefined || chapterSlug === "") return;
      if (seen.has(chapterSlug)) return;
      seen.add(chapterSlug);
      const number = numOf(jo, "chapter_num");
      const updated = strOf(jo, "updated_at");
      out.push({
        url: `/manga/${mangaSlug}/${chapterSlug}`,
        name: nonEmpty(strOf(jo, "chapter_name")) ?? `Chapter ${i + 1}`,
        number: number === undefined ? i + 1 : Math.fround(number),
        uploadDate: updated === undefined ? 0 : dates.parseIso(updated),
      });
    });
    return out;
  }

  /** Two date formats appear in scraped lists. */
  function scrapeChapters(doc: Document): ChapterInput[] {
    const out: ChapterInput[] = [];
    [...doc.select(SELECT_CHAPTER)].reverse().forEach((li, i) => {
      const a = li.first("a");
      if (a === null) return;
      const href = nonEmpty(a.attr("href"));
      if (href === undefined) return;
      const dateText = nonEmpty(li.last("span")?.text());
      const pattern = dateText !== undefined && dateText.includes("-") ? "MMM-dd-yy" : DATE_PATTERN;
      out.push({
        url: href,
        name: nonEmpty(a.text()) ?? `Chapter ${i + 1}`,
        number: i + 1,
        uploadDate: parseChapterDate(pattern, dateText),
      });
    });
    return out;
  }

  return {
    sortOrders: ["UPDATED", "POPULARITY", "NEWEST"],
    // One genre per listing; search takes no filters.
    filterCapabilities: { isSearchSupported: true, availableStates: STATES },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const url = listUrl(Math.floor(offset / PAGE_SIZE) + 1, order, filter);
      const body = await http.getText(url);
      return parseList(body, url);
    },

    async getDetails(manga) {
      const domain = ctx.domain();
      const url = ctx.absoluteUrl(manga.url);
      const doc = await http.getHtml(url);

      const alt = nonEmpty(replaceAll(selectText(doc, SELECT_ALT), "Alternative : ", "").trim());
      const tags = uniqueBy(
        doc.select(SELECT_TAG).flatMap((a) => makeTag(a) ?? []),
        (t) => t.id,
      );
      const stateLabel = selectText(doc, SELECT_STATE);
      const state = stateLabel === "" ? null : text.stateFromLabel(stateLabel);
      const author = nonEmpty(doc.first(SELECT_AUTHOR)?.text());
      const description = nonEmpty(doc.first(SELECT_DESC)?.innerHtml());
      // The fallback when the API has nothing.
      const scraped = scrapeChapters(doc);

      let chapters = await apiChapters(manga.url);
      if (chapters.length === 0) chapters = scraped;
      if (chapters.length === 0) {
        log.info(`no chapters in static HTML host=${domain} — retrying with rendered page`);
        const rendered = await http.renderedHtml(ctx.absoluteUrl(manga.url));
        if (rendered !== null) chapters = scrapeChapters(rendered);
      }

      return {
        url: manga.url,
        title: manga.title,
        altTitle: alt ?? manga.altTitle,
        tags: tags.length === 0 ? manga.tags : tags,
        state: state ?? manga.state,
        author: author ?? manga.author,
        chapters,
        description: description ?? null,
      };
    },

    async getPages(chapter) {
      const fullUrl = ctx.absoluteUrl(chapter.url);
      const body = await http.getText(fullUrl);
      const imageSrcs = (doc: Document) => doc.select(SELECT_PAGE).map((i) => i.imageSrc());
      let images = imageSrcs(html.parse(body, fullUrl));
      if (images.length === 0) {
        const rendered = await http.renderedHtml(fullUrl);
        if (rendered !== null) images = imageSrcs(rendered);
      }
      if (images.length === 0) throw errors.parse(`No images found for ${fullUrl}`);
      const pages: PageInput[] = [];
      for (const u of images) if (u !== null) pages.push({ url: ctx.absoluteUrl(u) });
      return pages;
    },

    async getFilterOptions(): Promise<FilterOptions> {
      const url = `https://${ctx.domain()}`;
      const body = await http.getText(url);
      const doc = html.parse(body, url);
      const tags: Tag[] = [];
      doc.select("td a[href*='/genre/']").slice(1).forEach((a) => {
        const href = a.attr("href");
        const key = afterLast(href, "/genre/").split("?")[0] ?? "";
        const name = a.text();
        // "all" is the unfiltered listing.
        if (key === "" || key === "all" || name === "") return;
        tags.push({ id: key, title: text.titleCase(name) });
      });
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES };
    },
  };
});
