import {
  defineSource,
  errors,
  http,
  html,
  text,
  type ChapterInput,
  type ContentType,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type PageInput,
  type SortOrder,
  type Tag,
} from "hondana";
import { get, strOf } from "../../lib/json";
import { attrOpt, tag, textOpt } from "../../lib/dom";
import { parseF64, trimSpaces, uniqueBy } from "../../lib/text";
import { toAbsoluteUrl, urlEncode } from "../../lib/url";

const PAGE_SIZE = 24;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "ABANDONED", "PAUSED"];
const TYPES: ContentType[] = ["MANHUA", "MANHWA", "MANGA"];

function sortSlug(order: SortOrder): string {
  switch (order) {
    case "POPULARITY": return "views";
    case "ALPHABETICAL": return "az";
    case "ALPHABETICAL_DESC": return "za";
    case "RATING": return "score";
    default: return "latest-updated";
  }
}

function statusSlug(state: MangaState): string {
  switch (state) {
    case "FINISHED": return "completed";
    case "ABANDONED": return "canceled";
    case "PAUSED": return "on-hold";
    default: return "on-going";
  }
}

function typeSlug(t: ContentType): string | undefined {
  switch (t) {
    case "MANGA": return "manga";
    case "MANHUA": return "manhua";
    case "MANHWA": return "manhwa";
    default: return undefined;
  }
}

/** The digits after `const CHAPTER_ID = ` in a script, if any. */
function chapterIdIn(script: string): string | undefined {
  const key = "const CHAPTER_ID = ";
  const at = script.indexOf(key);
  if (at < 0) return undefined;
  const m = /^\p{N}*/u.exec(script.slice(at + key.length));
  return m ? m[0] : "";
}

/** `status` is a JSON `true`, or the number 1. */
function statusOk(root: unknown): boolean {
  const s = get(root, "status");
  return s === true || s === 1;
}

/**
 * The page HTML's image URLs in reading order. The list arrives shuffled; each page sits in a
 * `div[data-index]` the site's script sorts by.
 */
function orderedPageUrls(source: string, domain: string): string[] {
  const doc = html.parse(source, `https://${domain}/`);
  const seen = new Set<string>();
  const pages: { position: number; url: string }[] = [];
  doc.select("img").forEach((img, offset) => {
    const raw = img.imageSrc();
    if (raw === null) return;
    const src = toAbsoluteUrl(raw, domain);
    if (seen.has(src)) return;
    seen.add(src);
    let node = img.parent();
    while (node !== null && !node.hasAttr("data-index")) node = node.parent();
    const idx = node === null ? "" : node.attr("data-index");
    const position = /^[+-]?\d+$/.test(idx) ? Number(idx) : offset;
    pages.push({ position, url: src });
  });
  pages.sort((a, b) => a.position - b.position);
  return pages.map((p) => p.url);
}

/** Liliana theme: HTML listings; pages from an AJAX endpoint that returns HTML inside JSON. */
export default defineSource((ctx) => {
  function listUrl(page: number, order: SortOrder, filter: ListFilter): string {
    const domain = ctx.domain();
    const query = filter.query === null || filter.query === undefined ? "" : trimSpaces(filter.query);
    if (query !== "") return `https://${domain}/search/${page}/?keyword=${urlEncode(query)}`;
    const ids = (tags: Tag[]) => tags.map((t) => t.id).join(",");
    let built = `https://${domain}/filter/${page}/?sort=${sortSlug(order)}`;
    built += `&genres=${ids(filter.tags)}&notGenres=${ids(filter.tagsExclude)}`;
    for (const t of filter.contentTypes) {
      const slug = typeSlug(t);
      if (slug !== undefined) {
        built += `&type=${slug}`;
        break;
      }
    }
    const state = filter.states[0];
    if (state !== undefined) built += `&status=${statusSlug(state)}`;
    return built;
  }

  function parseList(source: string, base: string): MangaInput[] {
    const doc = html.parse(source, base);
    const domain = ctx.domain();
    const out: MangaInput[] = [];
    for (const div of doc.select("div#main div.grid > div")) {
      const a = div.first("a");
      const href = attrOpt(a, "href");
      if (a === null || href === undefined) continue;
      const title = textOpt(div.first(".text-center a")) ?? a.attr("title");
      if (title === "") continue;
      const img = div.first("img")?.imageSrc();
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: img == null ? null : toAbsoluteUrl(img, domain),
      });
    }
    return out;
  }

  return {
    // The site's "new" and "old" sorts answer the default order.
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL", "ALPHABETICAL_DESC", "RATING"],
    filterCapabilities: {
      isSearchSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const url = listUrl(Math.floor(offset / PAGE_SIZE) + 1, order, filter);
      return parseList(await http.getText(url), url);
    },

    async getDetails(manga) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(manga.url, domain);
      const doc = await http.getHtml(url);

      const rows = doc.select("ul > li.chapter").reverse();
      const chapters: ChapterInput[] = [];
      rows.forEach((li, i) => {
        const a = li.first("a");
        const href = attrOpt(a, "href");
        if (a === null || href === undefined) return;
        const stampText = li.first("time[datetime]")?.attr("datetime");
        const stamp = stampText === undefined ? undefined : parseF64(stampText);
        chapters.push({
          url: href,
          name: textOpt(a) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: stamp === undefined ? 0 : Math.trunc(stamp * 1000),
        });
      });

      let author = textOpt(doc.first("div.y6x11p i.fas.fa-user + span.dt"));
      if (author !== undefined && author.toLowerCase() === "updating") author = undefined;

      const tags: Tag[] = [];
      for (const a of doc.select(".a2 div > a[rel=tag].label")) {
        const key = text.lastPathSegment(a.attr("href"));
        const name = a.text();
        if (key === "" || name === "") continue;
        tags.push(tag(key, text.titleCase(name)));
      }

      const cover = doc.first(".a1 > figure img")?.imageSrc();
      const stateLabel = textOpt(doc.first("div.y6x11p i.fas.fa-rss + span.dt"));
      return {
        url: manga.url,
        title: manga.title,
        coverUrl: cover == null ? undefined : toAbsoluteUrl(cover, domain),
        tags: uniqueBy(tags, (t) => t.id),
        state: stateLabel === undefined ? null : text.stateFromLabel(stateLabel),
        author,
        chapters,
        description: textOpt(doc.first("div#syn-target")) ?? null,
      };
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = await http.getHtml(url);

      // Pages load over AJAX, keyed by an id in a script.
      let chapterId: string | undefined;
      for (const script of doc.select("script")) {
        const id = chapterIdIn(script.data());
        if (id === undefined) continue;
        chapterId = id;
        if (id !== "") break;
      }
      if (chapterId === undefined || chapterId === "") throw errors.parse(`No chapter id in ${url}`);

      const root = await http.getJson(`https://${domain}/ajax/image/list/chap/${chapterId}`);
      const source = strOf(root, "html");
      if (source === undefined || !statusOk(root)) {
        throw errors.parse(strOf(root, "msg") ?? `Page list refused for chapter ${chapterId}`);
      }
      const pages: PageInput[] = orderedPageUrls(source, domain).map((u) => ({ url: u }));
      return pages;
    },

    async getFilterOptions() {
      const doc = await http.getHtml(`https://${ctx.domain()}/filter/1/`);
      const tags: Tag[] = [];
      for (const item of doc.select("div.advanced-genres > div > .advance-item")) {
        const key = attrOpt(item.first("span[data-genre]"), "data-genre");
        if (key === undefined) continue;
        tags.push(tag(key, text.titleCase(item.text())));
      }
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
