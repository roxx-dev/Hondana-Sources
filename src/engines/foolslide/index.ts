import {
  dates,
  defineSource,
  errors,
  html,
  http,
  type ChapterInput,
  type Document,
  type MangaInput,
} from "hondana";
import { attrOpt, textOpt } from "../../lib/dom";
import { toAbsoluteUrl } from "../../lib/url";

const PAGE_SIZE = 30;

/** `(description, author)` from the info box text; only a labelled box has an author. */
function splitInfo(infoText: string | undefined, isLabelled: boolean): { description?: string; author?: string } {
  if (infoText === undefined) return {};
  if (!isLabelled) return { description: infoText };
  const description = infoText.split(": ").pop();
  const author = infoText.split(": ")[1]?.split("Art")[0]?.trim();
  return { description, author };
}

/** The array literal after `var pages = `, up to the first `;`. */
function pagesFromScripts(scripts: string[]): string[] | undefined {
  const key = "var pages = ";
  for (const data of scripts) {
    const at = data.indexOf(key);
    if (at < 0) continue;
    const tail = data.slice(at + key.length);
    const end = tail.indexOf(";");
    if (end < 0) continue;
    let entries: unknown;
    try {
      entries = JSON.parse(tail.slice(0, end));
    } catch {
      continue;
    }
    if (!Array.isArray(entries)) continue;
    if (!entries.every((e) => typeof e === "object" && e !== null && !Array.isArray(e))) continue;
    const urls = entries
      .map((e) => (e as { url?: unknown }).url)
      .filter((u): u is string => typeof u === "string");
    if (urls.length > 0) return urls;
  }
  return undefined;
}

/**
 * FoolSlide reader engine. `params.paginated` is false on small installs, which serve page 1
 * again as page 2 (default true).
 */
export default defineSource((ctx) => {
  const paginated = ctx.params.paginated !== false;

  function parseList(source: string, base: string): MangaInput[] {
    const doc = html.parse(source, base);
    const domain = ctx.domain();
    const out: MangaInput[] = [];
    for (const group of doc.select("div.list div.group")) {
      const a = group.first("a");
      const href = attrOpt(a, "href");
      if (a === null || href === undefined) continue;
      const title = textOpt(group.first(".title a")) ?? a.text();
      if (title === "") continue;
      const img = group.first("img")?.imageSrc();
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: img == null ? null : toAbsoluteUrl(img, domain),
      });
    }
    return out;
  }

  function detailsFrom(doc: Document, manga: { url: string; title: string }): MangaInput {
    const domain = ctx.domain();
    const info = doc.first("div.info");
    const { description, author } = splitInfo(info?.text(), info !== null && info.innerHtml().includes("</b>"));

    const rows = doc.select("div.list div.element").reverse();
    const chapters: ChapterInput[] = [];
    rows.forEach((div, i) => {
      const a = div.first(".title a");
      const href = attrOpt(a, "href");
      if (a === null || href === undefined) return;
      // "Group, 2016.05.31", sometimes with no date.
      const meta = textOpt(div.first(".meta_r"));
      let date = 0;
      if (meta !== undefined && meta.includes(", ")) {
        const pieces = meta.split(", ");
        date = dates.parse("yyyy.MM.dd", pieces[pieces.length - 1] ?? "");
      }
      chapters.push({
        url: href,
        name: textOpt(a) ?? `Chapter ${i + 1}`,
        number: i + 1,
        scanlator: meta === undefined ? null : (meta.split(", ")[0] ?? null),
        uploadDate: date,
      });
    });

    const cover = doc.first(".thumbnail img")?.imageSrc();
    return {
      url: manga.url,
      title: manga.title,
      coverUrl: cover == null ? undefined : toAbsoluteUrl(cover, domain),
      author: author === undefined || author === "" ? undefined : author,
      chapters,
      description: description === undefined || description === "" ? null : description,
    };
  }

  return {
    sortOrders: ["ALPHABETICAL"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,

    async getList(offset, _order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const query = filter.query?.trim() ?? "";
      if (query !== "") {
        // A POST that returns everything at once.
        if (page !== 1) return [];
        const response = await http.post(`https://${domain}/search/`, { form: { search: query } });
        return parseList(response.text(), `https://${domain}/`);
      }
      if (!paginated && page !== 1) return [];
      const url = `https://${domain}/directory/${paginated ? page : ""}`;
      return parseList(await http.getText(url), url);
    },

    async getDetails(manga) {
      const fullUrl = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await http.getHtml(fullUrl);
      // Adult titles sit behind a confirmation form.
      if (!doc.exists("div.info form")) return detailsFrom(doc, manga);
      const confirmed = await http.post(fullUrl, { form: { adult: "true" } });
      return detailsFrom(confirmed.html(), manga);
    },

    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const doc = await http.getHtml(url);
      const urls = pagesFromScripts(doc.scripts());
      if (urls === undefined) throw errors.parse(`No page list in ${url}`);
      return urls.map((u) => ({ url: u }));
    },
  };
});
