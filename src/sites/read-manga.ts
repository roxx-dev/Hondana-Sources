import {
  defineSource,
  errors,
  text,
  type ChapterInput,
  type Element,
  type MangaInput,
  type PageInput,
  type Tag,
} from "hondana";
import { parseF32 } from "../lib/json";
import {
  fetchDoc,
  parseRelativeEnglish,
  queryText,
  toAbsoluteUrl,
  uniqueBy,
  urlEncode,
} from "../lib/sites5-util";

/**
 * readmanga.cc. Search uses the browse form's `title=`; `/search?q=` is fuzzy.
 * Every title lists a teaser "next chapter" dated "1 second ago" whose reader says only
 * "Coming Soon..."; it's left out until it has pages.
 */
const PAGE_SIZE = 10;

/** "Author: X" → X; undefined for "N/A" or nothing. */
function authorOf(block: string): string | undefined {
  if (!block.startsWith("Author:")) return undefined;
  const rest = block.slice("Author:".length).trim();
  return rest === "N/A" || rest === "" ? undefined : rest;
}

/** "1 second ago", "42 seconds ago": the date the teaser chapter always carries. */
function isTeaserDate(t: string | undefined): boolean {
  if (t === undefined) return false;
  const s = t.trim();
  return s.endsWith("second ago") || s.endsWith("seconds ago");
}

/** Drops the boilerplate "You are reading <title>, …" opening sentence. */
function stripBoilerplate(t: string | undefined): string | undefined {
  if (t === undefined || !t.startsWith("You are reading")) return t;
  const i = t.indexOf(". ");
  if (i < 0) return t;
  const rest = t.slice(i + 2);
  return rest === "" ? undefined : rest;
}

function textOpt(e: Element | null | undefined): string | undefined {
  const t = e?.text();
  return t ? t : undefined;
}

export default defineSource((ctx) => {
  function listUrl(page: number, order: string, query: string | undefined, tagId: string | undefined): string {
    const domain = ctx.domain();
    if (query !== undefined) return `https://${domain}/browse?title=${urlEncode(query)}&page=${page}`;
    if (tagId !== undefined) return `https://${domain}/browse/genre/${tagId}?page=${page}`;
    const list = order === "POPULARITY" ? "hot-manga" : "latest-manga";
    return `https://${domain}/browse/${list}?page=${page}`;
  }

  /** Keys kept as the site writes them ("school%20life"). */
  function genreTags(root: Element | null): Tag[] {
    if (root === null) return [];
    const tags: Tag[] = [];
    for (const a of root.select("a[href*=/browse/genre/]")) {
      const key = a.attr("href").split("/browse/genre/").pop() ?? "";
      if (key === "") continue;
      const title = textOpt(a);
      if (title === undefined) continue;
      tags.push({ id: key, title });
    }
    return tags;
  }

  return {
    sortOrders: ["UPDATED", "POPULARITY"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const url = listUrl(Math.floor(offset / PAGE_SIZE) + 1, order, queryText(filter), filter.tags[0]?.id);
      const doc = await fetchDoc(url);
      const domain = ctx.domain();
      const items: MangaInput[] = [];
      for (const a of doc.select("a[href*=/manga/]:has(h2)")) {
        const href = a.attr("href");
        if (href === "") continue;
        const title = textOpt(a.first("h2"));
        if (title === undefined) continue;
        // The cover is a sibling link.
        const cover = a.parent()?.parent()?.first("img")?.imageSrc();
        items.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          coverUrl: cover ? toAbsoluteUrl(cover, domain) : null,
        });
      }
      return uniqueBy(items, (m) => m.url);
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await fetchDoc(url);
      const h1 = doc.first("h1");
      const info = h1?.parent() ?? null;
      const tags = uniqueBy(genreTags(info), (t) => t.id);

      // Alt names first, then "Author: …".
      const blocks = (info?.select("div.mb-4.text-xs") ?? []).map((e) => e.text()).filter((t) => t !== "");
      const author = blocks.find((b) => b.startsWith("Author:"));
      const status = textOpt(
        (info?.select("h3") ?? []).find((h) => h.text().includes("Status"))?.nextSibling() ?? null,
      );
      const description = stripBoilerplate(textOpt(info?.first("h2 + p")));

      const chapters: ChapterInput[] = [];
      for (const a of doc.select("#chapters a[data-chapter]")) {
        const href = a.attr("href");
        if (href === "") continue;
        const dataChapter = a.attr("data-chapter");
        const date = textOpt(a.first("p"));
        if (isTeaserDate(date)) continue;
        chapters.push({
          url: href,
          name: textOpt(a.first("h5")) ?? `Chapter ${dataChapter}`,
          number: parseF32(dataChapter) ?? text.chapterNumberInUrl(href),
          uploadDate: parseRelativeEnglish(date),
        });
      }
      chapters.reverse();

      const ratingText = doc.first("img[alt=Rating Star]")?.parent()?.ownText();
      const rating = ratingText ? parseF32(ratingText) : undefined;

      return {
        url: manga.url,
        title: textOpt(h1) ?? manga.title,
        altTitle: blocks.find((b) => !b.startsWith("Author:")) ?? manga.altTitle ?? null,
        rating: rating === undefined ? manga.rating : Math.fround(rating / 10),
        coverUrl: doc.first("img[alt^=Cover of]")?.imageSrc() ?? manga.coverUrl ?? null,
        tags: tags.length === 0 ? manga.tags : tags,
        state: status === undefined ? null : text.stateFromLabel(status),
        author: (author === undefined ? undefined : authorOf(author)) ?? manga.author ?? null,
        chapters,
        description: description ?? manga.description ?? null,
      };
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const doc = await fetchDoc(toAbsoluteUrl(chapter.url, ctx.domain()));
      const srcs = doc
        .select("img[src*=/comic/]")
        .map((i) => i.attr("src"))
        .filter((s) => !s.includes("/cover/"));
      const pages: PageInput[] = uniqueBy(srcs, (s) => s).map((s) => ({ url: toAbsoluteUrl(s, domain) }));
      if (pages.length === 0 && doc.select("h2, h3").some((h) => h.text().includes("Coming Soon"))) {
        throw errors.pagesUnavailable("This chapter isn't up on ReadManga.cc yet (it says \"Coming Soon\").");
      }
      return pages;
    },

    async getFilterOptions() {
      const doc = await fetchDoc(`https://${ctx.domain()}/browse/genre`);
      return { availableTags: uniqueBy(genreTags(doc.root), (t) => t.id) };
    },
  };
});
