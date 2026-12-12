import { defineSource, text, type ChapterInput, type Document, type Element, type MangaInput, type Tag } from "hondana";
import { parseF32 } from "../lib/json";
import { fetchDoc, queryText, toAbsoluteUrl, uniqueBy, urlEncode } from "../lib/sites5-util";

/** manhwabuddy.com: mixes ordinary and 18+ manhwa unlabelled, so every title is marked NSFW. */
const PAGE_SIZE = 24;

/** The slug after `/genre/` in a link, up to the next `/`. */
function genreKey(href: string): string | undefined {
  const rest = href.split("/genre/")[1];
  if (rest === undefined) return undefined;
  const key = rest.split("/")[0] ?? "";
  return key === "" ? undefined : key;
}

function textOpt(e: Element | null | undefined): string | undefined {
  const t = e?.text();
  return t ? t : undefined;
}

export default defineSource((ctx) => {
  function listUrl(page: number, query: string | undefined, tagId: string | undefined, finished: boolean): string {
    const domain = ctx.domain();
    if (query !== undefined) {
      // `/?s=` just returns the home page.
      return `https://${domain}/search/?s=${urlEncode(query)}&page=${page}`;
    }
    const base =
      tagId !== undefined
        ? `https://${domain}/genre/${tagId}`
        : finished
          ? `https://${domain}/completed`
          : `https://${domain}`;
    return page > 1 ? `${base}/page/${page}/` : `${base}/`;
  }

  function genreTags(doc: Document): Tag[] {
    const tags: Tag[] = [];
    for (const a of doc.select("a[href^='/genre/']")) {
      const key = genreKey(a.attr("href"));
      if (key === undefined) continue;
      const name = textOpt(a) ?? key.split("-").join(" ");
      tags.push({ id: key, title: text.titleCase(name) });
    }
    return tags;
  }

  return {
    sortOrders: ["UPDATED"],
    filterCapabilities: { isSearchSupported: true, availableStates: ["FINISHED"] },
    listPageSize: PAGE_SIZE,

    async getList(offset, _order, filter) {
      const url = listUrl(
        Math.floor(offset / PAGE_SIZE) + 1,
        queryText(filter),
        filter.tags[0]?.id,
        filter.states.includes("FINISHED"),
      );
      const doc = await fetchDoc(url);
      const domain = ctx.domain();
      // .latest-item skips the "popular" rails' duplicate cards.
      const out: MangaInput[] = [];
      for (const item of doc.select("div.latest-item")) {
        const a = item.first("div.latest-left a") ?? item.first("div.mm-name a");
        if (!a) continue;
        const href = a.attr("href");
        if (href === "") continue;
        const title = textOpt(item.first("h3")) ?? a.attr("title");
        if (title === "") continue;
        const ratingText = textOpt(item.first("span.avgrate")) ?? item.first("div.my-rating")?.attr("data-rating");
        const stars = ratingText === undefined ? undefined : parseF32(ratingText);
        out.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          rating: stars === undefined ? -1 : Math.fround(stars / 5),
          isNsfw: true,
          coverUrl: item.first("img")?.absUrl("src") ?? null,
        });
      }
      return out;
    },

    async getDetails(manga) {
      const doc = await fetchDoc(toAbsoluteUrl(manga.url, ctx.domain()));
      const chapters: ChapterInput[] = [];
      [...doc.select("ul.chapter-list li a")].reverse().forEach((a, i) => {
        const href = a.attr("href");
        if (href === "") return;
        chapters.push({
          url: href,
          name: textOpt(a.first("span.chapter-name")) ?? `Chapter ${i + 1}`,
          number: i + 1,
        });
      });
      return {
        url: manga.url,
        title: textOpt(doc.first("h1.main-info-title")) ?? manga.title,
        isNsfw: true,
        coverUrl: doc.first("img.img-cover")?.absUrl("src") ?? manga.coverUrl ?? null,
        tags: uniqueBy([...manga.tags, ...genreTags(doc)], (t) => t.id),
        chapters,
        // The synopsis is only in the meta tag.
        description: doc.meta("description"),
      };
    },

    async getPages(chapter) {
      const doc = await fetchDoc(toAbsoluteUrl(chapter.url, ctx.domain()));
      let images = doc.select("div.reading-content img");
      if (images.length === 0) images = doc.select("img.loading");
      const urls: string[] = [];
      for (const i of images) {
        const u = i.absUrl("data-src") ?? i.absUrl("src");
        if (u) urls.push(u);
      }
      // An empty list is returned as is (no "no images" error).
      return uniqueBy(urls, (u) => u).map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const doc = await fetchDoc(`https://${ctx.domain()}/`);
      return { availableTags: uniqueBy(genreTags(doc), (t) => t.id), availableStates: ["FINISHED"] };
    },
  };
});
