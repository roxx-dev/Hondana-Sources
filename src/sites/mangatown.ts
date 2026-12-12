import {
  dates,
  defineSource,
  errors,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type Element,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type PageInput,
  type SortOrder,
  type Tag,
} from "hondana";
import { attrOpt, ownTextOpt, textOpt } from "../lib/dom";
import { capitalizeFirst, parseF32, queryText, trimSpaces, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

const PAGE_SIZE = 30;
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA"];
const STATES: MangaState[] = ["ONGOING", "FINISHED"];

/** The directory's type segment. */
function typeKey(kind: ContentType): string | null {
  switch (kind) {
    case "MANGA": return "manga";
    case "MANHWA": return "manhwa";
    case "MANHUA": return "manhua";
    default: return null;
  }
}

/** Directory key → the advanced search's field: "slice_of_life" → "genres[Slice Of Life]". */
function genreField(key: string): string {
  return `genres[${key.split("_").map(capitalizeFirst).join(" ")}]`;
}

/** "/directory/0-action-0-0-0-0/" → "action". */
function directoryKey(href: string): string | null {
  const parts = href.split("/directory/0-");
  if (parts.length < 2) return null;
  const key = parts[1]!.split("-0-")[0]!;
  return key === "" ? null : key;
}

function tagOf(a: Element, title: string): Tag | null {
  const key = directoryKey(a.attr("href"));
  return key === null ? null : { id: key, title: text.titleCase(title) };
}

/** MangaTown (mangatown.com). */
export default defineSource((ctx) => {
  function listUrl(page: number, order: SortOrder, filter: ListFilter): string {
    const domain = ctx.domain();
    const authorTrim = filter.author?.trim();
    const author = authorTrim ? authorTrim : null;
    const year = filter.year !== null && filter.year !== undefined && filter.year > 0 ? filter.year : null;
    const q = queryText(filter);
    // The directory sorts and takes a genre, status and type; the advanced search takes the
    // rest but has no sort and ignores its type field.
    if (q !== undefined || filter.tagsExclude.length > 0 || year !== null || author !== null) {
      let url = `https://${domain}/search?page=${page}&advopts=1&name_method=cw&name=`;
      url += urlEncode(q ?? "");
      // Each genre is `genres[<Name>]` = 1 (include) or 2 (exclude); two includes match everything.
      const first = filter.tags[0];
      if (first) url += `&${urlEncode(genreField(first.id))}=1`;
      for (const tag of filter.tagsExclude) url += `&${urlEncode(genreField(tag.id))}=2`;
      if (filter.states.length === 1) {
        if (filter.states[0] === "ONGOING") url += "&is_completed=0";
        else if (filter.states[0] === "FINISHED") url += "&is_completed=1";
      }
      if (year !== null) url += `&released_method=eq&released=${year}`;
      if (author !== null) url += `&author_method=cw&author=${urlEncode(author)}`;
      return url;
    }
    let status = "0";
    if (filter.states.length === 1) {
      if (filter.states[0] === "ONGOING") status = "ongoing";
      else if (filter.states[0] === "FINISHED") status = "completed";
    }
    let kind = "0";
    for (const t of filter.contentTypes) {
      const k = typeKey(t);
      if (k !== null) {
        kind = k;
        break;
      }
    }
    let sort = "";
    if (order === "UPDATED") sort = "?last_chapter_time.za";
    else if (order === "ALPHABETICAL") sort = "?name.az";
    else if (order === "RATING") sort = "?rating.za";
    const tag = filter.tags[0]?.id ?? "0";
    return `https://${domain}/directory/0-${tag}-0-${status}-0-${kind}/${page}.htm${sort}`;
  }

  function parseList(doc: { first(css: string): Element | null }): MangaInput[] {
    const domain = ctx.domain();
    const ul = doc.first("ul.manga_pic_list");
    const items = ul ? ul.select("li") : [];
    const out: MangaInput[] = [];
    for (const li of items) {
      const a = li.first("a.manga_cover");
      if (!a) continue;
      const href = attrOpt(a, "href");
      if (href === undefined) continue;
      const views = li.select("p.view");
      const field = (label: string, textOf: (e: Element) => string): string | null => {
        const line = views.map(textOf).find((t) => t.startsWith(label));
        if (line === undefined) return null;
        const value = trimSpaces(line.split(":").slice(1).join(":"));
        return value === "" ? null : value;
      };
      const scoreText = ownTextOpt(li.first("p.score b"));
      const score = scoreText === undefined ? undefined : parseF32(scoreText);
      const statusText = field("Status:", (e) => e.ownText());
      const m: MangaInput = {
        url: href,
        title: a.attr("title"),
        publicUrl: toAbsoluteUrl(href, domain),
        rating: score === undefined ? -1 : Math.fround(score / 5),
        coverUrl: a.first("img")?.absUrl("src") ?? null,
        tags: uniqueBy(
          li.select("p.keyWord a").flatMap((k) => tagOf(k, k.attr("title")) ?? []),
          (t) => t.id,
        ),
        state: statusText === null ? null : text.stateFromLabel(statusText),
        author: field("Author:", (e) => e.text()),
      };
      out.push(m);
    }
    return out;
  }

  return {
    sortOrders: ["ALPHABETICAL", "RATING", "POPULARITY", "UPDATED"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isTagsExcludeSupported: true,
      isYearSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const url = listUrl(Math.floor(offset / PAGE_SIZE) + 1, order, filter);
      return parseList(await http.getHtml(url));
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await http.getHtml(url);
      const main = doc.first("section.main");
      if (!main) throw errors.parse("Element not found: section.main");
      const article = main.first("div.article_content");
      if (!article) throw errors.parse("Element not found: div.article_content");
      const info = article.first("div.detail_info ul");

      const genres = (info ? info.select("li") : []).find(
        (li) => li.ownText().includes("Genre(s):") || ownTextOpt(li.first("b")) === "Genre(s):",
      );
      const extraTags: Tag[] = (genres ? genres.select("a") : []).flatMap((a) => tagOf(a, a.attr("title")) ?? []);

      const rows = article.select("div.chapter_content ul.chapter_list li").reverse();
      // Numbered by row position, including rows without a link.
      const chapters: ChapterInput[] = [];
      rows.forEach((li, i) => {
        const href = attrOpt(li.first("a") ?? li, "href");
        if (li.first("a") === null || href === undefined) return;
        const name = trimSpaces(
          li
            .select("span")
            .filter((s) => s.attr("class") === "")
            .map((s) => s.text())
            .join(" - "),
        );
        chapters.push({
          url: href,
          name: name === "" ? `Chapter ${i + 1}` : name,
          number: i + 1,
          uploadDate: dates.parseChapterDate("MMM dd,yyyy", textOpt(li.first("span.time"))),
        });
      });

      return {
        url: manga.url,
        title: manga.title,
        tags: uniqueBy([...manga.tags, ...extraTags], (t) => t.id),
        chapters,
        description: ownTextOpt(info?.first("#show")),
      };
    },

    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const doc = await http.getHtml(url);
      const select = doc.first("div.page_select select");
      const pages: PageInput[] = [];
      if (select) {
        for (const o of select.select("option")) {
          const v = attrOpt(o, "value");
          if (v === undefined || v.endsWith("featured.html")) continue;
          pages.push({ url: v });
        }
      } else {
        // Webtoon chapters: images inline, no page selector.
        for (const img of doc.select("div#viewer.read_img img.image")) {
          const src = img.absUrl("src");
          if (src !== null) pages.push({ url: src });
        }
      }
      return pages;
    },

    async getPageUrl(page) {
      // Webtoon pages are already images; fetching them as HTML trips hotlink protection.
      if (page.url.startsWith("http://") || page.url.startsWith("https://")) return page.url;
      const url = toAbsoluteUrl(page.url, ctx.domain());
      const doc = await http.getHtml(url);
      const image = doc.byId("image");
      if (!image) throw errors.parse("#image not found");
      const src = image.absUrl("src");
      if (src === null) throw errors.parse(`#image has no src on ${url}`);
      return src;
    },

    async getFilterOptions() {
      const doc = await http.getHtml(toAbsoluteUrl("/directory/", ctx.domain()));
      // The sidebar's alphabet index links all extract to key "0".
      const tags = doc
        .select("aside.right li a")
        .flatMap((a) => tagOf(a, a.text()) ?? [])
        .filter((t) => t.id !== "0");
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
