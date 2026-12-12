import { dates, defineSource, text, type Element, type MangaInput, type Tag } from "hondana";
import {
  chaptersOldestFirst,
  fetchDoc,
  pathIfAbsolute,
  queryText,
  toAbsoluteUrl,
  uniqueBy,
  urlEncode,
  type ChapterRow,
} from "../lib/sites5-util";

/** MangaBerri: a small server-rendered catalogue; `/browse` takes the site's own filter form. */
const PAGE_SIZE = 24;
const STATES: ("ONGOING" | "FINISHED" | "ABANDONED")[] = ["ONGOING", "FINISHED", "ABANDONED"];

function textOpt(e: Element | null | undefined): string | undefined {
  const t = e?.text();
  return t ? t : undefined;
}

export default defineSource((ctx) => {
  return {
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL"],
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
      // Genres go by name, as the form sends them.
      const tag = filter.tags[0];
      if (tag !== undefined) query.push(`genre=${urlEncode(tag.id)}`);
      const state = filter.states[0];
      if (state !== undefined) {
        const status = state === "ONGOING" ? "Ongoing" : state === "FINISHED" ? "Finished" : state === "ABANDONED" ? "Discontinued" : undefined;
        if (status !== undefined) query.push(`status=${status}`);
      }
      const sort = order === "POPULARITY" ? "popular" : order === "ALPHABETICAL" ? "title" : "latest";
      query.push(`sort=${sort}`);
      query.push(`page=${Math.floor(offset / PAGE_SIZE) + 1}`);

      const domain = ctx.domain();
      const doc = await fetchDoc(`https://${domain}/browse?${query.join("&")}`);
      const seen = new Set<string>();
      const out: MangaInput[] = [];
      for (const card of doc.select("article.manga-card")) {
        const a = card.first("a[href*=/title/]");
        if (!a) continue;
        const href = pathIfAbsolute(a.attr("href"));
        if (href === undefined) continue;
        if (seen.has(href)) continue;
        seen.add(href);
        const title = textOpt(card.first("h3"));
        if (title === undefined) continue;
        const label = textOpt(card.first("span.cover-label"));
        out.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          coverUrl: card.first("img")?.absUrl("src") ?? null,
          state: label === undefined ? null : text.stateFromLabel(label),
        });
      }
      return out;
    },

    async getDetails(manga) {
      const doc = await fetchDoc(toAbsoluteUrl(manga.url, ctx.domain()));
      const detail = doc.first("section.detail");

      const tags: Tag[] = [];
      for (const a of detail?.select("div.tags a") ?? []) {
        const name = textOpt(a);
        if (name !== undefined) tags.push({ id: name, title: name });
      }
      // "ongoing · 124 CHAPTERS"
      const eyebrowText = textOpt(detail?.first("div.eyebrow"));
      const eyebrow = eyebrowText === undefined ? undefined : (eyebrowText.split("·")[0] ?? "").trim();

      const seen = new Set<string>();
      // Chapters tab only: the volume and RAW tabs repeat the story.
      const rows: ChapterRow[] = [];
      for (const a of doc.select("a[data-chapter-group=chapters]")) {
        const href = pathIfAbsolute(a.attr("href"));
        if (href === undefined) continue;
        if (seen.has(href)) continue;
        seen.add(href);
        const name = textOpt(a.first("strong")) ?? "Chapter";
        // "5 views · Nov 12, 2026 ↗"
        const spanText = textOpt(a.first("span"));
        const stamp = spanText === undefined ? undefined : (spanText.split("·").pop() ?? "").split("↗").join("").trim();
        rows.push({ url: href, name, date: stamp === undefined ? 0 : dates.parse("MMM d, yyyy", stamp) });
      }
      // Names are never empty here ("Chapter" at least).
      const chapters = chaptersOldestFirst(rows, "Chapter", (_, name) => text.chapterNumber(name));

      return {
        url: manga.url,
        title: textOpt(detail?.first("h1")) ?? manga.title,
        coverUrl: detail?.first("img.detail-cover")?.absUrl("src") ?? manga.coverUrl ?? null,
        tags: uniqueBy(tags, (t) => t.id),
        state: (eyebrow === undefined ? null : text.stateFromLabel(eyebrow)) ?? manga.state ?? null,
        author: textOpt(detail?.first("p.muted")) ?? null,
        chapters,
        description: textOpt(detail?.first("p.synopsis")) ?? null,
      };
    },

    async getPages(chapter) {
      const doc = await fetchDoc(toAbsoluteUrl(chapter.url, ctx.domain()));
      const srcs: string[] = [];
      for (const i of doc.select("img[data-page-image], img[src*=/media/source/page/]")) {
        const src = i.absUrl("src");
        if (src && src.includes("/media/source/page/")) srcs.push(src);
      }
      return uniqueBy(srcs, (s) => s).map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const doc = await fetchDoc(`https://${ctx.domain()}/browse`);
      const seen = new Set<string>();
      const tags: Tag[] = [];
      for (const option of doc.select("select[name=genre] option")) {
        const name = textOpt(option);
        if (name === undefined) continue;
        if (name.startsWith("All genres") || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        tags.push({ id: name, title: name });
      }
      return { availableTags: tags, availableStates: STATES };
    },
  };
});
