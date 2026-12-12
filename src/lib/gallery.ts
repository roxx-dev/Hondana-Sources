import {
  errors,
  html,
  http,
  text,
  type Chapter,
  type ChapterInput,
  type FilterOptions,
  type ListFilter,
  type Manga,
  type MangaInput,
  type Page,
  type PageInput,
  type SourceContext,
  type Tag,
} from "hondana";
import { attrOpt, ownTextOpt, tag, textOpt } from "./dom";
import { uniqueBy } from "./text";
import { toAbsoluteUrl, urlEncode } from "./url";

/** The selectors a site can override. */
export interface GalleryConfig {
  selectGallery: string;
  selectGalleryLink: string;
  selectGalleryTitle: string;
  selectTitle: string;
  selectTag: string;
  selectAuthor: string;
  selectTotalPage: string;
}

export const DEFAULT_GALLERY_CONFIG: GalleryConfig = {
  selectGallery: ".thumb",
  selectGalleryLink: ".inner_thumb a",
  selectGalleryTitle: "h2",
  selectTitle: "h1.title",
  selectTag: "div.tags:contains(Tags:) .tag_list",
  selectAuthor: "ul.artists a.tag_btn",
  selectTotalPage: ".total_pages, .num-pages, .tp",
};

const SELECT_URL_CHAPTER = "#cover a, .cover a, .left_cover a, .g_thumb a, .gallery_left a, .gt_left a";

/** "[Circle (Artist)] Title [English]" → "Title". */
export function cleanTitle(raw: string): string {
  return raw.replace(/\[[^\]]+\]|\([^)]+\)/g, "").replace(/\s+/g, " ").trim();
}

/**
 * The first number in the label, thousands separators allowed ("24 (2023)" is 24 pages, not
 * 242,023), capped.
 */
export function pageCount(label: string): number | undefined {
  const MAX_PAGES = 5000;
  const m = /[0-9][0-9,]*/.exec(label);
  if (m === null) return undefined;
  const digits = m[0].replace(/,/g, "");
  const n = Number(digits);
  return Math.min(n, MAX_PAGES);
}

/** "<gallery>/<n>/"; the chapter URL is page 1. */
export function pagePaths(chapterUrl: string, total: number): string[] {
  const segments = chapterUrl.replace(/^\/+|\/+$/g, "").split("/");
  const base = segments.slice(0, segments.length - 1).join("/");
  const out: string[] = [];
  for (let n = 1; n <= total; n++) out.push(`/${base}/${n}/`);
  return out;
}

/** GalleryAdults: galleries where each one is a single chapter with numbered page URLs. */
export function galleryAdults(ctx: SourceContext, cfg: GalleryConfig, pageSize: number) {
  function parseList(source: string, base: string): MangaInput[] {
    const doc = html.parse(source, base);
    const domain = ctx.domain();
    const out: MangaInput[] = [];
    for (const div of doc.select(cfg.selectGallery)) {
      const href = attrOpt(div.first(cfg.selectGalleryLink), "href");
      if (href === undefined) continue;
      const title = cleanTitle(
        div
          .select(cfg.selectGalleryTitle)
          .map((e) => e.text())
          .join(" "),
      );
      if (title === "") continue;
      const img = div.first("img")?.imageSrc();
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        isNsfw: true,
        coverUrl: img == null ? null : toAbsoluteUrl(img, domain),
      });
    }
    return out;
  }

  async function list(offset: number, filter: ListFilter): Promise<MangaInput[]> {
    const page = Math.floor(offset / pageSize) + 1;
    let url = `https://${ctx.domain()}`;
    const query = filter.query?.trim() ?? "";
    const firstTag = filter.tags[0];
    if (query !== "") url += `/search/?q=${urlEncode(query)}&`;
    else if (firstTag !== undefined) url += `/tag/${firstTag.id}/?`;
    else url += "/?";
    url += `page=${page}`;
    return parseList(await http.getText(url), url);
  }

  async function details(manga: Manga): Promise<MangaInput> {
    const url = toAbsoluteUrl(manga.url, ctx.domain());
    const doc = await http.getHtml(url);
    const readerUrl = attrOpt(doc.first(SELECT_URL_CHAPTER), "href") ?? manga.url;
    const tags: Tag[] = [];
    for (const a of doc.first(cfg.selectTag)?.select("a") ?? []) {
      const key = text.lastPathSegment(a.attr("href"));
      // Own text only: the count badge is a child.
      const name = ownTextOpt(a) ?? a.text();
      if (key === "" || name === "") continue;
      tags.push(tag(key, text.titleCase(name)));
    }
    // The gallery's one chapter has the gallery's own id.
    const chapter: ChapterInput = { id: manga.url, url: readerUrl, name: manga.title, number: 1, volume: 0, uploadDate: 0 };
    const rawTitle = textOpt(doc.first(cfg.selectTitle));
    return {
      url: manga.url,
      title: rawTitle === undefined ? manga.title : cleanTitle(rawTitle),
      isNsfw: true,
      tags: uniqueBy(tags, (t) => t.id),
      author: ownTextOpt(doc.first(cfg.selectAuthor)),
      chapters: [chapter],
    };
  }

  async function pages(chapter: Chapter): Promise<PageInput[]> {
    const url = toAbsoluteUrl(chapter.url, ctx.domain());
    const doc = await http.getHtml(url);
    const label = textOpt(doc.first(cfg.selectTotalPage));
    const total = label === undefined ? undefined : pageCount(label);
    if (total === undefined || total <= 0) throw errors.parse(`No page count for ${url}`);
    return pagePaths(chapter.url, total).map((p) => ({ url: p }));
  }

  async function pageUrl(page: Page): Promise<string> {
    const domain = ctx.domain();
    const doc = await http.getHtml(toAbsoluteUrl(page.url, domain));
    const img = doc.byId("gimg")?.imageSrc();
    if (img == null) throw errors.parse(`No image on ${page.url}`);
    return toAbsoluteUrl(img, domain);
  }

  async function filterOptions(): Promise<FilterOptions> {
    // Popular pages only: thousands of tags otherwise.
    const tags: Tag[] = [];
    for (let page = 1; page <= 3; page++) {
      let doc;
      try {
        doc = await http.getHtml(`https://${ctx.domain()}/tags/popular/?page=${page}`);
      } catch {
        break;
      }
      // Only the first matching <li> is read.
      for (const a of doc.first(".tags_page ul.tags li")?.select("a") ?? []) {
        const key = text.lastPathSegment(a.attr("href"));
        const name = ownTextOpt(a) ?? a.text();
        if (key === "" || name === "") continue;
        tags.push(tag(key, text.titleCase(name)));
      }
    }
    return { availableTags: uniqueBy(tags, (t) => t.id) };
  }

  return { parseList, list, details, pages, pageUrl, filterOptions };
}
