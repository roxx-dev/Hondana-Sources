import {
  crypto,
  dates,
  defineSource,
  errors,
  html,
  http,
  text,
  type ChapterInput,
  type MangaInput,
  type PageInput,
  type SortOrder,
  type Tag,
} from "hondana";
import { utf8DecodeStrict } from "../../lib/codec";
import { attrOpt, tag, textOpt } from "../../lib/dom";
import { trimSpaces, uniqueBy } from "../../lib/text";
import { toAbsoluteUrl, urlEncode } from "../../lib/url";

const PAGE_SIZE = 20;

function orderSlug(order: SortOrder): string {
  switch (order) {
    case "POPULARITY": return "views";
    case "ALPHABETICAL": return "name";
    default: return "lastest"; // sic
  }
}

/** The base64 tokens of a `slides_p_path = [...]` script, decoded; undefined when it isn't that script. */
function slideUrls(data: string): string[] | undefined {
  if (!data.includes("slides_p_path")) return undefined;
  const open = data.indexOf("[");
  if (open < 0) return undefined;
  const closeRel = data.slice(open).indexOf("]");
  if (closeRel < 0) return undefined;
  const close = open + closeRel;
  const out: string[] = [];
  for (const piece of data.slice(open + 1, close).replace(/["']/g, "").split(",")) {
    const token = piece.trim();
    if (token === "") continue;
    const decoded = crypto.base64Decode(token);
    if (decoded === null) continue;
    const url = utf8DecodeStrict(decoded);
    if (url !== null && url !== "") out.push(url);
  }
  return out;
}

/** Manga18 theme: pages ship as base64 URLs in a `slides_p_path` script. */
export default defineSource((ctx) => {
  function listUrl(page: number, order: SortOrder, query: string | null | undefined, firstTag: Tag | undefined): string {
    const domain = ctx.domain();
    const q = query === null || query === undefined ? "" : trimSpaces(query);
    if (q !== "") return `https://${domain}/list-manga/${page}?search=${urlEncode(q)}&order_by=latest`;
    if (firstTag !== undefined) return `https://${domain}/manga-list/${firstTag.id}/${page}?order_by=${orderSlug(order)}`;
    return `https://${domain}/list-manga/${page}?order_by=${orderSlug(order)}`;
  }

  function parseList(source: string, base: string): MangaInput[] {
    const doc = html.parse(source, base);
    const domain = ctx.domain();
    const out: MangaInput[] = [];
    for (const div of doc.select("div.story_item")) {
      const a = div.first("a");
      const href = attrOpt(a, "href");
      if (a === null || href === undefined) continue;
      const title = textOpt(div.first("div.mg_info div.mg_name a")) ?? attrOpt(a, "title");
      if (title === undefined) continue;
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

  return {
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL"],
    // The theme has no status filter; `?status=` is ignored.
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const url = listUrl(Math.floor(offset / PAGE_SIZE) + 1, order, filter.query, filter.tags[0]);
      return parseList(await http.getText(url), url);
    },

    async getDetails(manga) {
      const doc = await http.getHtml(toAbsoluteUrl(manga.url, ctx.domain()));
      const info = doc.first("div.detail_listInfo");

      const rows = doc.select("div.chapter_box li").reverse();
      const chapters: ChapterInput[] = [];
      rows.forEach((li, i) => {
        const a = li.first("a");
        const href = attrOpt(a, "href");
        if (a === null || href === undefined) return;
        const dateText = textOpt(li.first("div.item p"));
        chapters.push({
          url: href,
          name: textOpt(a) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: dateText === undefined ? 0 : dates.parse("dd-MM-yyyy", dateText),
        });
      });

      // "Updating" means no value.
      const infoText = (css: string) => textOpt(info?.first(css));
      const notUpdating = (v: string | undefined) => (v === "Updating" ? undefined : v);
      const alt = notUpdating(infoText("div.item:contains(Other name) div.info_value"));
      const author = notUpdating(infoText("div.info_label:contains(author) + div.info_value"));

      const tags: Tag[] = [...manga.tags];
      for (const a of doc.select("div.item:contains(Categories) div.info_value a")) {
        const key = text.lastPathSegment(a.attr("href"));
        const name = a.text();
        if (key === "" || name === "") continue;
        tags.push(tag(key, text.titleCase(name)));
      }

      const stateLabel = infoText("div.item:contains(Status) div.info_value");
      return {
        url: manga.url,
        title: manga.title,
        altTitle: alt,
        isNsfw: true,
        tags: uniqueBy(tags, (t) => t.id),
        state: stateLabel === undefined ? null : text.stateFromLabel(stateLabel),
        author,
        chapters,
        description: textOpt(doc.first("div.detail_reviewContent")) ?? null,
      };
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = await http.getHtml(url);
      for (const script of doc.select("script")) {
        const urls = slideUrls(script.data());
        if (urls === undefined) continue;
        // The id hashes the URL as decoded, before it is made absolute (stored ids depend on it).
        const pages: PageInput[] = urls.map((u) => ({ id: u, url: toAbsoluteUrl(u, domain) }));
        if (pages.length > 0) return pages;
      }
      throw errors.parse(`No page list in ${url}`);
    },

    async getFilterOptions() {
      const doc = await http.getHtml(`https://${ctx.domain()}/list-manga/`);
      const tags: Tag[] = [];
      for (const a of doc.select("div.grid_cate li a")) {
        const key = text.lastPathSegment(a.attr("href"));
        if (key !== "") tags.push(tag(key, text.titleCase(a.text())));
      }
      return { availableTags: uniqueBy(tags, (t) => t.id) };
    },
  };
});
