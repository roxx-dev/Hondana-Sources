import {
  crypto,
  defineSource,
  dates,
  errors,
  html,
  http,
  text,
  type ChapterInput,
  type ContentType,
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
import { parseF32 } from "../../lib/json";
import { balancedSlice, charCount, nonEmpty, replaceAll, trimSpaces, uniqueBy, urlEncode } from "../../lib/engines-a-util";

/**
 * MangaReader (Themesia) theme.
 *
 * `params` (all optional): `pageSize` (default 20), `listUrl` (default "/manga"),
 * `datePattern` (default "MMMM d, yyyy"), `selectChapter` (default "#chapterlist > ul > li").
 */

const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED"];
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA", "COMICS"];

function orderSlug(order: SortOrder): string {
  switch (order) {
    case "ALPHABETICAL":
      return "title";
    case "ALPHABETICAL_DESC":
      return "titlereverse";
    case "NEWEST":
      return "latest";
    case "POPULARITY":
      return "popular";
    default:
      return "update";
  }
}

function typeSlug(t: ContentType): string | undefined {
  switch (t) {
    case "MANGA":
      return "manga";
    case "MANHWA":
      return "manhwa";
    case "MANHUA":
      return "manhua";
    case "COMICS":
      return "comic";
    default:
      return undefined;
  }
}

function stateSlug(state: MangaState): string {
  return state === "FINISHED" ? "completed" : state === "PAUSED" ? "hiatus" : "ongoing";
}

function infoValue(doc: Document, label: string): string | undefined {
  const cell = doc.first(`.infotable td:contains(${label})`);
  if (cell !== null) {
    const value = nonEmpty(cell.nextSibling()?.text());
    if (value !== undefined) return value;
  }
  const row = doc.first(`.tsinfo div:contains(${label})`);
  if (row === null) return undefined;
  return nonEmpty(replaceAll(row.text(), label, "").trim());
}

/** The `{…}` passed to `ts_reader.run(`, brace-matched outside strings. */
function readerRunArgument(body: string): string | undefined {
  const marker = body.indexOf("ts_reader.run(");
  if (marker < 0) return undefined;
  const call = marker + "ts_reader.run(".length;
  const brace = body.indexOf("{", call);
  if (brace < 0) return undefined;
  return balancedSlice(body, brace, ['"', "'"]);
}

/** The real page list is the `ts_reader.run({...})` JSON; `<img>` tags are a no-JS fallback. */
function readerScriptImages(doc: Document): string[] | undefined {
  for (const script of doc.select("script")) {
    let body = script.data();
    // Some sites ship the script as a base64 `data:` URL.
    if (body === "") {
      const src = script.attr("src");
      const prefix = "data:text/javascript;base64,";
      if (!src.startsWith(prefix)) continue;
      const bytes = crypto.base64Decode(src.slice(prefix.length));
      if (bytes === null) continue;
      body = crypto.utf8Decode(bytes);
    }
    const json = readerRunArgument(body);
    if (json === undefined) continue;
    let root: unknown;
    try {
      root = JSON.parse(json);
    } catch {
      continue;
    }
    const sources = (root as { sources?: unknown } | null)?.sources;
    if (!Array.isArray(sources) || !sources.every((s) => typeof s === "object" && s !== null && !Array.isArray(s))) continue;
    const first = sources[0] as { images?: unknown } | undefined;
    const images = first?.images;
    if (!Array.isArray(images)) continue;
    // One non-string entry voids the whole list.
    if (!images.every((i): i is string => typeof i === "string")) continue;
    return images;
  }
  return undefined;
}

/** A novel chapter's prose: the `<p>` texts, or the whole text; undefined below 200 characters. */
function chapterParagraphs(root: Element): string[] | undefined {
  let paragraphs = root.select("p").map((p) => p.text()).filter((t) => t !== "");
  if (paragraphs.length === 0) {
    const whole = root.text();
    if (whole !== "") paragraphs = [whole];
  }
  const total = paragraphs.reduce((n, p) => n + charCount(p), 0);
  return total >= 200 ? paragraphs : undefined;
}

export default defineSource((ctx) => {
  const params = ctx.params;
  const pageSize = typeof params["pageSize"] === "number" ? params["pageSize"] : 20;
  const listPath = typeof params["listUrl"] === "string" ? params["listUrl"] : "/manga";
  const datePattern = typeof params["datePattern"] === "string" ? params["datePattern"] : "MMMM d, yyyy";
  const selectChapter = typeof params["selectChapter"] === "string" ? params["selectChapter"] : "#chapterlist > ul > li";

  function listPageUrl(page: number, order: SortOrder, filter: ListFilter): string {
    const domain = ctx.domain();
    const query = filter.query === null || filter.query === undefined ? "" : trimSpaces(filter.query);
    if (query !== "") {
      // WordPress search lives at the site root.
      return `https://${domain}/page/${page}/?s=${urlEncode(query)}`;
    }
    let built = `https://${domain}${listPath}/?order=${orderSlug(order)}`;
    for (const tag of filter.tags) built += `&genre%5B%5D=${urlEncode(tag.id)}`;
    const state = filter.states[0];
    if (state !== undefined) built += `&status=${stateSlug(state)}`;
    for (const t of filter.contentTypes) {
      const slug = typeSlug(t);
      if (slug !== undefined) {
        built += `&type=${slug}`;
        break;
      }
    }
    return built + `&page=${page}`;
  }

  function parseList(source: string, base: string): MangaInput[] {
    const doc = html.parse(source, base);
    // Filtered pages move the list out of .postbody (mangatx.cc).
    let items: Element[] = [];
    for (const css of [".postbody .listupd .bs .bsx", ".listupd .bs .bsx", ".listupd .bsx", ".bsx"]) {
      items = doc.select(css);
      if (items.length > 0) break;
    }
    const out: MangaInput[] = [];
    for (const item of items) {
      const a = item.first("a");
      if (a === null) continue;
      const href = nonEmpty(a.attr("href"));
      if (href === undefined) continue;
      const title = nonEmpty(item.first("div.tt")?.text()) ?? a.attr("title");
      if (title === "") continue;
      const scoreText = nonEmpty(item.first(".numscore")?.text());
      const score = scoreText === undefined ? undefined : parseF32(scoreText);
      const cover = item.first("img.ts-post-image")?.imageSrc();
      out.push({
        url: href,
        title,
        rating: score === undefined ? -1 : Math.fround(score / 10),
        coverUrl: cover === null || cover === undefined ? null : ctx.absoluteUrl(cover),
      });
    }
    return out;
  }

  function tagOf(element: Element): Tag | undefined {
    const href = element.attr("href");
    const rest = href.split("/genres/")[1];
    const fromHref = rest === undefined ? undefined : nonEmpty(rest.split("/")[0]);
    const label = nonEmpty(element.text());
    const key = fromHref ?? (label === undefined ? undefined : replaceAll(label.toLowerCase(), " ", "-"));
    if (key === undefined) return undefined;
    const title = element.text();
    if (title === "") return undefined;
    return { id: key, title: text.titleCase(title) };
  }

  return {
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL", "ALPHABETICAL_DESC", "NEWEST"],
    filterCapabilities: {
      isSearchSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: pageSize,

    async getList(offset, order, filter) {
      const url = listPageUrl(Math.floor(offset / pageSize) + 1, order, filter);
      const body = await http.getText(url);
      return parseList(body, url);
    },

    async getDetails(manga) {
      const url = ctx.absoluteUrl(manga.url);
      const doc = await http.getHtml(url);

      const chapters: ChapterInput[] = [];
      [...doc.select(selectChapter)].reverse().forEach((li, i) => {
        const a = li.first("a");
        if (a === null) return;
        const href = nonEmpty(a.attr("href"));
        if (href === undefined) return;
        const name = nonEmpty(li.first(".chapternum")?.text()) ?? a.text();
        const dateText = nonEmpty(li.first(".chapterdate")?.text());
        chapters.push({
          url: href,
          name: nonEmpty(name) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: dateText === undefined ? 0 : dates.parse(datePattern, dateText),
        });
      });

      const status = infoValue(doc, "Status");
      const author = infoValue(doc, "Author") ?? infoValue(doc, "Artist");

      let tags = doc.select(".wd-full .mgen > a").flatMap((a) => tagOf(a) ?? []);
      if (tags.length === 0) tags = doc.select(".seriestugenre > a").flatMap((a) => tagOf(a) ?? []);

      const cover = doc.first(".thumb img")?.imageSrc();
      return {
        url: manga.url,
        title: nonEmpty(doc.first("h1.entry-title")?.text()) ?? nonEmpty(doc.first("h1")?.text()) ?? manga.title,
        isNsfw:
          manga.isNsfw ||
          doc.exists(".restrictcontainer") ||
          doc.exists(".info-right .alr") ||
          doc.exists(".postbody .alr"),
        coverUrl: cover === null || cover === undefined ? manga.coverUrl : ctx.absoluteUrl(cover),
        tags: uniqueBy([...manga.tags, ...tags], (t) => t.id),
        state: (status === undefined ? null : text.stateFromExactLabel(status)) ?? null,
        author: author ?? manga.author,
        chapters,
        description: nonEmpty(doc.first("div.entry-content")?.text()) ?? null,
      };
    },

    async getPages(chapter) {
      const fullUrl = ctx.absoluteUrl(chapter.url);
      const body = await http.getText(fullUrl);
      const doc = html.parse(body, fullUrl);

      const scripted = readerScriptImages(doc);
      if (scripted !== undefined && scripted.length > 0) return scripted.map((u): PageInput => ({ url: u }));

      const pages: PageInput[] = [];
      for (const img of doc.select("div#readerarea img")) {
        const src = img.imageSrc();
        if (src !== null) pages.push({ url: ctx.absoluteUrl(src) });
      }
      if (pages.length === 0) {
        // Some sites (violetscans.org) mix in text novels.
        const content = doc.first("div.epcontent, div.entry-content");
        const contentText = content === null ? "" : content.text();
        const looksLikeNovel = chapter.url.includes("-novel-") || charCount(contentText) > 400;
        if (looksLikeNovel && content !== null) {
          const paragraphs = chapterParagraphs(content);
          if (paragraphs !== undefined) throw errors.textChapter(paragraphs);
        }
        throw errors.unsupported(
          looksLikeNovel ? "This is a text novel, not a comic — the reader has no pages to show." : `No images found for ${fullUrl}`,
        );
      }
      return pages;
    },

    async getFilterOptions(): Promise<FilterOptions> {
      const url = `https://${ctx.domain()}${listPath}/`;
      const body = await http.getText(url);
      const doc = html.parse(body, url);
      const tags: Tag[] = [];
      for (const li of doc.select("ul.genrez > li")) {
        const key = nonEmpty(li.first("input")?.attr("value"));
        const label = nonEmpty(li.text());
        if (key === undefined || label === undefined) continue;
        tags.push({ id: key, title: text.titleCase(label) });
      }
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
