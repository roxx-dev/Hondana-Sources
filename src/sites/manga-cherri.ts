import { defineSource, text, type Element, type MangaInput, type MangaState, type Tag } from "hondana";
import {
  chaptersOldestFirst,
  fetchDoc,
  linkTag,
  parseF64,
  pathIfAbsolute,
  queryText,
  toAbsoluteUrl,
  uniqueBy,
  urlEncode,
  type ChapterRow,
} from "../lib/sites5-util";

/** MangaCherri: a server-rendered catalogue; `/manga` takes the site's own filter form. */
const PAGE_SIZE = 24;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED"];

function textOpt(e: Element | null | undefined): string | undefined {
  const t = e?.text();
  return t ? t : undefined;
}

function chipTags(links: Element[]): Tag[] {
  const tags: Tag[] = [];
  for (const a of links) {
    const t = linkTag(a);
    if (t !== null) tags.push(t);
  }
  return uniqueBy(tags, (t) => t.id);
}

export default defineSource((ctx) => {
  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      availableStates: STATES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const query: string[] = [];
      const q = queryText(filter);
      if (q !== undefined) query.push(`q=${urlEncode(q)}`);
      const tag = filter.tags[0];
      if (tag !== undefined) query.push(`genre=${urlEncode(tag.id)}`);
      const state = filter.states[0];
      if (state !== undefined) {
        const status = state === "ONGOING" ? "ongoing" : state === "FINISHED" ? "completed" : state === "PAUSED" ? "hiatus" : undefined;
        if (status !== undefined) query.push(`status=${status}`);
      }
      const sort =
        order === "NEWEST"
          ? "added"
          : order === "POPULARITY"
            ? "popular"
            : order === "ALPHABETICAL"
              ? "title"
              : order === "ALPHABETICAL_DESC"
                ? "title_desc"
                : "updated";
      query.push(`sort=${sort}`);
      query.push(`page=${Math.floor(offset / PAGE_SIZE) + 1}`);

      const domain = ctx.domain();
      const doc = await fetchDoc(`https://${domain}/manga?${query.join("&")}`);
      const seen = new Set<string>();
      const out: MangaInput[] = [];
      for (const card of doc.select("article.cherri-list-card")) {
        const a = card.first("h2 a[href*=/title/]");
        if (!a) continue;
        const href = pathIfAbsolute(a.attr("href"));
        if (href === undefined) continue;
        if (seen.has(href)) continue;
        seen.add(href);
        const title = textOpt(a);
        if (title === undefined) continue;
        const label = textOpt(card.first("small.eyebrow"));
        out.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          coverUrl: card.first("img")?.absUrl("src") ?? null,
          tags: chipTags(card.select("div.cherri-detail__chips a")),
          state: label === undefined ? null : text.stateFromLabel(label),
          description: textOpt(card.first("div.cherri-list-card__body > p")) ?? null,
        });
      }
      return out;
    },

    async getDetails(manga) {
      const doc = await fetchDoc(toAbsoluteUrl(manga.url, ctx.domain()));
      const detail = doc.first("section.cherri-detail");
      const copy = detail?.first("div.cherri-detail__copy") ?? null;
      const inCopy = (css: string) => textOpt(copy?.first(css));

      const seen = new Set<string>();
      const rows: ChapterRow[] = [];
      for (const a of doc.select("a.cherri-chapter-row")) {
        const href = pathIfAbsolute(a.attr("href"));
        if (href === undefined) continue;
        if (seen.has(href)) continue;
        seen.add(href);
        const strong = a.first("strong");
        const name = strong?.ownText() || textOpt(strong) || "Chapter";
        const seconds = parseF64(a.attr("data-created-at"));
        rows.push({ url: href, name, date: seconds === undefined ? 0 : Math.trunc(seconds * 1000) });
      }
      // Names are never empty here ("Chapter" at least).
      const chapters = chaptersOldestFirst(rows, "Chapter", (_, name) => text.chapterNumber(name));

      const eyebrow = inCopy("p.eyebrow");
      return {
        url: manga.url,
        title: inCopy("h1") ?? manga.title,
        altTitle: inCopy("p.cherri-detail__alt") ?? manga.altTitle ?? null,
        coverUrl: detail?.first("div.cherri-detail__cover img")?.absUrl("src") ?? manga.coverUrl ?? null,
        tags: chipTags(copy?.select("nav.cherri-detail__chips a") ?? []),
        state: (eyebrow === undefined ? null : text.stateFromLabel(eyebrow)) ?? manga.state ?? null,
        // The bold paragraph after the description.
        author: textOpt(copy?.first("p > strong")) ?? null,
        chapters,
        description: inCopy("div.cherri-detail__description") ?? manga.description ?? null,
        largeCoverUrl: null,
      };
    },

    async getPages(chapter) {
      const doc = await fetchDoc(toAbsoluteUrl(chapter.url, ctx.domain()));
      const srcs: string[] = [];
      for (const i of doc.select("img[data-page]")) {
        const src = i.absUrl("src");
        if (src && src.includes("/mangas/")) srcs.push(src);
      }
      return uniqueBy(srcs, (s) => s).map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const doc = await fetchDoc(`https://${ctx.domain()}/manga`);
      const tags: Tag[] = [];
      for (const option of doc.select("select[name=genre] option")) {
        const key = option.attr("value");
        if (key === "") continue;
        const title = textOpt(option);
        if (title === undefined) continue;
        tags.push({ id: key, title });
      }
      return { availableTags: tags, availableStates: STATES };
    },
  };
});
