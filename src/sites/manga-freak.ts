import { dates, defineSource, text, type ChapterInput, type Document, type Element, type MangaInput, type Tag } from "hondana";
import { parseF32 } from "../lib/json";
import { fetchDoc, linkTag, queryText, toAbsoluteUrl, uniqueBy, urlEncode } from "../lib/sites5-util";

/** MangaFreak (mangafreak.me). */
const PAGE_SIZE = 20;
const THUMB_SIZE = /^\d+x\d+$/;

/** "…/mini_images/<slug>/100x140" thumbnail → the full cover. */
function fullCover(url: string): string {
  if (!url.includes("/mini_images/")) return url;
  const parts = url.split("/");
  const last = parts[parts.length - 1];
  if (last !== undefined && THUMB_SIZE.test(last)) parts.pop();
  return parts.join("/").split("/mini_images/").join("/manga_images/") + ".jpg";
}

/** "/Read1_Dragon_Ball_Super_104" → 104. */
function chapterNumber(url: string): number | undefined {
  const parts = url.split("_");
  return parseF32(parts[parts.length - 1] ?? "");
}

function textOpt(e: Element | null | undefined): string | undefined {
  const t = e?.text();
  return t ? t : undefined;
}

export default defineSource((ctx) => {
  function parse(doc: Document, items: string, titleSelector: string): MangaInput[] {
    const domain = ctx.domain();
    const seen = new Set<string>();
    const out: MangaInput[] = [];
    for (const item of doc.select(items)) {
      const a = item.first("a[href^=/Manga/]");
      if (!a) continue;
      const href = a.attr("href");
      if (href === "" || seen.has(href)) continue;
      seen.add(href);
      const title = textOpt(item.first(titleSelector)) ?? textOpt(a);
      if (title === undefined) continue;
      const cover = item.first("img")?.absUrl("src");
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: cover ? fullCover(cover) : null,
      });
    }
    return out;
  }

  return {
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const base = `https://${ctx.domain()}`;

      const query = queryText(filter);
      if (query !== undefined) {
        // One page of matches; the site ignores `page` and would repeat it.
        if (page > 1) return [];
        const url = `${base}/Find/${urlEncode(query)}`;
        return parse(await fetchDoc(url), "div.manga_search_item", "h3 a");
      }
      const tag = filter.tags[0];
      if (tag !== undefined) {
        // Genre pages are ranked by popularity.
        const url = `${base}/Genre/${tag.id}/${page}`;
        return parse(await fetchDoc(url), "div.ranking_item", "a h3, h3 a");
      }
      let url: string, items: string, title: string;
      if (order === "POPULARITY") {
        [url, items, title] = [`${base}/Genre/All/${page}`, "div.ranking_item", "a h3, h3 a"];
      } else if (order === "ALPHABETICAL") {
        [url, items, title] = [`${base}/Mangalist/All/${page}`, "div.list_item", "h3 a"];
      } else {
        // One row per release, so a title can repeat on a page.
        [url, items, title] = [`${base}/Latest_Releases/${page}`, "div.latest_releases_item", "div.latest_releases_info > a"];
      }
      return parse(await fetchDoc(url), items, title);
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await fetchDoc(url);
      const data = doc.first("div.manga_series_data");
      const lines = (data?.children() ?? []).filter((c) => c.tag === "div").map((c) => c.text());

      const value = (label: string): string | undefined => {
        const line = lines.find((l) => l.startsWith(label));
        const v = line?.slice(label.length).trim();
        return v ? v : undefined;
      };

      const statusLine = (lines.find((l) => l.startsWith("This is")) ?? "").toLowerCase();
      const state =
        statusLine.includes("on-going") || statusLine.includes("ongoing")
          ? "ONGOING"
          : statusLine.includes("completed")
            ? "FINISHED"
            : null;
      const authors: string[] = [];
      for (const name of [value("Written By:"), value("Illustrated By:")]) {
        if (name !== undefined && !authors.includes(name)) authors.push(name);
      }
      const tags: Tag[] = [];
      for (const a of doc.select("div.series_sub_genre_list a")) {
        const t = linkTag(a);
        if (t !== null) tags.push(t);
      }

      const seen = new Set<string>();
      const chapters: ChapterInput[] = [];
      for (const row of doc.select("div.manga_series_list table tr")) {
        const a = row.first("a.chapter-link");
        if (!a) continue;
        const href = a.attr("href");
        if (href === "" || seen.has(href)) continue;
        seen.add(href);
        const index = chapters.length;
        const dateText = row.select("td")[1]?.text();
        chapters.push({
          url: href,
          name: a.text() || `Chapter ${index + 1}`,
          number: chapterNumber(href) ?? index + 1,
          uploadDate: dateText === undefined ? 0 : dates.parse("yyyy/MM/dd", dateText),
        });
      }

      return {
        url: manga.url,
        title: textOpt(data?.first("h1")) ?? manga.title,
        altTitle: value("Alternative Title:") ?? manga.altTitle ?? null,
        coverUrl: doc.first("div.manga_series_image img")?.absUrl("src") ?? manga.coverUrl ?? null,
        tags: uniqueBy(tags, (t) => t.id),
        state,
        author: authors.length === 0 ? null : authors.join(", "),
        chapters,
        description: textOpt(doc.first("div.manga_series_description p")) ?? null,
      };
    },

    async getPages(chapter) {
      const doc = await fetchDoc(toAbsoluteUrl(chapter.url, ctx.domain()));
      const urls: string[] = [];
      for (const i of doc.select("img#gohere")) {
        const u = i.absUrl("src");
        if (u) urls.push(u);
      }
      return uniqueBy(urls, (u) => u).map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const doc = await fetchDoc(`https://${ctx.domain()}/Genre`);
      const seen = new Set<string>();
      const tags: Tag[] = [];
      for (const a of doc.select("div.genre_list a[href^=/Genre/]")) {
        const key = text.lastPathSegment(a.attr("href"));
        if (key === "All" || key === "" || seen.has(key)) continue;
        seen.add(key);
        const name = textOpt(a);
        if (name === undefined) continue;
        tags.push({ id: key, title: name });
      }
      return { availableTags: tags };
    },
  };
});
