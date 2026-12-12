import {
  defineSource,
  dates,
  html,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type SortOrder,
  type Tag,
} from "hondana";
import { strOf } from "../lib/json";
import { attrOpt, textOpt } from "../lib/dom";
import { parseF32, queryText, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA"];
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED"];
const PAGE_SIZE = 24;

function sortKey(order: SortOrder): string {
  switch (order) {
    case "NEWEST": return "recently_added";
    case "POPULARITY": return "popular_all_time";
    case "RATING": return "rating";
    case "ALPHABETICAL": return "az";
    case "ALPHABETICAL_DESC": return "za";
    default: return "latest";
  }
}

/** Drops the SEO sentence ending "The Summary is" that opens every synopsis. */
function summary(t: string | undefined): string | null {
  if (t === undefined) return null;
  const marker = "The Summary is";
  const at = t.indexOf(marker);
  if (at >= 0) {
    const rest = t.slice(at + marker.length).trim();
    return rest === "" ? null : rest;
  }
  return t;
}

/** "/reader/en/murim-login-chapter-12-5-eng-li/" → 12.5 */
function chapterNumber(url: string): number | null {
  const m = /chapter-(\d+)(?:[-.](\d+))?/.exec(url);
  if (!m) return null;
  return parseF32(m[2] !== undefined ? `${m[1]}.${m[2]}` : m[1]!) ?? null;
}

/** Django's "Nov. 13, 2026, 1:49 p.m."; AP style spells out short months ("March"). */
function parseDate(t: string): number {
  const parts = t.split(", ");
  if (parts.length < 2) return 0;
  const day = `${parts[0]}, ${parts[1]}`.split(".").join("").replace("Sept ", "Sep ");
  const short = dates.parse("MMM d, yyyy", day);
  return short !== 0 ? short : dates.parse("MMMM d, yyyy", day);
}

/** MangaGeko (mgeko.cc): lists from the browse endpoint's HTML fragment, the rest plain HTML. */
export default defineSource((ctx) => {
  function listUrl(offset: number, order: SortOrder, filter: ListFilter): string {
    const query = [`page=${Math.floor(offset / PAGE_SIZE) + 1}`, `sort=${sortKey(order)}`];
    const q = queryText(filter);
    if (q !== undefined) query.push(`q=${urlEncode(q)}`);
    // One parameter per genre, all required.
    const byteSort = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const ids = filter.tags.map((t) => t.id).sort(byteSort);
    query.push(...ids.map((id) => `include_genres=${urlEncode(id)}`));
    const excluded = filter.tagsExclude.map((t) => t.id).sort(byteSort);
    query.push(...excluded.map((id) => `exclude_genres=${urlEncode(id)}`));
    // A single-choice select.
    for (const t of filter.contentTypes) {
      const kind = t === "MANGA" ? "manga" : t === "MANHWA" ? "manhwa" : t === "MANHUA" ? "manhua" : null;
      if (kind !== null) {
        query.push(`type=${kind}`);
        break;
      }
    }
    switch (filter.states[0]) {
      case "ONGOING": query.push("status=ongoing"); break;
      case "FINISHED": query.push("status=completed"); break;
      case "PAUSED": query.push("status=hiatus"); break;
    }
    return `https://${ctx.domain()}/browse-comics/data/?${query.join("&")}`;
  }

  function parseCards(fragment: string): MangaInput[] {
    const domain = ctx.domain();
    const doc = html.parse(fragment, `https://${domain}/`);
    const items: MangaInput[] = [];
    for (const card of doc.select("article.comic-card")) {
      const a = card.first(".comic-card__title a");
      if (!a) continue;
      const href = attrOpt(a, "href");
      const title = textOpt(a);
      if (href === undefined || title === undefined) continue;
      const stat = textOpt(card.first(".comic-card__stat--rating"));
      const parsed = stat === undefined ? undefined : parseF32(stat.replace(/[^\p{N}.]/gu, ""));
      const img = card.first("img");
      const m: MangaInput = { url: href, title, publicUrl: toAbsoluteUrl(href, domain) };
      if (parsed !== undefined) m.rating = Math.fround(parsed / 5);
      const cover = img?.imageSrc();
      if (cover) m.coverUrl = cover;
      items.push(m);
    }
    return uniqueBy(items, (m) => m.url);
  }

  function chapters(fragment: string, url: string): ChapterInput[] {
    const doc = html.parse(fragment, url);
    const seen = new Set<string>();
    const rows: { href: string; name: string; date: number }[] = [];
    for (const li of doc.select("ul.chapter-list li, li[data-chapterno]")) {
      const a = li.first("a[href*=/reader/]");
      if (!a) continue;
      const href = attrOpt(a, "href");
      if (href === undefined) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      const name = textOpt(a.first(".chapter-title")) ?? textOpt(a) ?? "";
      const datetime = li.first("time");
      const d = datetime ? attrOpt(datetime, "datetime") : undefined;
      rows.push({ href, name, date: d === undefined ? 0 : parseDate(d) });
    }
    return rows
      .reverse()
      .map(({ href, name, date }, index) => {
        const label = name.split("-eng-li").join("");
        return {
          url: href,
          name: label === "" ? `Chapter ${index + 1}` : `Chapter ${label}`,
          number: chapterNumber(href) ?? index + 1,
          uploadDate: date,
        };
      });
  }

  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "RATING", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const value = await http.getJson(listUrl(offset, order, filter));
      return parseCards(strOf(value, "results_html") ?? "");
    },

    async getDetails(manga) {
      const base = toAbsoluteUrl(manga.url, ctx.domain());
      const listUrlAll = base.endsWith("/") ? `${base}all-chapters/` : `${base}/all-chapters/`;
      const [docHtml, listHtml] = await Promise.all([http.getText(base), http.getText(listUrlAll)]);
      const chapterList = chapters(listHtml, listUrlAll);
      const doc = html.parse(docHtml, base);

      const tags: Tag[] = uniqueBy(
        doc.select("div.categories a").flatMap((a) => {
          const name = textOpt(a);
          return name === undefined ? [] : [{ id: name, title: name }];
        }),
        (t) => t.id,
      );
      let stateText = textOpt(doc.first("div.header-stats strong.ongoing, div.header-stats strong.completed"));
      if (stateText === undefined) {
        const span = doc.select("div.header-stats span").find((s) => textOpt(s.first("small")) === "Status");
        stateText = textOpt(span?.first("strong"));
      }
      const authorRaw = textOpt(doc.first("div.author [itemprop=author]"));
      const author = authorRaw !== undefined && authorRaw !== "Updating" ? authorRaw : null;
      const altRaw = textOpt(doc.first("h2.alternative-title"));
      const altJoined = altRaw === undefined ? "" : altRaw.split(", ").filter((p) => p !== "Updating").join(", ");
      const cover = doc.first("figure.cover img")?.imageSrc();

      const result: MangaInput = {
        url: manga.url,
        title: textOpt(doc.first("h1.novel-title")) ?? manga.title,
        tags,
        state: stateText === undefined ? null : text.stateFromLabel(stateText),
        author,
        chapters: chapterList,
        description: summary(textOpt(doc.first("p.description"))),
      };
      if (altJoined !== "") result.altTitle = altJoined;
      if (cover) result.coverUrl = cover;
      return result;
    },

    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const doc = await http.getHtml(url);
      const pages = [];
      for (const img of doc.select("img.mgr-page")) {
        const src = img.imageSrc();
        if (src) pages.push({ url: src });
      }
      return pages;
    },

    async getFilterOptions() {
      const doc = await http.getHtml(`https://${ctx.domain()}/browse-comics/`);
      const seen = new Set<string>();
      const tags: Tag[] = [];
      for (const button of doc.select("[data-group=include_genres]")) {
        const key = button.attr("data-value");
        if (key === "" || seen.has(key)) continue;
        seen.add(key);
        tags.push({ id: key, title: textOpt(button) ?? key });
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
