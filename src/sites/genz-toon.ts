import {
  defineSource,
  errors,
  html,
  http,
  text,
  type ContentType,
  type Element,
  type MangaInput,
  type MangaState,
  type Tag,
} from "hondana";
import { get, strOf } from "../lib/json";
import {
  chaptersOldestFirst,
  fetchDoc,
  lastSegment,
  parseInt64,
  queryText,
  uniqueBy,
  urlEncode,
  urlPath,
  type ChapterRow,
  toAbsoluteUrl,
} from "../lib/sites5-util";

/**
 * genztoons.net (moved from genztoons.org and its Keyoapp theme, late 2026): a custom htmx site.
 * Lists come from `/?_ajax=search` (JSON with an HTML fragment of cards, 20 at a time), chapters
 * from `/?_chapters_html=1` (JSON with HTML rows carrying `data-ch-*` attributes), pages from the
 * reader's `img.reader-page`. The site also hosts text novels: the `content_mode=comic` cookie
 * keeps them out of lists, and cards typed `novel` are dropped anyway. Coin-locked (early access)
 * chapters are left out.
 */
const PAGE_SIZE = 20;
const STATES: MangaState[] = ["ONGOING", "FINISHED"];
const TYPES: ContentType[] = ["MANHWA", "MANHUA", "MANGA"];
const COMICS_ONLY = { Cookie: "content_mode=comic" };

function typeParam(kind: ContentType): string | undefined {
  switch (kind) {
    case "MANHWA":
      return "manhwa";
    case "MANHUA":
      return "manhua";
    case "MANGA":
      return "manga";
    default:
      return undefined;
  }
}

/** The series slug of a title URL: `/slug`, or the old site's `/series/slug/`. */
function slugOf(url: string): string {
  return lastSegment(urlPath(url) ?? url);
}

function textOpt(e: Element | null | undefined): string | undefined {
  const t = e?.text();
  return t ? t : undefined;
}

export default defineSource((ctx) => {
  const base = () => `https://${ctx.domain()}`;

  function mangaFrom(card: Element): MangaInput | null {
    if (card.attr("data-type").toLowerCase() === "novel") return null;
    const href = card.attr("href");
    if (href === "") return null;
    const slug = slugOf(href);
    if (slug === "") return null;
    const title = textOpt(card.first("h2, h3")) ?? (card.first("img")?.attr("alt") || undefined);
    if (title === undefined) return null;
    const tags: Tag[] = [];
    for (const s of card.select("span.rounded-full")) {
      const name = textOpt(s);
      if (name !== undefined) tags.push({ id: name.toLowerCase(), title: text.titleCase(name) });
    }
    return {
      url: `/${slug}`,
      title,
      coverUrl: card.first("img")?.imageSrc() ?? null,
      state: text.stateFromLabel(card.attr("data-status")),
      tags,
    };
  }

  return {
    sortOrders: ["UPDATED", "POPULARITY", "RATING", "ALPHABETICAL", "ALPHABETICAL_DESC", "RELEVANCE"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      let url = `${base()}/?_ajax=search&offset=${offset}`;
      const query = queryText(filter);
      if (query !== undefined) url += `&q=${urlEncode(query)}`;
      switch (order) {
        case "POPULARITY":
          url += "&sort=popular";
          break;
        case "RATING":
          url += "&sort=rating";
          break;
        case "ALPHABETICAL":
          url += "&sort=az";
          break;
        case "ALPHABETICAL_DESC":
          url += "&sort=za";
          break;
        default:
          break;
      }
      for (const tag of filter.tags) url += `&tag%5B%5D=${urlEncode(tag.id)}`;
      // One status and one type at a time; with both states picked, no status filter.
      if (filter.states.length === 1) {
        const state = filter.states[0];
        if (state === "ONGOING") url += "&status=ongoing";
        else if (state === "FINISHED") url += "&status=completed";
        else return [];
      }
      for (const t of filter.contentTypes) {
        const kind = typeParam(t);
        if (kind !== undefined) {
          url += `&type=${kind}`;
          break;
        }
      }

      const json: unknown = await http.getJson(url, COMICS_ONLY);
      const doc = html.parse(strOf(json, "html") ?? "", base());
      const out: MangaInput[] = [];
      for (const card of doc.select("a[data-type]")) {
        const m = mangaFrom(card);
        if (m !== null) out.push(m);
      }
      return out;
    },

    async getDetails(manga) {
      const slug = slugOf(manga.url);
      const url = `/${slug}`;
      const pageUrl = `${base()}${url}`;
      const doc = await fetchDoc(pageUrl, COMICS_ONLY);

      const labelValue = (label: string): string | undefined => {
        const e = doc
          .select("div.text-xs, span.text-xs")
          .find((x) => x.text().trim().toLowerCase() === label.toLowerCase());
        const p = e?.parent();
        if (!p) return undefined;
        return textOpt(p.first("span.text-sm, span.font-bold, span.font-medium") ?? p.nextSibling());
      };
      const tags: Tag[] = [];
      for (const a of doc.select("a[href*='tag%5B%5D='], a[href*='tag[]=']")) {
        const name = textOpt(a);
        if (name !== undefined) tags.push({ id: name.toLowerCase(), title: text.titleCase(name) });
      }
      const uid = doc.first("#chapters-list")?.attr("data-series-uid") ?? "";
      const pageTitle = textOpt(doc.first("h1"));
      const description =
        textOpt(doc.first("#series-desc")) ?? (doc.first("meta[name=description]")?.attr("content") || undefined);
      const cover = doc.first("meta[property='og:image']")?.attr("content") || undefined;
      const author = labelValue("Author") ?? labelValue("Artist");
      const statusLabel = labelValue("Status");
      const state = statusLabel === undefined ? null : text.stateFromLabel(statusLabel);

      const chaptersUrl = `${base()}/?_chapters_html=1&series_uid=${urlEncode(uid)}&series_slug=${urlEncode(slug)}`;
      const json: unknown = await http.getJson(chaptersUrl, { Referer: pageUrl });
      if (get(json, "success") === false) throw errors.parse(`No chapter list for ${pageUrl}`);
      const rowsDoc = html.parse(strOf(json, "rows_html") ?? "", pageUrl);
      // Rows come newest first; coin-locked early-access chapters are skipped.
      const rows: ChapterRow[] = [];
      for (const a of rowsDoc.select("a.chapter-row[data-ch-url]")) {
        if (a.attr("data-ch-locked") === "1") continue;
        const href = a.attr("data-ch-url") || a.attr("href");
        if (href === "") continue;
        const name = a.attr("data-ch-label") || textOpt(a.first(".ch-title")) || "";
        const seconds = parseInt64(a.attr("data-ch-date").trim());
        rows.push({ url: urlPath(href) ?? href, name, date: seconds === undefined ? 0 : seconds * 1000 });
      }
      const chapters = chaptersOldestFirst(rows, "Chapter", (u, name) => {
        const n = text.chapterNumberInUrl(u);
        if (n > 0) return n;
        const m = text.chapterNumberInUrl(name);
        return m > 0 ? m : null;
      });

      const uniqueTags = uniqueBy(tags, (t) => t.id);
      return {
        url: manga.url,
        title: pageTitle ?? manga.title,
        publicUrl: pageUrl,
        coverUrl: cover ?? manga.coverUrl ?? null,
        tags: uniqueTags.length === 0 ? manga.tags : uniqueTags,
        state: state ?? manga.state ?? null,
        author: author ?? manga.author ?? null,
        chapters,
        description: description === undefined ? (manga.description ?? null) : description.trim(),
      };
    },

    async getPages(chapter) {
      const doc = await fetchDoc(toAbsoluteUrl(chapter.url, ctx.domain()), COMICS_ONLY);
      const urls: string[] = [];
      for (const i of doc.select("img.reader-page")) {
        const src = i.imageSrc();
        if (src) urls.push(src);
      }
      return uniqueBy(urls, (u) => u).map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const doc = await fetchDoc(`${base()}/?browse=1`, COMICS_ONLY);
      const tags: Tag[] = [];
      for (const a of doc.select("a.fsel-opt[href*='tag[]='], a.fsel-opt[href*='tag%5B%5D=']")) {
        const name = textOpt(a.first(".fsel-opt-label")) ?? textOpt(a);
        if (name !== undefined) tags.push({ id: name.toLowerCase(), title: text.titleCase(name) });
      }
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
